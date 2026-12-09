export function findMobileCalendarDrop(element) {
  const day = element?.closest('[data-month-date]');
  if (day && day.closest('.mc-calendar[data-mode="month"]')) {
    return { date: day.dataset.monthDate, element: day, type: 'month' };
  }

  const grid = element?.closest('[data-time-grid]');
  const page = grid?.closest('[data-active-date]');
  if (page) return { date: page.dataset.activeDate, element: grid, type: 'timeline' };

  return null;
}
