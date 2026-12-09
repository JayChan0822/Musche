import { test, expect } from '@playwright/test';

test('week time labels clear the sticky header without losing grid alignment', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('musche_tour_seen', '1');
    localStorage.setItem('v9_data', JSON.stringify({
      settings: { startHour: 9, endHour: 20 },
      pool: [],
      tasks: [],
    }));
  });
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  const first = week.getByText('9:00', { exact: true });
  const second = week.getByText('10:00', { exact: true });
  await expect(first).toBeVisible();
  const rulerHeader = week.locator('[data-week-ruler-heading]');
  const header = await rulerHeader.boundingBox();
  expect((await first.boundingBox()).y).toBeGreaterThanOrEqual(header.y + header.height);
  const label = await second.boundingBox();
  const row = await week.locator('[data-time="10:00"]').first().boundingBox();
  expect(Math.abs(label.y + label.height / 2 - row.y)).toBeLessThan(1);

  // Scroll so the header would otherwise cover only the top half of the 10:00 label.
  await week.evaluate((element, pixels) => { element.scrollTop = pixels; }, label.y + label.height / 2 - header.y - header.height);
  await expect(second).toBeHidden();
  await week.evaluate(element => { element.scrollTop = 0; });
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
});

test('week headers and schedule columns stay aligned throughout expand and collapse', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('musche_tour_seen', '1');
    localStorage.setItem('musche_day_width', '52');
  });
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  await page.locator('#tour-view-switch').click();
  await expect(page.locator('[data-week-header]')).toHaveCount(7);
  await expect(page.locator('.calendar-week-view')).toHaveCSS('opacity', '1');
  for (const action of ['展开日列', '收起日列', '展开日列', '收起日列']) {
    const samples = await page.locator('.calendar-week-view').evaluate(async (week, action) => {
      const button = document.querySelector(`button[aria-label="${action}"]`);
      const headers = [...week.querySelectorAll('[data-week-header]')];
      const before = headers[0].getBoundingClientRect().width;
      button.click();
      await Promise.resolve();

      // Sample the actual CSS transitions at fixed positions so compositor
      // frames skipped under load cannot hide intermediate widths.
      const transitions = week.getAnimations({ subtree: true }).filter(animation =>
        animation.transitionProperty === 'min-width' && animation.effect.target.matches('.week-day-column'));
      for (const animation of transitions) animation.pause();
      await Promise.all(transitions.map(animation => animation.ready));

      const samples = [];
      const widths = [];
      for (let sample = 0; sample <= 24; sample++) {
        const progress = sample / 24;
        for (const animation of transitions) animation.currentTime = animation.effect.getComputedTiming().duration * progress;
        widths.push(headers[0].getBoundingClientRect().width);
        samples.push(headers.map(header => {
          const grid = week.querySelector(`[data-date-str="${header.dataset.weekHeader}"]`);
          const a = header.getBoundingClientRect(), b = grid.getBoundingClientRect();
          return Math.max(Math.abs(a.left - b.left), Math.abs(a.width - b.width));
        }));
      }
      for (const animation of transitions) animation.finish();
      return { frames: samples, before, widths, transitionCount: transitions.length };
    }, action);
    expect(samples.transitionCount).toBe(14);
    expect(Math.max(...samples.frames.flat())).toBeLessThan(1);
    const after = samples.widths.at(-1);
    expect(Math.abs(after - samples.before)).toBeGreaterThan(20);
    // At least one frame must have an intermediate width: instant resizing cannot pass.
    expect(samples.widths.some(width => width > Math.min(samples.before, after) + 1 && width < Math.max(samples.before, after) - 1),
      `Measured column widths: ${samples.widths.join(', ')}`).toBe(true);
  }
});
