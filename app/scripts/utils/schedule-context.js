import { getScheduleStage, stageFromView, viewFromStage, getAssigneeId, UNASSIGNED_ID } from './workflow.js';

export const scheduleSessionId = (task) => task.sessionId || 'S_DEFAULT';
export const sameScheduleId = (a, b) => a != null && b != null && String(a) === String(b);

export function isSameScheduledBlock(task, reference) {
  return scheduleSessionId(task) === scheduleSessionId(reference) &&
    sameScheduleId(task.scheduleId, reference.scheduleId);
}

export function matchesScheduleReference(block, item, stage, id) {
  return getScheduleStage(block) === stage &&
    isSameScheduledBlock(block, { sessionId: scheduleSessionId(item), scheduleId: id });
}

export function findScheduledBlock(blocks, scheduleId, sessionId = 'S_DEFAULT') {
  const reference = { scheduleId, sessionId };
  return blocks.find(block => isSameScheduledBlock(block, reference));
}

export function scheduleContext(task) {
  const stage = getScheduleStage(task);
  const view = viewFromStage(stage);
  const field = stage === 'edit' ? 'editorId' : 'musicianId';
  // Old EDIT aggregates belong to a project, never to an inferred editor.
  const legacyProject = stage === 'edit' && !task.editorId && task.projectId && !task.templateId;
  return { stage, view, field: legacyProject ? 'projectId' : field,
    id: legacyProject ? task.projectId : (task[field] || UNASSIGNED_ID), legacyProject };
}
export function scheduleMatches(a, b) {
  const x = scheduleContext(a), y = scheduleContext(b);
  return x.stage === y.stage && x.field === y.field && x.id === y.id;
}
export function itemMatchesSchedule(item, task) {
  const ctx = scheduleContext(task);
  return (item[ctx.field] || UNASSIGNED_ID) === ctx.id;
}
export const studioInfoKey = (task, stage) => stage === 'edit' && task.editInfo ? 'editInfo' : 'recordingInfo';

export function scheduleStudioAssignment(task, stage) {
  const infoKey = studioInfoKey(task, stage);
  const studio = task[infoKey]?.studio;
  return {
    ...(task.studioId != null && { studioId: task.studioId }),
    ...(studio && { [infoKey]: { studio } }),
  };
}

export function scheduleIdentity(item, source, view) {
  if (source === 'schedule') return item;
  const stage = source === 'aggregate' && item.stage ? item.stage : stageFromView(view);
  const assignee = source === 'aggregate' ? (item.assigneeId ?? item.id) : getAssigneeId(item, stage);
  return { stage, musicianId: stage === 'rec' && assignee !== UNASSIGNED_ID ? assignee || '' : '',
    editorId: stage === 'edit' && assignee !== UNASSIGNED_ID ? assignee || '' : '',
    projectId: source === 'aggregate' ? '' : item.projectId || '',
    ...scheduleStudioAssignment(item, stage) };
}
