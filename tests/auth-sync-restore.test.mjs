import assert from 'node:assert/strict';
import test from 'node:test';

import { nextTick, reactive, ref, watch } from 'vue';

import { registerAuthFeature } from '../app/scripts/features/auth.js';
import { registerDataAutosaveFeature } from '../app/scripts/features/data-autosave.js';
import { createDefaultSettings } from '../app/scripts/state/defaults.js';
import { isWorkflowWriteBlocked, serializeWorkflowContent } from '../app/scripts/utils/workflow-migration.js';
import { registerSessionFeature } from '../app/scripts/features/session.js';
import { createWorkspaceCloudCache } from '../app/scripts/services/workspace-cloud-cache.js';

const CLOUD_CACHE_KEY = 'musche_cloud_cache_v11';

function createSharedDraftStorage() {
  const entries = new Map();
  return {
    loadData: key => entries.get(key),
    saveData: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key),
    listKeys: prefix => [...entries.keys()].filter(key => key.startsWith(prefix)),
  };
}

test('an older tab cannot replace a confirmed cloud cache for the same account', () => {
  const storage = createSharedDraftStorage();
  const newerTab = createWorkspaceCloudCache(storage);
  const olderTab = createWorkspaceCloudCache(storage);
  const account = { id: 'USER_1', email: 'sync@example.com' };
  newerTab.save(account, 5, () => ({ pool: [{ id: 'NEW' }] }), 200);

  assert.equal(olderTab.save(account, 4, () => assert.fail('old content should not be serialized'), 100), true);
  olderTab.updateProfile({ ...account, user_metadata: { nickname: 'Updated' } });
  const entry = newerTab.load();
  assert.equal(entry.version, 5);
  assert.equal(entry.lastCloudSyncAt, 200);
  assert.deepEqual(entry.content, { pool: [{ id: 'NEW' }] });
  assert.equal(entry.user.user_metadata.nickname, 'Updated');
});

function createAuthHarness({
  cloudContent,
  version = 3,
  cachedData = null,
  sessionUser = { id: 'USER_1', email: 'sync@example.com', user_metadata: {} },
  getSession,
  loadUserData,
  startupTimeoutMs = 20,
  desktop = false,
  storageOverrides = {},
  actionOverrides = {},
  serviceOverrides = {},
} = {}) {
  const settings = reactive(createDefaultSettings());
  const ensureCalls = [];
  const savedData = [];
  const removedItems = [];
  const alerts = [];
  let confirmAction = null;
  let reloadCount = 0;
  const refs = {
    user: ref(sessionUser),
    isDesktopApp: ref(desktop),
    showAuthModal: ref(false),
    authLoading: ref(false),
    authForm: {},
    activeDropdown: ref(null),
    showProfileMenu: ref(false),
    showMobileMenu: ref(false),
    tempAvatarUrl: ref(''),
    tempNickname: ref(''),
    localDataVersion: ref(0),
    saveStatus: ref('saved'),
    isSyncing: ref(false),
    itemPool: ref([]),
    scheduledTasks: ref([]),
    currentSessionId: ref('S_DEFAULT'),
  };

  const feature = registerAuthFeature({
    refs,
    state: { settings },
    utils: {
      formatDate: () => '2026-06-02',
      ensureItemRecords: (item) => {
        ensureCalls.push(item.id);
        return { ...item, records: item.records || { musician: {}, project: {}, instrument: {} } };
      },
      calculateEstTime: () => '00:00',
      generateUniqueId: () => 'ID',
    },
    services: {
      storageService: {
        loadData: (key) => (key === CLOUD_CACHE_KEY ? cachedData : null),
        saveData: (key, value) => savedData.push([key, value]),
        setItem: () => {},
        removeItem: (key) => removedItems.push(key),
        ...storageOverrides,
      },
      supabaseService: {
        getSession: getSession || (async () => ({ data: { session: sessionUser ? { user: sessionUser } : null }, error: null })),
        loadUserData: loadUserData || (async () => ({ data: { version, content: cloudContent }, error: null })),
        fetchUserDataVersion: async () => ({ data: { version }, error: null }),
        saveUserData: async () => ({ data: null, error: null }),
        signOut: async () => ({ error: null }),
        resetUserData: async () => ({ error: null }),
        ...serviceOverrides,
      },
    },
    actions: {
      pushHistory: () => {},
      openAlertModal: (...args) => alerts.push(args),
      openConfirmModal: (...args) => {
        confirmAction = args[2];
      },
      triggerTouchHaptic: () => {},
      reloadPage: () => {
        reloadCount += 1;
      },
      startupTimeoutMs,
      setSaveStatus: (value) => {
        refs.saveStatus.value = value;
      },
      cloudReadTimeoutMs: startupTimeoutMs,
      ...actionOverrides,
    },
  });

  return {
    feature,
    refs,
    settings,
    ensureCalls,
    savedData,
    removedItems,
    alerts,
    getConfirmAction: () => confirmAction,
    getReloadCount: () => reloadCount,
  };
}

test('cloud sync restore normalizes legacy pool items and restores the last valid session', async () => {
  const cloudContent = {
    pool: [{ id: 'POOL_LEGACY', name: 'Legacy pool item' }],
    tasks: [{ scheduleId: 'TASK_1', templateId: 'POOL_LEGACY' }],
    settings: {
      startHour: 8,
      endHour: 19,
      sessions: [
        { id: 'S_A', name: 'Session A' },
        { id: 'S_B', name: 'Session B' },
      ],
      lastSessionId: 'S_B',
      instruments: [],
      musicians: [],
      projects: [],
    },
  };
  const { feature, refs, settings, ensureCalls } = createAuthHarness({ cloudContent });

  await feature.loadCloudData();

  assert.deepEqual(ensureCalls, ['POOL_LEGACY'], 'cloud restore should normalize every restored pool item');
  assert.deepEqual(refs.itemPool.value[0].records, { musician: {}, project: {}, instrument: {} });
  assert.deepEqual(refs.scheduledTasks.value, cloudContent.tasks.map(task => ({...task, stage:'rec', editorId:''})), 'cloud restore should preserve scheduled tasks from the server');
  assert.equal(refs.localDataVersion.value, 3, 'cloud restore should retain the server data version');
  assert.equal(settings.startHour, 8, 'cloud restore should merge synced settings');
  assert.equal(refs.currentSessionId.value, 'S_B', 'cloud restore should select the synced last session when it still exists');
});

test('exporting a conflict backup dismisses only that archived draft across reloads', async () => {
  const store=new Map();
  const draftKey='musche_workflow_unsynced_v11:USER_1';
  const draft={version:1,content:{pool:[{id:'LOCAL'}],tasks:[],settings:{}}};
  store.set(draftKey,draft);
  const storageOverrides={loadData:key=>store.get(key),saveData:(key,value)=>store.set(key,JSON.parse(JSON.stringify(value))),setItem:(key,value)=>store.set(key,value)};
  let prompts=0, exported=null, confirm;
  const options={version:3,cloudContent:{pool:[],tasks:[],settings:{}},storageOverrides,actionOverrides:{
    openConfirmModal:(_title,_text,callback)=>{prompts++;confirm=callback;},
    exportUnsyncedBackup:content=>{exported=content;},
  }};
  const h=createAuthHarness(options);
  await h.feature.loadCloudData();assert.equal(prompts,1);
  await confirm();assert.deepEqual(exported,draft.content);
  await createAuthHarness(options).feature.loadCloudData();assert.equal(prompts,1);
  assert.ok([...store.keys()].some(key=>key.startsWith('musche_workflow_recovery:')));
  store.set(draftKey,{...draft,content:{...draft.content,pool:[{id:'NEW_LOCAL'}]}});
  await createAuthHarness(options).feature.loadCloudData();assert.equal(prompts,2);
});

test('cloud sync restore falls back to the first available session when lastSessionId is stale', async () => {
  const { feature, refs } = createAuthHarness({
    cloudContent: {
      pool: [],
      tasks: [],
      settings: {
        sessions: [{ id: 'S_ONLY', name: 'Only Session' }],
        lastSessionId: 'S_MISSING',
      },
    },
  });

  await feature.loadCloudData();

  assert.equal(refs.currentSessionId.value, 'S_ONLY');
});

