import { assignItemSchedule, hasStableScheduleLinks, removeScheduledBlock, resolveItemSchedule } from '../utils/stable-schedule.js';
import { stageStatus } from '../utils/workflow.js';
import { bookingsInGroup, planBookingRemoval } from '../domain/booking-operations.js';
import { findScheduledBlock, isSameScheduledBlock as isSameSchedule, scheduleSessionId as sessionOf, scheduleContext, scheduleMatches, itemMatchesSchedule } from '../utils/schedule-context.js';
import { peekItemSplitState, setItemSplitState } from '../utils/split-state.js';

export function registerScheduleDeletionFeature(context) {
  const { refs, state, actions } = context;
  const {
    itemPool,
    scheduledTasks,
    currentSessionId,
    trackListData,
    showTrackList,
  } = refs;
  const { musicianStats, projectStats, instrumentStats, settings } = state;
  const {
    openAlertModal = () => {},
    pushHistory,
    openTrackListForTask = () => {},
    restoreSplitTime = () => false,
  } = actions;

  const isResourceCompleted = (task) => {
    if (!task) return false;

    const ctx = scheduleContext(task);
    const related = itemPool.value.filter((item) =>
      (item.sessionId || 'S_DEFAULT') === (task.sessionId || 'S_DEFAULT') &&
      (hasStableScheduleLinks(settings) ? !!resolveItemSchedule(settings, item, ctx.view, [task]) :
        (task.templateId ? item.id === task.templateId : itemMatchesSchedule(item, task))) &&
      peekItemSplitState(item, ctx.view).active !== false && !item.isSkipped);
    if (related.some((item) => item.workflowStatus?.[ctx.stage] !== undefined)) {
      return related.length > 0 && related.every((item) => {
        if (item.workflowStatus?.[ctx.stage] !== undefined) return stageStatus(item, ctx.stage) === 'completed';
        const actual = item.records?.[ctx.view]?.actualDuration;
        return actual && actual.split(':').some((part) => Number(part) > 0);
      });
    }
    const currentTab = ctx.view;
    let stat = null;
    let list = [];

    if (currentTab === 'project') {
      list = projectStats?.value || [];
      if (task.editorId) stat = list.find((item) => item.id === task.editorId);
    } else if (currentTab === 'instrument') {
      list = instrumentStats?.value || [];
      if (task.instrumentId) stat = list.find((item) => item.id === task.instrumentId);
    } else {
      list = musicianStats?.value || [];
      if (task.musicianId) stat = list.find((item) => item.id === task.musicianId);
    }

    return stat && stat.statusKey === 'completed';
  };

  const compactLegacySections = (booking) => {
    const { view } = scheduleContext(booking);
    const group = bookingsInGroup(scheduledTasks.value, booking);
    const removedIndex = group.indexOf(booking);
    if (removedIndex < 0) return;
    for (const item of itemPool.value) {
      if (sessionOf(item) !== sessionOf(booking) || !itemMatchesSchedule(item, booking)) continue;
      const { sectionIndex } = peekItemSplitState(item, view);
      if (sectionIndex >= removedIndex) {
        setItemSplitState(item, view, { sectionIndex: sectionIndex === removedIndex ? -1 : sectionIndex - 1 });
      }
    }
  };

  const removeBooking = (reference, { toPool = false, expectedBlock } = {}) => {
    if (!reference) return false;
    const live = findScheduledBlock(scheduledTasks.value, reference.scheduleId, sessionOf(reference));
    if (!live || (expectedBlock && expectedBlock !== live) ||
        (currentSessionId && sessionOf(live) !== (currentSessionId.value || 'S_DEFAULT'))) return false;
    if (isResourceCompleted(live)) {
      if (toPool) openAlertModal('操作被拒绝', '该任务所属对象已处于【完成】状态，禁止移回任务池。');
      else openAlertModal('无法删除', '该任务处于【完成】保护状态。请先将对应阶段的状态改为“进行中”。');
      return false;
    }

    const plan = !toPool && hasStableScheduleLinks(settings)
      ? planBookingRemoval(settings, itemPool.value, scheduledTasks.value, live)
      : null;
    if (plan) {
      const { original, moves, children, stage, view, section } = plan;
      const removed = new Set();
      for (const { item, mergeInto, returnScheduleIds } of moves) {
        if (mergeInto && mergeInto !== item && resolveItemSchedule(settings, mergeInto, view, [original, live]) &&
            restoreSplitTime(item, { viewType: view, notify: false })) {
          removed.add(item);
        } else if (peekItemSplitState(item, view).active) {
          assignItemSchedule(settings, item, view, original, section, returnScheduleIds);
        }
      }
      if (removed.size) itemPool.value = itemPool.value.filter(item => !removed.has(item));
      const childIds = new Set(children.map(block => String(block.scheduleId)));
      for (const block of children) block.splitFromScheduleId = original.scheduleId;
      for (const allocation of settings.workflow.allocations) {
        const path = allocation.returnScheduleIds;
        if (allocation.sessionId === sessionOf(live) && allocation.stage === stage && path?.length &&
            childIds.has(String(allocation.scheduleId)) && String(path[0]) === String(live.scheduleId)) {
          allocation.returnScheduleIds = path.slice(1);
        }
      }
    } else if (!hasStableScheduleLinks(settings) && !live.templateId) {
      compactLegacySections(live);
    }

    scheduledTasks.value = removeScheduledBlock(settings, itemPool.value, scheduledTasks.value, live);
    pushHistory();
    const active = showTrackList?.value && trackListData?.value?.taskRef;
    if (active && sessionOf(active) === sessionOf(live) && scheduleMatches(active, live)) {
      const remaining = isSameSchedule(active, live) ? plan?.original : active;
      if (remaining) openTrackListForTask(remaining, { scroll: false });
      else showTrackList.value = false;
    }
    return true;
  };

  const deleteCurrentSchedule = () => {
    return removeBooking(trackListData.value?.taskRef);
  };

  return {
    isResourceCompleted,
    deleteCurrentSchedule,
    removeBooking,
  };
}
