import { test, expect } from '@playwright/test';

async function openStatusFixture(page) {
  await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
  await page.addInitScript(() => {
    localStorage.setItem('musche_tour_seen', '1');
    const common = { projectId: 'P', instrumentId: 'I', musicDuration: '00:03:00', estDuration: '01:00:00' };
    localStorage.setItem('v9_data', JSON.stringify({
      settings: {
        sessions: [{ id: 'S_DEFAULT', name: 'Test session' }],
        musicians: [{ id: 'A', name: 'Player A', roles: ['musician', 'editor'] }, { id: 'B', name: 'Player B' }],
        projects: [{ id: 'P', name: 'Test project' }],
        instruments: [{ id: 'I', name: 'Test instrument' }],
      },
      pool: [
        { ...common, id: 'T_A', name: 'Track A', musicianId: 'A', editorId: 'A', workflowStatus: { rec: 'completed', edit: 'in-progress' } },
        { ...common, id: 'T_B', name: 'Track B', musicianId: 'B' },
      ],
      tasks: [
        { ...common, scheduleId: 'A_REC', templateId: 'T_A', musicianId: 'A', stage: 'rec', date: '2026-11-24', startTime: '10:00' },
        { ...common, scheduleId: 'B_REC', templateId: 'T_B', musicianId: 'B', stage: 'rec', date: '2026-11-24', startTime: '12:00' },
        { ...common, scheduleId: 'A_EDIT', templateId: 'T_A', editorId: 'A', stage: 'edit', date: '2026-11-24', startTime: '14:00' },
      ],
    }));
  });
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
}

test('calendar blocks use the sidebar status colors in month and week', async ({ page }) => {
  await openStatusFixture(page);
  const sidebar = page.locator('#sidebar');
  const stripe = id => sidebar.locator(`[data-stat-id="${id}"]`).getByTitle('点击跳转到日程');
  const month = page.locator('.calendar-month-view');
  const chip = time => month.locator('[data-month-schedule]').filter({ has: page.getByText(time, { exact: true }) });
  const blue = 'rgb(59, 130, 246)';
  const green = 'rgb(52, 199, 89)';
  const orange = 'rgb(245, 158, 11)';

  await expect(stripe('A')).toHaveCSS('background-color', green);
  await expect(stripe('B')).toHaveCSS('background-color', blue);
  await expect(chip('10:00')).toHaveCSS('background-color', green);
  await expect(chip('12:00')).toHaveCSS('background-color', blue);
  await chip('10:00').click();
  await expect(chip('10:00')).toHaveCSS('outline-color', 'rgba(0, 0, 0, 0.55)');

  await page.getByRole('button', { name: '切换月历排布' }).click();
  await expect(month.locator('[data-month-page]')).toHaveCount(1);
  await expect(chip('10:00')).toHaveCSS('background-color', green);
  await expect(chip('12:00')).toHaveCSS('background-color', blue);
  await chip('12:00').click();
  await expect(chip('12:00')).toHaveCSS('outline-color', 'rgba(0, 0, 0, 0.55)');
  await expect(chip('12:00')).toHaveCSS('animation-name', 'none');
  await sidebar.getByRole('button', { name: /\bEDIT$/ }).click();
  await expect(sidebar.locator('[data-stat-id="A"]')).toHaveCount(1);
  await expect(stripe('A')).toHaveCSS('background-color', orange);
  await expect(chip('14:00')).toHaveCSS('background-color', orange);
  await expect(chip('10:00')).toHaveClass(/is-ghost/);

  await page.locator('#tour-view-switch').click();
  const editBlock = page.locator('.calendar-week-view .task-block')
    .filter({ has: page.getByText('14:00', { exact: true }) });
  await expect(editBlock).toHaveCSS('border-left-color', orange);
  await stripe('A').click();
  await expect(editBlock).toHaveClass(/is-flashing/);
  await expect(editBlock).toHaveCSS('animation-name', 'none');
  await expect(editBlock).toHaveCSS('outline-color', orange);
});

