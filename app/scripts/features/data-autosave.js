import { serializeWorkflowContent, isWorkflowWriteBlocked } from '../utils/workflow-migration.js';
import { saveViewedSession } from '../utils/workspace-state.js';
export function registerDataAutosaveFeature(context = {}) {
  const { refs = {}, state = {}, services = {}, actions = {}, vue = {} } = context;
  const {
    itemPool = { value: [] },
    scheduledTasks = { value: [] },
    currentSessionId = { value: null },
    user = { value: null },
    saveStatus = { value: 'saved' },
    isBootstrappingData = { value: false },
  } = refs;
  const { settings = {} } = state;
  const { storageService = { saveData: () => {} } } = services;
  const {
    clearTimeout: clearTimeoutFn = (timer) => clearTimeout(timer),
    setTimeout: setTimeoutFn = (callback, delay) => setTimeout(callback, delay),
    saveToCloud = () => {},
    isOnline = () => globalThis.navigator?.onLine !== false,
    isApplyingCloudContent = () => false,
    setLocalDraftStatus = () => {},
    checkpointPendingChanges,
  } = actions;
  const { watch: watchFn = null } = vue;

  let syncTimeout = null;
  let draftTimer = null;
  let draftAccountId;

  const handleDataChanged = () => {
    if (isBootstrappingData.value || isApplyingCloudContent() || isWorkflowWriteBlocked(settings)) return;

    if (user.value) {
      if (saveStatus.value !== 'saving') {
        saveStatus.value = 'unsaved';
      }

      const accountId = user.value.id;
      if (checkpointPendingChanges) {
        setLocalDraftStatus('pending');
        draftAccountId = accountId;
        if (draftTimer === null) {
          draftTimer = setTimeoutFn(() => {
            draftTimer = null;
            if (user.value?.id === draftAccountId) checkpointPendingChanges();
          }, 120);
        }
      }
      clearTimeoutFn(syncTimeout);
      syncTimeout = setTimeoutFn(() => {
        if (isOnline() && user.value?.id === accountId && saveStatus.value !== 'saved') saveToCloud();
      }, 1000);
      return;
    }

    try {
      storageService.saveData('v11_data', serializeWorkflowContent(settings, itemPool.value, scheduledTasks.value, { lastSessionId: currentSessionId.value }));
      setLocalDraftStatus('saved');
    } catch (error) {
      setLocalDraftStatus('error');
      console.warn('Local calendar save failed:', error);
    }
  };

  const mountDataAutosaveWatcher = () => {
    if (!watchFn) return null;
    const stopData = watchFn([itemPool, scheduledTasks, settings], handleDataChanged, { deep: true });
    const stopView = watchFn(currentSessionId, sessionId => {
      if (!isBootstrappingData.value) saveViewedSession(storageService, user.value?.id, sessionId);
    }, { flush: 'sync' });
    return () => {
      stopData?.();
      stopView?.();
      clearTimeoutFn(draftTimer);
      clearTimeoutFn(syncTimeout);
      draftTimer = null;
    };
  };

  return {
    handleDataChanged,
    mountDataAutosaveWatcher,
  };
}
