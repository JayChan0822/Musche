import { detachPreviousWorkAttempt, ensureWorkflowLedger, getPartAllocation, linkWorkPart } from './workflow-ledger.js';
import { assignedTaskKey, conflictsWithAssignedTask, matchesTaskPart, stageFromView, ownerKeyForStage, UNASSIGNED_ID, peopleForRole, getScheduleStage, getAssigneeId } from './workflow.js';
import { getConnectedSplitItemIds, setItemSplitState } from './split-state.js';

const sessionOf = item => item.sessionId || 'S_DEFAULT';

export function hasConflictingTaskAssignment(pool, previous, next, settings) {
  const key = assignedTaskKey(next);
  const instrumentName = settings?.instruments?.find(instrument => instrument.id === next.instrumentId)?.name;
  if (!key || (key === assignedTaskKey(previous) && matchesTaskPart(next, previous, instrumentName))) return false;
  const sessionItems = pool.filter(item => sessionOf(item) === sessionOf(next));
  const family = getConnectedSplitItemIds(sessionItems, previous.id);
  return sessionItems.some(item => !family.has(item.id) && conflictsWithAssignedTask(item, next, undefined, instrumentName));
}

export function reassignmentSchedules(schedules, item, view, targetId) {
  if (!item || !targetId || targetId === UNASSIGNED_ID || !['musician', 'project'].includes(view)) return [];
  const stage = stageFromView(view);
  return schedules.filter(block => !block.isCalendarEvent && sessionOf(block) === sessionOf(item) &&
    getScheduleStage(block) === stage && getAssigneeId(block, stage) === targetId)
    .sort((a, b) => `${a.date || ''} ${a.startTime || ''}`.localeCompare(`${b.date || ''} ${b.startTime || ''}`));
}

export function reassignPoolTask(settings, pool, schedules, itemId, view, targetId, scheduleId, sessionId) {
  if (!['musician', 'project'].includes(view)) return false;
  const matches = pool.filter(entry => entry.id === itemId && (sessionId == null || sessionOf(entry) === sessionId));
  if (matches.length !== 1) return false;
  const [item] = matches;
  const stage = stageFromView(view), ownerKey = ownerKeyForStage(stage);
  const owner = targetId === UNASSIGNED_ID ? '' : targetId;
  if (!item || (item[ownerKey] || '') === owner) return false;
  if (owner && !peopleForRole(settings, stage === 'edit' ? 'editor' : 'musician').some(person => person.id === owner)) return false;
  if (hasConflictingTaskAssignment(pool, item, { ...item, [ownerKey]: owner }, settings)) return false;
  const candidates = reassignmentSchedules(schedules, item, view, targetId);
  if (scheduleId === undefined && candidates.length > 1) return false;
  const destination = scheduleId === undefined ? candidates[0] : candidates.find(block => block.scheduleId === scheduleId);
  if (scheduleId !== undefined && !destination) return false;
  ensureWorkflowLedger(settings, pool, schedules, { bootstrap: !settings.workflow });
  const oldScheduleId = getPartAllocation(settings, item, stage)?.scheduleId;
  linkWorkPart(settings, item, stage, destination?.scheduleId ?? null);
  detachPreviousWorkAttempt(settings, item, stage, owner);
  item[ownerKey] = owner;
  setItemSplitState(item, view, { sectionIndex: -1 });
  item.sectionIndex = -1;
  // Execution history belongs to its original assignee; do not rewrite work logs.
  const refersToOldSchedule = row => sessionOf(row) === sessionOf(item) && row.stage === stage &&
    String(row.scheduleId) === String(oldScheduleId);
  if (oldScheduleId != null && !settings.workflow.allocations.some(refersToOldSchedule) &&
      !settings.workflow.workLogs.some(refersToOldSchedule)) {
    const index = schedules.findIndex(block => !block.isCalendarEvent && sessionOf(block) === sessionOf(item) &&
      getScheduleStage(block) === stage && String(block.scheduleId) === String(oldScheduleId));
    if (index >= 0 && !schedules.some(block => sessionOf(block) === sessionOf(item) &&
        getScheduleStage(block) === stage && String(block.splitFromScheduleId) === String(oldScheduleId))) {
      schedules.splice(index, 1);
    }
  }
  ensureWorkflowLedger(settings, pool, schedules);
  return true;
}
