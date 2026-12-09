import { test, expect } from '@playwright/test';

test('desktop resize previews without persisting and saves only on release', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  const card = week.locator('.task-block:not(.is-ghost)').first();
  await card.scrollIntoViewIfNeeded();
  const duration = card.locator('.schedule-block-duration');
  const original = await duration.innerText();
  const handle = await card.locator('.resize-handle').boundingBox();
  const writes = await page.evaluateHandle(() => {
    const entries = [];
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'v11_data') entries.push(JSON.parse(value).tasks[0].estDuration);
      return set.call(this, key, value);
    };
    return entries;
  });
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 44, { steps: 4 });
  await expect(duration).not.toHaveText(original);
  expect(await writes.jsonValue()).toEqual([]);
  const preview = await duration.innerText();
  await page.mouse.up();
  await expect.poll(() => writes.jsonValue()).toEqual([preview]);
});

test('desktop week drag preserves a same-ID booking in a different session', async ({ page }) => {
  const fixture = {
    settings: {
      sessions: [{ id: 'ARCHIVE', name: 'Archive session' }, { id: 'ACTIVE', name: 'Active session' }],
      lastSessionId: 'ACTIVE', musicians: [{ id: 'M', name: 'Test musician' }],
    },
    pool: [],
    tasks: [
      { scheduleId: 'SHARED-ID', sessionId: 'ARCHIVE', date: '2026-11-24', startTime: '14:00', estDuration: '01:00:00', musicianId: 'M' },
      { scheduleId: 'SHARED-ID', sessionId: 'ACTIVE', date: '2026-11-24', startTime: '10:00', estDuration: '01:00:00', musicianId: 'M' },
    ],
  };
  await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
  await page.addInitScript(snapshot => {
    localStorage.setItem('musche_tour_seen', '1');
    if (!localStorage.getItem('v11_data')) localStorage.setItem('v9_data', JSON.stringify(snapshot));
  }, fixture);
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');

  const block = week.locator('[data-date-str="2026-11-24"] .task-block:not(.is-ghost)');
  await expect(block).toHaveCount(1);
  await block.scrollIntoViewIfNeeded();
  const box = await block.boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + 12);
  await page.mouse.down();
  await page.mouse.move(x, box.y + 54, { steps: 4 });
  await page.mouse.up();

  await expect(block.locator('[data-schedule-start]')).not.toHaveText('10:00');
  const times = () => page.evaluate(() => JSON.parse(localStorage.getItem('v11_data')).tasks
    .map(task => [task.sessionId, task.startTime]));
  await expect.poll(times).toEqual([['ARCHIVE', '14:00'], ['ACTIVE', await block.locator('[data-schedule-start]').innerText()]]);
});

test('desktop week drag saves parallel recordings and keeps both blocks accessible', async ({ page }) => {
  const date = '2026-11-24';
  await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
  await page.addInitScript(({ date }) => {
    localStorage.setItem('musche_tour_seen', '1');
    localStorage.setItem('v9_data', JSON.stringify({
      settings: { musicians: [{ id: 'A', name: 'Ada' }, { id: 'B', name: 'Bo' }] },
      pool: [],
      tasks: [
        { scheduleId: 'A', date, stage: 'rec', musicianId: 'A', startTime: '10:00', estDuration: '01:00:00', recordingInfo: { studio: 'Blue Studio' } },
        { scheduleId: 'B', date, stage: 'rec', musicianId: 'B', startTime: '11:00', estDuration: '01:00:00', recordingInfo: { studio: 'Green Studio' } },
      ],
    }));
  }, { date });
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  const day = week.locator(`[data-week-page]:not([inert]) [data-date-str="${date}"]`);
  const first = day.locator('.task-block').filter({ hasText: 'Ada' });
  const second = day.locator('.task-block').filter({ hasText: 'Bo' });
  await second.scrollIntoViewIfNeeded();
  const slot = await first.boundingBox();
  const moving = await second.boundingBox();
  const x = moving.x + moving.width / 2;
  await page.mouse.move(x, moving.y + 12);
  await page.mouse.down();
  await page.mouse.move(x, slot.y + 12, { steps: 8 });
  await page.mouse.up();
  await expect(second.locator('[data-schedule-start]')).toHaveText('10:00');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('v11_data'))?.tasks.map(task => task.startTime)))
    .toEqual(['10:00', '10:00']);

  const left = await first.boundingBox();
  const right = await second.boundingBox();
  expect(left.x + left.width).toBeLessThan(right.x);
  await first.click();
  await expect(first).toHaveClass(/is-selected/);
  await second.click();
  await expect(second).toHaveClass(/is-selected/);
});

