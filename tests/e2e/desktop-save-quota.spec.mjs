import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { serializeWorkflowContent } from '../../app/scripts/utils/workflow-migration.js';

test('desktop keeps a local draft under quota pressure while cloud confirmation is pending', async ({ page, baseURL }) => {
  const account = { id: 'DESKTOP_QUOTA_TEST', email: 'desktop-quota@example.test', user_metadata: {} };
  const padding = '录音工程虚拟记录🎻 '.repeat(90_000);
  const pendingPrefix = `musche_workflow_pending_v11:${account.id}:`;
  const cacheKey = 'musche_cloud_cache_v11';
  const previousKeys = ['musche_workflow_unsynced_v11:OLDER', 'musche_workflow_recovery:OLDER:2'];
  const previousSize = JSON.stringify({ version: 2, content: { quotaFixture: padding } }).length;
  let remote = {
    version: 3,
    content: {
      ...serializeWorkflowContent({ sessions: [{ id: 'S_DEFAULT', name: 'Quota test board' }] }, [], []),
      quotaFixture: padding,
    },
  };
  const uploaded = Promise.withResolvers();
  const allowReceipt = Promise.withResolvers();
  let uploadCount = 0;
  let offline = false;
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === new URL(baseURL).origin ? route.fallback() : route.abort());
  await page.route('**/auth/v1/token?grant_type=password', route => route.fulfill({
    json: {
      access_token: 'fixture-header.fixture-payload.fixture-signature',
      refresh_token: 'fixture-refresh-token',
      expires_in: 3600,
      token_type: 'bearer',
      user: account,
    },
  }));
  await page.route('**/rest/v1/**', async route => {
    if (offline) return route.abort('internetdisconnected');
    const { pathname, searchParams } = new URL(route.request().url());
    if (pathname.endsWith('/rpc/musche_workflow_schema_version')) return route.fulfill({ json: 11 });
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: searchParams.get('select') === 'version' ? { version: remote.version } : remote });
    }
    uploadCount++;
    remote = route.request().postDataJSON();
    uploaded.resolve();
    await allowReceipt.promise;
    return route.request().method() === 'PATCH'
      ? route.fulfill({ json: [{ version: remote.version }] })
      : route.fulfill({ status: 201 });
  });
  await page.clock.install();
  await page.addInitScript(({ padding, previousKeys }) => {
    window.__TAURI_INTERNALS__ = {};
    window.__MUSCHE_CONFIG__ = { supabaseUrl: location.origin, supabaseKey: 'workspace-test-key' };
    localStorage.setItem('musche_tour_seen', '1');
    const old = JSON.stringify({ version: 2, content: { quotaFixture: padding } });
    for (const key of previousKeys) localStorage.setItem(key, old);
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage) {
        const used = Object.keys(localStorage).filter(existing => existing !== key)
          .reduce((sum, existing) => sum + localStorage.getItem(existing).length, 0);
        if ((used + value.length) * 2 > 5 * 1024 * 1024) {
          throw new DOMException('Simulated WebKit storage quota', 'QuotaExceededError');
        }
      }
      return write.call(this, key, value);
    };
  }, { padding, previousKeys });

  try {
    await page.goto('/');
    await expect(page.locator('#global-loader')).toBeHidden();
    await page.locator('#tour-user-btn').click();
    await page.getByPlaceholder('Email').fill(account.email);
    await page.getByPlaceholder('Password').fill('test-only-password');
    await page.getByRole('button', { name: '登 录', exact: true }).click();
    const board = page.locator('#tour-session-select > button');
    await expect(board).toHaveText('Quota test board');
    const rename = async (value) => {
      await board.click();
      await page.getByRole('button', { name: 'Rename', exact: true }).click();
      const name = page.getByPlaceholder('请输入新名称');
      await name.fill(value);
      await name.press('Enter');
    };
    await rename('Saved locally before cloud response');

    const status = page.locator('.desktop-save-status');
    const backup = page.getByRole('button', { name: '导出当前日程备份', exact: true });
    await expect(status).toContainText('正在保存');
    await expect(backup).toHaveCount(0);
    await uploaded.promise;
    await page.clock.runFor(3200);
    await expect(status).toContainText('正在保存');
    await expect(backup).toHaveCount(0);
    const local = await page.evaluate(({ pendingPrefix, cacheKey, previousKeys }) => {
      const pending = Object.keys(localStorage).find(key => key.startsWith(pendingPrefix));
      return {
        draft: pending && JSON.parse(localStorage.getItem(pending)).format,
        cache: JSON.parse(localStorage.getItem(cacheKey))?.format,
        priorSizes: previousKeys.map(key => localStorage.getItem(key)?.length),
      };
    }, { pendingPrefix, cacheKey, previousKeys });
    expect(local.draft).toBe('musche-workspace-zlib-v1');
    expect(local.cache).toBe('musche-workspace-zlib-v1');
    expect(local.priorSizes).toEqual(previousKeys.map(() => previousSize));
    allowReceipt.resolve();
    await expect(status).toContainText('已同步云端');
    await expect(backup).toHaveCount(0);
    expect(uploadCount).toBe(1);
    expect(remote.content.settings.sessions[0].name).toBe('Saved locally before cloud response');

    offline = true;
    await page.context().setOffline(true);
    await rename('Edited offline');
    await expect(status).toContainText('已存本机');
    await expect(backup).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), backup.click()]);
    const exported = JSON.parse(await readFile(await download.path(), 'utf-8'));
    expect(exported.settings.sessions[0].name).toBe('Edited offline');
    expect(uploadCount).toBe(1);
  } finally {
    allowReceipt.resolve();
  }
});
