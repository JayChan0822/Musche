import { expect, test } from '@playwright/test';

const defaults = { projectId: 'P', musicianId: 'M', instrumentId: 'FL', musicDuration: '03:00', estDuration: '01:00:00', ratio: 20 };
const fixture = {
  settings: {
    sessions: [{ id: 'S_DEFAULT', name: 'Test session' }],
    projects: [{ id: 'P', name: 'Test project' }],
    musicians: [{ id: 'M', name: 'Test musician', defaultRatio: 20 }],
    instruments: [{ id: 'FL', name: 'Flute' }, { id: 'OB', name: 'Oboe' }],
  },
  pool: [{ ...defaults, id: 'DEFAULT-TITLE', name: 'Flute' }, { ...defaults, id: 'CUSTOM-TITLE', name: 'Opening Cue' }],
  tasks: [
    { ...defaults, scheduleId: 'BOOKING', templateId: 'DEFAULT-TITLE', stage: 'rec', date: '2026-11-24', startTime: '10:00' },
    { ...defaults, scheduleId: 'BOOKING-CUSTOM', templateId: 'CUSTOM-TITLE', stage: 'rec', date: '2026-11-24', startTime: '12:00' },
  ],
};

async function changePoolInstrument(page) {
  const musician = page.locator('#sidebar [data-stat-id="M"]');
  await musician.getByText('Test musician', { exact: true }).click();
  await musician.locator('[data-pool-item-id="DEFAULT-TITLE"]').getByText('Flute', { exact: true }).dblclick();
  const editor = page.locator('.modal-window').filter({ has: page.getByRole('heading', { name: 'Edit Event' }) });
  await editor.getByRole('button', { name: /Flute/ }).click();
  await editor.getByPlaceholder('搜索乐器...').fill('Oboe');
  await editor.getByText('Oboe', { exact: true }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(musician.getByText('Oboe', { exact: true })).toBeVisible();
  return musician;
}

test('editing the pool musician updates the existing calendar booking and keeps the linked track', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
  await page.addInitScript(snapshot => {
    localStorage.setItem('musche_tour_seen', '1');
    if (!localStorage.getItem('v11_data')) localStorage.setItem('v9_data', JSON.stringify(snapshot));
  }, {
    settings: { ...fixture.settings, musicians: [...fixture.settings.musicians, { id: 'NEW', name: 'Replacement player', defaultRatio: 20 }] },
    pool: [fixture.pool[0]],
    tasks: [{ scheduleId: 'BOOKING', stage: 'rec', musicianId: 'M', date: '2026-11-24', startTime: '10:00', estDuration: '01:00:00' }],
  });
  await page.goto('/');
  const player = page.locator('#sidebar [data-stat-id="M"]');
  await player.getByText('Test musician', { exact: true }).click();
  await player.locator('[data-pool-item-id="DEFAULT-TITLE"]').dblclick();
  const editor = page.locator('.modal-window').filter({ has: page.getByRole('heading', { name: 'Edit Event' }) });
  await editor.getByRole('button', { name: /REC 演奏员/ }).click();
  await editor.getByPlaceholder('搜索人员...').fill('Replacement player');
  await editor.getByText('Replacement player', { exact: true }).click();
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();

  const readBooking = () => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('v11_data'));
    const allocation = saved.settings.workflow.allocations.find(row => row.stage === 'rec');
    return { bookings: saved.tasks, linkedId: allocation?.scheduleId };
  });
  await expect.poll(readBooking).toEqual({ bookings: [expect.objectContaining({
    scheduleId: 'BOOKING', musicianId: 'NEW', date: '2026-11-24', startTime: '10:00', estDuration: '01:00:00',
  })], linkedId: 'BOOKING' });
  await page.reload();
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  await week.locator('.task-block').filter({ hasText: 'Replacement player' }).dblclick();
  await expect(page.locator('#track-item-DEFAULT-TITLE').getByText('Flute', { exact: true })).toBeVisible();
});

