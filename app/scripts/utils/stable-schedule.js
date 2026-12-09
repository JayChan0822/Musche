import { getPartAllocation, linkWorkPart } from './workflow-ledger.js';
import { stageFromView, getScheduleStage, viewFromStage } from './workflow.js';
import { findScheduledBlock, isSameScheduledBlock, itemMatchesSchedule, matchesScheduleReference, scheduleSessionId } from './schedule-context.js';
import { peekItemSplitState, setItemSplitState } from './split-state.js';

export const hasStableScheduleLinks = (settings) => settings?.workflow?.version === 11;
export function isWorkPartAllocatedTo(settings, item, block) {
  const stage = getScheduleStage(block);
  return !block.isCalendarEvent && peekItemSplitState(item, viewFromStage(stage)).active &&
    matchesScheduleReference(block, item, stage, getPartAllocation(settings, item, stage)?.scheduleId);
}

export function resolveItemSchedule(settings, item, view, schedules = []) {
  if (hasStableScheduleLinks(settings)) {
    const link = getPartAllocation(settings, item, stageFromView(view));
    if (link?.scheduleId === null || link?.scheduleId === undefined) return null;
    const block = findScheduledBlock(schedules, link.scheduleId, scheduleSessionId(item));
    return block && getScheduleStage(block) === stageFromView(view) ? block : null;
  }
  return schedules[Number(peekItemSplitState(item, view).sectionIndex) || 0] || null;
}
export function getTrackListSectionIndex(settings, item, view, schedules = []) {
  if (!hasStableScheduleLinks(settings)) return item.sectionIndex ?? 0;
  const block = resolveItemSchedule(settings, item, view, schedules);
  return block ? schedules.indexOf(block) : -1;
}
export function projectItemSection(settings, item, view, schedules = []) {
  const block = resolveItemSchedule(settings, item, view, schedules);
  const index = block ? schedules.indexOf(block) : -1;
  item.sectionIndex = index;
  setItemSplitState(item, view, { sectionIndex: index });
  return index;
}
export function assignItemSchedule(settings, item, view, schedule, index = -1, returnScheduleIds) {
  if (hasStableScheduleLinks(settings)) linkWorkPart(settings, item, stageFromView(view), schedule?.scheduleId ?? null, returnScheduleIds);
  item.sectionIndex = index;
  setItemSplitState(item, view, { sectionIndex: index });
}
export function clearItemScheduleLinks(settings, item, stages = ['rec', 'edit']) {
  if (!hasStableScheduleLinks(settings)) return;
  for (const stage of stages) {
    if (getPartAllocation(settings, item, stage)?.scheduleId != null) linkWorkPart(settings, item, stage, null);
  }
}
export function unlinkSchedule(settings, pool, block) {
  if (!hasStableScheduleLinks(settings)) return;
  const stage = getScheduleStage(block);
  for (const item of pool) {
    if ((item.sessionId || 'S_DEFAULT') !== (block.sessionId || 'S_DEFAULT')) continue;
    const link = getPartAllocation(settings, item, stage);
    if (matchesScheduleReference(block, item, stage, link?.scheduleId)) linkWorkPart(settings, item, stage, null);
  }
}

export function removeScheduledBlock(settings, pool, schedules, reference) {
  const block = findScheduledBlock(schedules, reference.scheduleId, scheduleSessionId(reference));
  if (!block) return schedules;
  unlinkSchedule(settings, pool, block);
  return schedules.filter(entry => !isSameScheduledBlock(entry, block));
}
export function allocateNewSchedule(settings, pool, block) {
  if (!hasStableScheduleLinks(settings)) return;
  const stage = getScheduleStage(block);
  for (const item of pool) {
    if ((item.sessionId || 'S_DEFAULT') !== (block.sessionId || 'S_DEFAULT')) continue;
    if (block.templateId ? item.id !== block.templateId : !itemMatchesSchedule(item, block)) continue;
    if (peekItemSplitState(item, stage === 'edit' ? 'project' : 'musician').active === false) continue;
    if (getPartAllocation(settings, item, stage)?.scheduleId == null) linkWorkPart(settings, item, stage, block.scheduleId);
  }
}
