import { formatSecs } from '../utils/format.js';
import { findScheduledBlock, isSameScheduledBlock, itemMatchesSchedule, scheduleContext, scheduleMatches, scheduleSessionId } from '../utils/schedule-context.js';
import { getScheduleSplitPoint } from '../utils/schedule-split-point.js';
import { peekItemSplitState } from '../utils/split-state.js';
import { hasStableScheduleLinks, resolveItemSchedule } from '../utils/stable-schedule.js';
import { parseTime, timeToMinutes } from '../utils/time.js';
import { getPartAllocation, getWorkLogs } from '../utils/workflow-ledger.js';
import { getScheduleStage, stageFromView } from '../utils/workflow.js';

export function bookingsInGroup(bookings, reference) {
  return bookings.filter(block => !block.isCalendarEvent &&
    scheduleSessionId(block) === scheduleSessionId(reference) && scheduleMatches(block, reference))
    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.startTime || '').localeCompare(b.startTime || ''));
}

export function tracksInBookingGroup(settings, pool, booking, group, isVisible = () => true) {
  const { stage, view } = scheduleContext(booking);
  const items = pool.filter(item => scheduleSessionId(item) === scheduleSessionId(booking) && isVisible(item, view));
  if (!hasStableScheduleLinks(settings)) return items.filter(item => itemMatchesSchedule(item, booking));

  const bookingIds = new Set(group.map(block => String(block.scheduleId)));
  const visibleIds = new Set();
  const pendingChildren = new Map();
  for (const item of items) {
    const allocation = getPartAllocation(settings, item, stage);
    if (allocation?.scheduleId != null) {
      if (bookingIds.has(String(allocation.scheduleId))) visibleIds.add(item.id);
      continue;
    }
    const { splitFromId, active } = peekItemSplitState(item, view);
    if (!active || splitFromId == null || !itemMatchesSchedule(item, booking)) continue;
    if (!pendingChildren.has(splitFromId)) pendingChildren.set(splitFromId, []);
    pendingChildren.get(splitFromId).push(item.id);
  }
  // Unscheduled descendants stay visible while a segment of their split chain is booked here.
  const queue = [...visibleIds];
  for (let index = 0; index < queue.length; index++) {
    for (const id of pendingChildren.get(queue[index]) || []) {
      if (visibleIds.has(id)) continue;
      visibleIds.add(id);
      queue.push(id);
    }
  }
  return items.filter(item => visibleIds.has(item.id));
}

export function splitBooking(bookings, reference, offsetMinutes, firstAvailableId, timing = {}) {
  const { parseTime: seconds = parseTime, formatSecs: duration = formatSecs } = timing;
  const index = bookings.findIndex(block => isSameScheduledBlock(block, reference));
  const source = bookings[index];
  if (!source || source.isCalendarEvent) return null;
  const totalSeconds = seconds(source.estDuration);
  const point = getScheduleSplitPoint(source.startTime, totalSeconds, offsetMinutes);
  if (!point) return null;
  const firstSeconds = point.offsetMinutes * 60;
  const ids = new Set(bookings.map(block => String(block.scheduleId)));
  let scheduleId = firstAvailableId;
  while (ids.has(String(scheduleId))) scheduleId++;

  const next = bookings.slice();
  next[index] = { ...source, estDuration: duration(firstSeconds) };
  const { templateId, ...child } = JSON.parse(JSON.stringify(source));
  if (templateId && getScheduleStage(source) === 'edit' && !source.editorId) child.projectId = '';
  next.push({ ...child, scheduleId, splitFromScheduleId: source.scheduleId,
    startTime: point.time, estDuration: duration(totalSeconds - firstSeconds) });
  return next;
}

export function planWorkPartMove(settings, pool, bookings, item, view, destination) {
  if (!pool.includes(item) || !peekItemSplitState(item, view).active || !destination ||
      scheduleSessionId(item) !== scheduleSessionId(destination)) return null;
  const stage = stageFromView(view);
  const target = findScheduledBlock(bookings, destination.scheduleId, scheduleSessionId(destination));
  if (target !== destination || target.isCalendarEvent || getScheduleStage(target) !== stage) return null;
  const source = resolveItemSchedule(settings, item, view, bookings);
  if (source === target || !itemMatchesSchedule(item, target) || (source && !scheduleMatches(source, target))) return null;
  const allocation = getPartAllocation(settings, item, stage);
  return { target, returnScheduleIds: bookingReturnPath(source, target, allocation) };
}

const legacyReturnPath = booking => booking.splitFromScheduleId == null ? [] : [booking.splitFromScheduleId];

export function bookingReturnPath(source, destination, allocation) {
  if (!source || destination.splitFromScheduleId == null || String(destination.splitFromScheduleId) !== String(source.scheduleId)) return [];
  return [source.scheduleId, ...(allocation?.returnScheduleIds ?? legacyReturnPath(source))];
}

export function planBookingRemoval(settings, pool, bookings, booking) {
  if (booking.isCalendarEvent) return null;
  const { stage, view } = scheduleContext(booking);
  const group = bookingsInGroup(bookings, booking).filter(block => !isSameScheduledBlock(block, booking));
  const items = pool.filter(item => scheduleSessionId(item) === scheduleSessionId(booking) && peekItemSplitState(item, view).active);
  const byId = new Map(items.map(item => [item.id, item]));
  const parentOf = item => byId.get(peekItemSplitState(item, view).splitFromId);
  const linked = items.filter(item => resolveItemSchedule(settings, item, view, [booking]));
  let original = group.find(block => booking.splitFromScheduleId != null && String(block.scheduleId) === String(booking.splitFromScheduleId));

  if (!original && booking.splitFromScheduleId == null) {
    const matches = group.filter(block =>
      block.date === booking.date && block.startTime && booking.startTime &&
      timeToMinutes(block.startTime) * 60 + parseTime(block.estDuration) === timeToMinutes(booking.startTime) * 60 &&
      (linked.some(item => {
        const parent = parentOf(item);
        return parent && resolveItemSchedule(settings, parent, view, [block]);
      }) || (
        block.templateId === booking.templateId && block.projectId === booking.projectId && block.instrumentId === booking.instrumentId &&
        block.ratio === booking.ratio && block.musicDuration === booking.musicDuration && block.trackCount === booking.trackCount
      )));
    if (matches.length === 1) original = matches[0];
  }
  if (!original) return null;

  const moves = [];
  for (const item of linked) {
    const path = getPartAllocation(settings, item, stage).returnScheduleIds;
    if (path && (path.length === 0 || String(path[0]) !== String(original.scheduleId))) continue;
    const record = item.records?.[view];
    const hasHistory = getWorkLogs(settings, item, stage, { includeVoided: true }).length ||
      parseTime(record?.actualDuration) > 0 || record?.recStart || record?.recEnd;
    moves.push({ item, mergeInto: hasHistory ? null : parentOf(item),
      returnScheduleIds: path?.slice(1) ?? legacyReturnPath(original) });
  }
  const children = group.filter(block => block.splitFromScheduleId != null && String(block.splitFromScheduleId) === String(booking.scheduleId));
  return { original, moves, children, stage, view, section: group.indexOf(original) };
}
