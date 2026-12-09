import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const backup = {
  settings: {
    sessions: [{ id: 'S1', name: 'Archive session' }, { id: 'S2', name: 'Active session' }],
    lastSessionId: 'S2',
  },
  pool: [],
  tasks: [{
    sessionId: 'S1', scheduleId: 'ARCHIVE-EVENT', date: '2026-11-24', startTime: '11:00',
    estDuration: '00:30:00', isCalendarEvent: true, calendarTitle: 'Keep this booking',
  }],
};

test('an incomplete backup leaves the current schedule and its booking intact', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
  await page.goto('/');
  const archived = { ...backup, settings: { ...backup.settings, lastSessionId: 'S1' } };
  await page.locator('#json-upload').setInputFiles({
    name: 'original.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(archived)),
  });
  await expect(page.getByText('导入成功', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '我知道了' }).click();
  await expect(page.locator('#tour-session-select').getByText('Archive session')).toBeVisible();
  await page.locator('#json-upload').setInputFiles({
    name: 'truncated.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ settings: backup.settings })),
  });
  await expect(page.getByText('导入失败', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '我知道了' }).click();
  await expect(page.locator('#tour-session-select').getByText('Archive session')).toBeVisible();
  const booking = await page.evaluate(() => JSON.parse(localStorage.getItem('v11_data')).tasks[0].scheduleId);
  expect(booking).toBe('ARCHIVE-EVENT');
});