test('dragging a schedule scrolls the week and can be dropped after paging', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  const activeWeek = week.locator('[data-week-page]:not([inert])');
  const header = activeWeek.locator('[data-week-header]').first();
  const originalWeek = await header.getAttribute('data-week-header');
  const card = week.locator('.task-block').first();
  await card.scrollIntoViewIfNeeded();
  const label = await card.locator('.schedule-block-title').innerText();
  const duration = await card.locator('.schedule-block-duration').innerText();
  const box = await card.boundingBox();
  const bounds = await week.boundingBox();
  const scrollTop = () => week.evaluate(el => el.scrollTop);
  const before = await scrollTop();
  await page.mouse.move(box.x + box.width / 2, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height - 8);
  await expect.poll(scrollTop).toBeGreaterThan(before + 20);
  await page.mouse.move(bounds.x + bounds.width - 8, bounds.y + bounds.height / 2);
  await expect(header).not.toHaveAttribute('data-week-header', originalWeek);
  const target = activeWeek.locator('[data-week-header]').nth(3);
  const targetDate = await target.getAttribute('data-week-header');
  const x = await target.evaluate(el => {
    const scroller = el.closest('.calendar-week-view');
    const ruler = scroller.querySelector('[data-week-ruler]');
    return ruler.getBoundingClientRect().right - scroller.scrollLeft + el.offsetLeft + el.offsetWidth / 2;
  });
  await page.mouse.move(x, bounds.y + bounds.height / 2);
  await page.mouse.up();
  const moved = week.locator(`[data-date-str="${targetDate}"] .task-block`)
    .filter({ has: page.getByText(label, { exact: true }) });
  await expect(moved.locator('.schedule-block-duration')).toHaveText(duration);
});

for (const paged of [false, true]) {
  test(`dragging a schedule scrolls and pages the desktop month before drop (${paged ? 'paged' : 'continuous'})`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-16T12:00:00'));
    await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
    await page.goto('/');
    await expect(page.locator('#global-loader')).toBeHidden();
    if (paged) await page.getByRole('button', { name: '切换月历排布' }).click();
    const month = page.locator('[data-calendar-scroller]');
    await expect(month.locator('[data-calendar-weekdays]')).toHaveCount(paged ? 0 : 1);
    const card = month.locator('[data-date="2026-10-16"] [data-month-schedule]').first();
    await card.scrollIntoViewIfNeeded();
    await month.evaluate(el => { el.scrollTop = Math.min(el.scrollTop, Math.max(0, el.scrollHeight - el.clientHeight - 90)); });
    const title = await card.locator('.font-bold').innerText();
    const time = await card.locator('.font-mono').innerText();
    const cardBox = await card.boundingBox();
    const bounds = await month.boundingBox();
    const scrollTop = () => month.evaluate(el => el.scrollTop);
    const before = await scrollTop();
    await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height - 6, { steps: 5 });
    await page.mouse.move(bounds.x + bounds.width / 2 + 1, bounds.y + bounds.height - 6);
    await expect.poll(scrollTop).toBeGreaterThan(before + 10);
    const middle = bounds.y + bounds.height / 2;
    await page.mouse.move(bounds.x + bounds.width - 6, middle);
    await page.mouse.move(bounds.x + bounds.width - 5, middle);
    await expect(page.locator('.mobile-header-nav')).toContainText('2026年 11月');
    const center = bounds.x + bounds.width / 2;
    await page.mouse.move(center, middle);
    if (paged) await expect(month.locator('[data-date="2026-10-16"]')).toHaveCount(0);
    const stableDateAtPointer = () => page.evaluate(async ({ x, y }) => {
      const date = () => document.elementFromPoint(x, y)?.closest('[data-date]')?.dataset.date;
      const before = date();
      for (let frame = 0; frame < 6; frame++) {
        await new Promise(requestAnimationFrame);
        if (date() !== before) return '';
      }
      return before;
    }, { x: center + 1, y: middle });
    await expect.poll(stableDateAtPointer).toMatch(/^2026-11-/);
    const targetDate = await stableDateAtPointer();
    await page.mouse.move(center + 1, middle, { steps: 2 });
    await page.mouse.up();
    const moved = month.locator(`[data-date="${targetDate}"] [data-month-schedule]`)
      .filter({ has: page.getByText(title, { exact: true }) });
    await expect(moved.locator('.font-mono')).toHaveText(time);
  });
}