test('cloud sync restore caches the normalized snapshot for the signed-in user', async () => {
  const cloudContent = {
    pool: [{ id: 'POOL_CACHE', name: 'Cached later' }],
    tasks: [{ scheduleId: 'TASK_CACHE' }],
    settings: {
      sessions: [{ id: 'S_CACHE', name: 'Cache session' }],
      lastSessionId: 'S_CACHE',
    },
  };
  const { feature, savedData } = createAuthHarness({ cloudContent, version: 9 });

  await feature.loadCloudData();

  const cacheWrites = savedData.filter(([key]) => key === CLOUD_CACHE_KEY);
  assert.equal(cacheWrites.length, 1);
  assert.equal(cacheWrites[0][0], CLOUD_CACHE_KEY);
  assert.equal(savedData[0][1].user.id, 'USER_1');
  assert.equal(savedData[0][1].version, 9);
  assert.equal(savedData[0][1].content.pool[0].records.musician.constructor, Object);
  assert.deepEqual(savedData[0][1].content.tasks, cloudContent.tasks.map(task => ({...task, stage:'rec', editorId:''})));
});

test('two signed-in clients receive added, moved and deleted schedules without uploading the pull', async () => {
  let cloud = {
    version: 1,
    content: {
      pool: [],
      tasks: [{ scheduleId: 'KEEP', date: '2026-11-23' }, { scheduleId: 'DELETE', date: '2026-11-23' }],
      settings: { sessions: [{ id: 'S_DEFAULT', name: 'Default' }, { id: 'S_OTHER', name: 'Other' }] },
    },
  };
  let contentReads = 0;
  let writes = 0;
  let historyResets = 0;
  const api = {
    fetchUserDataVersion: async () => ({ data: { version: cloud.version } }),
    loadUserData: async () => { contentReads++; return { data: cloud }; },
    saveUserData: async (_id, content, version) => { writes++; cloud = { content, version }; return {}; },
  };
  const sender = createAuthHarness({ serviceOverrides: api });
  const receiver = createAuthHarness({ serviceOverrides: api, actionOverrides: { resetHistory: () => { historyResets++; } } });
  await Promise.all([sender.feature.loadCloudData(), receiver.feature.loadCloudData()]);
  receiver.refs.currentSessionId.value = 'S_OTHER';
  const autosaveTimers = [];
  const stop = registerDataAutosaveFeature({
    refs: receiver.refs,
    state: { settings: receiver.settings },
    actions: {
      isApplyingCloudContent: receiver.feature.isApplyingCloudContent,
      setTimeout: (callback) => { autosaveTimers.push(callback); },
    },
    vue: { watch },
  }).mountDataAutosaveWatcher();
  try {
    assert.equal(await receiver.feature.refreshCloudData(), false);
    assert.equal(contentReads, 2, 'an unchanged revision only needs a version read');
    sender.refs.scheduledTasks.value = [{ scheduleId: 'KEEP', date: '2026-11-24' }, { scheduleId: 'ADD', date: '2026-11-25' }];
    await sender.feature.saveToCloud(() => {});
    assert.equal(await receiver.feature.refreshCloudData(), true);
    await nextTick();
    assert.deepEqual(receiver.refs.scheduledTasks.value.map(({ scheduleId, date }) => [scheduleId, date]), [
      ['KEEP', '2026-11-24'], ['ADD', '2026-11-25'],
    ]);
    assert.equal(receiver.refs.currentSessionId.value, 'S_OTHER');
    assert.equal(receiver.refs.localDataVersion.value, 2);
    assert.equal(historyResets, 1);
    assert.equal(receiver.refs.saveStatus.value, 'saved');
    assert.equal(autosaveTimers.length, 0);
    assert.equal(writes, 1);
  } finally {
    stop();
  }
});

test('automatic refresh coalesces overlapping checks and preserves edits made during the read', async () => {
  let resolveRemote;
  const delayedRead = new Promise(resolve => { resolveRemote = resolve; });
  let loadStarted;
  const loading = new Promise(resolve => { loadStarted = resolve; });
  const h = createAuthHarness({ serviceOverrides: {
    fetchUserDataVersion: async () => ({ data: { version: 2 } }),
    loadUserData: () => { loadStarted(); return delayedRead; },
  }, startupTimeoutMs: 1000 });
  h.refs.localDataVersion.value = 1;
  const refresh = h.feature.refreshCloudData();
  assert.equal(h.feature.refreshCloudData(), refresh);
  await loading;
  h.refs.scheduledTasks.value = [{ scheduleId: 'LOCAL' }];
  h.refs.saveStatus.value = 'unsaved';
  resolveRemote({ data: { version: 2, content: { tasks: [{ scheduleId: 'CLOUD' }] } } });
  assert.equal(await refresh, false);
  assert.equal(h.refs.scheduledTasks.value[0].scheduleId, 'LOCAL');
  assert.equal(h.refs.localDataVersion.value, 1);
});

test('a remote revision notifies and immediately reads once from the signed-in account', async () => {
  let onRevision;
  let reads = 0;
  const h = createAuthHarness({ serviceOverrides: {
    subscribeToUserData: (_id, callback) => { onRevision = callback; return () => {}; },
    fetchUserDataVersion: async () => { assert.fail('a valid revision hint needs no version poll'); },
    loadUserData: async () => {
      reads++;
      return { data: { version: 3, content: { pool: [], tasks: [{ scheduleId: 'REMOTE' }], settings: {} } } };
    },
  } });
  h.refs.localDataVersion.value = 1;
  const stop = h.feature.subscribeToCloudUpdates('USER_1');
  try {
    const update = onRevision(2);
    assert.equal(h.feature.cloudUpdateNotice.value, '另一设备有更新，正在同步');
    await Promise.all([update, onRevision(2)]);
    await onRevision(3);
    assert.equal(h.refs.localDataVersion.value, 3);
    assert.equal(h.refs.scheduledTasks.value[0].scheduleId, 'REMOTE');
    assert.equal(h.feature.cloudUpdateNotice.value, '已同步另一设备的更新');
    assert.equal(reads, 1);
  } finally {
    stop();
  }
  await onRevision(4);
  assert.equal(h.feature.cloudUpdateNotice.value, '');
  assert.equal(reads, 1);
});

test('the echo of a local save never shows a remote update, even before the save response', async () => {
  let onRevision;
  let echo;
  const h = createAuthHarness({ version: 0, serviceOverrides: {
    subscribeToUserData: (_id, callback) => { onRevision = callback; return () => {}; },
    saveUserData: async (_id, _content, version) => { echo = onRevision(version); return {}; },
    loadUserData: async () => { assert.fail('the sender must not pull its own write'); },
  } });
  const stop = h.feature.subscribeToCloudUpdates('USER_1');
  try {
    await h.feature.saveToCloud(() => {});
    await echo;
    assert.equal(h.refs.localDataVersion.value, 1);
    assert.equal(h.feature.cloudUpdateNotice.value, '');
  } finally {
    stop();
  }
});

test('remote revision during a local edit shows a reminder without pulling or uploading', async () => {
  let onRevision;
  let reads = 0;
  let writes = 0;
  const h = createAuthHarness({ serviceOverrides: {
    subscribeToUserData: (_id, callback) => { onRevision = callback; return () => {}; },
    loadUserData: async () => { reads++; },
    saveUserData: async () => { writes++; },
  } });
  h.refs.localDataVersion.value = 1;
  h.refs.saveStatus.value = 'unsaved';
  h.refs.scheduledTasks.value = [{ scheduleId: 'LOCAL' }];
  const stop = h.feature.subscribeToCloudUpdates('USER_1');
  try {
    await onRevision(2);
    assert.equal(h.feature.cloudUpdateNotice.value, '另一设备有更新，本机有待保存的修改');
    assert.equal(h.refs.scheduledTasks.value[0].scheduleId, 'LOCAL');
    assert.equal(reads, 0);
    assert.equal(writes, 0);
  } finally {
    stop();
  }
});

test('automatic refresh recovers a failed startup read and restores normal saving', async () => {
  let online = false;
  const h = createAuthHarness({ loadUserData: async () => online
    ? { data: { version: 7, content: { pool: [], tasks: [{ scheduleId: 'LATEST' }], settings: {} } } }
    : { error: { message: 'Network request failed' } },
  });
  await h.feature.bootSessionData();
  assert.equal(h.refs.saveStatus.value, 'error');
  online = true;
  assert.equal(await h.feature.refreshCloudData(), true);
  assert.equal(h.refs.scheduledTasks.value[0].scheduleId, 'LATEST');
  assert.equal(h.refs.localDataVersion.value, 7);
  assert.equal(h.refs.saveStatus.value, 'saved');
});

