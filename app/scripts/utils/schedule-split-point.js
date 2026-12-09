import { formatClock, timeToMinutes } from './time.js';

const SPLIT_STEP_MINUTES = 15;

export function getScheduleSplitPoint(startTime, totalSeconds, offsetMinutes) {
  const start = timeToMinutes(startTime);
  const end = start + totalSeconds / 60;
  if (!startTime || !Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(offsetMinutes)) return null;

  const firstTick = Math.floor(start / SPLIT_STEP_MINUTES) + 1;
  const lastTick = Math.ceil(end / SPLIT_STEP_MINUTES) - 1;
  if (firstTick > lastTick) return null;

  const nearestTick = Math.round((start + offsetMinutes) / SPLIT_STEP_MINUTES);
  const minute = Math.max(firstTick, Math.min(lastTick, nearestTick)) * SPLIT_STEP_MINUTES;
  return {
    offsetMinutes: minute - start,
    time: formatClock(Math.floor(minute / 60), minute % 60),
  };
}