test('task pool status filters compose with search and sorting without hiding bookings', async ({ page }) => {
  await openStatusFixture(page);
  const sidebar = page.locator('#sidebar');
  const rows = sidebar.locator('[data-stat-id]');
  const completed = sidebar.locator('[data-stat-id="A"]');
  const scheduled = sidebar.locator('[data-stat-id="B"]');
  const filter = sidebar.getByRole('button', { name: '筛选任务池' });
  const menu = sidebar.getByRole('group', { name: '任务池筛选' });
  const search = page.getByPlaceholder('Search...');
  await expect(rows).toHaveCount(2);
  await completed.getByText('Player A', { exact: true }).click();
  await completed.locator('[data-pool-item-id="T_A"]').click();
  await expect(completed.locator('[data-pool-item-id="T_A"]')).toHaveClass(/bg-blue-50/);

  await filter.click();
  await expect(menu.getByRole('button', { name: '清除全部', exact: true })).toBeDisabled();
  await menu.getByRole('button', { name: '已排', exact: true }).click();
  await expect(scheduled).toBeVisible();
  await expect(completed).toHaveCount(0);
  await expect(page.locator('.calendar-month-view [data-month-schedule]').filter({
    has: page.getByText('10:00', { exact: true }),
  })).toBeVisible();

  await menu.getByRole('button', { name: '已完成', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(completed.locator('[data-pool-item-id="T_A"]')).not.toHaveClass(/bg-blue-50/);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(filter).toBeFocused();
  await sidebar.getByRole('button', { name: /^name$/i }).click();
  await expect(rows.first()).toHaveAttribute('data-stat-id', 'A');
  await sidebar.getByRole('button', { name: /^name$/i }).click();
  await expect(rows.first()).toHaveAttribute('data-stat-id', 'B');

  await search.fill('Player B');
  await expect(rows).toHaveCount(1);
  await expect(scheduled).toBeVisible();
  await search.clear();

  await sidebar.getByRole('button', { name: /\bEDIT$/ }).click();
  await expect(rows).toHaveCount(0);
  await expect(sidebar.getByText('没有符合筛选条件的任务')).toBeVisible();
  await sidebar.getByRole('button', { name: '清除筛选' }).click();
  await expect(completed).toBeVisible();
  await expect(filter).toHaveText('筛选');
});

test('EDIT resources match on the same task and keep partial groups out of aggregate dragging', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('musche_tour_seen', '1');
    const common = { sessionId: 'S_DEFAULT', projectId: 'P', editorId: 'E', musicDuration: '00:03:00' };
    localStorage.setItem('v9_data', JSON.stringify({
      settings: {
        sessions: [{ id: 'S_DEFAULT', name: 'Editing session' }],
        musicians: [
          { id: 'A', name: '甲演奏员 Alice', roles: ['musician'] },
          { id: 'B', name: '乙演奏员 Bob', roles: ['musician'] },
          { id: 'E', name: 'Editor E', roles: ['editor'] },
        ],
        projects: [{ id: 'P', name: 'Test project' }],
        instruments: [{ id: 'ERHU', name: '二胡 Erhu' }, { id: 'VIOLIN', name: '小提琴 Violin' }],
      },
      pool: [
        { ...common, id: 'A_ERHU', musicianId: 'A', instrumentId: 'ERHU' },
        { ...common, id: 'B_VIOLIN', musicianId: 'B', instrumentId: 'VIOLIN' },
      ],
      tasks: [],
    }));
  });
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  const sidebar = page.locator('#sidebar');
  await sidebar.getByRole('button', { name: /\bEDIT$/ }).click();
  const card = sidebar.locator('[data-stat-id="E"]');
  await card.getByText('Editor E', { exact: true }).click();
  await expect(card.locator('[data-pool-item-id]')).toHaveCount(2);
  await expect(card).toHaveAttribute('draggable', 'true');

  await sidebar.getByRole('button', { name: '筛选任务池' }).click();
  const menu = sidebar.getByRole('group', { name: '任务池筛选' });
  const musicianTab = menu.getByRole('tab', { name: '演奏员', exact: true });
  await menu.getByRole('tab', { name: '状态', exact: true }).press('ArrowRight');
  await expect(musicianTab).toBeFocused();
  const searchMusician = menu.getByRole('searchbox', { name: '搜索演奏员' });
  await searchMusician.fill('alice');
  await expect(menu.getByRole('button', { name: /Bob/ })).toHaveCount(0);
  await menu.getByRole('button', { name: /Alice/ }).click();
  await expect(card.locator('[data-pool-item-id="A_ERHU"]')).toBeVisible();
  await expect(card.locator('[data-pool-item-id="B_VIOLIN"]')).toHaveCount(0);
  await expect(card.getByText('1 / 2 项')).toBeVisible();
  await expect(card).toHaveAttribute('draggable', 'false');

  await menu.getByRole('tab', { name: '乐器', exact: true }).click();
  const searchInstrument = menu.getByRole('searchbox', { name: '搜索乐器' });
  await searchInstrument.fill('violin');
  await menu.getByRole('button', { name: /Violin/ }).click();
  await expect(card).toHaveCount(0);
  await searchInstrument.clear();
  await menu.getByRole('button', { name: /Erhu/ }).click();
  await expect(card.locator('[data-pool-item-id]')).toHaveCount(1);
  await menu.getByRole('tab', { name: '状态', exact: true }).click();
  await menu.getByRole('button', { name: '已完成', exact: true }).click();
  await expect(card).toHaveCount(0);
  await menu.getByRole('button', { name: '未排期', exact: true }).click();
  await expect(card.locator('[data-pool-item-id="A_ERHU"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await sidebar.getByRole('button', { name: /移除.*Alice/ }).click();
  await expect(card.locator('[data-pool-item-id]')).toHaveCount(2);
  await sidebar.getByRole('button', { name: '筛选任务池' }).click();
  await menu.getByRole('button', { name: '清除全部', exact: true }).click();
  await expect(sidebar.getByRole('button', { name: /^移除 / })).toHaveCount(0);
  await expect(card).toHaveAttribute('draggable', 'true');
});

for (const colorScheme of ['light', 'dark']) {
  test(`week schedule blocks stay flat when selected in ${colorScheme} mode`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
    await page.goto('/');
    await expect(page.locator('#global-loader')).toBeHidden();
    await page.locator('#tour-view-switch').click();
    const card = page.locator('.calendar-week-view .task-block').first();
    await expect(card).toHaveCSS('box-shadow', 'none');
    await expect(card).toHaveCSS('border-left-width', '3px');
    await expect(card).toHaveCSS('border-radius', '4px');
    await card.click();
    await expect(card).toHaveClass(/is-selected/);
    await expect(card).toHaveCSS('outline-offset', '-1px');
    await expect(card).toHaveCSS('box-shadow', 'none');
  });
}

