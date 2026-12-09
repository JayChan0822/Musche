import { expect, test } from '@playwright/test';

async function openApp(page, theme = 'dark') {
  await page.addInitScript((themeMode) => {
    localStorage.setItem('musche_tour_seen', '1');
    localStorage.setItem('theme_mode', themeMode);
  }, theme);
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
}

async function expectInFrontOf(overlay, behind) {
  await expect(overlay).toBeVisible();
  await expect(behind).toBeVisible();
  const overlap = await behind.boundingBox();
  await expect.poll(() => overlay.evaluate((element, other) => {
    const bounds = element.getBoundingClientRect();
    const left = Math.max(bounds.left, other.x);
    const top = Math.max(bounds.top, other.y);
    const right = Math.min(bounds.right, other.x + other.width);
    const bottom = Math.min(bounds.bottom, other.y + other.height);
    if (left >= right || top >= bottom) return 'no overlap';
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return element.contains(hit) ? 'in front' : hit?.className;
  }, overlap)).toBe('in front');
}

for (const theme of ['dark', 'light']) {
  test(`header menus stay above the calendar in ${theme} mode`, async ({ page }) => {
    await openApp(page, theme);
    const sessionButton = page.locator('#tour-session-select button').first();
    const sessions = page.locator('#tour-session-select .custom-dropdown-menu');
    await sessionButton.click();
    await expectInFrontOf(sessions, page.locator('.mobile-header-nav'));
    await expectInFrontOf(sessions, page.locator('[data-calendar-weekdays]'));
    await page.keyboard.press('Escape');

    await page.locator('#tour-view-switch').click();
    await expect(page.locator('.calendar-week-view')).toHaveCSS('opacity', '1');
    await sessionButton.click();
    await expectInFrontOf(sessions, page.locator('[data-week-scroll-header]'));
    await page.keyboard.press('Escape');

    await page.getByTitle('收起侧边栏').click();
    await expect(page.locator('#sidebar')).toHaveCSS('opacity', '0');
    await page.getByRole('button', { name: '打开菜单' }).click();
    const shortcuts = page.locator('.menu-shortcuts-dropdown');
    await expectInFrontOf(shortcuts, page.locator('[data-week-ruler]'));
    await shortcuts.getByRole('button', { name: '设置选项' }).click();
    await expect(shortcuts).toBeHidden();
  });
}

test('the signed-in profile menu stays above the calendar', async ({ page }) => {
  await page.route('https://overlay-test.supabase.co/**', (route) => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: null,
  }));
  await page.addInitScript(() => {
    window.__MUSCHE_CONFIG__ = { supabaseUrl: 'https://overlay-test.supabase.co', supabaseKey: 'test-key' };
    localStorage.setItem('sb-overlay-test-auth-token', JSON.stringify({
      access_token: 'test-token', refresh_token: 'test-refresh',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'overlay-test-user', email: 'overlay-test@example.com', user_metadata: {} },
    }));
  });
  await openApp(page);
  await page.locator('#tour-user-btn').click();
  const profile = page.locator('.mobile-user-menu');
  await expect(profile.getByText('overlay-test@example.com')).toBeVisible();
  await expectInFrontOf(profile, page.locator('.mobile-header-nav'));
  await expectInFrontOf(profile, page.locator('[data-calendar-weekdays]'));
  await page.keyboard.press('Escape');
  await expect(profile).toBeHidden();
});

test('login progress and errors appear above the login form', async ({ page }) => {
  await page.addInitScript(() => {
    window.__MUSCHE_CONFIG__ = { supabaseUrl: 'https://overlay-test.supabase.co', supabaseKey: 'test-key' };
  });
  let releaseResponse;
  const response = new Promise((resolve) => { releaseResponse = resolve; });
  await page.route('https://overlay-test.supabase.co/auth/v1/token**', async (route) => {
    await response;
    await route.fulfill({ status: 400, headers: { 'access-control-allow-origin': '*' }, json: { message: 'Invalid login credentials' } });
  });
  await openApp(page);
  await page.locator('#tour-user-btn').click();
  await page.getByPlaceholder('Email').fill('overlay-test@example.com');
  await page.getByPlaceholder('Password').fill('test-password');
  const loginForm = page.locator('.modal-window').filter({ has: page.getByRole('heading', { name: '云端同步' }) });
  await loginForm.getByRole('button', { name: '登 录', exact: true }).click();
  try {
    await expectInFrontOf(page.getByRole('dialog', { name: '正在加载' }), loginForm);
  } finally {
    releaseResponse();
  }
  const dismiss = page.getByRole('button', { name: '我知道了' });
  await dismiss.click();
  await expect(loginForm).toBeVisible();
});

test('MIDI import feedback stays actionable over the import window', async ({ page }) => {
  await openApp(page);
  // A format-0 SMF with one note and an end-of-track event.
  const midi = Buffer.from('4d546864000000060000000101e04d54726b0000000d00903c648360803c0000ff2f00', 'hex');
  await page.locator('#midi-import-input').setInputFiles({ name: 'overlay.mid', mimeType: 'audio/midi', buffer: midi });
  const midiImport = page.locator('.modal-window').filter({ has: page.getByRole('heading', { name: 'MIDI Import' }) });
  await midiImport.getByRole('checkbox').uncheck();
  await midiImport.getByRole('button', { name: 'Import Data' }).click();
  await page.getByRole('button', { name: '我知道了' }).click();
  await expect(midiImport).toBeVisible();
});
