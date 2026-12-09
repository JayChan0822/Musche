import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

const account = { id: 'TEST_SYNC_ACCOUNT', email: 'workspace-sync@example.test', user_metadata: {} };
const draftPrefix = 'musche_workflow_pending_v11:TEST_SYNC_ACCOUNT:';

test('two clients recover an interrupted receipt and keep concurrent edits for export', async ({ browser, baseURL }) => {
  let remote = {
    version: 3,
    content: { pool: [], tasks: [], settings: { sessions: [{ id: 'S_DEFAULT', name: 'Original board' }] } },
  };
  let dropReceipt = false;
  let writes = 0;

  async function createClient(desktop) {
    const context = await browser.newContext({ baseURL, viewport: { width: 1300, height: 850 } });
    const client = { context, offline: false, failStartupRead: false };
    // No request from this test can reach a hosted account.
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === new URL(baseURL).origin ? route.fallback() : route.abort());
    await context.route('**/rest/v1/**', async route => {
      if (client.offline) return route.abort('internetdisconnected');
      const request = route.request();
      const { pathname, searchParams } = new URL(request.url());
      if (pathname.endsWith('/rpc/musche_workflow_schema_version')) return route.fulfill({ json: 11 });
      expect(searchParams.get('user_id')).toBe(`eq.${account.id}`);
      if (request.method() === 'GET') {
        if (client.failStartupRead) {
          return route.fulfill({ status: 400, json: { code: 'MOCK_READ_FAILURE', message: 'Startup read unavailable' } });
        }
        return route.fulfill({ json: searchParams.get('select') === 'version' ? { version: remote.version } : remote });
      }
      expect(request.method()).toBe('PATCH');
      writes++;
      if (searchParams.get('version') !== `eq.${remote.version}`) return route.fulfill({ json: [] });
      remote = request.postDataJSON();
      if (dropReceipt) {
        dropReceipt = false;
        return route.abort('failed');
      }
      return route.fulfill({ json: [{ version: remote.version }] });
    });
    await context.route('**/auth/v1/token?grant_type=password', route => route.fulfill({
      json: {
        access_token: 'fixture-header.fixture-payload.fixture-signature',
        refresh_token: 'fixture-refresh-token',
        expires_in: 3600,
        token_type: 'bearer',
        user: account,
      },
    }));
    await context.addInitScript(isDesktop => {
      if (isDesktop) window.__TAURI_INTERNALS__ = {};
      window.__MUSCHE_CONFIG__ = { supabaseUrl: location.origin, supabaseKey: 'workspace-test-key' };
      localStorage.setItem('musche_tour_seen', '1');
    }, desktop);
    client.page = await context.newPage();
    await client.page.goto('/');
    await expect(client.page.locator('#global-loader')).toBeHidden();
    await client.page.locator('#tour-user-btn').click();
    await client.page.getByPlaceholder('Email').fill(account.email);
    await client.page.getByPlaceholder('Password').fill('test-only-password');
    await client.page.getByRole('button', { name: '登 录', exact: true }).click();
    await expect(board(client.page)).toHaveText('Original board');
    return client;
  }

  function board(page) {
    return page.locator('#tour-session-select > button');
  }

  async function renameBoard(page, name) {
    await board(page).click();
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    const input = page.getByPlaceholder('请输入新名称');
    await input.fill(name);
    await input.press('Enter');
    await expect(board(page)).toHaveText(name);
  }

  function readDraft(page) {
    return page.evaluate(prefix => {
      const key = Object.keys(localStorage).find(key => key.startsWith(prefix));
      return key ? JSON.parse(localStorage.getItem(key)) : null;
    }, draftPrefix);
  }

  async function setOffline(client, offline) {
    client.offline = offline;
    await client.context.setOffline(offline);
  }

  const desktop = await createClient(true);
  const web = await createClient(false);
  try {
    desktop.failStartupRead = true;
    const acknowledgeCachedWorkspace = async () => {
      await expect(desktop.page.getByRole('heading', { name: '已打开本机日程' })).toBeVisible();
      await desktop.page.getByRole('button', { name: '我知道了' }).click();
    };
    await desktop.page.reload();
    await acknowledgeCachedWorkspace();
    await renameBoard(desktop.page, 'Offline board');
    await expect.poll(async () => (await readDraft(desktop.page))?.content.settings.sessions[0].name)
      .toBe('Offline board');
    expect(remote.version).toBe(3);
    await desktop.page.reload();
    await acknowledgeCachedWorkspace();
    await expect(board(desktop.page)).toHaveText('Offline board');

    dropReceipt = true;
    desktop.failStartupRead = false;
    await desktop.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(desktop.page.getByRole('heading', { name: '已恢复本地未同步修改' })).toBeVisible();
    await desktop.page.getByRole('button', { name: '我知道了' }).click();
    await desktop.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect.poll(() => remote.version).toBe(4);
    await expect(desktop.page.getByText('修改已存本机，等待云端重试')).toBeVisible();
    await desktop.page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(desktop.page.locator('.desktop-save-status')).toContainText('已同步云端');
    await expect.poll(() => readDraft(desktop.page)).toBeNull();
    expect(writes).toBe(1);

    await web.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(board(web.page)).toHaveText('Offline board');

    await setOffline(desktop, true);
    await renameBoard(desktop.page, 'Desktop conflict');
    await expect.poll(async () => (await readDraft(desktop.page))?.content.settings.sessions[0].name)
      .toBe('Desktop conflict');
    await renameBoard(web.page, 'Web winner');
    await expect.poll(() => remote.version).toBe(5);

    await setOffline(desktop, false);
    await expect(desktop.page.getByRole('heading', { name: /数据同步冲突/ })).toBeVisible();
    await expect(board(desktop.page)).toHaveText('Desktop conflict');
    await desktop.page.getByRole('button', { name: '立即同步 (推荐)' }).click();
    await expect(desktop.page.getByRole('heading', { name: '有本地未同步备份' })).toBeVisible();
    await expect(board(desktop.page)).toHaveText('Web winner');
    const [download] = await Promise.all([
      desktop.page.waitForEvent('download', { timeout: 5000 }),
      desktop.page.getByRole('button', { name: '导出本地备份' }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/未同步备份-v4\.json$/);
    const exported = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(exported.settings.sessions[0].name).toBe('Desktop conflict');
    expect(writes).toBe(2);
    expect(remote.content.settings.sessions[0].name).toBe('Web winner');
  } finally {
    await Promise.all([desktop.context.close(), web.context.close()]);
  }
});