test('a matching cache accepts an edit after a failed startup read and recovers it after restart', async () => {
  const account = { id: 'USER_1', email: 'sync@example.com' };
  const storage = createSharedDraftStorage();
  let remote = { version: 4, content: serializeWorkflowContent(createDefaultSettings(), [], []) };
  storage.saveData(CLOUD_CACHE_KEY, { user: account, ...remote });
  let online = false;
  let uploads = 0;
  const options = {
    sessionUser: account,
    storageOverrides: storage,
    loadUserData: async () => online
      ? { data: remote }
      : { error: { message: 'Network request failed' } },
    serviceOverrides: {
      fetchUserDataVersion: async () => ({ data: { version: remote.version } }),
      saveUserData: async (_id, content, version) => { uploads++; remote = { content, version }; return {}; },
    },
  };
  const h = createAuthHarness(options);
  await h.feature.bootSessionData();
  assert.equal(isWorkflowWriteBlocked(h.settings), false);
  const stop = registerDataAutosaveFeature({
    refs: h.refs,
    state: { settings: h.settings },
    vue: { watch },
    actions: { checkpointPendingChanges: h.feature.checkpointPendingChanges, isOnline: () => false },
  }).mountDataAutosaveWatcher();
  h.settings.sessions[0].name = 'Edited after offline startup';
  await nextTick();
  assert.equal(await h.feature.saveToCloud(), false);
  assert.equal(uploads, 0);
  h.feature.handlePageUnload({ type: 'pagehide' });
  stop();

  const restarted = createAuthHarness(options);
  await restarted.feature.bootSessionData();
  assert.equal(restarted.settings.sessions[0].name, 'Edited after offline startup');
  online = true;
  assert.equal(await restarted.feature.refreshCloudData(), true);
  assert.equal(await restarted.feature.saveToCloud(), true);
  assert.equal(remote.content.settings.sessions[0].name, 'Edited after offline startup');
  assert.equal(remote.version, 5);
});

test('recovery does not replace a live offline edit if local draft storage is full', async () => {
  const account = { id: 'USER_1', email: 'sync@example.com' };
  const remote = { version: 4, content: serializeWorkflowContent(createDefaultSettings(), [], []) };
  let online = false;
  const h = createAuthHarness({
    cachedData: { user: account, ...remote },
    storageOverrides: { saveData: () => { throw new DOMException('full', 'QuotaExceededError'); } },
    loadUserData: async () => online ? { data: remote } : { error: { message: 'Network request failed' } },
  });
  await h.feature.bootSessionData();
  h.settings.sessions[0].name = 'Still in memory';
  h.refs.saveStatus.value = 'unsaved';
  online = true;
  assert.equal(await h.feature.refreshCloudData(), false);
  assert.equal(h.settings.sessions[0].name, 'Still in memory');
  let warned = false;
  h.feature.handlePageUnload({ type: 'beforeunload', preventDefault: () => { warned = true; } });
  assert.equal(warned, true);
});

test('session mutations cannot be started or completed while the workspace is protected', async () => {
  let submit;
  const h = createAuthHarness({ loadUserData: async () => ({ error: { message: 'Network request failed' } }) });
  const session = registerSessionFeature({
    refs: h.refs, state: { settings: h.settings }, utils: {},
    actions: { openInputModal: (_title, _name, _hint, action) => { submit = action; }, pushHistory() {} },
  });
  session.handleSessionAction('rename');
  const originalName = h.settings.sessions[0].name;
  await h.feature.bootSessionData();
  assert.equal(isWorkflowWriteBlocked(h.settings), true);
  submit('Late edit');
  assert.equal(h.settings.sessions[0].name, originalName);
  submit = undefined;
  session.handleSessionAction('rename');
  assert.equal(submit, undefined);
});

test('boot restores a matching cloud cache before session recovery finishes', async () => {
  const cachedData = {
    user: { id: 'USER_1', email: 'cached@example.com', user_metadata: { full_name: 'Cached User' } },
    version: 4,
    content: {
      pool: [{ id: 'POOL_FAST', name: 'Immediate', records: { musician: {}, project: {}, instrument: {} } }],
      tasks: [{ scheduleId: 'TASK_FAST' }],
      settings: {
        sessions: [{ id: 'S_FAST', name: 'Fast session' }],
        lastSessionId: 'S_FAST',
      },
    },
  };
  const never = new Promise(() => {});
  const { feature, refs } = createAuthHarness({
    cachedData,
    getSession: () => never,
    startupTimeoutMs: 5,
  });

  const bootPromise = feature.bootSessionData();
  await Promise.resolve();

  assert.equal(refs.user.value.user_metadata.full_name, 'Cached User');
  assert.equal(refs.itemPool.value[0].id, 'POOL_FAST');
  assert.equal(refs.scheduledTasks.value[0].scheduleId, 'TASK_FAST');
  assert.equal(refs.currentSessionId.value, 'S_FAST');

  await bootPromise;
});

test('cloud startup timeout keeps a matching cached snapshot', async () => {
  const cachedData = {
    user: { id: 'USER_1', email: 'cached@example.com', user_metadata: {} },
    version: 4,
    content: {
      pool: [{ id: 'POOL_KEEP', records: { musician: {}, project: {}, instrument: {} } }],
      tasks: [{ scheduleId: 'TASK_KEEP' }],
      settings: { sessions: [{ id: 'S_KEEP', name: 'Keep' }], lastSessionId: 'S_KEEP' },
    },
  };
  const { feature, refs } = createAuthHarness({
    cachedData,
    loadUserData: () => new Promise(() => {}),
    startupTimeoutMs: 5,
  });

  await feature.bootSessionData();

  assert.equal(refs.itemPool.value[0].id, 'POOL_KEEP');
  assert.equal(refs.scheduledTasks.value[0].scheduleId, 'TASK_KEEP');
});

test('a different signed-in account cannot retain the previous account cache after timeout', async () => {
  const cachedData = {
    user: { id: 'USER_OLD', email: 'old@example.com', user_metadata: {} },
    version: 2,
    content: {
      pool: [{ id: 'POOL_OLD', records: { musician: {}, project: {}, instrument: {} } }],
      tasks: [{ scheduleId: 'TASK_OLD' }],
      settings: { sessions: [{ id: 'S_OLD', name: 'Old' }], lastSessionId: 'S_OLD' },
    },
  };
  const newUser = { id: 'USER_NEW', email: 'new@example.com', user_metadata: {} };
  const { feature, refs, settings, removedItems } = createAuthHarness({
    cachedData,
    sessionUser: newUser,
    loadUserData: () => new Promise(() => {}),
    startupTimeoutMs: 5,
  });

  await feature.bootSessionData();

  assert.equal(refs.user.value.id, 'USER_NEW');
  assert.notEqual(refs.itemPool.value[0]?.id, 'POOL_OLD');
  assert.notEqual(refs.currentSessionId.value, 'S_OLD');
  assert.notEqual(settings.sessions[0]?.id, 'S_OLD');
  assert.ok(removedItems.includes(CLOUD_CACHE_KEY));
});

test('a confirmed guest session clears cached account data before loading guest defaults', async () => {
  const cachedData = {
    user: { id: 'USER_OLD', email: 'old@example.com', user_metadata: {} },
    version: 2,
    content: {
      pool: [{ id: 'POOL_OLD', records: { musician: {}, project: {}, instrument: {} } }],
      tasks: [{ scheduleId: 'TASK_OLD' }],
      settings: { sessions: [{ id: 'S_OLD', name: 'Old' }], lastSessionId: 'S_OLD' },
    },
  };
  const { feature, refs, settings } = createAuthHarness({
    cachedData,
    sessionUser: null,
  });

  await feature.bootSessionData();

  assert.equal(refs.user.value, null);
  assert.notEqual(refs.itemPool.value[0]?.id, 'POOL_OLD');
  assert.notEqual(refs.currentSessionId.value, 'S_OLD');
  assert.notEqual(settings.sessions[0]?.id, 'S_OLD');
});

test('successful cloud save refreshes the cached snapshot version and content', async () => {
  const { feature, refs, savedData } = createAuthHarness({ version: 6 });
  refs.itemPool.value = [{ id: 'POOL_SAVED', records: { musician: {}, project: {}, instrument: {} } }];
  refs.scheduledTasks.value = [{ scheduleId: 'TASK_SAVED' }];
  refs.localDataVersion.value = 6;

  await feature.saveToCloud(() => {});

  const drafts = savedData.filter(([key]) => key === 'musche_workflow_unsynced_v11:USER_1');
  assert.ok(drafts.length, 'write persists a recoverable draft before cloud save');
  assert.equal(drafts.at(-1)[1].sent.length, 1, 'the last draft records the pending upload fingerprint');
  const [, cache] = savedData.at(-1);
  assert.equal(cache.version, 7);
  assert.equal(cache.content.pool[0].id, 'POOL_SAVED');
  assert.equal(cache.content.tasks[0].scheduleId, 'TASK_SAVED');
});

