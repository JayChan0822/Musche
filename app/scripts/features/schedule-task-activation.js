import { hasStableScheduleLinks } from '../utils/stable-schedule.js';
import { setItemSplitState } from '../utils/split-state.js';
import { isSameScheduledBlock, scheduleContext, scheduleMatches, scheduleSessionId } from '../utils/schedule-context.js';
import { bookingsInGroup, splitBooking, tracksInBookingGroup } from '../domain/booking-operations.js';
export function registerScheduleTaskActivationFeature(context) {
  const { refs, utils, actions = {}, state = {} } = context;
  const { settings } = state;
  const {
    scheduledTasks,
    itemPool,
    pxPerMin,
    currentSessionId,
    trackListData,
    showTrackList,
    trackListContainerRef,
  } = refs;
  const {
    isContextSwitchingActive = () => false,
    isTaskGhost = () => false,
    jumpToGhostContext = () => {},

    pushHistory = () => {},
    getNow = () => Date.now(),
    normalizeSplitViewType = (value) => value,
    isItemVisibleForView = () => true,
    syncItemForView = () => {},
    ensureItemRecords = () => {},
    getNameById = () => '',
    autoSortTrackList = () => {},
    preloadTrackList = () => {},
    setTimeout: setTimeoutFn = (callback, delay) => setTimeout(callback, delay),
    getDocument = () => document,
  } = actions;

  const scrollTrackListToCurrentSection = () => {
    setTimeoutFn(() => {
      const container = trackListContainerRef.value;
      if (!container) return;

      const targetIdx = trackListData.value.currentSectionIndex;

      if (targetIdx === 0) {
        container.scrollTo({ top: 0, behavior: 'auto' });
      } else {
        const dividerId = `sec-divider-${targetIdx}`;
        const dividerEl = getDocument().getElementById(dividerId);

        if (dividerEl) {
          dividerEl.scrollIntoView({ behavior: 'auto', block: 'start' });

          setTimeoutFn(() => {
            const retryEl = getDocument().getElementById(dividerId);
            if (retryEl) retryEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 350);
        }
      }
    }, 50);
  };

  const splitTaskAtEvent = (event, task) => {
    if (currentSessionId && scheduleSessionId(task) !== (currentSessionId.value || 'S_DEFAULT')) return;
    if (task.isCalendarEvent || event.target?.closest('.resize-handle')) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const next = splitBooking(scheduledTasks.value, task, (event.clientY - rect.top) / pxPerMin.value, getNow() + 1, utils);
    if (!next) return;
    scheduledTasks.value = next;
    pushHistory();
    const active = showTrackList?.value && trackListData.value?.taskRef;
    if (active && (active.sessionId || 'S_DEFAULT') === (task.sessionId || 'S_DEFAULT') && scheduleMatches(active, task)) {
      openTrackListForTask(active, { scroll: false });
    }
  };

  const openTrackListForTask = (task, { scroll = true } = {}) => {
    const currentSchedule = scheduledTasks.value.find(block => isSameScheduledBlock(block, task));
    if (!currentSchedule) return;
    task = currentSchedule;

    const ctx = scheduleContext(task);
    const blockType = ctx.view;
    const filterId = ctx.id;
    if (scheduleSessionId(task) !== currentSessionId.value) return;
    const relatedSchedules = bookingsInGroup(scheduledTasks.value, task);
    const currentSectionIndex = relatedSchedules.findIndex(entry => isSameScheduledBlock(entry, task));
    const totalSections = relatedSchedules.length;
    const viewType = normalizeSplitViewType(blockType);
    const stableLinks = hasStableScheduleLinks(settings);
    const poolItems = tracksInBookingGroup(settings, itemPool.value, task, relatedSchedules, item => isItemVisibleForView(item, viewType));

    if (!stableLinks) poolItems.forEach((item) => {
      ensureItemRecords(item);
      syncItemForView(item, viewType);
      if (item.sectionIndex === undefined) item.sectionIndex = 0;
      if (item.sectionIndex >= totalSections) item.sectionIndex = totalSections - 1;
      setItemSplitState(item, viewType, { sectionIndex: item.sectionIndex });
    });

    trackListData.value = {
      name: ctx.legacyProject ? getNameById(filterId, 'project') : filterId === '__UNASSIGNED__' ? '未分配' : getNameById(filterId, 'musician'),
      stage: ctx.stage,
      items: poolItems,
      taskRef: currentSchedule,
      totalSections,
      currentSectionIndex,
      schedules: relatedSchedules,
      viewType: blockType,
    };

    autoSortTrackList();
    showTrackList.value = true;
    preloadTrackList();
    if (scroll) scrollTrackListToCurrentSection();
  };

  const handleTaskDblClick = (event, task) => {
    if (isContextSwitchingActive()) return;
    if (isTaskGhost(task)) {
      jumpToGhostContext(task);
      return;
    }



    if (event.metaKey || event.ctrlKey) {
      splitTaskAtEvent(event, task);
    } else {
      openTrackListForTask(task);
    }
  };

  return {
    handleTaskDblClick,
    openTrackListForTask,
  };
}
