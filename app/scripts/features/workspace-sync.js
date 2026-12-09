import { withLoadingDialog } from '../services/loading-dialog.js';
import { createWorkspaceCloudCache } from '../services/workspace-cloud-cache.js';
import { DEFAULT_STARTUP_TIMEOUT_MS, describeSyncError, withCloudDeadline as requestWithDeadline } from '../services/cloud-request.js';
import { acknowledgeWorkspaceDraft, createWorkspaceSyncJournal, workspaceFingerprint } from '../services/workspace-sync-journal.js';
import { createWorkspaceUploadQueue, isRetryableCloudError } from '../services/workspace-upload-queue.js';
import { preserveWorkflowBackup, rememberWorkflowContent, serializeWorkflowContent, setWorkflowWriteBlocked } from '../utils/workflow-migration.js';
import { readWorkspaceSnapshot } from '../utils/workspace-snapshot.js';
import { computed, nextTick, ref, watch } from 'vue';

import { createDefaultSettings } from '../state/defaults.js';
import { readViewedSession, replaceWorkspaceContent, saveViewedSession } from '../utils/workspace-state.js';
import { ensureWorkflowLedger } from '../utils/workflow-ledger.js';

const DESKTOP_DRAFT_WARNING_DELAY_MS = 5000;

export function registerWorkspaceSyncFeature(context) {
  const { refs, state, utils, services, actions } = context;
  const { user, isDesktopApp, authLoading, localDataVersion, saveStatus, isSyncing,
    itemPool, scheduledTasks, currentSessionId } = refs;
  const { settings } = state;
  const {
    formatDate,
    ensureItemRecords,
    calculateEstTime,
    generateUniqueId,
  } = utils;
  const {
    pushHistory,
    openAlertModal,
    openConfirmModal,
    cancelPendingTrackSave = () => {},
    canRefreshCloud = () => true,
    resetHistory = () => {},

    reloadPage = () => window.location.reload(),
    setSaveStatus,
    startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
    cloudReadTimeoutMs = 30000,
    cloudWriteTimeoutMs = 30000,
    exportUnsyncedBackup = (content, version) => {
            const blob = new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `Musche-本地未同步备份-v${version ?? 'unknown'}.json`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  } = actions;
  const {
    storageService,
    supabaseService,
  } = services;

  const withCloudDeadline = (request, label, timeoutMs = startupTimeoutMs, code) =>
    requestWithDeadline(request, label, timeoutMs, code);

  function ensureDefaultSession() {
    if (!Array.isArray(settings.sessions) || settings.sessions.length === 0) {
      settings.sessions = [{ id: 'S_DEFAULT', name: '默认录音日程' }];
    }
    return settings.sessions[0];
  }

  let dataProtectionError = null;
  let startupReadPending = null;
  let revisionConflict = false;
  let applyingCloudContent = false;
  let retryCloudSave = false;
  const localDraftStatus = ref('idle');
  const localDraftWarningVisible = ref(false);
  const cloudIssue = ref(null);
  const lastCloudSyncAt = ref(null);
  const cloudOffline = ref(false);
  watch(() => isDesktopApp?.value, (desktop, _, onCleanup) => {
    const target = globalThis.window;
    if (!desktop || !target?.addEventListener) return;
    const update = () => { cloudOffline.value = target.navigator?.onLine === false; };
    update();
    target.addEventListener('online', update);
    target.addEventListener('offline', update);
    onCleanup(() => {
      target.removeEventListener('online', update);
      target.removeEventListener('offline', update);
    });
  }, { immediate: true });
  watch(localDraftStatus, (status, _, onCleanup) => {
    localDraftWarningVisible.value = false;
    if (status !== 'error' || !isDesktopApp?.value || !user.value) return;

    // An in-flight cloud save can still protect the edit if the local draft write fails.
    const timer = setTimeout(() => { localDraftWarningVisible.value = true; }, DESKTOP_DRAFT_WARNING_DELAY_MS);
    timer?.unref?.();
    onCleanup(() => clearTimeout(timer));
  }, { flush: 'sync' });
  const setLocalDraftStatus = (status) => {
    if (status === 'pending' && localDraftStatus.value === 'error') return;
    localDraftStatus.value = status;
  };
  const showLocalSaveWarning = computed(() => localDraftStatus.value === 'error' &&
    (!user.value || saveStatus.value === 'error' || localDraftWarningVisible.value));
  const desktopSaveLabel = computed(() => {
    if (showLocalSaveWarning.value) return '本机保存失败';
    if (!user.value) return '仅本机';
    if (cloudIssue.value === 'conflict') return '同步冲突';
    if (saveStatus.value === 'saved') return lastCloudSyncAt.value ? '已同步云端' : '等待云端确认';
    if (cloudOffline.value || saveStatus.value === 'error') {
      return localDraftStatus.value === 'saved' ? '已存本机' : '同步待处理';
    }
    return '正在保存';
  });
  const desktopSyncDetail = computed(() => {
    if (!user.value) return '日程保存在此 Mac';
    const time = lastCloudSyncAt.value;
    return time ? new Intl.DateTimeFormat(undefined, {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
    }).format(time) : '尚无云端同步记录';
  });
  const journal = createWorkspaceSyncJournal(storageService);
  const cloudCache = createWorkspaceCloudCache(storageService);
  const uploadQueue = createWorkspaceUploadQueue();
  let accountEpoch = 0;
  let restoredDraft;
  let previousAttempt;
  watch(() => user.value?.id, () => {
    accountEpoch++;
    previousAttempt = undefined;
  }, { flush: 'sync' });

  function removeSavedDraft(accountId, draft) {
    try { journal.remove(accountId, draft); }
    catch (error) { console.warn('Draft cleanup failed:', error); }
  }

  function createCloudContent() {
    return serializeWorkflowContent(settings, itemPool.value, scheduledTasks.value, { lastSessionId: undefined });
  }

  function applyCloudContent(content, version = 0, { keepSession = false } = {}) {
    if (!content || typeof content !== 'object') return false;

    let migrated;
    try {
      migrated = readWorkspaceSnapshot(content);
      if (Number(content.schemaVersion || 0) < 11) preserveWorkflowBackup(storageService, content, `${user.value?.id || 'guest'}:${version}`);
    } catch (error) {
      startupReadPending = null;
      dataProtectionError = error;
      setWorkflowWriteBlocked(settings, true);
      setSaveStatus('error');
      openAlertModal('数据保护', error.message);
      throw error;
    }
    content = migrated;
    applyingCloudContent = true;
    startupReadPending = null;
    retryCloudSave = false;
    localDraftStatus.value = 'idle';
    cloudIssue.value = null;
    restoredDraft = undefined;
    revisionConflict = false;
    dataProtectionError = null;
    setWorkflowWriteBlocked(settings, false);
    cancelPendingTrackSave();
    localDataVersion.value = version || 0;
    const preferredSession = keepSession ? currentSessionId.value
      : readViewedSession(storageService, user.value?.id) ?? content.settings.lastSessionId ?? null;
    replaceWorkspaceContent({ settings, itemPool, scheduledTasks, currentSessionId }, content, {
      defaults: true, preferredSession, prepareItem: ensureItemRecords,
    });
    nextTick(() => { applyingCloudContent = false; });
    return true;
  }

  const persistCloudCache = content => cloudCache.save(
    user.value, localDataVersion.value, () => content ?? createCloudContent(), lastCloudSyncAt.value,
  );
  const updateCachedProfile = () => cloudCache.updateProfile(user.value);

  function restoreCloudCache() {
    try {
      const cache = cloudCache.load();
      if (!cache?.user?.id || !cache.content || typeof cache.content !== 'object') return null;

      user.value = cache.user;
      const draft = journal.load(cache.user.id);
      const recoverDraft = draft?.content && draft.version >= cache.version;
      applyCloudContent(recoverDraft ? draft.content : cache.content, recoverDraft ? draft.version : cache.version);
      lastCloudSyncAt.value = Number.isFinite(cache.lastCloudSyncAt) ? cache.lastCloudSyncAt : null;
      if (recoverDraft) {
        restoredDraft = draft;
        localDraftStatus.value = 'saved';
        setSaveStatus('unsaved');
      }
      return cache;
    } catch (error) {
      if (!dataProtectionError) cloudCache.clear();
      return null;
    }
  }

  function resetWorkingData() {
    applyingCloudContent = true;
    cancelPendingTrackSave();
    dataProtectionError = null;
    startupReadPending = null;
    revisionConflict = false;
    retryCloudSave = false;
    localDraftStatus.value = 'idle';
    cloudIssue.value = null;
    lastCloudSyncAt.value = null;
    restoredDraft = undefined;
    setWorkflowWriteBlocked(settings, false);
    rememberWorkflowContent(settings, {});
    const defaults = createDefaultSettings();
    Object.keys(settings).forEach((key) => {
      delete settings[key];
    });
    Object.assign(settings, defaults);
    itemPool.value = [];
    scheduledTasks.value = [];
    ensureWorkflowLedger(settings);
    localDataVersion.value = 0;
    currentSessionId.value = defaults.sessions[0].id;
    setSaveStatus('saved');
    nextTick(() => { applyingCloudContent = false; });
  }

  function restoreGuestData(isSidebarOpen) {
    cancelPendingTrackSave();
    const localData = storageService.loadData('v11_data') || storageService.loadData('v10_data') || storageService.loadData('v9_data');
    if (localData) applyCloudContent(localData, 0);
    else initDefaultData(isSidebarOpen);
  }

  function initDefaultData(isSidebarOpen) {
    cancelPendingTrackSave();
    const demoMusicianId = 'M_DEMO_A';
    const demoProjectId = 'P_DEMO_A';
    const demoInstrumentId = 'I_DEMO_A';

    settings.musicians = [{ id: demoMusicianId, name: 'Musician A', defaultRatio: 20, color: '#a855f7', group: '' }];
    settings.projects = [{ id: demoProjectId, name: 'Project A', color: '#eab308', group: '' }];
    settings.instruments = [{ id: demoInstrumentId, name: 'Instrument A', color: '#3b82f6', group: '' }];

    currentSessionId.value = ensureDefaultSession().id;

    const demoTaskId = 'T_DEMO_001';
    itemPool.value = [{
      id: demoTaskId,
      name: '演示曲目',
      sessionId: 'S_DEFAULT',
      musicianId: demoMusicianId,
      projectId: demoProjectId,
      instrumentId: demoInstrumentId,
      musicDuration: '03:00',
      estDuration: '01:00:00',
      ratio: 20,
      trackCount: 1,
      records: { musician: {}, project: {}, instrument: {} },
    }];

    const todayStr = formatDate(new Date());
    scheduledTasks.value = [{
      scheduleId: Date.now(),
      templateId: demoTaskId,
      sessionId: 'S_DEFAULT',
      musicianId: demoMusicianId,
      projectId: demoProjectId,
      instrumentId: demoInstrumentId,
      date: todayStr,
      startTime: '10:00',
      estDuration: '01:00:00',
      trackCount: 1,
      ratio: 20,
      musicDuration: '03:00',
    }];
    ensureWorkflowLedger(settings, itemPool.value, scheduledTasks.value, { bootstrap: true });

    if (isSidebarOpen) {
      isSidebarOpen.value = true;
      storageService.setItem('musche_sidebar_open', 'true');
    }
  }

  const exportedDrafts = new Map();
  const draftExportKey = (accountId) => `musche_workflow_exported_draft_v11:${accountId}`;
  async function draftFingerprint(serialized) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(serialized));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  }
  async function wasDraftExported(draft, accountId) {
    const serialized = JSON.stringify(draft);
    if (exportedDrafts.get(accountId) === serialized) return true;
    try {
      const marker = storageService.loadData(draftExportKey(accountId));
      return !!marker && marker === await draftFingerprint(serialized);
    } catch { return false; }
  }
  async function markDraftExported(draft, accountId) {
    const serialized = JSON.stringify(draft);
    exportedDrafts.set(accountId, serialized);
    try {
      const marker = await draftFingerprint(serialized);
      try { storageService.saveData(draftExportKey(accountId), marker); }
      catch (error) {
        if (error?.name !== 'QuotaExceededError') throw error;
        cloudCache.clear();
        storageService.saveData(draftExportKey(accountId), marker);
      }
    } catch (error) {
      console.warn('Export acknowledgement is retained for this page only:', error);
    }
  }

  async function loadCloudData({ withStartupDeadline = false, canApply = () => true, keepSession = false } = {}) {
    const account = user.value;
    if (!account) return;

    const request = supabaseService.loadUserData(account.id);
    const { data, error } = withStartupDeadline
      ? await withCloudDeadline(request, 'Cloud data request', cloudReadTimeoutMs)
      : await request;
    if (user.value !== account || !canApply()) return;
    if (error && error.code !== 'PGRST116') throw error;

    // A recovery read can finish before the autosave timer. Preserve the live
    // edit before inspecting the journal, and do not apply a stale read.
    if (startupReadPending && !dataProtectionError) {
      if (saveStatus.value !== 'saved' && !checkpointPendingChanges()) return false;
      const current = JSON.stringify(createCloudContent());
      const allowed = canApply;
      canApply = () => allowed() && JSON.stringify(createCloudContent()) === current;
    }
    const draft = journal.load(account.id);
    const cloudVersion = data?.version ?? 0;
    const receipt = draft?.version !== cloudVersion && await acknowledgeWorkspaceDraft(draft, data);
    if (user.value !== account || !canApply()) return;
    if (data?.content || draft?.content) {
      const applyRemote = () => {
        if (data?.content) applyCloudContent(data.content, cloudVersion, { keepSession });
        else resetWorkingData();
      };
      if (draft?.content && (draft.version === cloudVersion || receipt?.newerEdits)) {
        applyCloudContent(draft.content, cloudVersion, { keepSession });
        restoredDraft = draft;
        localDraftStatus.value = 'saved';
        setSaveStatus('unsaved');
        openAlertModal('已恢复本地未同步修改', '上次修改尚未上传云端，已从此设备恢复。');
      } else {
        let archiveKey = null;
        if (draft?.content && !receipt && !await wasDraftExported(draft, user.value.id)) {
          if (user.value !== account || !canApply()) return;
          try { archiveKey = journal.archive(account.id, draft); }
          catch (error) {
            if (error?.name !== 'QuotaExceededError') throw error;
            // The existing draft is already durable. Do not require a duplicate
            // localStorage copy just to display the independently loaded cloud data.
            applyRemote();
            dataProtectionError = new Error('本地存储空间不足，旧的未同步备份仍保留。当前显示云端数据，保存已暂停；请先导出旧备份。');
            setWorkflowWriteBlocked(settings, true);
            setSaveStatus('error');
            const exportAccountId = user.value.id;
            const exportDraft = JSON.parse(JSON.stringify(draft));
            openConfirmModal('云端已加载，本地备份待导出', dataProtectionError.message,
              async () => {
                await exportUnsyncedBackup(exportDraft.content, exportDraft.version);
                await markDraftExported(exportDraft, exportAccountId);
                if (user.value?.id !== exportAccountId) return;
                dataProtectionError = null;
                setWorkflowWriteBlocked(settings, false);
                setSaveStatus('unsaved');
              }, false, '导出旧备份', '暂不处理');
            return true;
          }
        }
        if (user.value !== account || !canApply()) return;
        applyRemote();
        setSaveStatus('saved');
        if (archiveKey && !storageService.loadData(`${archiveKey}:exported`)) openConfirmModal(
          '有本地未同步备份',
          '当前显示云端数据。本地未同步修改已单独归档，可先导出为 JSON 对照；导出不会覆盖云端。',
          async () => {
            await exportUnsyncedBackup(draft.content, draft.version);
            storageService.saveData(`${archiveKey}:exported`, true);
          },
          false,
          '导出本地备份',
          '暂用云端数据',
        );
      }
      lastCloudSyncAt.value = Date.now();
      previousAttempt = undefined;
      if (restoredDraft) {
        const remoteContent = data?.content ?? serializeWorkflowContent(createDefaultSettings(), [], []);
        persistCloudCache(remoteContent);
        if (receipt && persistUnsyncedDraft(createCloudContent())) {
          removeSavedDraft(account.id, restoredDraft);
          restoredDraft = undefined;
        }
      } else {
        if (persistCloudCache() && receipt) removeSavedDraft(account.id, draft);
      }
      return true;
    }

    cloudCache.clear();
    resetWorkingData();
    lastCloudSyncAt.value = Date.now();
    const localData = storageService.loadData('v11_data') || storageService.loadData('v10_data') || storageService.loadData('v9_data');
    if (!localData) return true;

    const hasRealData = (localData.pool && localData.pool.length > 0) || (localData.tasks && localData.tasks.length > 0);
    if (!hasRealData) return true;

    openConfirmModal(
      '数据冲突',
      '检测到您本地有旧数据，而云端是空的。\n\n您希望如何处理？',
      async () => {
        if (user.value !== account) return;
        let dataToUpload;
        try { dataToUpload = readWorkspaceSnapshot(localData); }
        catch (error) {
          openAlertModal('无法上传本机工作区', error.message);
          return;
        }
        const lastViewed = readViewedSession(storageService, null) || dataToUpload.settings.lastSessionId;
        delete dataToUpload.settings.lastSessionId;
        preserveWorkflowBackup(storageService, localData, 'guest-before-cloud-upload');
        const { error: uploadError } = await supabaseService.saveUserData(account.id, dataToUpload, 1);
        if (user.value !== account) return;

        if (!uploadError) {
          saveViewedSession(storageService, account.id, lastViewed);
          applyCloudContent(dataToUpload, 1);
          lastCloudSyncAt.value = Date.now();
          resetHistory();
          persistCloudCache();
          openAlertModal('成功', '✅ 本地数据已成功上传！');
        } else {
          openAlertModal('上传失败', uploadError.message);
        }
      },
      false,
      '上传本地数据',
      '放弃本地数据',
    );
    return true;
  }

  // A local storage error must leave the previous draft intact and allow a cloud save.
  function persistUnsyncedDraft(content, version = localDataVersion.value) {
    const accountId = user.value.id;
    const write = () => {
      const draft = journal.save(accountId, version, content, previousAttempt || restoredDraft);
      if (restoredDraft && restoredDraft.writer !== draft.writer) {
        // This page has taken over the restored edit. Only remove the exact
        // record after its replacement is durable, so a live tab can keep editing.
        removeSavedDraft(accountId, restoredDraft);
        restoredDraft = undefined;
      }
      return draft;
    };
    try {
      const written = write();
      localDraftStatus.value = 'saved';
      return written;
    } catch (error) {
      if (error?.name === 'QuotaExceededError') {
        // Only disposable cloud caches may be evicted, never recovery drafts.
        cloudCache.clear();
        try {
          const written = write();
          localDraftStatus.value = 'saved';
          return written;
        } catch { /* Report via the cloud result below. */ }
      }
      localDraftStatus.value = 'error';
      console.warn('Local recovery backup unavailable:', error);
      return false;
    }
  }

  function checkpointPendingChanges() {
    if (!user.value?.id || authLoading.value || applyingCloudContent || dataProtectionError || saveStatus.value === 'saved') return false;
    try {
      return Boolean(persistUnsyncedDraft(createCloudContent()));
    } catch (error) {
      localDraftStatus.value = 'error';
      console.warn('Local recovery backup unavailable:', error);
      return false;
    }
  }

  function exportDesktopBackup() {
    try {
      const backup = serializeWorkflowContent(settings, itemPool.value, scheduledTasks.value, { lastSessionId: currentSessionId.value });
      return exportUnsyncedBackup(backup, localDataVersion.value);
    } catch (error) {
      openAlertModal('备份导出失败', error.message);
    }
  }

  let lastSaveError = null;
  let activeRefresh = null;
  const cloudUpdateNotice = ref('');
  let cloudNoticeTimer;

  function showCloudUpdateNotice(message) {
    clearTimeout(cloudNoticeTimer);
    cloudUpdateNotice.value = message;
    if (message) {
      cloudNoticeTimer = setTimeout(() => { cloudUpdateNotice.value = ''; }, 5000);
      cloudNoticeTimer.unref?.();
    }
  }

  function subscribeToCloudUpdates(accountId) {
    let subscribed = true;
    const isCurrentAccount = () => subscribed && user.value?.id === accountId;
    const onRevision = async (version) => {
      if (!isCurrentAccount() || !Number.isSafeInteger(version) || version <= localDataVersion.value) return;

      // The server may broadcast our own write before its HTTP response arrives.
      if (uploadQueue.active) await uploadQueue.active;
      if (activeRefresh) await activeRefresh;
      if (!isCurrentAccount() || version <= localDataVersion.value || revisionConflict) return;

      if (saveStatus.value === 'saved' && canRefreshCloud()) {
        showCloudUpdateNotice('另一设备有更新，正在同步');
        await refreshCloudData(version);
      }
      if (!isCurrentAccount() || version <= localDataVersion.value || revisionConflict) return;
      showCloudUpdateNotice(saveStatus.value === 'unsaved' || uploadQueue.active
        ? '另一设备有更新，本机有待保存的修改'
        : '另一设备有更新，等待同步');
    };
    const unsubscribe = supabaseService.subscribeToUserData(accountId, onRevision, () => {
      if (isCurrentAccount() && saveStatus.value === 'saved') void refreshCloudData();
    });
    return () => {
      subscribed = false;
      unsubscribe();
      showCloudUpdateNotice('');
    };
  }

  function refreshCloudData(notifiedVersion = 0) {
    if (activeRefresh) return activeRefresh;
    const account = user.value;
    const canSync = () => account && user.value === account && !authLoading.value && !isSyncing?.value &&
      !uploadQueue.active && !revisionConflict && canRefreshCloud();
    const canPull = () => canSync() && (startupReadPending || (!dataProtectionError && saveStatus.value === 'saved'));
    if (!canSync()) return Promise.resolve(false);
    if (!startupReadPending && !dataProtectionError && (saveStatus.value === 'unsaved' || retryCloudSave)) {
      return saveToCloud(handleManualSync);
    }
    if (!canPull()) return Promise.resolve(false);

    activeRefresh = (async () => {
      if (startupReadPending === 'session') {
        const { data, error } = await withCloudDeadline(supabaseService.getSession(), 'Session recovery');
        if (error || data?.session?.user?.id !== account.id || !canPull()) return false;
        startupReadPending = 'data';
      }
      if (startupReadPending) {
        const loaded = await loadCloudData({ withStartupDeadline: true, canApply: canPull, keepSession: true });
        if (loaded) resetHistory();
        return loaded;
      }

      if (!(notifiedVersion > localDataVersion.value)) {
        const { data: remote, error } = await withCloudDeadline(supabaseService.fetchUserDataVersion(account.id), 'Cloud revision', cloudReadTimeoutMs);
        if ((error && error.code !== 'PGRST116') || (remote?.version ?? 0) === localDataVersion.value || !canPull()) return false;
      }

      const { data, error } = await withCloudDeadline(supabaseService.loadUserData(account.id), 'Cloud data request', cloudReadTimeoutMs);
      if ((error && error.code !== 'PGRST116') || (data?.version ?? 0) === localDataVersion.value || !canPull()) return false;

      if (data?.content) applyCloudContent(data.content, data.version, { keepSession: true });
      else if (!data) resetWorkingData();
      else return false;
      resetHistory();
      lastCloudSyncAt.value = Date.now();
      if (data?.content) persistCloudCache();
      else cloudCache.clear();
      showCloudUpdateNotice('已同步另一设备的更新');
      return true;
    })().catch(() => false).finally(() => { activeRefresh = null; });
    return activeRefresh;
  }

  function saveToCloud(onConflict = handleManualSync, force = false) {
    if (revisionConflict || isSyncing?.value) return Promise.resolve(false);
    if (startupReadPending && !dataProtectionError) return refreshCloudData();
    const epoch = accountEpoch;
    return uploadQueue.enqueue(epoch, () => {
      if (epoch !== accountEpoch || revisionConflict || isSyncing?.value) return false;
      return performCloudSave(onConflict, force, epoch);
    });
  }

  async function performCloudSave(onConflict, force, epoch) {
    if (!user.value) return;
    if (dataProtectionError) {
      setSaveStatus('error');
      openAlertModal('数据保护：未保存', dataProtectionError.message);
      return;
    }

    setSaveStatus('saving');
    retryCloudSave = false;
    const account = user.value;
    const baseVersion = localDataVersion.value;
    const isCurrent = () => epoch === accountEpoch;

    const accept = (committed, version, draft, hasNewerEdits) => {
      localDataVersion.value = version;
      lastCloudSyncAt.value = Date.now();
      const cacheStored = persistCloudCache(committed);
      previousAttempt = undefined;

      // Rebase the latest local snapshot before discarding anything from the old revision.
      const pendingIsDurable = hasNewerEdits && persistUnsyncedDraft(createCloudContent(), version);
      if ((!hasNewerEdits && cacheStored) || pendingIsDurable) {
        removeSavedDraft(account.id, draft);
        removeSavedDraft(account.id, restoredDraft);
        restoredDraft = undefined;
      }
      if (!hasNewerEdits) {
        if (cacheStored) {
          try { journal.discardOwn(account.id, baseVersion); }
          catch (error) { console.warn('Draft cleanup failed:', error); }
        }
        localDraftStatus.value = 'idle';
        uploadQueue.discard(epoch);
      }
      cloudIssue.value = null;
      lastSaveError = null;
      setSaveStatus(hasNewerEdits ? 'unsaved' : 'saved');
      if (hasNewerEdits) void saveToCloud(onConflict);
      return true;
    };

    async function acceptLostReceipt(attempt, draft) {
      const { data: remote, error } = await withCloudDeadline(
        supabaseService.loadUserData(account.id), 'Cloud data request', cloudReadTimeoutMs);
      if (!isCurrent()) return false;
      if (error && error.code !== 'PGRST116') throw error;
      const latest = createCloudContent();
      const receipt = await acknowledgeWorkspaceDraft({ ...attempt, content: latest }, remote);
      if (!isCurrent() || !receipt) return false;
      const changedDuringCheck = JSON.stringify(latest) !== JSON.stringify(createCloudContent());
      return accept(remote.content, remote.version, draft, receipt.newerEdits || changedDuringCheck);
    }

    let earlierAttempt;
    try {
      const dataToSave = createCloudContent();
      let draft = persistUnsyncedDraft(dataToSave);
      const { data: serverRecord, error: checkError } = await withCloudDeadline(
        supabaseService.fetchUserDataVersion(account.id), 'Cloud revision', cloudReadTimeoutMs);
      if (!isCurrent()) return false;
      if (checkError && checkError.code !== 'PGRST116') throw checkError;

      const serverVersion = serverRecord?.version ?? 0;
      if (serverVersion !== baseVersion) {
        const attempt = draft || previousAttempt || restoredDraft;
        if (attempt?.sent?.length && serverVersion === baseVersion + 1) {
          if (await acceptLostReceipt(attempt, draft)) return true;
          if (!isCurrent()) return false;
        }
        // The revision read can outlive another edit. Keep the live edits before offering a reload.
        if (!persistUnsyncedDraft(createCloudContent())) {
          throw Object.assign(new Error('云端版本冲突，本机备份无法写入。'), { code: 'PT409' });
        }
        revisionConflict = true;
        cloudIssue.value = 'conflict';
        setSaveStatus('error');
        openConfirmModal(
          '⚠ 数据同步冲突',
          '检测到云端有更新的数据（可能您在其他设备进行了操作）。\n\n为了防止数据覆盖，请先同步最新数据。',
          onConflict,
          false,
          '立即同步 (推荐)',
          '暂不处理',
        );
        return false;
      }

      const newVersion = baseVersion + 1;
      const fingerprint = await workspaceFingerprint(dataToSave);
      if (!isCurrent()) return false;
      if (fingerprint) {
        const attempts = draft || previousAttempt || restoredDraft;
        const sent = attempts?.version === baseVersion ? attempts.sent || [] : [];
        if (sent.length) earlierAttempt = attempts;
        previousAttempt = { version: baseVersion, sent: [...new Set([...sent, fingerprint])] };
        draft = persistUnsyncedDraft(createCloudContent()) || draft;
      }
      const { error: saveError } = await withCloudDeadline(
        supabaseService.saveUserData(account.id, dataToSave, newVersion), 'Cloud upload', cloudWriteTimeoutMs, 'MUSCHE_UPLOAD_TIMEOUT');
      if (!isCurrent()) return false;
      if (saveError) {
        if (earlierAttempt && (saveError.code === 'PT409' || saveError.code === '40001') &&
            await acceptLostReceipt(earlierAttempt, draft)) return true;
        throw saveError;
      }

      const hasNewerEdits = JSON.stringify(createCloudContent()) !== JSON.stringify(dataToSave);
      return accept(dataToSave, newVersion, draft, hasNewerEdits);
    } catch (error) {
      if (!isCurrent()) return false;
      console.error('保存失败', error);
      if (error?.code === 'PT409' || error?.code === '40001') {
        revisionConflict = true;
        cloudIssue.value = 'conflict';
      }
      retryCloudSave = isRetryableCloudError(error);
      // Include edits made while the failed request was in flight in the recovery draft.
      let recoveryContent;
      let backedUp = false;
      try {
        recoveryContent = createCloudContent();
        backedUp = Boolean(persistUnsyncedDraft(recoveryContent));
      } catch (backupError) {
        console.warn('Recovery snapshot unavailable:', backupError);
      }
      setSaveStatus('error');
      const errorKey = `${error.code || ''}:${error.message || ''}:${backedUp}`;
      if (backedUp && retryCloudSave && !force) {
        if (lastSaveError !== errorKey) showCloudUpdateNotice('修改已存本机，等待云端重试');
      } else if (force || lastSaveError !== errorKey) {
        if (backedUp) {
          openAlertModal('云端未保存', `${describeSyncError(error)}\n修改已保留为本地未同步备份。`);
        } else if (recoveryContent) {
          openConfirmModal('云端与本地备份均未保存',
            `${error.message || '云端保存失败'}\n本地备份写入也失败，修改目前仅保留在此页面内存中。请先导出备份，暂勿刷新或关闭页面。`,
            () => exportUnsyncedBackup(recoveryContent, localDataVersion.value), false, '导出备份', '暂不关闭页面');
        } else {
          openAlertModal('未保存', '云端保存与本地备份均失败，请勿刷新或关闭页面。');
        }
      }
      lastSaveError = errorKey;
      return false;
    }
  }

  const handlePageUnload = (event) => {
    if (user.value && saveStatus.value !== 'saved' && !dataProtectionError) checkpointPendingChanges();
    const draftRequired = !user.value || saveStatus.value !== 'saved';
    if (draftRequired && localDraftStatus.value === 'error' && event?.type === 'beforeunload') {
      localDraftWarningVisible.value = true;
      event.preventDefault();
      event.returnValue = '';
    }
  };

  async function loadSignedInWorkspace() {
    resetWorkingData();
    resetHistory();
    try {
      if (await loadCloudData({ withStartupDeadline: true })) resetHistory();
    } catch (error) {
      if (!dataProtectionError) protectAfterReadFailure(error);
      throw error;
    }
  }

  function prepareLogout() {
    if (user.value && saveStatus.value !== 'saved' && !dataProtectionError && !checkpointPendingChanges()) {
      openAlertModal('本机备份尚未保存', '当前修改仅保留在此页面内存中。请先导出备份，再退出账号。');
      return false;
    }
    user.value = null;
    cloudCache.clear();
    localDataVersion.value = 0;
    return true;
  }

  function factoryReset() {
    openConfirmModal(
      '恢复出厂设置',
      '⚠确定要清空所有数据吗？\n\n如果当前为登录状态，云端数据也将被永久清除。此操作不可逆！',
      async () => {
        if (isSyncing?.value) return;
        const accountId = user.value?.id;
        const epoch = accountEpoch;
        if (isSyncing) isSyncing.value = true;
        setWorkflowWriteBlocked(settings, true);
        try {
          if (uploadQueue.active) await uploadQueue.active;
          if (epoch !== accountEpoch) return;
          if (accountId) {
            const expectedVersion = localDataVersion.value;
            let { error } = await withCloudDeadline(
              supabaseService.resetUserData(expectedVersion), 'Cloud reset', cloudWriteTimeoutMs, 'MUSCHE_UPLOAD_TIMEOUT');
            if (epoch !== accountEpoch) return;
            if (error?.code === 'MUSCHE_RESET_MIGRATION_REQUIRED') {
              // Keep the same conditional write and monotonic revision on v11 databases awaiting the reset RPC.
              const emptyWorkspace = serializeWorkflowContent(createDefaultSettings(), [], []);
              ({ error } = await withCloudDeadline(
                supabaseService.saveUserData(accountId, emptyWorkspace, expectedVersion + 1),
                'Cloud reset', cloudWriteTimeoutMs, 'MUSCHE_UPLOAD_TIMEOUT'));
              if (epoch !== accountEpoch) return;
            }
            if (error) throw error;
            journal.clearAccount(accountId);
            resetWorkingData();
          }
          for (const key of ['v9_data', 'v10_data', 'v11_data', 'musche_tour_seen']) storageService.removeItem(key);
          cloudCache.clear();
          reloadPage();
        } catch (error) {
          console.error('Workspace reset failed:', error);
          openAlertModal('恢复出厂设置未完成', describeSyncError(error));
        } finally {
          if (epoch === accountEpoch) setWorkflowWriteBlocked(settings, Boolean(dataProtectionError));
          if (isSyncing) isSyncing.value = false;
        }
      },
      true,
      '彻底清空',
      '再想想',
    );
  }

  function protectAfterReadFailure(error, retry = true) {
    startupReadPending = retry ? 'data' : null;
    dataProtectionError = new Error(`${describeSyncError(error)}\n已暂停保存，防止空白或演示数据覆盖原日程。现有备份未删除。`);
    setWorkflowWriteBlocked(settings, true);
    setSaveStatus('error');
  }

  async function handleManualSync() {
    if (!user.value) {
      return openAlertModal('请先登录', '只有登录后才能同步云端数据。');
    }

    if (isSyncing && isSyncing.value) return;
    if (isSyncing) isSyncing.value = true;

    try {
      if (uploadQueue.active) await uploadQueue.active;
      await withLoadingDialog('正在同步日程', '正在读取云端数据与核对本地备份…', async () => {
        const account = user.value;
        if (!account) return;
        const content = createCloudContent();
        const snapshot = JSON.stringify(content);
        if (!dataProtectionError && (saveStatus.value === 'unsaved' || revisionConflict || retryCloudSave) &&
            !persistUnsyncedDraft(content)) {
          openAlertModal('同步已暂停', '无法备份待保存的修改，请先导出当前日程。');
          return;
        }
        const canApply = () => user.value === account && JSON.stringify(createCloudContent()) === snapshot;
        const loaded = await loadCloudData({ withStartupDeadline: true, canApply });
        if (loaded) resetHistory();
      });
    } catch (error) {
      console.error('同步失败', error);
      openAlertModal('同步失败', describeSyncError(error));
    } finally {
      if (isSyncing) isSyncing.value = false;
    }
  }

  async function bootSessionData(options = {}) {
    const {
      isSidebarOpen,
      skipHistory = false,
    } = options;

    const cachedData = restoreCloudCache();
    let session;
    try {
      const { data, error } = await withCloudDeadline(supabaseService.getSession(), 'Session recovery');
      if (error) throw error;
      session = data?.session || null;
    } catch (error) {
      startupReadPending = cachedData ? 'session' : null;
      dataProtectionError = new Error('账号状态加载失败，已暂停保存以保护原数据。请恢复连接后重试。');
      setWorkflowWriteBlocked(settings, true);
      setSaveStatus('error');
      openAlertModal('数据尚未加载', dataProtectionError.message);
      if (!skipHistory) pushHistory();
      return;
    }

    if (!session) {
      user.value = null;
      cloudCache.clear();
      resetWorkingData();
      restoreGuestData(isSidebarOpen);
    } else {
      const cacheMatchesSession = cachedData?.user?.id === session.user.id;
      user.value = session.user;

      if (cachedData && !cacheMatchesSession) {
        cloudCache.clear();
        resetWorkingData();
      }

      try {
        await loadCloudData({ withStartupDeadline: true });
      } catch (error) {
        const canRetryRead = !dataProtectionError;
        let trustedWorkspace = canRetryRead && cacheMatchesSession;
        if (!cacheMatchesSession) {
          // Recovery drafts remain useful even if disposable cloud caches are absent.
          const draft = journal.load(session.user.id);
          if (draft?.content) {
            try {
              trustedWorkspace = canRetryRead && applyCloudContent(draft.content, draft.version);
              if (trustedWorkspace) {
                restoredDraft = draft;
                localDraftStatus.value = 'saved';
                setSaveStatus('unsaved');
              }
            } catch { /* Keep protection active. */ }
          }
        }
        console.error('启动数据加载失败', error);
        if (trustedWorkspace) {
          startupReadPending = 'data';
          dataProtectionError = null;
          setWorkflowWriteBlocked(settings, false);
          if (!restoredDraft) setSaveStatus('saved');
          openAlertModal('已打开本机日程', '暂时无法读取云端。修改将保存到本机，核对云端版本后继续同步。');
        } else {
          protectAfterReadFailure(error, canRetryRead);
          openAlertModal('数据尚未加载', dataProtectionError.message);
        }
      }

    }

    if (!skipHistory) {
      pushHistory();
    }
  }

  return {
    loadSignedInWorkspace,
    prepareLogout,
    updateCachedProfile,
    initDefaultData,
    loadCloudData,
    refreshCloudData,
    subscribeToCloudUpdates,
    cloudUpdateNotice,
    setLocalDraftStatus,
    desktopSaveLabel,
    desktopSyncDetail,
    canExportDesktopBackup: computed(() => Boolean(
      showLocalSaveWarning.value || (user.value && saveStatus.value !== 'saved' && !dataProtectionError &&
        (saveStatus.value === 'error' || (cloudOffline.value && localDraftStatus.value === 'saved'))),
    )),
    checkpointPendingChanges,
    exportDesktopBackup,
    isApplyingCloudContent: () => applyingCloudContent,
    saveToCloud,
    factoryReset,
    handleManualSync,
    handlePageUnload,
    bootSessionData,
  };
}
