import { commitWorkspaceChange } from '../domain/workspace-command.js';
import { getScheduleStage, viewFromStage, getAssigneeId, ownerKeyForStage, stageFromView } from '../utils/workflow.js';
import { clearItemScheduleLinks, hasStableScheduleLinks } from '../utils/stable-schedule.js';
import { hasConflictingTaskAssignment } from '../utils/pool-reassignment.js';
import { isSameScheduledBlock } from '../utils/schedule-context.js';
import { detachPreviousWorkAttempt } from '../utils/workflow-ledger.js';
import { bookingConflictMessage } from '../domain/booking-conflicts.js';

const sessionOf = item => item.sessionId || 'S_DEFAULT';
const bookingAssignment = task => JSON.stringify([
  task.date, task.startTime, task.estDuration, getScheduleStage(task), task.assigneeId,
  task.musicianId, task.editorId, task.studioId, task.recordingInfo?.studio, task.editInfo?.studio,
]);

export function registerTaskEditorFeature(context) {
  const { refs, split, utils, actions, state = {} } = context;
  const { settings } = state;
  const {
    itemPool,
    scheduledTasks,
    currentSessionId,
    editingItem,
    editingSource,
    showEditor,
    sidebarTab,
    trackListData,
  } = refs;
  const {
    ensureItemSplitViews,
    normalizeSplitViewType,
    getSplitViewState,
    setItemSplitState,
    syncLegacySplitFields,
    rebalanceSplitFamilyDuration,
    syncFamilyLegacyFields,
    syncFamilySharedIdentity,
    syncFamilyOrchestration,
    syncFamilyTotalDuration,
    syncScheduledDurationsFromFamily,
  } = split;
  const { calculateEstTime, getDefaultRatio } = utils;
  const {
    checkCanDeleteSplit,
    restoreSplitTime,
    removeBooking = () => false,
    cleanupEmptySchedules,
    openAlertModal,
    checkOverlap = () => false,
    autoUpdateEfficiency,
    pushHistory,
    refreshTrackList,
  } = actions;
  let openedItem;
  let openedSnapshot;
  let openedSession;
  let openedView;

  const getEditViewType = () => normalizeSplitViewType(
    editingSource.value === 'pool'
      ? sidebarTab.value
      : viewFromStage(getScheduleStage(editingItem.value)),
  );

  const estimateRatioForItem = (item, view = getEditViewType()) => {
    const stageRatio = item.ratios?.[view];
    return stageRatio > 0 ? stageRatio : getDefaultRatio(getAssigneeId(item, stageFromView(view)), view);
  };

  const estimateDurationForItem = (item, musicDuration) => calculateEstTime(
    musicDuration, estimateRatioForItem(item),
  );

  const showSplitDurationAlert = (rebalanceResult) => {
    openAlertModal(
      '超过总时长',
      `当前拆分任务的总时长固定为 ${rebalanceResult.totalMusicDuration}，不能设置得更长。`,
    );
  };

  const checkAssignmentChange = ({ pool, settings }, previous, next) => {
    if (!hasConflictingTaskAssignment(pool, previous, next, settings)) return true;
    openAlertModal('已创建任务', '当前日程中，该项目、乐器和演奏员的组合已有任务。');
    return false;
  };

  const normalizeEditingItemBeforeSave = (edited, editViewType) => {
    if (edited.orchestration) {
      edited.orchestration = edited.orchestration.trim();
    }

    if (!(Number(edited.ratio) > 0)) edited.ratio = estimateRatioForItem(edited, editViewType);
    edited.ratios = { ...(edited.ratios || {}), [editViewType]: Number(edited.ratio) };

    edited.estDuration = calculateEstTime(
      edited.musicDuration,
      edited.ratio,
    );

    setItemSplitState(edited, editViewType, {
      active: true,
      splitFromId: getSplitViewState(edited, editViewType).splitFromId,
      splitTag: edited.splitTag || '',
      musicDuration: edited.musicDuration,
      estDuration: edited.estDuration,
      sectionIndex: edited.sectionIndex || 0,
    });
    syncLegacySplitFields(edited, editViewType);
  };

  const savePoolEdit = (workspace, edited, editViewType) => {
    const { pool, tasks } = workspace;
    const sessionId = sessionOf(edited);
    const idx = pool.findIndex((item) => item.id === edited.id && sessionOf(item) === sessionId);
    if (idx === -1) return false;

    const previousItem = pool[idx];
    const sessionItems = pool.filter(item => sessionOf(item) === sessionId);
    if (!checkAssignmentChange(workspace, previousItem, edited)) return false;
    const sharedChanges = {};
    for (const key of ['projectId', 'instrumentId', 'group']) {
      if (previousItem[key] !== edited[key]) sharedChanges[key] = edited[key];
    }
    if (Object.hasOwn(sharedChanges, 'instrumentId')) sharedChanges.previousInstrumentId = previousItem.instrumentId;
    const orchestrationChanged = previousItem.orchestration !== edited.orchestration;
    for (const stage of ['rec', 'edit']) {
      const nextAssignee = getAssigneeId(edited, stage);
      if (getAssigneeId(previousItem, stage) !== nextAssignee) {
        sharedChanges[ownerKeyForStage(stage)] = nextAssignee;
        detachPreviousWorkAttempt(workspace.settings, edited, stage, nextAssignee);
      }
    }

    pool[idx] = edited;
    const savedItem = pool[idx];
    sessionItems[sessionItems.indexOf(previousItem)] = savedItem;
    const rebalanceResult = rebalanceSplitFamilyDuration(
      sessionItems,
      savedItem.id,
      editViewType,
      savedItem.id,
      edited.musicDuration,
      estimateDurationForItem,
    );

    if (!rebalanceResult.ok) {
      showSplitDurationAlert(rebalanceResult);
      return false;
    }

    syncFamilyLegacyFields(savedItem, editViewType, workspace);
    if (Object.keys(sharedChanges).length) syncFamilySharedIdentity(savedItem, sharedChanges, workspace);
    if (orchestrationChanged) {
      syncFamilyOrchestration(savedItem, edited.orchestration, workspace);
    }
    syncFamilyTotalDuration(sessionItems, savedItem.id, editViewType, estimateDurationForItem);
    syncScheduledDurationsFromFamily(savedItem, editViewType, workspace);

    workspace.tasks = tasks.map((task) => {
      if (task.templateId !== savedItem.id || (task.sessionId || 'S_DEFAULT') !== sessionId) return task;

      const nextTask = { ...task };
      if (savedItem.instrumentId !== undefined) nextTask.instrumentId = savedItem.instrumentId;
      if (viewFromStage(getScheduleStage(task)) === editViewType) {
        nextTask.musicDuration = edited.musicDuration;
        nextTask.ratio = edited.ratio;
        nextTask.estDuration = edited.estDuration;
      }

      return nextTask;
    });

    return true;
  };

  const saveScheduleEdit = (workspace, edited, editViewType) => {
    const { pool, tasks } = workspace;
    const task = edited;
    const idx = tasks.findIndex(entry => isSameScheduledBlock(entry, task));
    if (idx === -1) return false;
    const poolIdx = task.templateId ? pool.findIndex(item => item.id === task.templateId && sessionOf(item) === sessionOf(task)) : -1;
    const poolItem = pool[poolIdx];
    const sessionItems = pool.filter(item => sessionOf(item) === sessionOf(task));
    const ownerKey = ownerKeyForStage(getScheduleStage(task));
    if (poolItem && !checkAssignmentChange(workspace, poolItem, { ...poolItem, [ownerKey]: task[ownerKey] })) return false;

    tasks[idx] = edited;

    if (poolItem) {
      const poolState = getSplitViewState(poolItem, editViewType);

      setItemSplitState(poolItem, editViewType, {
        active: true,
        splitFromId: poolState.splitFromId,
        splitTag: poolState.splitTag || '',
        musicDuration: edited.musicDuration,
        estDuration: estimateDurationForItem(poolItem, edited.musicDuration),
        sectionIndex: poolState.sectionIndex || 0,
      });
      syncLegacySplitFields(poolItem, editViewType);

      const rebalanceResult = rebalanceSplitFamilyDuration(
        sessionItems,
        poolItem.id,
        editViewType,
        poolItem.id,
        edited.musicDuration,
        estimateDurationForItem,
      );

      if (!rebalanceResult.ok) {
        showSplitDurationAlert(rebalanceResult);
        return false;
      }

      const stage = getScheduleStage(task);
      const nextAssignee = getAssigneeId(edited, stage);
      if (getAssigneeId(poolItem, stage) !== nextAssignee) detachPreviousWorkAttempt(workspace.settings, poolItem, stage, nextAssignee);
      poolItem[ownerKey] = nextAssignee;
      syncFamilySharedIdentity(poolItem, { [ownerKey]: poolItem[ownerKey] }, workspace);
      syncFamilyLegacyFields(poolItem, editViewType, workspace);
      syncFamilyTotalDuration(sessionItems, poolItem.id, editViewType, estimateDurationForItem);
      syncScheduledDurationsFromFamily(poolItem, editViewType, workspace);
    }

    return true;
  };

  const updateEditedItemEfficiency = () => {
    if (editingItem.value.musicianId) {
      autoUpdateEfficiency(editingItem.value.musicianId, 'musician');
    }
    if (editingItem.value.editorId) {
      autoUpdateEfficiency(editingItem.value.editorId, 'project');
    }
  };

  const openEditModal = (item, source) => {
    if (source === 'pool') {
      const storedItem = itemPool.value.find(entry => entry.id === item.id && sessionOf(entry) === sessionOf(item));
      if (!storedItem) return;
      item = storedItem;
    } else {
      const booking = scheduledTasks.value.find(entry => isSameScheduledBlock(entry, item));
      if (!booking) return;
      item = booking;
    }
    openedItem = item;
    openedSnapshot = JSON.stringify(item);
    openedSession = currentSessionId?.value;
    editingSource.value = source;
    editingItem.value = JSON.parse(JSON.stringify(item));
    if (source !== 'pool') editingItem.value.stage = getScheduleStage(item);
    ensureItemSplitViews(editingItem.value);
    if (source === 'pool') {
      syncLegacySplitFields(editingItem.value, sidebarTab.value);
    }

    editingItem.value.ratio = estimateRatioForItem(editingItem.value);
    openedView = getEditViewType();

    editingSource.value = source;
    showEditor.value = true;
  };

  const isCurrentEdit = () => {
    const rows = editingSource.value === 'pool' ? itemPool.value : scheduledTasks.value;
    if (rows.includes(openedItem) && JSON.stringify(openedItem) === openedSnapshot &&
        currentSessionId?.value === openedSession && getEditViewType() === openedView) return true;
    openAlertModal('任务已变化', '请重新打开编辑窗口后再操作。');
    return false;
  };

  const saveEdit = () => {
    if (!isCurrentEdit()) return;
    const editViewType = getEditViewType();
    const result = commitWorkspaceChange({ settings, itemPool, scheduledTasks }, workspace => {
      const edited = JSON.parse(JSON.stringify(editingItem.value));
      normalizeEditingItemBeforeSave(edited, editViewType);
      const saved = editingSource.value === 'pool'
        ? savePoolEdit(workspace, edited, editViewType)
        : saveScheduleEdit(workspace, edited, editViewType);
      if (!saved) return false;

      const sessionId = sessionOf(edited);
      const original = new Map(scheduledTasks.value.filter(task => sessionOf(task) === sessionId)
        .map(task => [String(task.scheduleId), bookingAssignment(task)]));
      const conflict = workspace.tasks.some(task => sessionOf(task) === sessionId &&
        original.get(String(task.scheduleId)) !== bookingAssignment(task) &&
        checkOverlap(task.date, task.startTime, task.estDuration, task.scheduleId,
          viewFromStage(getScheduleStage(task)), task, workspace.tasks));
      if (conflict) {
        openAlertModal('时间冲突', bookingConflictMessage);
        return false;
      }
      return true;
    }, { pushHistory, openAlertModal, refreshTrackList });
    if (!result.ok) return;

    showEditor.value = false;
    if (result.changed) updateEditedItemEfficiency();
  };

  const deleteEditingItem = async () => {
    if (!isCurrentEdit()) return;
    if (editingSource.value === 'pool') {
      const { id } = editingItem.value;
      const sessionId = sessionOf(editingItem.value);
      const editViewType = getEditViewType();
      if (!checkCanDeleteSplit(editingItem.value, { viewType: editViewType, wholeTask: true })) return;
      const isSplitChild = !!getSplitViewState(editingItem.value, editViewType).splitFromId;
      const shouldRemoveTask = isSplitChild ? restoreSplitTime(editingItem.value, { viewType: editViewType }) : true;

      if (!hasStableScheduleLinks(settings)) {
        scheduledTasks.value = scheduledTasks.value.filter(
          task => sessionOf(task) !== sessionId || task.templateId !== id ||
            (!shouldRemoveTask && viewFromStage(getScheduleStage(task)) !== editViewType),
        );
      }
      if (shouldRemoveTask) {
        clearItemScheduleLinks(settings, editingItem.value);
        itemPool.value = itemPool.value.filter(item => sessionOf(item) !== sessionId || item.id !== id);
      }
      cleanupEmptySchedules();
    } else {
      const task = editingItem.value;
      if (await removeBooking(task, { expectedBlock: openedItem }) && editingItem.value === task) showEditor.value = false;
      return;
    }

    showEditor.value = false;
    pushHistory();
  };

  return {
    openEditModal,
    saveEdit,
    deleteEditingItem,
  };
}
