import { registerPoolInteractionsFeature } from '../features/pool-interactions.js';

export function wirePoolInteractionsFeature(assembly) {
    const {
        selectedSource,
        selectedTaskId,
        selectedPoolIds,
        lastPoolFocusId,
        lastPoolClickId,
        itemPool,
        scheduledTasks,
        currentSessionId,
        sidebarTab,
        isSidebarOpen,
        isMobile,
    } = assembly.refs;

    return registerPoolInteractionsFeature({
        state: { settings: assembly.state?.settings },
        refs: {
            selectedSource,
            selectedTaskId,
            selectedPoolIds,
            lastPoolFocusId,
            lastPoolClickId,
            itemPool,
            scheduledTasks,
            currentSessionId,
            sidebarTab,
            isSidebarOpen,
            isMobile,
        },
        actions: {
            getCurrentSidebarList: () => assembly.refs.currentSidebarList.value,
            isStatExpanded: (id) => assembly.refs.expandedStatsIds.has(id),
            scrollToSidebarItem: (...args) => assembly.features.sidebar.scrollToSidebarItem(...args),
            smartScrollToTask: (...args) => assembly.features.viewNavigation.smartScrollToTask(...args),
            inspectSchedule: (task) => {
                const refs = assembly.refs;
                if (!refs.trackListPinned?.value || !refs.showTrackList?.value || task.isCalendarEvent ||
                    (task.sessionId || 'S_DEFAULT') !== refs.currentSessionId.value ||
                    refs.trackListData.value?.taskRef?.scheduleId === task.scheduleId) return;
                assembly.features.scheduleInteractions.openTrackListForTask(task);
            },

        },
    });
}
