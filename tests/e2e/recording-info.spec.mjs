import { test, expect } from '@playwright/test';

const externalStyles = /^https:\/\/(fonts\.googleapis\.com|cdnjs\.cloudflare\.com)\//;

async function openApp(page) {
  await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
}

test('a TrackList clock edit can be undone immediately and redone', async ({ page }) => {
  await openApp(page);
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  await week.locator('.task-block').first().dblclick();
  const clock = page.locator('.track-list-modal .track-card').first().getByLabel('开始时间');
  const original = await clock.inputValue();
  const value = original === '10:10' ? '10:20' : '10:10';
  await clock.fill(value);
  await clock.blur();
  await page.keyboard.press('Control+z');
  await expect(clock).toHaveValue(original);
  await page.keyboard.press('Control+Shift+z');
  await expect(clock).toHaveValue(value);
});

test('TrackList saves actual time and shows split parts throughout the schedule', async ({ page, browser }) => {
  await page.route(externalStyles, route => route.abort());
  await openApp(page);
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  await week.locator('.task-block').first().dblclick();

  const trackList = page.locator('.track-list-modal');
  const track = trackList.locator('.track-card').first();
  await expect(trackList.getByRole('button', { name: /返工/ })).toHaveCount(0);
  await expect(trackList.getByLabel('选择工作记录')).toHaveCount(0);
  await expect(trackList.getByLabel('工作记录日期')).toHaveCount(0);
  await expect(track.getByLabel('开始时间')).toBeVisible();
  await expect(track.getByLabel('结束时间')).toBeVisible();
  const duration = track.getByRole('textbox', { name: '本次实际耗时' });
  await duration.fill('00:12:00');
  await duration.blur();
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('v11_data'));
    const log = saved?.settings.workflow.workLogs.find(row =>
      row.stage === 'rec' && !row.voided && row.actualDuration === '00:12:00');
    const schedule = saved?.tasks.find(task => task.scheduleId === log?.scheduleId);
    return Boolean(log?.date && log.date === schedule?.date);
  })).toBe(true);

  await track.getByTitle('拆分任务：录了一半，剩下的下次录').click();
  await page.getByRole('button', { name: '确认拆分', exact: true }).click();
  await expect(trackList.getByTitle('已拆分 · Part 1')).toBeVisible();
  await expect(trackList.getByTitle('已拆分 · Part 2')).toBeVisible();
  await expect(duration).toHaveValue('00:12:00');
  await expect(trackList.getByRole('button', { name: /返工/ })).toHaveCount(0);

  await page.keyboard.press('Escape');
  await expect(trackList).toBeHidden();
  const splitMarker = { name: '包含拆分曲目', exact: true };
  await expect(week.getByRole('img', splitMarker)).toHaveCount(2);
  const sidebar = page.locator('#sidebar');
  await sidebar.getByText('Musician A', { exact: true }).click();
  await expect(sidebar.getByTitle('已拆分 · Part 1')).toBeVisible();
  await expect(sidebar.getByTitle('已拆分 · Part 2')).toBeVisible();
  await page.locator('#tour-view-switch').click();
  await expect(page.locator('.calendar-month-view').getByRole('img', splitMarker)).toHaveCount(2);
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    storageState: await page.context().storageState(),
  });
  try {
    await mobile.route(externalStyles, route => route.abort());
    await mobile.goto(page.url());
    await expect(mobile.locator('#global-loader')).toBeHidden();
    const day = mobile.locator('.mc-month-day').filter({ has: mobile.locator('.mc-split-day-marker') });
    await expect(day).toHaveAccessibleName(/包含拆分曲目/);
    await expect(day.locator('.mc-split-day-marker')).toBeVisible();
    await day.click();
    await expect(mobile.locator('.mc-calendar')).toHaveAttribute('data-mode', 'multiday');
    await expect(mobile.locator('[data-active-date]').getByRole('button', { name: /包含拆分曲目/ })).toHaveCount(2);
  } finally {
    await mobile.close();
  }
});

test('Recording Info saves multiple names in each field and uses slash-separated Credits', async ({ page }) => {
  await openApp(page);
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  await week.locator('.task-block').first().dblclick();
  const openInfo = page.getByTitle('填写录音信息 (Recording Info)', { exact: true });
  await openInfo.click();

  const modal = page.getByRole('dialog', { name: 'Recording Info' });
  const studio = modal.getByLabel('Recording Studio', { exact: true });
  for (const name of ['Studio One', 'Studio Two']) {
    await studio.fill(name);
    await modal.getByRole('button', { name: `创建「${name}」`, exact: true }).click();
  }
  await modal.getByRole('button', { name: '移除 Studio Two', exact: true }).click();
  await studio.click();
  await modal.getByRole('button', { name: 'Studio Two', exact: true }).click();

  const engineer = modal.getByLabel('Recording Engineer', { exact: true });
  await engineer.fill('Engineer One / Engineer Two / engineer one');
  await engineer.press('Enter');
  await modal.getByLabel('Recording Operator', { exact: true }).fill('Operator One，Operator Two');
  await modal.getByRole('button', { name: '添加 Recording Operator', exact: true }).click();
  await modal.getByLabel('Recording Assistant', { exact: true }).fill('Assistant One / Assistant Two');
  await modal.getByRole('button', { name: '保存', exact: true }).click();
  await expect(modal).toBeHidden();

  await openInfo.click();
  for (const [field, names] of Object.entries({
    studio: ['Studio One', 'Studio Two'],
    engineer: ['Engineer One', 'Engineer Two'],
    operator: ['Operator One', 'Operator Two'],
    assistant: ['Assistant One', 'Assistant Two'],
  })) {
    await expect(modal.locator(`[data-rec-info-field="${field}"] li > span`)).toHaveText(names);
  }
  await modal.getByRole('button', { name: '取消', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '打开菜单' }).click();
  await page.getByRole('button', { name: '导出 Credit' }).click();
  const credits = page.locator('.modal-window').filter({ has: page.getByRole('heading', { name: 'Project Credits' }) }).locator('textarea');
  const text = await credits.inputValue();
  expect(text).toContain('Recording Studio：Studio One / Studio Two');
  expect(text).toContain('Recording Engineer：Engineer One / Engineer Two');
  expect(text).toContain('Recording Operator：Operator One / Operator Two');
  expect(text).toContain('Recording Assistant：Assistant One / Assistant Two');
});

test('Credit stays in view when the top-left menu exceeds a short viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 380 });
  await openApp(page);
  await page.getByRole('button', { name: '打开菜单' }).click();
  const menu = page.locator('.menu-shortcuts-dropdown');
  const credit = menu.getByRole('button', { name: '导出 Credit' });
  await expect(credit).toBeInViewport({ ratio: 1 });
  const body = menu.locator('.menu-shortcuts-items');
  expect(await body.evaluate(el => el.scrollHeight > el.clientHeight && el.scrollTop === 0)).toBe(true);
  await credit.click();
  await expect(page.getByRole('heading', { name: 'Project Credits' })).toBeVisible();
});