test('a conflicting local draft is archived before a later save replaces the working draft', async () => {
  const key='musche_workflow_unsynced_v11:USER_1';
  const draft={version:2,content:{pool:[{id:'LOCAL_ONLY'}],tasks:[],settings:{}}};
  const writes=[];
  const h=createAuthHarness({version:6,cloudContent:{pool:[{id:'CLOUD'}],tasks:[],settings:{}},storageOverrides:{
    loadData:k=>k===key?draft:null,
    saveData:(k,v)=>writes.push([k,JSON.parse(JSON.stringify(v))]),
  }});
  await h.feature.loadCloudData();
  await h.feature.saveToCloud(()=>{});
  const archived=writes.find(([k])=>k.startsWith('musche_workflow_recovery:'));
  assert.ok(archived);
  assert.deepEqual(archived[1],draft);
  assert.ok(writes.findIndex(([k])=>k===archived[0]) < writes.findIndex(([k])=>k===key));
});

test('logout clears the cached cloud snapshot before reloading', async () => {
  const { feature, removedItems, getReloadCount } = createAuthHarness();

  await feature.handleLogout();

  assert.ok(removedItems.includes(CLOUD_CACHE_KEY));
  assert.equal(getReloadCount(), 1);
});

test('factory reset clears the cached cloud snapshot', async () => {
  const { feature, removedItems, getConfirmAction } = createAuthHarness();

  feature.factoryReset();
  await getConfirmAction()();

  assert.ok(removedItems.includes(CLOUD_CACHE_KEY));
});

for (const transport of ['RPC', 'guarded write']) {
  test(`old device changes cannot overwrite a workspace saved after reset via ${transport}`, async () => {
    const resetStorage = createSharedDraftStorage();
    const oldStorage = createSharedDraftStorage();
    const empty = serializeWorkflowContent(createDefaultSettings(), [], []);
    let remote = { version: 1, content: serializeWorkflowContent(createDefaultSettings(), [{ id: 'old' }], []) };
    let resetExpectedVersion;
    const serviceOverrides = {
      fetchUserDataVersion: async () => ({ data: { version: remote.version } }),
      resetUserData: async (expected) => {
        resetExpectedVersion = expected;
        assert.equal(expected, remote.version);
        if (transport === 'guarded write') return { error: { code: 'MUSCHE_RESET_MIGRATION_REQUIRED' } };
        remote = { version: remote.version + 1, content: empty };
        return { data: remote.version };
      },
      saveUserData: async (_id, content, version) => {
        if (version !== remote.version + 1) return { error: { code: 'PT409' } };
        if (version === 2) assert.deepEqual(content, empty);
        remote = { version, content };
        return {};
      },
    };
    const options = { serviceOverrides, loadUserData: async () => ({ data: remote }) };
    const a = createAuthHarness({ ...options, storageOverrides: resetStorage });
    const b = createAuthHarness({ ...options, storageOverrides: oldStorage });
    await a.feature.loadCloudData();
    await b.feature.loadCloudData();
    a.feature.factoryReset();
    await a.getConfirmAction()();
    assert.equal(resetExpectedVersion, 1);
    assert.equal(remote.version, 2);
    const restarted = createAuthHarness(options);
    await restarted.feature.loadCloudData();
    restarted.refs.itemPool.value.push({ id: 'new' });
    assert.equal(await restarted.feature.saveToCloud(), true);
    b.refs.itemPool.value[0].name = 'Offline edit';
    assert.equal(await b.feature.saveToCloud(), false);
    assert.equal(remote.version, 3);
    assert.deepEqual(remote.content.pool.map(item => item.id), ['new']);
    const [draft] = oldStorage.listKeys('musche_workflow_pending_v11:USER_1:');
    assert.equal(oldStorage.loadData(draft).content.pool[0].name, 'Offline edit');
  });
}


test('future schema fails before replacing data or allowing cloud writes', async () => {
 const {feature, refs, alerts, savedData}=createAuthHarness({cloudContent:{schemaVersion:12,pool:[{id:'future'}],tasks:[],settings:{}}});
 refs.itemPool.value=[{id:'untouched'}];
 await assert.rejects(feature.loadCloudData(), /newer/);
 assert.equal(refs.itemPool.value[0].id,'untouched');
 await feature.saveToCloud(()=>{});
 assert.equal(savedData.length,0); assert.equal(refs.saveStatus.value,'error');
 assert.ok(alerts.some(([title])=>title.includes('数据保护')));
});

test('a truncated cloud workspace keeps local data intact and blocks writes', async () => {
  const { feature, refs, alerts, savedData } = createAuthHarness({ cloudContent: { settings: { projects: [] } } });
  refs.itemPool.value = [{ id: 'keep-task' }];
  refs.scheduledTasks.value = [{ scheduleId: 'keep-booking' }];
  await assert.rejects(feature.loadCloudData(), /工作区不完整/);
  assert.equal(refs.itemPool.value[0].id, 'keep-task');
  assert.equal(refs.scheduledTasks.value[0].scheduleId, 'keep-booking');
  assert.equal(refs.saveStatus.value, 'error');
  assert.equal(alerts.at(-1)[0], '数据保护');
  assert.equal(savedData.length, 0);
});


test('backup failure leaves live data unchanged and blocks writes', async () => {
 const {feature,refs}=createAuthHarness({cloudContent:{pool:[{id:'incoming'}],tasks:[],settings:{}},storageOverrides:{setItem:()=>{throw Error('quota exceeded');}}});
 refs.itemPool.value=[{id:'existing'}];
 await assert.rejects(feature.loadCloudData(),/quota/);
 assert.equal(refs.itemPool.value[0].id,'existing');
 assert.equal(refs.saveStatus.value,'error');
});
test('offline bootstrap restores the unsynced local draft over older cache', async()=>{
 const cachedData={user:{id:'USER_1',email:'a@b.c'},version:4,content:{schemaVersion:10,pool:[{id:'old'}],tasks:[],settings:{}}};
 const draft={version:4,content:{schemaVersion:10,pool:[{id:'draft',editorId:'editor'}],tasks:[],settings:{}}};
 const {feature,refs}=createAuthHarness({cachedData,getSession:()=>new Promise(()=>{}),startupTimeoutMs:5,storageOverrides:{loadData:key=>key===CLOUD_CACHE_KEY?cachedData:key==='musche_workflow_unsynced_v11:USER_1'?draft:null}});
 await feature.bootSessionData();
 assert.equal(refs.itemPool.value[0].id,'draft'); assert.equal(refs.saveStatus.value,'error');
});

test('cloud saves serialize overlapping requests and save the newest pending edit', async () => {
  let release;
  let calls = 0;
  let serverVersion = 0;
  const h = createAuthHarness({ version: 0, serviceOverrides: {
    fetchUserDataVersion: async () => ({data:{version:serverVersion},error:null}),
    saveUserData: async (_id,_content,version) => { calls++; if (calls === 1) await new Promise(resolve => { release = resolve; }); serverVersion=version; return { error: null }; },
  } });
  const first = h.feature.saveToCloud(() => {});
  await new Promise(resolve => setImmediate(resolve));
  h.refs.itemPool.value.push({ id: 'new' });
  const second = h.feature.saveToCloud(() => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(calls, 2);
});

test('repeated temporary save failures retain a draft without interrupting editing', async () => {
  const h = createAuthHarness({ version: 0, serviceOverrides: {
    saveUserData: async () => ({ error: { code: '57014', message: 'canceling statement due to statement timeout' } }),
  } });
  await h.feature.saveToCloud(() => {});
  await h.feature.saveToCloud(() => {});
  assert.equal(h.alerts.length, 0);
  assert.equal(h.feature.cloudUpdateNotice.value, '修改已存本机，等待云端重试');
  assert.ok(h.savedData.some(([key]) => key.includes('unsynced_v11')));
});

test('a reconnect acknowledges an already committed snapshot with reordered JSON keys', async () => {
  const storage = createSharedDraftStorage();
  let remote = { version: 3, content: { pool: [], tasks: [], settings: {} } };
  let writes = 0;
  const h = createAuthHarness({
    storageOverrides: storage,
    serviceOverrides: {
      loadUserData: async () => ({ data: remote }),
      fetchUserDataVersion: async () => ({ data: { version: remote.version } }),
      saveUserData: async (_account, content, version) => {
        writes++;
        const reordered = JSON.parse(JSON.stringify(content, (_, value) =>
          value && typeof value === 'object' && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).reverse()) : value));
        remote = { version, content: reordered };
        throw new TypeError('Failed to fetch');
      },
    },
  });
  await h.feature.loadCloudData();
  h.refs.itemPool.value.push({ id: 'RECEIPT_LOST' });
  await h.feature.saveToCloud();
  assert.equal(h.refs.localDataVersion.value, 3);

  assert.equal(await h.feature.refreshCloudData(), true);
  assert.equal(writes, 1);
  assert.equal(h.refs.localDataVersion.value, 4);
  assert.equal(h.refs.saveStatus.value, 'saved');
  assert.deepEqual(storage.listKeys('musche_workflow_pending_v11:USER_1:'), []);
  assert.equal(h.getConfirmAction(), null);
});