test('export shows filter tiles and keeps choices outside a search', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  const projects = [
    { id: 'P1', name: 'Alpha score', group: 'Scores' },
    { id: 'P2', name: 'Beta score', group: 'Scores' },
  ];
  const additional = Array.from({ length: 30 }, (_, i) => ({ id: `extra-${i}`, name: `Spare score ${i + 1}`, group: 'Scores' }));
  const pool = projects.map((project, i) => ({ id: `T${i}`, projectId: project.id, sessionId: 'S2',
    instrumentId: 'I', musicianId: 'M', musicDuration: '01:00' }));
  const source = {
    ...backup, pool: [...pool, ...additional.map(project => ({ ...pool[0], id: `task-${project.id}`, projectId: project.id }))],
    settings: { ...backup.settings, projects: [...projects, ...additional],
      instruments: [{ id: 'I', name: 'Violin', group: 'Strings' }],
      musicians: [{ id: 'M', name: 'Session player', group: 'Players' }] },
    tasks: [...backup.tasks, ...pool.map((item, i) => ({ ...item, scheduleId: `B${i}`, templateId: item.id,
      stage: 'rec', date: '2026-11-24', startTime: `1${i}:00`, estDuration: '00:30:00' }))],
  };
  await page.locator('#json-upload').setInputFiles({
    name: 'sessions.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(source)),
  });
  await expect(page.getByText('导入成功', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '我知道了' }).click();
  await expect(page.locator('#tour-session-select').getByText('Active session')).toBeVisible();

  const menu = page.getByRole('button', { name: '打开菜单' });
  await menu.click();
  await page.getByRole('button', { name: '设置选项' }).click();
  await expect(page.getByText('Preferences', { exact: true })).toBeVisible();
  await expect(page.locator('input[accept=".csv"]')).toHaveCount(0);
  await expect(page.getByText('CSV Data Import')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.locator('#tour-new-task').click();
  const taskForm = page.locator('.modal-window').filter({ has: page.getByRole('heading', { name: '添加新任务' }) });
  await taskForm.getByRole('button', { name: /Project/ }).click();
  await expect(taskForm.locator('.grouped-options').getByRole('button', { name: 'Scores' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(taskForm).toBeHidden();

  await menu.click();
  await page.getByRole('button', { name: '导出表格 (Excel)' }).click();
  const dialog = page.locator('[role="dialog"][aria-label="导出表格"]');
  const projectFilter = dialog.locator('[data-export-filter="projects"]');
  const search = projectFilter.getByRole('searchbox', { name: '搜索项目' });
  await expect(search).toBeVisible();
  const alpha = projectFilter.getByRole('button', { name: 'Alpha score', exact: true });
  const beta = projectFilter.getByRole('button', { name: 'Beta score', exact: true });
  await expect(alpha).toBeVisible();
  await expect(beta).toBeVisible();
  await expect(alpha).toHaveAttribute('aria-pressed', 'false');
  expect(await alpha.evaluate(element => Math.abs(element.offsetTop -
    element.nextElementSibling.offsetTop))).toBe(0);
  const tiles = projectFilter.locator('.custom-scrollbar');
  await projectFilter.getByRole('button', { name: 'Spare score 30', exact: true }).scrollIntoViewIfNeeded();
  expect(await tiles.evaluate(element => element.scrollTop)).toBeGreaterThan(0);

  await search.fill('Alpha');
  await alpha.click();
  await expect(alpha).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByText(/共\s*1\s*条数据/)).toBeVisible();
  await search.fill('Beta');
  await projectFilter.getByRole('button', { name: '全选', exact: true }).click();
  await expect(dialog.getByText(/共\s*2\s*条数据/)).toBeVisible();
  await projectFilter.getByRole('button', { name: '取消全选', exact: true }).click();
  await expect(dialog.getByText(/共\s*1\s*条数据/)).toBeVisible();
  await search.fill('no matching project');
  await expect(projectFilter.getByRole('button', { name: '全选', exact: true })).toBeDisabled();
  await search.clear();
  await expect(alpha).toHaveAttribute('aria-pressed', 'true');
  await expect(beta).toHaveAttribute('aria-pressed', 'false');

  await page.setViewportSize({ width: 900, height: 580 });
  const musician = dialog.getByRole('button', { name: 'Session player', exact: true });
  await musician.click();
  await expect(musician).toHaveAttribute('aria-pressed', 'true');
  const instrument = dialog.getByRole('button', { name: 'Strings · Violin', exact: true });
  await instrument.click();
  await expect(instrument).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.getByText(/共\s*1\s*条数据/)).toBeVisible();

  await dialog.getByRole('button', { name: '导出 Excel', exact: true }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '确定', exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/\.xlsx$/);
});

test('undo and redo restore the selected session, and ICS downloads just that session', async ({ page }) => {
  const archive = backup.tasks[0];
  const original = { ...backup, settings: { ...backup.settings, lastSessionId: 'S1', oldOnly: 'local' } };
  const imported = {
    ...backup,
    settings: { ...backup.settings, newOnly: 'imported' },
    tasks: [archive, { ...archive, sessionId: 'S2', calendarTitle: 'Only this booking should export' }],
  };
  await page.addInitScript(snapshot => {
    localStorage.setItem('musche_tour_seen', '1');
    if (!localStorage.getItem('v11_data')) localStorage.setItem('v9_data', JSON.stringify(snapshot));
  }, original);
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  const session = page.locator('#tour-session-select');
  await expect(session.getByText('Archive session')).toBeVisible();

  await page.locator('#json-upload').setInputFiles({
    name: 'recovered.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(imported)),
  });
  await page.getByRole('button', { name: '我知道了' }).click();
  await expect(session.getByText('Active session')).toBeVisible();
  const savedPreferences = () => page.evaluate(() => {
    const { lastSessionId, oldOnly, newOnly } = JSON.parse(localStorage.getItem('v11_data')).settings;
    return [lastSessionId, oldOnly ?? null, newOnly ?? null];
  });

  await page.locator('header button:has(.fa-rotate-left):visible').click();
  await expect(session.getByText('Archive session')).toBeVisible();
  await expect.poll(savedPreferences).toEqual(['S1', 'local', null]);
  await page.locator('header button:has(.fa-rotate-right):visible').click();
  await expect(session.getByText('Active session')).toBeVisible();
  await expect.poll(savedPreferences).toEqual(['S2', null, 'imported']);

  await page.getByRole('button', { name: '打开菜单' }).click();
  await page.getByRole('button', { name: '导出 ICS 日历' }).click();
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: '确定', exact: true }).click();
  const download = await pending;
  const content = await readFile(await download.path(), 'utf8');
  expect(content).toContain('SUMMARY:Only this booking should export');
  expect(content).not.toContain('SUMMARY:Keep this booking');
  expect(content).toContain('UID:S2/ARCHIVE-EVENT@musche');
});
