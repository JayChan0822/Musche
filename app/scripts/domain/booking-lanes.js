export function layoutBookingLanes(bookings, timeToMinutes, durationMinutes) {
  const byDate = new Map();
  for (const task of bookings) {
    if (!task.date || task.allDay) continue;
    const start = timeToMinutes(task.startTime);
    const end = start + durationMinutes(task);
    if (!(end > start)) continue;
    if (!byDate.has(task.date)) byDate.set(task.date, []);
    byDate.get(task.date).push({ task, start, end });
  }

  const layout = new Map();
  for (const day of byDate.values()) {
    day.sort((first, second) => first.start - second.start || second.end - first.end);
    let group = [];
    let endByLane = [];
    let groupEnd = -Infinity;
    const finishGroup = () => {
      if (endByLane.length < 2) return;
      for (const entry of group) layout.set(entry.task, { lane: entry.lane, count: endByLane.length });
    };
    for (const entry of day) {
      if (entry.start >= groupEnd) {
        finishGroup();
        group = [];
        endByLane = [];
      }
      const available = endByLane.findIndex(end => end <= entry.start);
      entry.lane = available < 0 ? endByLane.length : available;
      endByLane[entry.lane] = entry.end;
      group.push(entry);
      groupEnd = Math.max(groupEnd, entry.end);
    }
    finishGroup();
  }
  return layout;
}
