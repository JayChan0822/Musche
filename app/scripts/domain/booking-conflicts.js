import { recordingInfoNames } from '../utils/recording-info-names.js';
import { sameScheduleId, scheduleSessionId, studioInfoKey } from '../utils/schedule-context.js';
import { getAssigneeId, getScheduleStage, ownerKeyForStage, UNASSIGNED_ID } from '../utils/workflow.js';

export const bookingConflictMessage = '该时间段已有安排占用同一人员或录音棚。';

export function bookingStudioNames(task, studios = []) {
  const info = task[studioInfoKey(task, getScheduleStage(task))];
  const catalogName = task.studioId == null ? '' : studios.find(studio => String(studio.id) === String(task.studioId))?.name;
  return recordingInfoNames([info?.studio, catalogName].filter(Boolean).join(' / '));
}

function resourcesFor(task, studios) {
  const stage = getScheduleStage(task);
  const assignee = Object.hasOwn(task, ownerKeyForStage(stage)) ? getAssigneeId(task, stage) : task.assigneeId;
  const facilities = bookingStudioNames(task, studios).map(name => `name:${name.toLowerCase()}`);
  if (task.studioId != null && task.studioId !== '') facilities.push(`id:${task.studioId}`);
  return { assignee: assignee == null || assignee === UNASSIGNED_ID ? '' : String(assignee), facilities };
}

export function hasBookingConflict(bookings, candidate, excludeId, { studios, timeToMinutes, parseTime }) {
  const start = timeToMinutes(candidate.startTime);
  const end = start + parseTime(candidate.estDuration) / 60;
  if (!(end > start)) return false;
  const sessionId = scheduleSessionId(candidate);
  const resources = resourcesFor(candidate, studios);
  if (!resources.assignee && resources.facilities.length === 0) return false;
  return bookings.some(task => {
    if (task.date !== candidate.date || scheduleSessionId(task) !== sessionId || sameScheduleId(task.scheduleId, excludeId)) return false;
    const otherStart = timeToMinutes(task.startTime);
    const otherEnd = otherStart + parseTime(task.estDuration) / 60;
    if (!(otherEnd > otherStart && start < otherEnd && otherStart < end)) return false;
    const other = resourcesFor(task, studios);
    return (resources.assignee && resources.assignee === other.assignee) ||
      other.facilities.some(facility => resources.facilities.includes(facility));
  });
}
