import { findScheduledBlock, scheduleSessionId } from './schedule-context.js';
import { getScheduleStage, viewFromStage } from './workflow.js';

export function calculateScheduleResize(gesture, deltaY, pixelsPerMinute, snapMinutes, utils) {
  const { parseTime, timeToMinutes, formatSecs } = utils;
  const start = timeToMinutes(gesture.originalStartTime);
  const end = start + parseTime(gesture.originalDuration) / 60 + deltaY / pixelsPerMinute;
  const snappedEnd = Math.round(end / snapMinutes) * snapMinutes;
  return formatSecs(Math.max(5, snappedEnd - start) * 60);
}

export function commitScheduleResize(gesture, { scheduledTasks, currentSessionId, checkOverlap, parseTime }) {
  const { task, originalDuration, originalStartTime, originalDate, draftDuration } = gesture;
  if (!task || !draftDuration || draftDuration === originalDuration) return 'unchanged';
  const sessionId = scheduleSessionId(task);
  if (currentSessionId && (currentSessionId.value || 'S_DEFAULT') !== sessionId) return 'stale';
  const live = scheduledTasks ? findScheduledBlock(scheduledTasks.value, task.scheduleId, sessionId) : task;
  if (!live || live.date !== originalDate || live.startTime !== originalStartTime || live.estDuration !== originalDuration) return 'stale';
  const type = viewFromStage(getScheduleStage(live));
  if (checkOverlap(live.date, live.startTime, draftDuration, live.scheduleId, type, live)) return 'overlap';

  live.estDuration = draftDuration;
  const musicSeconds = parseTime(live.musicDuration);
  if (musicSeconds > 0) live.ratio = (parseTime(draftDuration) / musicSeconds).toFixed(1);
  return 'saved';
}