test('restart recovers the newest local edit after an upload committed without a receipt', async () => {
  const storage = createSharedDraftStorage();
  let remote = { version: 3, content: { pool: [], tasks: [], settings: {} } };
  let writes = 0;
  const calls = {
    loadUserData: async () => ({ data: remote }),
    fetchUserDataVersion: async () => ({ data: { version: remote.version } }),
    saveUserData: async (_account, content, version) => {
      assert.equal(version, remote.version + 1);
      remote = { version, content };
      if (++writes === 1) throw new TypeError('NetworkError');
      return { error: null };
    },
  };
  const makeClient = () => createAuthHarness({ storageOverrides: storage, serviceOverrides: calls });
  const first = makeClient();
  await first.feature.loadCloudData();
  first.refs.itemPool.value.push({ id: 'T', name: 'Sent' });
  await first.feature.saveToCloud();
  first.refs.itemPool.value[0].name = 'Edited offline';
  first.feature.handlePageUnload();
  assert.equal(storage.loadData(CLOUD_CACHE_KEY).version, 3);

  const restarted = makeClient();
  await restarted.feature.bootSessionData();
  assert.equal(restarted.refs.itemPool.value[0].name, 'Edited offline');
  assert.equal(restarted.refs.saveStatus.value, 'unsaved');
  assert.equal(storage.loadData(CLOUD_CACHE_KEY).version, 4);
  assert.equal(storage.loadData(CLOUD_CACHE_KEY).content.pool[0].name, 'Sent');
  const [key] = storage.listKeys('musche_workflow_pending_v11:USER_1:');
  assert.equal(storage.loadData(key).version, 4);
  assert.equal(storage.loadData(key).content.pool[0].name, 'Edited offline');

  await restarted.feature.refreshCloudData();
  assert.equal(remote.version, 5);
  assert.equal(remote.content.pool[0].name, 'Edited offline');
  assert.equal(writes, 2);
  assert.equal(restarted.getConfirmAction(), null);
  assert.deepEqual(storage.listKeys('musche_workflow_pending_v11:USER_1:'), []);
});

test('the acknowledged cache excludes edits still waiting for the next upload', async () => {
  const storage = createSharedDraftStorage();
  let remoteVersion = 0;
  const callbacks = [];
  const started = [Promise.withResolvers(), Promise.withResolvers()];
  const h = createAuthHarness({
    storageOverrides: storage,
    serviceOverrides: {
      fetchUserDataVersion: async () => ({ data: { version: remoteVersion } }),
      saveUserData: (_account, _content, version) => new Promise(resolve => {
        const index = callbacks.length;
        callbacks.push(() => { remoteVersion = version; resolve({ error: null }); });
        started[index].resolve();
      }),
    },
  });
  h.refs.itemPool.value.push({ id: 'T', name: 'First' });
  const save = h.feature.saveToCloud();
  await started[0].promise;
  h.refs.itemPool.value[0].name = 'Second';
  callbacks[0]();
  await started[1].promise;
  assert.equal(storage.loadData(CLOUD_CACHE_KEY).version, 1);
  assert.equal(storage.loadData(CLOUD_CACHE_KEY).content.pool[0].name, 'First');
  const [key] = storage.listKeys('musche_workflow_pending_v11:USER_1:');
  assert.equal(storage.loadData(key).content.pool[0].name, 'Second');
  assert.equal(storage.loadData(key).version, 1);
  callbacks[1]();
  await save;
  assert.equal(storage.loadData(CLOUD_CACHE_KEY).version, 2);
  assert.equal(storage.loadData(CLOUD_CACHE_KEY).content.pool[0].name, 'Second');
});

test('a cache write failure leaves a local recovery copy of the acknowledged snapshot', async () => {
  const storage = createSharedDraftStorage();
  const h = createAuthHarness({
    version: 0,
    storageOverrides: {
      ...storage,
      saveData(key, data) {
        if (key === CLOUD_CACHE_KEY) throw new DOMException('full', 'QuotaExceededError');
        return storage.saveData(key, data);
      },
    },
  });
  h.refs.itemPool.value.push({ id: 'COMMITTED_AND_RECOVERABLE' });
  await h.feature.saveToCloud();
  assert.equal(h.refs.saveStatus.value, 'saved');
  const [key] = storage.listKeys('musche_workflow_pending_v11:USER_1:');
  assert.equal(storage.loadData(key).content.pool[0].id, 'COMMITTED_AND_RECOVERABLE');
  assert.equal(storage.loadData(key).sent.length, 1);
});

test('a queued upload cannot publish the previous account after logout and sign back in', async () => {
  let writes = 0;
  const started = Promise.withResolvers();
  const versionCheck = Promise.withResolvers();
  const h = createAuthHarness({
    storageOverrides: createSharedDraftStorage(),
    serviceOverrides: {
      fetchUserDataVersion: () => { started.resolve(); return versionCheck.promise; },
      saveUserData: async () => { writes++; return { error: null }; },
    },
  });
  h.refs.itemPool.value.push({ id: 'PREVIOUS_SESSION' });
  const save = h.feature.saveToCloud();
  await started.promise;
  void h.feature.saveToCloud();
  const account = h.refs.user.value;
  h.refs.user.value = null;
  h.refs.user.value = account;
  versionCheck.resolve({ data: { version: 0 } });
  await save;
  assert.equal(writes, 0);
});

test('a late first upload winning the compare-and-swap still preserves the newer edit', async () => {
  let remote = { version: 3, content: { pool: [], tasks: [], settings: {} } };
  let firstAttempt;
  let writes = 0;
  const h = createAuthHarness({
    storageOverrides: createSharedDraftStorage(),
    serviceOverrides: {
      loadUserData: async () => ({ data: remote }),
      fetchUserDataVersion: async () => ({ data: { version: remote.version } }),
      saveUserData: async (_account, content, version) => {
        writes++;
        if (writes === 1) {
          firstAttempt = { content, version };
          throw new TypeError('Failed to fetch');
        }
        if (writes === 2) {
          remote = firstAttempt;
          return { error: { code: 'PT409' } };
        }
        assert.equal(version, remote.version + 1);
        remote = { content, version };
        return { error: null };
      },
    },
  });
  await h.feature.loadCloudData();
  h.refs.itemPool.value.push({ id: 'T', name: 'First attempt' });
  await h.feature.saveToCloud();
  h.refs.itemPool.value[0].name = 'Latest edit';
  await h.feature.refreshCloudData();
  assert.equal(remote.version, 5);
  assert.equal(remote.content.pool[0].name, 'Latest edit');
  assert.equal(h.refs.saveStatus.value, 'saved');
  assert.equal(h.getConfirmAction(), null);
});

test('a failed factory reset retains the current workspace and all local pending changes', async () => {
  const storage = createSharedDraftStorage();
  const h = createAuthHarness({
    storageOverrides: storage,
    serviceOverrides: { resetUserData: async () => ({ error: { code: '503' } }) },
  });
  h.refs.itemPool.value.push({ id: 'KEEP_ON_FAILED_DELETE' });
  h.refs.saveStatus.value = 'unsaved';
  h.feature.checkpointPendingChanges();
  const [key] = storage.listKeys('musche_workflow_pending_v11:USER_1:');
  h.feature.factoryReset();
  await h.getConfirmAction()();
  assert.equal(h.getReloadCount(), 0);
  assert.equal(h.refs.itemPool.value[0].id, 'KEEP_ON_FAILED_DELETE');
  assert.equal(storage.loadData(key).content.pool[0].id, 'KEEP_ON_FAILED_DELETE');
  assert.equal(h.refs.isSyncing.value, false);
});