test('schedule cards adapt to their own width and height without clipping visible text', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  await page.locator('#tour-view-switch').click();
  const card = page.locator('.calendar-week-view .task-block').first();
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('title', /Musician A.*10:00/);
  for (const size of [
    { width: 220, height: 90, duration: true, time: true },
    { width: 220, height: 44, duration: false, time: true },
    { width: 220, height: 28, duration: false, time: true },
    { width: 85, height: 90, duration: false, time: true },
    { width: 85, height: 28, duration: false, time: false },
    { width: 220, height: 20, duration: false, time: false, marker: true },
  ]) {
    await card.evaluate((element, size) => {
      element.style.width = `${size.width}px`;
      element.style.height = `${size.height}px`;
      element.querySelector('.schedule-block-title').textContent = '钱军 Jun Qian 很长的姓名';
    }, size);
    const title = card.locator('.schedule-block-title');
    await expect(title).toBeVisible({ visible: !size.marker });
    await expect(card.locator('.schedule-block-duration')).toBeVisible({ visible: size.duration });
    await expect(card.locator('.schedule-block-start')).toBeVisible({ visible: size.time });
    const layout = await card.evaluate(element => {
      const content = element.querySelector('.schedule-block-content').getBoundingClientRect();
      return [...element.querySelectorAll('.schedule-block-title, .schedule-block-start, .schedule-block-duration')]
        .filter(child => child.getClientRects().length)
        .map(child => {
          const rect = child.getBoundingClientRect();
          return { fits: rect.top >= content.top - 1 && rect.bottom <= content.bottom + 1 && rect.right <= content.right + 1, textFitsHeight: child.clientHeight >= parseFloat(getComputedStyle(child).lineHeight) };
        });
    });
    expect(layout.every(item => item.fits && item.textFitsHeight), JSON.stringify(size)).toBe(true);
  }
  await page.screenshot({ path: 'test-results/schedule-card-compact.png' });
});
