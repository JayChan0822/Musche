import { registerScheduleFeature } from '../features/schedule.js';

export function wireScheduleFeature(assembly) {
    const {
        itemPool,
        scheduledTasks,
        currentSessionId,
        trackListData,
        showTrackList,
        pxPerMin,
        sidebarTab,
        currentView,
        viewDate,
    } = assembly.refs;
    const { settings } = assembly.state;
    const { timeUtils, splitStateUtils } = assembly.utils;

    return registerScheduleFeature({
        refs: {
            itemPool,
            scheduledTasks,
            currentSessionId,
            trackListData,
            showTrackList,
            pxPerMin,
            sidebarTab,
            currentView,
            viewDate,
            resizing: assembly.refs.resizing,
            mobileResizeState: assembly.refs.mobileResizeState,
        },
        state: {
            settings,
        },
        utils: {
            parseTime: timeUtils.parseTime,
            timeToMinutes: timeUtils.timeToMinutes,
            getNameById: (...args) => assembly.features.nameLookup.getNameById(...args),
            addDaysToDate: timeUtils.addDaysToDate,
            addMinutesToTimeValue: timeUtils.addMinutesToTimeValue,
            setItemSplitState: splitStateUtils.setItemSplitState,
        },
        actions: {
            pushHistory: (...args) => assembly.helpers.pushHistory(...args),

            getCurrentWeekDays: () => assembly.refs.currentWeekDays.value,
            getVisibleBookings: () => assembly.refs.filteredScheduledTasks?.value ?? scheduledTasks.value,
            getScheduleStatus: (task) => assembly.features.sidebarStats.getScheduleStatus(task),
            openTrackListForTask: (...args) => assembly.features.scheduleInteractions.openTrackListForTask(...args),
        },
    });
}