test('guest web storage failure reports an unsaved local edit and warns before closing', () => {
  const h = createAuthHarness({ sessionUser: null });
  const autosave = registerDataAutosaveFeature({
    refs: h.refs, state: { settings: h.settings },
    services: { storageService: { saveData: () => { throw new DOMException('full', 'QuotaExceededError'); } } },
    actions: { setLocalDraftStatus: h.feature.setLocalDraftStatus },
  });
  autosave.handleDataChanged();
  assert.equal(h.feature.desktopSaveLabel.value, '本机保存失败');
  let warned = false;
  h.feature.handlePageUnload({ type: 'beforeunload', preventDefault: () => { warned = true; } });
  assert.equal(warned, true);
});

test('local quota failure cannot prevent a successful cloud save', async () => {
  let writes = 0;
  const h = createAuthHarness({ version: 0, storageOverrides: {
    saveData() { throw new DOMException('quota full', 'QuotaExceededError'); },
  }, serviceOverrides: { saveUserData: async () => { writes++; return { error: null }; } } });
  await assert.doesNotReject(h.feature.saveToCloud(() => {}));
  assert.equal(writes, 1);
  assert.equal(h.refs.localDataVersion.value, 1);
});

test('local quota plus cloud failure offers export without claiming a local backup exists', async () => {
  let exported;
  const h = createAuthHarness({ version: 0, storageOverrides: {
    saveData() { throw new DOMException('quota full', 'QuotaExceededError'); },
  }, serviceOverrides: { saveUserData: async () => ({ error: { message: 'upstream request timeout' } }) },
  actionOverrides: { exportUnsyncedBackup: async content => { exported = content; } } });
  await assert.doesNotReject(h.feature.saveToCloud(() => {}));
  assert.equal(h.alerts.some(args => args.join('').includes('修改已保留为本地未同步备份')), false);
  assert.equal(typeof h.getConfirmAction(), 'function');
  await h.getConfirmAction()();
  assert.equal(exported.schemaVersion, 11);
});

test('failed cloud bootstrap never creates or uploads demo data', async () => {
  let writes = 0;
  const h = createAuthHarness({ loadUserData: async () => { throw new Error('timeout'); },
    serviceOverrides: { saveUserData: async () => { writes++; return { error: null }; } } });
  await h.feature.bootSessionData();
  await h.feature.saveToCloud(() => {});
  assert.equal(h.refs.scheduledTasks.value.length, 0);
  assert.equal(h.refs.itemPool.value.length, 0);
  assert.equal(writes, 0);
});

test('a standalone unsynced draft is restored when cloud load fails without cache', async () => {
  const h = createAuthHarness({ loadUserData: async () => { throw new Error('timeout'); }, storageOverrides: {
    loadData: key => key === 'musche_workflow_unsynced_v11:USER_1' ? { version: 5, content: { pool: [{ id: 'mine' }], tasks: [{ scheduleId: 'retained' }], settings: {} } } : null,
  } });
  await h.feature.bootSessionData();
  assert.equal(h.refs.scheduledTasks.value[0].scheduleId, 'retained');
});

for (const conflictCode of ['40001', 'PT409']) {
test(`database revision conflict ${conflictCode} suspends writes and preserves the draft until cloud data is loaded`, async () => {
 let writes=0;
 const h=createAuthHarness({version:0,cloudContent:{pool:[],tasks:[],settings:{}},serviceOverrides:{saveUserData:async()=>{writes++;return {error:{code:conflictCode,message:'Musche revision conflict'}};}}});
 h.refs.itemPool.value = [{ id: 'unsynced-edit' }];
 await h.feature.saveToCloud(()=>{});
 await h.feature.saveToCloud(()=>{});
 assert.equal(writes,1);
 assert.equal(h.refs.localDataVersion.value,0);
 assert.ok(h.savedData.some(([key, draft]) => key === 'musche_workflow_unsynced_v11:USER_1' && draft.content.pool.some(item => item.id === 'unsynced-edit')));
 assert.ok(h.alerts.some(args => args.join(' ').includes('已暂停自动保存')));
 await h.feature.loadCloudData();
 await h.feature.saveToCloud(()=>{});
 assert.equal(writes,2);
});
}

test('manual sync retains conflicting draft and shows cloud with saving blocked', async()=>{
 const h=createAuthHarness({version:3,cloudContent:{pool:[{id:'cloud'}],tasks:[],settings:{}},storageOverrides:{
 loadData:key=>key==='musche_workflow_unsynced_v11:USER_1'?{version:1,content:{pool:[{id:'draft'}],tasks:[],settings:{}}}:null,
 saveData:()=>{throw new DOMException('full','QuotaExceededError');}
 }});
 h.refs.itemPool.value=[{id:'current'}];
 await h.feature.handleManualSync();
 assert.equal(h.refs.itemPool.value[0].id,'cloud');
 assert.equal(h.refs.saveStatus.value,'error');
 assert.equal(typeof h.getConfirmAction(),'function');
});

test('startup exposes the actual cloud failure instead of only generic protection text', async()=>{
 const h=createAuthHarness({loadUserData:async()=>({data:null,error:{code:'57014',message:'statement timeout'}})});
 await h.feature.bootSessionData();
 assert.ok(h.alerts.some(args=>args.join(' ').includes('57014')));
});

test('quota-full conflict can display cloud read-only while preserving original draft', async()=>{
 const draft={version:1,content:{pool:[{id:'draft'}],tasks:[],settings:{}}};
 const h=createAuthHarness({version:3,cloudContent:{pool:[{id:'cloud'}],tasks:[],settings:{}},storageOverrides:{
 loadData:key=>key==='musche_workflow_unsynced_v11:USER_1'?draft:null,
 saveData:()=>{throw new DOMException('full','QuotaExceededError');}
 }});
 await h.feature.bootSessionData();
 assert.equal(h.refs.itemPool.value[0].id,'cloud');
 assert.equal(h.refs.saveStatus.value,'error');
 assert.equal(draft.content.pool[0].id,'draft');
 assert.equal(typeof h.getConfirmAction(),'function');
});

test('quota recovery exports the original draft and blocks cloud writes until export succeeds', async()=>{
 let writes=0,exported;
 const draft={version:1,content:{pool:[{id:'old-local'}],tasks:[],settings:{}}};
 const h=createAuthHarness({version:3,cloudContent:{pool:[{id:'cloud'}],tasks:[],settings:{}},storageOverrides:{
 loadData:key=>key==='musche_workflow_unsynced_v11:USER_1'?draft:null,
 saveData:()=>{throw new DOMException('full','QuotaExceededError');}
 },actionOverrides:{exportUnsyncedBackup:async content=>{exported=content;}},serviceOverrides:{saveUserData:async()=>{writes++;return {error:null};}}});
 await h.feature.loadCloudData();
 await h.feature.saveToCloud(()=>{});
 assert.equal(writes,0);
 await h.getConfirmAction()();
 assert.equal(exported.pool[0].id,'old-local');
 assert.equal(h.refs.itemPool.value[0].id,'cloud');
 await h.feature.saveToCloud(()=>{});
 assert.equal(writes,1);
});

test('exported quota draft is not prompted again but changed content at same revision is', async () => {
 let confirmations=0;
 const draft={version:1,content:{pool:[{id:'old'}],tasks:[],settings:{}}};
 const h=createAuthHarness({version:3,cloudContent:{pool:[],tasks:[],settings:{}},storageOverrides:{
 loadData:key=>key==='musche_workflow_unsynced_v11:USER_1'?draft:null,
 saveData:()=>{throw new DOMException('full','QuotaExceededError');}
 },actionOverrides:{exportUnsyncedBackup:async()=>{},openConfirmModal:(_t,_m,cb)=>{confirmations++;h.exportAction=cb;}}});
 await h.feature.loadCloudData();
 await h.exportAction();
 await h.feature.loadCloudData();
 assert.equal(confirmations,1);
 draft.content.pool.push({id:'new-change'});
 await h.feature.loadCloudData();
 assert.equal(confirmations,2);
});

test('export acknowledgement survives restart and a failed export never acknowledges the draft', async () => {
 const store=new Map(); let confirm; let count=0; let fail=true;
 const draft={version:1,content:{pool:[{id:'old'}],tasks:[],settings:{}}};
 const options={version:3,cloudContent:{pool:[],tasks:[],settings:{}},storageOverrides:{
 loadData:key=>key==='musche_workflow_unsynced_v11:USER_1'?draft:store.get(key),
 saveData:(key,value)=>{if(!key.startsWith('musche_workflow_exported_draft_v11:')) throw new DOMException('full','QuotaExceededError');store.set(key,value);}
 },actionOverrides:{exportUnsyncedBackup:async()=>{if(fail)throw Error('download failed');},openConfirmModal:(_t,_m,cb)=>{count++;confirm=cb;}}};
 const first=createAuthHarness(options);
 await first.feature.loadCloudData();
 await assert.rejects(confirm(),/download failed/);
 await first.feature.loadCloudData();assert.equal(count,2);
 fail=false;await confirm();
 const restarted=createAuthHarness(options);
 await restarted.feature.loadCloudData();assert.equal(count,2);
 assert.equal(restarted.refs.itemPool.value.length,0);
});


