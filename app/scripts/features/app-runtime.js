import { registerAppLifecycleFeature } from './app-lifecycle.js';
import { registerDataAutosaveFeature } from './data-autosave.js';

export function registerAppRuntimeFeature(context = {}) {
  const { refs = {}, values = {}, state = {}, services = {}, handlers = {}, actions = {}, vue = {} } = context;

  const appLifecycleFeature = registerAppLifecycleFeature({
    refs: {
      currentView: refs.currentView,
      monthViewMode: refs.monthViewMode,
      viewDate: refs.viewDate,
      isBootstrappingData: refs.isBootstrappingData,
    },
    values: {
      isSidebarOpen: values.isSidebarOpen,
    },
    handlers: {
      handleGlobalKey: (...args) => handlers.handleGlobalKey(...args),
      handleResizeMove: (...args) => handlers.handleResizeMove(...args),
      handleResizeEnd: (...args) => handlers.handleResizeEnd(...args),
      closeDropdowns: (...args) => handlers.closeDropdowns(...args),
    },
    actions: {
      scrollToMonthDate: (date) => actions.scrollToMonthDate(date),
      bootSessionData: (options) => actions.bootSessionData(options),
      refreshCloudData: actions.refreshCloudData,
      nextTick: actions.nextTick,
    },
  });

  const dataAutosaveFeature = registerDataAutosaveFeature({
    refs: {
      itemPool: refs.itemPool,
      scheduledTasks: refs.scheduledTasks,
      currentSessionId: refs.currentSessionId,
      user: refs.user,
      saveStatus: refs.saveStatus,
      isBootstrappingData: refs.isBootstrappingData,
      isDesktopApp: refs.isDesktopApp,
    },
    state: {
      settings: state.settings,
    },
    services: {
      storageService: services.storageService,
    },
    actions: {
      saveToCloud: () => actions.saveToCloud(),
      isApplyingCloudContent: actions.isApplyingCloudContent,
      checkpointPendingChanges: actions.checkpointPendingChanges,
      setLocalDraftStatus: actions.setLocalDraftStatus,
    },
    vue,
  });

  const mountAppRuntime = () => {
    dataAutosaveFeature.mountDataAutosaveWatcher();
    if (refs.showTrackList && refs.trackListData) {
      vue.watch(refs.currentSessionId, (sessionId) => {
        const active = refs.trackListData.value?.taskRef;
        if (active && (active.sessionId || 'S_DEFAULT') !== sessionId) refs.showTrackList.value = false;
      }, { flush: 'sync' });
    }
    if (actions.subscribeToCloudUpdates) {
      vue.watch(
        () => refs.isBootstrappingData.value ? null : refs.user.value?.id,
        (accountId, _previousId, onCleanup) => {
          if (accountId) onCleanup(actions.subscribeToCloudUpdates(accountId));
        },
        { immediate: true },
      );
    }
  };

  return {
    mountAppLifecycle: appLifecycleFeature.mountAppLifecycle,
    unmountAppLifecycle: appLifecycleFeature.unmountAppLifecycle,
    mountAppRuntime,
  };
}
