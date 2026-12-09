import { expect, test } from '@playwright/test';

test('desktop TrackList can stay alongside the calendar and follow the selected booking', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {};
    localStorage.setItem('musche_tour_seen', '1');
    if (localStorage.getItem('v11_data')) return;
    const sessionId = 'S_DEFAULT';
    const standard = { sessionId, projectId: 'P', instrumentId: 'I', musicDuration: '01:00', estDuration: '00:20:00' };
    localStorage.setItem('v9_data', JSON.stringify({
      settings: {
        sessions: [{ id: sessionId, name: 'Desk session' }, { id: 'S_OTHER', name: 'Other session' }],
        musicians: [{ id: 'A', name: 'Player Alpha' }, { id: 'B', name: 'Player Beta' }],
        projects: [{ id: 'P', name: 'Desk project' }],
        instruments: [{ id: 'I', name: 'Violin' }],
      },
      pool: [
        { ...standard, id: 'TRACK-A', musicianId: 'A' },
        { ...standard, id: 'TRACK-B', musicianId: 'B', workflowStatus: { rec: 'completed' } },
      ],
      tasks: [
        { ...standard, scheduleId: 'BOOKING-A', templateId: 'TRACK-A', stage: 'rec', musicianId: 'A', date: '2026-11-24', startTime: '10:00', estDuration: '01:00:00', studioId: 'STUDIO_A' },
        { ...standard, scheduleId: 'BOOKING-B', templateId: 'TRACK-B', stage: 'rec', musicianId: 'B', date: '2026-11-24', startTime: '11:00', studioId: 'STUDIO_A' },
      ],
    }));
  });

  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  await expect(page.locator('.desktop-save-status')).toContainText('仅本机');
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  const card = time => week.locator('.task-block').filter({ has: page.locator('[data-schedule-start]').filter({ hasText: time }) });
  const scheduled = page.locator('[data-stat-id="A"]');
  const completed = page.locator('[data-stat-id="B"]');
  await expect(scheduled.getByText('已排', { exact: true })).toHaveClass(/\bbg-blue-500\/10\b/);
  await expect(completed.getByText('完成', { exact: true })).toHaveClass(/\bbg-green-700\b/);
  await expect(scheduled).toHaveCSS('--status-color', '#3b82f6');
  await expect(completed).toHaveCSS('--status-color', '#34c759');
  await expect(card('10:00')).toHaveCSS('--task-border', '#3b82f6');
  await expect(card('11:00')).toHaveCSS('--task-border', '#34c759');
  await card('10:00').dblclick();
  const modal = page.getByRole('dialog', { name: 'TrackList' });
  await expect(modal.getByRole('heading', { name: 'Player Alpha' })).toBeVisible();
  await modal.getByRole('button', { name: '固定到右侧' }).click();

  const panel = page.locator('#desktop-track-list-slot').getByRole('region', { name: 'TrackList' });
  await expect(panel.locator('#track-item-TRACK-A')).toBeVisible();
  await expect(modal).toHaveCount(0);
  await card('11:00').click();
  await expect(panel.getByRole('heading', { name: 'Player Beta' })).toBeVisible();
  await expect(panel.locator('#track-item-TRACK-B')).toBeVisible();

  const localWrites = await page.evaluateHandle(() => {
    const writes = [];
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'v11_data') writes.push(key);
      return setItem.call(this, key, value);
    };
    return writes;
  });
  await card('10:00').click();
  await expect(panel.getByRole('heading', { name: 'Player Alpha' })).toBeVisible();
  await card('11:00').click();
  await expect(panel.getByRole('heading', { name: 'Player Beta' })).toBeVisible();
  expect(await localWrites.jsonValue()).toEqual([]);

  await panel.getByRole('button', { name: '关闭 TrackList' }).click();
  await card('10:00').dblclick();
  await expect(panel.getByRole('heading', { name: 'Player Alpha' })).toBeVisible();

  await panel.locator('#track-item-TRACK-A button[title^="拆分任务"]').click();
  await page.getByRole('button', { name: '确认拆分' }).click();
  await expect(panel.locator('#sec-divider--1')).toHaveText('待排期');
  await expect(panel.locator('#sec-divider--1 + .track-card').getByTitle('已拆分 · Part 2')).toBeVisible();
  await expect(week.locator('.task-block')).toHaveCount(2);
  await panel.getByRole('button', { name: '关闭 TrackList' }).click();
  await card('10:00').dblclick();
  await expect(panel.getByTitle('已拆分 · Part 2')).toBeVisible();
  await page.keyboard.press('Meta+z');
  await expect(panel.getByTitle('已拆分 · Part 2')).toHaveCount(0);

  const original = card('10:00');
  const guide = week.locator('.schedule-split-guide');
  await original.hover();
  await expect(original).toHaveCSS('cursor', 'grab');
  await expect(guide).toHaveCount(0);
  await page.keyboard.down('Meta');
  await expect(original).toHaveCSS('cursor', /scissors-cursor\.png/);
  await expect(guide).toHaveText('10:30');
  await expect(guide).toHaveCSS('border-top-style', 'dashed');

  const { width, height } = await original.boundingBox();
  const position = fraction => ({ x: width / 2, y: height * fraction });
  await original.hover({ position: position(0.72) });
  await expect(guide).toHaveText('10:45');
  await original.hover({ position: position(0.22) });
  await expect(guide).toHaveText('10:15');
  const cardBounds = await original.boundingBox();
  const guideBounds = await guide.boundingBox();
  expect(Math.abs(guideBounds.y - (cardBounds.y + cardBounds.height / 4))).toBeLessThan(1);

  await page.keyboard.up('Meta');
  await expect(original).toHaveCSS('cursor', 'grab');
  await expect(guide).toHaveCount(0);
  await page.keyboard.down('Meta');
  await panel.getByRole('heading', { name: 'Player Alpha' }).hover();
  await expect(guide).toHaveCount(0);
  await original.hover({ position: position(0.22) });
  await expect(guide).toHaveText('10:15');
  await original.dblclick({ modifiers: ['Meta'], position: position(0.22) });
  await page.keyboard.up('Meta');
  await expect(card('10:15')).toBeVisible();
  await expect(panel.locator('#sec-divider-0')).toContainText('10:00–10:15');
  await expect(panel.locator('#sec-divider-1')).toContainText('10:15–11:00');
  await expect(panel.locator('#track-item-TRACK-A')).toBeVisible();

  await card('10:15').click();
  const track = panel.locator('#track-item-TRACK-A');
  const dividerBox = await panel.locator('#sec-divider-1').boundingBox();
  const trackBox = await track.boundingBox();
  await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + dividerBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(trackBox.x + trackBox.width / 2, trackBox.y - 12, { steps: 12 });
  await page.mouse.up();
  await expect(panel.locator('#sec-divider-1 + #track-item-TRACK-A')).toBeVisible();

  await panel.getByRole('button', { name: '删除日程块', exact: true }).click();
  await expect(card('10:15')).toHaveCount(0);
  await expect(panel.locator('#sec-divider-0 + #track-item-TRACK-A')).toBeVisible();
  await expect(panel.locator('#sec-divider-1')).toHaveCount(0);

  await page.keyboard.press('Meta+z');
  await expect(card('10:15')).toBeVisible();
  await expect(panel.locator('#sec-divider-1 + #track-item-TRACK-A')).toBeVisible();
  await page.keyboard.press('Meta+Shift+z');
  await expect(card('10:15')).toHaveCount(0);
  await expect(panel.locator('#sec-divider-0 + #track-item-TRACK-A')).toBeVisible();

  await track.locator('button[title^="拆分任务"]').click();
  await page.getByRole('button', { name: '确认拆分' }).click();
  await expect(panel.locator('.split-part-badge')).toHaveCount(2);
  await card('10:15').click();
  await page.keyboard.press('Backspace');
  await expect(card('10:15')).toHaveCount(0);
  await expect(panel.locator('.track-card')).toHaveCount(1);
  await expect(panel.locator('.split-part-badge')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    const snapshot = JSON.parse(localStorage.getItem('v11_data'));
    const track = snapshot.pool.find(item => item.id === 'TRACK-A');
    const rec = snapshot.settings.workflow.allocations.find(allocation => allocation.partId.endsWith(':TRACK-A'));
    return [track.musicDuration, rec.scheduleId];
  })).toEqual(['00:01:00', 'BOOKING-A']);

  await panel.getByRole('button', { name: '改为弹窗' }).click();
  await expect(modal.getByRole('heading', { name: 'Player Alpha' })).toBeVisible();
  await modal.getByRole('button', { name: '固定到右侧' }).click();
  await expect(panel).toBeVisible();
  await page.getByRole('button', { name: /Desk session/ }).click();
  await page.getByText('Other session', { exact: true }).click();
  await expect(page.getByRole('button', { name: /Other session/ })).toBeVisible();
  await expect(panel).toHaveCount(0);
});