test('cloud data uses a separate deadline from authentication recovery', async () => {
 const h=createAuthHarness({startupTimeoutMs:5, actionOverrides:{cloudReadTimeoutMs:100},
 loadUserData:async()=>{await new Promise(resolve=>setTimeout(resolve,20));return {data:{version:4,content:{pool:[{id:'loaded'}],tasks:[],settings:{}}},error:null};}});
 await h.feature.bootSessionData();
 assert.equal(h.refs.itemPool.value[0].id,'loaded');
 assert.equal(h.alerts.some(args=>args.join(' ').includes('数据尚未加载')),false);
});

test('cloud boot preserves a populated library and recovers a first-save draft at revision zero', async () => {
  const cloud = createAuthHarness({ cloudContent: {
    pool: [], tasks: [], settings: { projects: [{ id: 'REAL', name: 'Real project' }] },
  } });
  await cloud.feature.bootSessionData();
  assert.equal(cloud.settings.projects[0].id, 'REAL');
  assert.deepEqual(cloud.refs.itemPool.value, []);

  const storage = createSharedDraftStorage();
  const oldDraftKey = 'musche_workflow_pending_v11:USER_1:old-tab:1';
  storage.saveData(oldDraftKey, {
    version: 0, writer: 'old-tab', sequence: 1, updatedAt: 1,
    content: { pool: [{ id: 'FIRST' }], tasks: [], settings: {} },
  });
  const draft = createAuthHarness({
    storageOverrides: storage, loadUserData: async () => ({ error: { code: 'PGRST116' } }),
    serviceOverrides: { fetchUserDataVersion: async () => ({ error: { code: 'PGRST116' } }) },
  });
  await draft.feature.bootSessionData();
  assert.equal(draft.refs.itemPool.value[0].id, 'FIRST');
  assert.equal(draft.refs.saveStatus.value, 'unsaved');
  await draft.feature.saveToCloud();
  assert.equal(draft.refs.localDataVersion.value, 1);
  assert.equal(storage.loadData(oldDraftKey), undefined);
});

test('empty-account login resets guest history even when cloud data is absent', async () => {
  let resetCount = 0;
  const h = createAuthHarness({
    loadUserData: async () => ({ error: { code: 'PGRST116' } }),
    serviceOverrides: { signInWithPassword: async () => ({ data: { user: { id: 'ACCOUNT' } } }) },
    actionOverrides: { resetHistory: () => { resetCount++; } },
  });
  h.refs.user.value = null;
  Object.assign(h.refs.authForm, { email: 'test@example.invalid', password: 'test' });
  h.refs.itemPool.value = [{ id: 'GUEST' }];
  await h.feature.handleLogin();
  assert.ok(resetCount > 0);
  assert.equal(h.refs.user.value.id, 'ACCOUNT');
  assert.deepEqual(h.refs.itemPool.value, []);
});

test('manual sync keeps edits that are still waiting for the autosave timer', async () => {
  const h = createAuthHarness({
    cloudContent: { pool: [{ id: 'CLOUD' }], tasks: [], settings: {} },
    storageOverrides: createSharedDraftStorage(),
  });
  await h.feature.loadCloudData();
  h.refs.itemPool.value.push({ id: 'PENDING' });
  h.refs.saveStatus.value = 'unsaved';
  await h.feature.handleManualSync();
  assert.ok(h.refs.itemPool.value.some(item => item.id === 'PENDING'));
  assert.equal(h.refs.saveStatus.value, 'unsaved');
});

test('a delayed successful save only removes the issuing tab’s draft', async () => {
  const storage = createSharedDraftStorage();
  let cloudVersion = 3;
  let respond;
  let committed;
  const writeStarted = new Promise(resolve => { committed = resolve; });
  const delayedResponse = new Promise(resolve => { respond = resolve; });
  const makeTab = (id) => {
    const h = createAuthHarness({
      storageOverrides: storage,
      serviceOverrides: {
        fetchUserDataVersion: async () => ({ data: { version: cloudVersion } }),
        saveUserData: async (_account, _content, version) => {
          assert.equal(id, 'A');
          cloudVersion = version;
          committed();
          return delayedResponse;
        },
      },
    });
    h.refs.itemPool.value = [{ id }];
    h.refs.localDataVersion.value = 3;
    return h;
  };
  const first = makeTab('A').feature.saveToCloud();
  await writeStarted;
  await makeTab('B').feature.saveToCloud();
  respond({});
  await first;
  const keys = storage.listKeys('musche_workflow_pending_v11:USER_1:');
  assert.deepEqual(keys.map(key => storage.loadData(key).content.pool[0].id), ['B']);
});

test('a clean tab accepts cloud deletion and a recreated lower revision', async () => {
  let remote = { version: 3, content: { pool: [{ id: 'OLD' }], tasks: [], settings: {} } };
  const h = createAuthHarness({ serviceOverrides: {
    fetchUserDataVersion: async () => remote ? { data: { version: remote.version } } : { error: { code: 'PGRST116' } },
    loadUserData: async () => remote ? { data: remote } : { error: { code: 'PGRST116' } },
  } });
  await h.feature.loadCloudData();
  remote = { version: 1, content: { pool: [{ id: 'NEW' }], tasks: [], settings: {} } };
  assert.equal(await h.feature.refreshCloudData(), true);
  assert.equal(h.refs.itemPool.value[0].id, 'NEW');
  assert.equal(h.refs.localDataVersion.value, 1);
  remote = null;
  assert.equal(await h.feature.refreshCloudData(), true);
  assert.deepEqual(h.refs.itemPool.value, []);
  assert.equal(h.refs.localDataVersion.value, 0);
});

