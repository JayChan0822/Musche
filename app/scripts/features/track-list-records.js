import { getScheduleStage, stageFromView, getAssigneeId } from '../utils/workflow.js';
import { ensureWorkflowLedger, getWorkLogs, getActiveWorkLog, appendWorkLog, updateWorkLog, invalidateWorkLog, setActiveWorkLog, hydrateWorkRecord } from '../utils/workflow-ledger.js';
import { assignItemSchedule, clearItemScheduleLinks, hasStableScheduleLinks, resolveItemSchedule } from '../utils/stable-schedule.js';
import { peekItemSplitState } from '../utils/split-state.js';
import { findScheduledBlock, isSameScheduledBlock, scheduleSessionId } from '../utils/schedule-context.js';
import { commitWorkspaceChange } from '../domain/workspace-command.js';
import { planWorkPartMove } from '../domain/booking-operations.js';
// 记录读写：录音起止时间、中断时长、日程块实际时间的计算与回写。
// 实际记录独立保存；录入起止时间后按稳定关联更新对应日程块。
export function createTrackListRecords(deps) {
  const {
    trackListData,
    itemPool,
    scheduledTasks,
    showTrackList,
    formatSecs,
    openInputModal,
    openAlertModal,
    pushHistory,
    autoUpdateEfficiency = () => {},
    autoResizeScheduleByRecords = () => {},
    checkCanDeleteSplit,
    restoreSplitTime,
    pruneEmptySchedules,
    getViewType,
    getTargetId = (item, view) => getAssigneeId(item, stageFromView(view)),
    getNameById,
    settings,
  } = deps;

  const validDuration = (value) => !value || /^\d{1,3}:[0-5]\d(?::[0-5]\d)?$/.test(value.trim());
  const writableRecord = (item, view = getViewType()) => {
    item.records ||= {};
    return item.records[view] ||= {};
  };

  const updateTrackTime = (item, field, value) => {
    if (!['recStart', 'recEnd', 'actualDuration'].includes(field) || !itemPool.value.includes(item)) return;
    if (field === 'actualDuration' && !validDuration(value)) {
      openAlertModal('耗时格式错误', '请输入 MM:SS 或 HH:MM:SS。');
      return;
    }
    if ((item.records?.[getViewType()]?.[field] || '') === value) return;
    editWorkAttempt(item, { changes: { [field]: value }, recalculate: field !== 'actualDuration' });
  };

  const syncRecordStatus = (item, viewType, settings) => {
    const stage = stageFromView(viewType);
    if (item.isSkipped || item.workflowStatus?.[stage] === 'not-required') return;
    const logs = settings ? getWorkLogs(settings, item, stage) : [];
    const record = settings ? logs.at(-1) : item.records?.[viewType];
    const validTime = value => /^([01]?\d|2[0-3]):[0-5]\d$/.test(value || '');
    const hasDuration = /^\d{1,3}:[0-5]\d(?::[0-5]\d)?$/.test(record?.actualDuration || '') &&
      record.actualDuration.split(':').some(value => Number(value) > 0);
    const complete = (validTime(record?.recStart) && validTime(record?.recEnd)) || hasDuration;
    const status = complete ? 'completed' : validTime(record?.recStart) || validTime(record?.recEnd) || logs.length > 0 ? 'in-progress' : 'not-started';
    item.workflowStatus = { ...(item.workflowStatus || {}), [stage]: status };
    const part = settings?.workflow?.workParts.find(part => part.poolItemId === item.id && part.sessionId === (item.sessionId || 'S_DEFAULT') && part.stage === stage);
    if (part) part.status = status;
  };

  const writeCurrentAttempt = (item, viewType, { settings, pool, tasks }) => {
    if (!settings) { syncRecordStatus(item, viewType, settings); return; }
    ensureWorkflowLedger(settings, pool, tasks, { bootstrap: !settings.workflow });
    const stage = stageFromView(viewType);
    const record = item.records?.[viewType];
    if (!record) return;
    const active = getActiveWorkLog(settings, item, stage);
    if (active) {
      updateWorkLog(settings, active.id, record);
    } else if (record.recStart || record.recEnd || record.actualDuration || record.date) {
      appendWorkLog(settings, item, stage, record);
    }
    syncRecordStatus(item, viewType, settings);
  };

  const saveWorkAttempt = (item) => {
    const record = item.records?.[getViewType()];
    if (!validDuration(record?.actualDuration)) {
      openAlertModal('耗时格式错误', '请输入 MM:SS 或 HH:MM:SS。');
      if (settings) hydrateWorkRecord(settings, item, stageFromView(getViewType()));
      return;
    }
    editWorkAttempt(item);
  };

  // Workspace transitions still call this hook. Recording commits now finish synchronously.
  const cancelPendingTrackSave = () => {};

  const captureRecordIdentity = (item, viewType, settings) => {
    const record = item.records?.[viewType];
    if (!record) return;
    const hasStarted = /^\d{1,2}:\d{2}$/.test(record.recStart || '');
    const hasActual = (record.actualDuration || '').split(':').some((part) => Number(part) > 0);
    if (!hasStarted && !hasActual) return;
    const stage = stageFromView(viewType);
    const assigneeId = getAssigneeId(item, stage);
    if (!Object.prototype.hasOwnProperty.call(record, 'assigneeId')) {
      record.assigneeId = assigneeId;
      if (getNameById && assigneeId) record.assigneeName = getNameById(assigneeId, 'musician');
    }
    const musicDuration = peekItemSplitState(item, viewType).musicDuration;
    if (!record.musicDuration && musicDuration) record.musicDuration = musicDuration;
    const data = trackListData.value;
    const schedule = settings?.workflow?.version === 11
      ? resolveItemSchedule(settings, item, viewType, data.schedules || [])
      : data.schedules?.[Number(item.sectionIndex) || 0] || data.taskRef;
    if (!record.date && schedule?.date && getScheduleStage(schedule) === stage) record.date = schedule.date;
    if (!record.recordingInfo) record.recordingInfo = { ...(item.recordingInfo || schedule?.recordingInfo || {}) };
    if (!record.editInfo) record.editInfo = { ...(item.editInfo || schedule?.editInfo || {}) };
  };

  const recalculateDuration = (record) => {
    if (record.recStart && record.recEnd) {
      const [sh, sm] = record.recStart.split(':').map(Number);
      const [eh, em] = record.recEnd.split(':').map(Number);

      let startMins = sh * 60 + sm;
      let endMins = eh * 60 + em;

      if (endMins < startMins) endMins += 24 * 60;

      let diffMins = endMins - startMins;

      if (record.breakMinutes && record.breakMinutes > 0) {
        diffMins -= parseInt(record.breakMinutes);
      }

      if (diffMins < 0) diffMins = 0;
      const diffSecs = diffMins * 60;

      record.actualDuration = formatSecs(diffSecs);
    } else {
      record.actualDuration = '';
    }
  };

  const calcTrackDiff = (item) => editWorkAttempt(item, { recalculate: true });

  const setTrackBreak = (item) => {
    const context = trackListData.value;
    const viewType = getViewType();
    const record = item.records?.[viewType];

    openInputModal(
      '设置中断/休息时长',
      record?.breakMinutes ? String(record.breakMinutes) : '',
      '请输入分钟数',
      (val) => {
        const mins = parseInt(val);
        if (trackListData.value !== context || getViewType() !== viewType || !itemPool.value.includes(item)) return;
        const breakMinutes = Number.isNaN(mins) || mins < 0 ? 0 : mins;
        editWorkAttempt(item, { changes: { breakMinutes }, recalculate: true });
      },
      '这段时间将从总录制时长中扣除',
    );
  };

  const deleteTrackFromList = (itemToDelete) => {
    const viewType = getViewType();
    if (!checkCanDeleteSplit(itemToDelete, { viewType })) return;

    if (peekItemSplitState(itemToDelete, viewType).splitFromId) {
      if (restoreSplitTime(itemToDelete, { viewType })) {
        clearItemScheduleLinks(settings, itemToDelete);
        itemPool.value = itemPool.value.filter(item => item !== itemToDelete);
      }
      if (peekItemSplitState(itemToDelete, viewType).active) return;
    } else if (hasStableScheduleLinks(settings)) {
      assignItemSchedule(settings, itemToDelete, viewType, null);
    }

    trackListData.value.items = trackListData.value.items.filter(
      (item) => item !== itemToDelete,
    );

    if (showTrackList.value) {
      pushHistory();
    }
  };

  const autoCalcDuration = () => {
    const start = trackListData.value.actualStart;
    const end = trackListData.value.actualEnd;

    if (start && end) {
      const [sh, sm] = start.split(':').map(Number);
      const [eh, em] = end.split(':').map(Number);

      let startMins = sh * 60 + sm;
      let endMins = eh * 60 + em;

      if (endMins < startMins) endMins += 24 * 60;

      const diffSecs = (endMins - startMins) * 60;
      trackListData.value.actualDuration = formatSecs(diffSecs);
    }
  };

  const saveScheduleActualTime = () => {
    const reference = trackListData.value.taskRef;
    if (!reference) return;

    scheduledTasks.value = scheduledTasks.value.map((task) => {
      if (isSameScheduledBlock(task, reference)) {
        return {
          ...task,
          actualStartTime: trackListData.value.actualStart,
          actualEndTime: trackListData.value.actualEnd,
          actualDuration: trackListData.value.actualDuration,
        };
      }
      return task;
    });

    pushHistory();
    openAlertModal('✅ 录音时间已保存！\n该演奏员的「真实平均比值」已在侧边栏自动更新。');
  };

  const saveTrackActual = (item) => {
    const task = findScheduledBlock(scheduledTasks.value, item.scheduleId, scheduleSessionId(item));
    if (task) {
      task.actualDuration = item.actualDuration;
      scheduledTasks.value = [...scheduledTasks.value];
    }
  };

  const syncTrackItemScheduleSection = (item, previousSectionIndex = null, requestedSection = item?.sectionIndex) => {
    if (!item || !trackListData.value?.schedules) return false;

    let sectionIndex = parseInt(requestedSection, 10);
    if (Number.isNaN(sectionIndex)) sectionIndex = 0;

    const targetSchedule = trackListData.value.schedules[sectionIndex];
    if (!targetSchedule) return false;

    if (settings?.workflow?.version === 11) {
      const view = getViewType();
      const move = planWorkPartMove(settings, itemPool.value, scheduledTasks.value, item, view, targetSchedule);
      if (!move) return false;
      assignItemSchedule(settings, item, view, move.target, sectionIndex, move.returnScheduleIds);
      return true;
    }

    item.sectionIndex = sectionIndex;

    let didUpdate = previousSectionIndex !== null && previousSectionIndex !== sectionIndex;
    const exactSchedule = scheduledTasks.value.find((task) => task.templateId === item.id && getScheduleStage(task) === stageFromView(getViewType()) && (task.sessionId || 'S_DEFAULT') === (targetSchedule.sessionId || 'S_DEFAULT'));

    if (exactSchedule) {
      if (exactSchedule.date !== targetSchedule.date) {
        exactSchedule.date = targetSchedule.date;
        didUpdate = true;
      }
      if (exactSchedule.startTime !== targetSchedule.startTime) {
        exactSchedule.startTime = targetSchedule.startTime;
        didUpdate = true;
      }

    }

    if (
      !exactSchedule &&
      previousSectionIndex !== null &&
      previousSectionIndex !== sectionIndex &&
      typeof pruneEmptySchedules === 'function'
    ) {
      pruneEmptySchedules();
      didUpdate = true;
    }

    return didUpdate;
  };

  const setTrackNow = (item, type) => {
    if (type !== 'start' && type !== 'end') return;
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    updateTrackTime(item, type === 'start' ? 'recStart' : 'recEnd', timeStr);
  };

  const changeTrackRecord = (item, change) => {
    const view = getViewType();
    const index = itemPool.value.indexOf(item);
    const poolRef = index < 0 ? { value: [item] } : itemPool;
    const result = commitWorkspaceChange({ settings, itemPool: poolRef, scheduledTasks }, workspace => {
      return change(workspace.pool[Math.max(0, index)], view, { ...workspace, settings: settings ? workspace.settings : undefined });
    }, { pushHistory, openAlertModal });
    if (result.changed) autoUpdateEfficiency(getTargetId(item, view), view);
    return result;
  };

  const editWorkAttempt = (item, { changes, recalculate = false, resize = recalculate } = {}) => {
    return changeTrackRecord(item, (draftItem, view, workspace) => {
      if (changes) Object.assign(writableRecord(draftItem, view), changes);
      const record = draftItem.records?.[view];
      if (!record) return false;
      if (recalculate) recalculateDuration(record);
      captureRecordIdentity(draftItem, view, workspace.settings);
      writeCurrentAttempt(draftItem, view, workspace);
      if (resize) autoResizeScheduleByRecords(true, workspace);
    });
  };
  const saveTrackRecord = (item) => editWorkAttempt(item, { resize: true });

  const clearTrackTime = (item) => changeTrackRecord(item, (draftItem, view, { settings }) => {
    if (hasStableScheduleLinks(settings)) {
      const stage = stageFromView(view);
      const active = getActiveWorkLog(settings, draftItem, stage);
      if (!active) return false;
      invalidateWorkLog(settings, active.id);
      setActiveWorkLog(settings, draftItem, stage, null);
    } else {
      const record = draftItem.records?.[view];
      if (!record) return false;
      record.recStart = '';
      record.recEnd = '';
      record.actualDuration = '';
      delete record.assigneeId;
      delete record.assigneeName;
      delete record.musicDuration;
      delete record.date;
    }
    syncRecordStatus(draftItem, view, settings);
  });

  return {
    saveWorkAttempt,
    updateTrackTime,
    calcTrackDiff,
    setTrackBreak,
    deleteTrackFromList,
    autoCalcDuration,
    saveScheduleActualTime,
    saveTrackActual,
    syncTrackItemScheduleSection,
    setTrackNow,
    saveTrackRecord,
    clearTrackTime,
    cancelPendingTrackSave,
  };
}