test('the task title follows the current instrument without adding a second label', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
  await page.addInitScript((snapshot) => {
    localStorage.setItem('musche_tour_seen', '1');
    if (!localStorage.getItem('v11_data')) localStorage.setItem('v9_data', JSON.stringify(snapshot));
  }, fixture);
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  const musician = await changePoolInstrument(page);

  await page.getByRole('button', { name: '资料库', exact: true }).click();
  const library = page.getByRole('dialog', { name: '资料库', exact: true });
  await library.getByRole('tab', { name: '乐器', exact: true }).click();
  await library.getByRole('button', { name: '全部展开', exact: true }).click();
  for (const [previous, next] of [['Oboe', 'English Horn'], ['Flute', 'Piccolo']]) {
    const field = library.locator(`input[title="${previous}"]`);
    await field.fill(next);
    await field.press('Tab');
    await expect(library.locator(`input[title="${next}"]`)).toHaveValue(next);
  }
  await library.getByRole('button', { name: '收起资料库' }).click();
  await expect(musician.getByText('English Horn', { exact: true })).toBeVisible();
  const existingTitle = musician.locator('[data-pool-item-id="CUSTOM-TITLE"]');
  await expect(existingTitle.getByText('Piccolo', { exact: true })).toBeVisible();
  await expect(existingTitle.getByText('Test project', { exact: true })).toBeVisible();
  await expect(existingTitle.getByText('Opening Cue', { exact: true })).toHaveCount(0);

  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('v11_data'));
    return [saved.pool.find(item => item.id === 'DEFAULT-TITLE').instrumentId, saved.tasks[0].instrumentId,
      saved.pool.find(item => item.id === 'CUSTOM-TITLE').name];
  })).toEqual(['OB', 'OB', 'Opening Cue']);
  await page.reload();
  await expect(page.locator('#global-loader')).toBeHidden();
  await musician.getByText('Test musician', { exact: true }).click();
  await expect(musician.getByText('English Horn', { exact: true })).toBeVisible();
  await expect(existingTitle.getByText('Piccolo', { exact: true })).toBeVisible();
  await page.locator('#tour-view-switch').click();
  const week = page.locator('.calendar-week-view');
  await expect(week).toHaveCSS('opacity', '1');
  await week.locator('.task-block').filter({ has: page.locator('[data-schedule-start]').filter({ hasText: /^10:00$/ }) }).dblclick();
  await expect(page.locator('#track-item-DEFAULT-TITLE').getByText('English Horn', { exact: true })).toBeVisible();
  const bookedTrack = page.locator('#track-item-CUSTOM-TITLE');
  await expect(bookedTrack.getByText('Piccolo', { exact: true })).toBeVisible();
  await expect(bookedTrack.getByText('Test project', { exact: true })).toBeVisible();
  await expect(bookedTrack.getByText('Opening Cue', { exact: true })).toHaveCount(0);
});

test('account autosave sends the changed pool item and its linked schedule together', async ({ page }) => {
  let saved = { version: 1, content: fixture };
  await page.route('https://instrument-test.supabase.co/**', async (route) => {
    const headers = { 'access-control-allow-origin': '*' };
    const request = route.request();
    if (request.url().includes('/rpc/musche_workflow_schema_version')) {
      await route.fulfill({ headers, json: 11 });
    } else if (request.method() === 'PATCH') {
      const query = new URL(request.url()).searchParams;
      expect(query.get('user_id')).toBe('eq.test-user');
      expect(query.get('version')).toBe(`eq.${saved.version}`);
      const { content, version } = request.postDataJSON();
      saved = { content, version };
      await route.fulfill({ headers, json: [{ version }] });
    } else {
      await route.fulfill({ headers, json: saved });
    }
  });
  await page.addInitScript(() => {
    window.__MUSCHE_CONFIG__ = { supabaseUrl: 'https://instrument-test.supabase.co', supabaseKey: 'test-key' };
    localStorage.setItem('musche_tour_seen', '1');
    localStorage.setItem('sb-instrument-test-auth-token', JSON.stringify({
      access_token: 'test-token', refresh_token: 'test-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'test-user', email: 'test@example.com', user_metadata: {} },
    }));
  });
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
  await changePoolInstrument(page);
  await expect.poll(() => {
    const item = saved.content.pool.find(item => item.id === 'DEFAULT-TITLE');
    return [item.instrumentId, item.name, saved.content.tasks[0].instrumentId];
  }).toEqual(['OB', 'Oboe', 'OB']);
});