test('desktop drafts reach local storage before the cloud timer and can flush again when the window closes', async () => {
  const storage = createSharedDraftStorage();
  const h = createAuthHarness({
    desktop: true, storageOverrides: storage,
    cloudContent: { pool: [{ id: 'T', name: 'original' }], tasks: [], settings: {} },
  });
  await h.feature.loadCloudData();
  assert.equal(h.feature.desktopSaveLabel.value, '已同步云端');
  const { lastCloudSyncAt } = storage.loadData(CLOUD_CACHE_KEY);
  assert.equal(h.feature.desktopSyncDetail.value, new Intl.DateTimeFormat(undefined, {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(lastCloudSyncAt));
  const timers = new Map();
  let cloudWrites = 0;
  const autosave = registerDataAutosaveFeature({
    refs: h.refs, state: { settings: h.settings },
    actions: {
      setTimeout: (callback, delay) => { timers.set(delay, callback); return delay; },
      clearTimeout: delay => timers.delete(delay),
      saveToCloud: () => { cloudWrites++; },
      checkpointPendingChanges: h.feature.checkpointPendingChanges,
      setLocalDraftStatus: h.feature.setLocalDraftStatus,
    },
  });
  h.refs.itemPool.value[0].name = 'first edit';
  autosave.handleDataChanged();
  assert.equal(h.feature.desktopSaveLabel.value, '正在保存');
  timers.get(120)();
  assert.equal(h.feature.desktopSaveLabel.value, '正在保存');
  assert.equal(cloudWrites, 0);
  h.refs.itemPool.value[0].name = 'last edit';
  autosave.handleDataChanged();
  h.feature.handlePageUnload({ type: 'pagehide' });
  const [key] = storage.listKeys('musche_workflow_pending_v11:USER_1:');
  assert.equal(storage.loadData(key).content.pool[0].name, 'last edit');
  assert.equal(h.feature.canExportDesktopBackup.value, false);
  assert.equal(cloudWrites, 0);
});

test('desktop only labels a stored draft after the cloud save has failed', async () => {
  const request = Promise.withResolvers();
  const started = Promise.withResolvers();
  const h = createAuthHarness({
    desktop: true, version: 0, storageOverrides: createSharedDraftStorage(),
    serviceOverrides: {
      saveUserData() {
        started.resolve();
        return request.promise;
      },
    },
  });
  h.refs.saveStatus.value = 'unsaved';
  assert.equal(h.feature.checkpointPendingChanges(), true);
  assert.equal(h.feature.desktopSaveLabel.value, '正在保存');
  assert.equal(h.feature.canExportDesktopBackup.value, false);
  const saving = h.feature.saveToCloud();
  await started.promise;
  assert.equal(h.feature.desktopSaveLabel.value, '正在保存');
  assert.equal(h.feature.canExportDesktopBackup.value, false);
  request.resolve({ error: { code: '57014' } });
  await saving;
  assert.equal(h.feature.desktopSaveLabel.value, '已存本机');
  assert.equal(h.feature.canExportDesktopBackup.value, true);
});

test('desktop close warns when the pending edit cannot be written locally', () => {
  const h = createAuthHarness({ desktop: true, storageOverrides: {
    saveData: () => { throw new DOMException('full', 'QuotaExceededError'); },
  } });
  h.refs.saveStatus.value = 'unsaved';
  let prevented = false;
  h.feature.handlePageUnload({ type: 'beforeunload', preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(h.feature.desktopSaveLabel.value, '本机保存失败');
  assert.equal(h.feature.canExportDesktopBackup.value, true);
});

test('desktop status gives a cloud save time to finish after a draft write fails', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let startWrite;
  let finishWrite;
  const writeStarted = new Promise(resolve => { startWrite = resolve; });
  const writeResult = new Promise(resolve => { finishWrite = resolve; });
  const h = createAuthHarness({
    desktop: true, version: 0,
    storageOverrides: {
      saveData(key) {
        if (key.startsWith('musche_workflow_unsynced')) throw new DOMException('full', 'QuotaExceededError');
      },
    },
    serviceOverrides: {
      saveUserData: () => {
        startWrite();
        return writeResult;
      },
    },
  });
  h.refs.saveStatus.value = 'unsaved';
  assert.equal(h.feature.checkpointPendingChanges(), false);
  assert.equal(h.feature.desktopSaveLabel.value, '正在保存');

  const saving = h.feature.saveToCloud();
  await writeStarted;
  t.mock.timers.tick(4000);
  assert.equal(h.feature.desktopSaveLabel.value, '正在保存');
  finishWrite({ error: null });
  await saving;
  t.mock.timers.tick(5000);
  assert.equal(h.feature.desktopSaveLabel.value, '已同步云端');
});

test('desktop reports a continuing draft failure even when more edits arrive', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let storageFull = true;
  const h = createAuthHarness({
    desktop: true,
    storageOverrides: {
      saveData() {
        if (storageFull) throw new DOMException('full', 'QuotaExceededError');
      },
    },
  });
  h.refs.saveStatus.value = 'unsaved';
  assert.equal(h.feature.checkpointPendingChanges(), false);
  t.mock.timers.tick(4500);
  h.feature.setLocalDraftStatus('pending');
  assert.equal(h.feature.checkpointPendingChanges(), false);
  assert.equal(h.feature.desktopSaveLabel.value, '正在保存');
  assert.equal(h.feature.canExportDesktopBackup.value, false);
  t.mock.timers.tick(500);
  assert.equal(h.feature.desktopSaveLabel.value, '本机保存失败');
  assert.equal(h.feature.canExportDesktopBackup.value, true);

  storageFull = false;
  assert.equal(h.feature.checkpointPendingChanges(), true);
  assert.equal(h.feature.desktopSaveLabel.value, '正在保存');
});

test('cloud save stress preserves the latest edit across queued writes, request failures and retries', async () => {
  const storage = createSharedDraftStorage();
  let server = { version: 0, content: null };
  let unblock;
  let waitingForWrite;
  let requests = 0;
  const h = createAuthHarness({
    desktop: true, storageOverrides: storage,
    serviceOverrides: {
      fetchUserDataVersion: async () => ({ data: { version: server.version } }),
      saveUserData: (_account, content, version) => new Promise(resolve => {
        requests++;
        unblock = (error) => {
          if (!error) {
            assert.equal(version, server.version + 1);
            server = { content, version };
          }
          resolve({ error });
        };
        waitingForWrite?.();
      }),
    },
  });
  const startWrite = () => new Promise(resolve => { waitingForWrite = resolve; });
  let seed = 4329;
  const random = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 9) % n;
  };
  for (let burst = 0; burst < 36; burst++) {
    h.refs.itemPool.value = [{ id: 'T', name: `initial-${burst}` }];
    const started = startWrite();
    const first = h.feature.saveToCloud();
    await started;
    const count = 1 + random(7);
    const nextName = `edit-${burst}-${count}`;
    for (let edit = 1; edit <= count; edit++) {
      h.refs.itemPool.value[0].name = `edit-${burst}-${edit}`;
      void h.feature.saveToCloud();
    }
    if (random(4) === 0) {
      const committed = server.version;
      unblock({ code: '57014', message: 'simulated timeout' });
      await first;
      assert.equal(server.version, committed);
      const [key] = storage.listKeys('musche_workflow_pending_v11:USER_1:');
      assert.equal(storage.loadData(key).content.pool[0].name, nextName);
      const retryStarted = startWrite();
      const retry = h.feature.saveToCloud();
      await retryStarted;
      unblock(null);
      await retry;
    } else {
      const queued = startWrite();
      unblock(null);
      await queued;
      unblock(null);
      await first;
    }
    assert.equal(server.content.pool[0].name, nextName, `burst=${burst}`);
    assert.equal(h.refs.localDataVersion.value, server.version);
    assert.equal(h.refs.saveStatus.value, 'saved');
    assert.deepEqual(storage.listKeys('musche_workflow_pending_v11:USER_1:'), []);
  }
  assert.equal(requests, 72);
});

test('two-client pressure preserves the losing revision across separate sessions and restarts', async () => {
  const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
  };
  for (let round = 0; round < 32; round++) {
    const winner = round % 2;
    const loser = 1 - winner;
    const rejectAtPreflight = round % 4 < 2;
    const storage = [createSharedDraftStorage(), createSharedDraftStorage()];
    let server = { version: 3, content: null };
    const heldRead = deferred();
    const writes = [deferred(), deferred()];
    const writeCalls = [0, 0];
    let exported;
    const makeDevice = (i, restart = false) => createAuthHarness({
      desktop: true, storageOverrides: storage[i],
      actionOverrides: {
        cloudReadTimeoutMs: 1000,
        exportUnsyncedBackup: content => { exported = content; },
      },
      serviceOverrides: {
        loadUserData: async () => ({ data: server }),
        fetchUserDataVersion: async () => {
          if (!restart && i === loser && rejectAtPreflight) await heldRead.promise;
          return { data: { version: server.version } };
        },
        saveUserData: (_account, content, version) => {
          writeCalls[i]++;
          return new Promise(resolve => writes[i].resolve(() => {
            if (version !== server.version + 1) {
              resolve({ error: { code: 'PT409', message: 'simulated revision conflict' } });
            } else {
              server = { content, version };
              resolve({ error: null });
            }
          }));
        },
      },
    });
    const clients = [makeDevice(0), makeDevice(1)];
    clients.forEach((h, i) => {
      h.refs.localDataVersion.value = 3;
      h.refs.itemPool.value = [{ id: `client-${i}`, sessionId: `BOARD-${i}`, name: `start-${round}` }];
    });
    const pending = clients.map(h => h.feature.saveToCloud());
    const commitWinner = await writes[winner].promise;
    const rejectLoser = rejectAtPreflight ? () => heldRead.resolve() : await writes[loser].promise;
    clients[loser].refs.itemPool.value[0].name = `latest-${round}`;
    commitWinner();
    await pending[winner];
    rejectLoser();
    await pending[loser];
    assert.equal(server.version, 4, `round=${round}`);
    assert.equal(server.content.pool[0].id, `client-${winner}`);
    assert.equal(server.content.pool[0].sessionId, `BOARD-${winner}`);
    assert.equal(clients[loser].refs.saveStatus.value, 'error');
    assert.equal(writeCalls[loser], rejectAtPreflight ? 0 : 1);
    const [draftKey] = storage[loser].listKeys('musche_workflow_pending_v11:USER_1:');
    assert.equal(storage[loser].loadData(draftKey).content.pool[0].name, `latest-${round}`);
    const reopened = makeDevice(loser, true);
    await reopened.feature.loadCloudData();
    assert.equal(reopened.refs.itemPool.value[0].id, `client-${winner}`);
    const [archive] = storage[loser].listKeys('musche_workflow_recovery:USER_1:');
    assert.equal(storage[loser].loadData(archive).content.pool[0].name, `latest-${round}`);
    await reopened.getConfirmAction()();
    assert.equal(exported.pool[0].name, `latest-${round}`);
    assert.equal(exported.pool[0].sessionId, `BOARD-${loser}`);
    assert.equal(server.version, 4);
    assert.equal(server.content.pool[0].id, `client-${winner}`);
  }
});
