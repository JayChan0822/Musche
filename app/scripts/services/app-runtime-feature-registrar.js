import { registerAppRuntimeFeature } from '../features/app-runtime.js';
import { isWorkflowWriteBlocked } from '../utils/workflow-migration.js';

export function wireAppRuntimeFeature(assembly) {
    const {
        itemPool,
        scheduledTasks,
        currentSessionId,
        user,
        saveStatus,
        currentView,
        monthViewMode,
        viewDate,
        isBootstrappingData,
        isDesktopApp,
        showTrackList,
        trackListData,
    } = assembly.refs;
    const { settings } = assembly.state;
    const { storageService } = assembly.services;
    const { watch, nextTick } = assembly.vue;
    const { helpers } = assembly;
    return registerAppRuntimeFeature({
        refs: {
            itemPool,
            scheduledTasks,
            currentSessionId,
            user,
            saveStatus,
            currentView,
            monthViewMode,
            viewDate,
            isBootstrappingData,
            isDesktopApp,
            showTrackList,
            trackListData,
        },
        values: {
            isSidebarOpen: assembly.features.sidebar.sidebarOpenPreference,
        },
        handlers: {
            handleGlobalKey: (event) => {
                if (event.key === 'Escape' || (!isBootstrappingData.value && !assembly.refs.authLoading?.value &&
                    !isWorkflowWriteBlocked(settings))) {
                    helpers.handleGlobalKey(event);
                }
            },
            handleResizeMove: (...args) => helpers.handleResizeMove(...args),
            handleResizeEnd: (...args) => helpers.handleResizeEnd(...args),
            closeDropdowns: (...args) => assembly.features.dropdowns.closeDropdowns(...args),
        },
        state: {
            settings,
        },
        services: {
            storageService,
        },
        actions: {
            scrollToMonthDate: (date) => assembly.features.viewNavigation.scrollToMonthDate(date),
            bootSessionData: (options) => assembly.features.auth.bootSessionData(options),
            refreshCloudData: () => assembly.features.auth.refreshCloudData(),
            subscribeToCloudUpdates: (accountId) => assembly.features.auth.subscribeToCloudUpdates(accountId),
            isApplyingCloudContent: () => assembly.features.auth.isApplyingCloudContent(),
            checkpointPendingChanges: () => assembly.features.auth.checkpointPendingChanges(),
            setLocalDraftStatus: (status) => assembly.features.auth.setLocalDraftStatus(status),
            saveToCloud: () => helpers.saveToCloud(),
            nextTick,
        },
        vue: {
            watch,
        },
    });
}
