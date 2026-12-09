import { getTrackListSectionIndex, hasStableScheduleLinks } from '../utils/stable-schedule.js';
import { findScheduledBlock, scheduleContext, scheduleSessionId } from '../utils/schedule-context.js';
import { bookingsInGroup, tracksInBookingGroup } from '../domain/booking-operations.js';
import { serializeWorkflowContent } from '../utils/workflow-migration.js';
import { replaceWorkspaceContent } from '../utils/workspace-state.js';

// Snapshots are detached before they enter history. Reuse unchanged data across
// entries and clone on restore so editing the live workspace cannot mutate history.
function shareUnchangedValues(next, previous) {
  if (next === previous || !next || !previous || typeof next !== 'object' || typeof previous !== 'object') {
    return next;
  }
  const array = Array.isArray(next);
  if (array !== Array.isArray(previous)) return next;
  if (array) {
    let changed = next.length !== previous.length;
    const sharedLength = Math.min(next.length, previous.length);
    for (let index = 0; index < sharedLength; index++) {
      next[index] = shareUnchangedValues(next[index], previous[index]);
      if (next[index] !== previous[index]) changed = true;
    }
    return changed ? next : previous;
  }

  const keys = Object.keys(next);
  let changed = false;
  for (const key of keys) {
    const value = next[key];
    const oldValue = previous[key];
    if (value === oldValue && value !== undefined) continue;
    if (!Object.hasOwn(previous, key)) {
      changed = true;
      continue;
    }
    next[key] = shareUnchangedValues(value, oldValue);
    if (next[key] !== oldValue) changed = true;
  }
  return changed || keys.length !== Object.keys(previous).length ? next : previous;
}

const readSnapshot = entry => typeof entry === 'string' ? JSON.parse(entry) : entry;

function sortTrackListItems(items, viewType, sectionIndex) {
  items.sort((a, b) => {
    const secA = sectionIndex(a);
    const secB = sectionIndex(b);
    if (secA !== secB) return secA - secB;

    const recA = a.records?.[viewType];
    const recB = b.records?.[viewType];
    const tA = recA?.recStart || '99:99';
    const tB = recB?.recStart || '99:99';
    return tA.localeCompare(tB);
  });
}

export function registerHistoryFeature(context) {
  const { refs, state, actions } = context;
  const {
    itemPool,
    scheduledTasks,
    history,
    historyIndex,
    showTrackList,
    trackListData,
    currentSessionId,
  } = refs;
  const { settings } = state;
  const {
    isItemVisibleForView,
    syncItemsForView,
    reopenTrackListForTask,
    cancelPendingTrackSave = () => {},
    // 快照真的入栈后通知（空改动早退不会走到这里）——手机端据此浮出撤销条
    onHistoryPushed = () => {},
  } = actions;

  const refreshTrackList = () => {
    if (!showTrackList.value || !trackListData.value?.taskRef) return;

    const active = trackListData.value.taskRef;
    const session = scheduleSessionId(active);
    const activeSession = currentSessionId?.value || 'S_DEFAULT';
    const restoredTask = session === activeSession
      ? findScheduledBlock(scheduledTasks.value, active.scheduleId, session)
      : null;
    if (hasStableScheduleLinks(settings)) {
      if (!restoredTask) { showTrackList.value = false; trackListData.value = null; return; }
      const schedules = bookingsInGroup(scheduledTasks.value, restoredTask);
      Object.assign(trackListData.value, { taskRef: restoredTask, schedules, totalSections: schedules.length,
        currentSectionIndex: schedules.indexOf(restoredTask) });
    }
    if (typeof reopenTrackListForTask === 'function') {
      if (restoredTask) {
        reopenTrackListForTask(restoredTask);
      } else {
        showTrackList.value = false;
        trackListData.value = null;
      }
      return;
    }

    const booking = restoredTask || (active.sessionId ? active : { ...active, sessionId: activeSession });
    const { view: viewType } = scheduleContext(booking);
    const list = tracksInBookingGroup(settings, itemPool.value, booking, trackListData.value.schedules || [], isItemVisibleForView);
    if (!hasStableScheduleLinks(settings)) syncItemsForView?.(list, viewType);
    sortTrackListItems(list, viewType, item => getTrackListSectionIndex(settings, item, viewType, trackListData.value.schedules));
    trackListData.value.items = list;
  };

  const createSnapshot = () => serializeWorkflowContent(settings, itemPool.value, scheduledTasks.value,
    currentSessionId ? { lastSessionId: currentSessionId.value } : {});

  const restoreSnapshot = () => {
    const entry = history.value[historyIndex.value];
    const snapshot = JSON.parse(typeof entry === 'string' ? entry : JSON.stringify(entry));
    replaceWorkspaceContent({ settings, itemPool, scheduledTasks, currentSessionId }, snapshot);
    refreshTrackList();
  };

  const resetHistory = () => {
    history.value = [Object.freeze(createSnapshot())];
    historyIndex.value = 0;
    refreshTrackList();
  };

  const pushHistory = () => {
    const previous = readSnapshot(history.value[historyIndex.value]);
    const snapshot = shareUnchangedValues(createSnapshot(), previous);

    // 快照内容未变化时跳过。
    // 必须放在分支截断之前——否则 no-op push 照样会先砍掉 redo 分支，
    // 再因去重早退，redo 分支就白白丢了（debounce 无变化写回场景）。
    if (snapshot === previous) return;

    if (historyIndex.value < history.value.length - 1) {
      history.value = history.value.slice(0, historyIndex.value + 1);
    }

    history.value.push(Object.freeze(snapshot));

    historyIndex.value++;
    if (history.value.length > 50) {
      history.value.shift();
      historyIndex.value--;
    }

    onHistoryPushed();
  };

  const undo = () => {
    cancelPendingTrackSave();
    if (historyIndex.value > 0) {
      historyIndex.value--;
      restoreSnapshot();
    }
  };

  const redo = () => {
    cancelPendingTrackSave();
    if (historyIndex.value < history.value.length - 1) {
      historyIndex.value++;
      restoreSnapshot();
    }
  };

  return {
    pushHistory,
    resetHistory,
    refreshTrackList,
    undo,
    redo,
  };
}
