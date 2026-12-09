import { test, expect } from '@playwright/test';

// 每个测试都是全新浏览器上下文（空 localStorage）：
// 应用会写入演示数据（Project A / Instrument A / Musician A + 演示曲目）。
// 新手引导是懒加载的，自动弹出的时机不可控（driver.js chunk 加载完才出现），
// 所以统一预置 musche_tour_seen 阻止自动启动；引导用例会手动点击启动按钮。
async function bootApp(page) {
    await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
    await page.goto('/');
    await expect(page.locator('#global-loader')).toBeHidden({ timeout: 15_000 });
    await expect(page.locator('.driver-popover')).toBeHidden();
}

// 快速添加弹窗里选一个下拉项：点行 → 搜索 → 点选项
async function pickQuickAddOption(modal, rowLabel, searchPlaceholder, optionName) {
    await modal.getByText(rowLabel, { exact: true }).click();
    const menu = modal.locator('.custom-dropdown-menu');
    await menu.getByPlaceholder(searchPlaceholder).fill(optionName);
    await menu.getByText(optionName, { exact: true }).click();
    await expect(modal.getByText(optionName, { exact: true })).toBeVisible();
}

test('应用启动并加载演示数据', async ({ page }) => {
    await bootApp(page);
    // 头部：默认日程
    await expect(page.getByRole('button', { name: '默认录音日程' })).toBeVisible();
    // 任务池：演示任务卡片
    await expect(page.getByText('Musician A').first()).toBeVisible();
    await expect(page.getByTitle('当前日程任务数 / Active Tasks')).toContainText('1');
    // 月视图：已排程的演示任务
    await expect(page.getByText(/10:00.*Musician A/).first()).toBeVisible();
});

test('快速添加按日程、项目、乐器和演奏员判重，并保留不同演奏员的任务', async ({ page }) => {
    await page.addInitScript(() => {
        if (localStorage.getItem('v11_data')) return;
        localStorage.setItem('v9_data', JSON.stringify({
            settings: {
                projects: [{ id: 'P', name: 'Demo project' }],
                instruments: [{ id: 'I', name: 'Violin' }],
                musicians: [{ id: 'A', name: 'Player Alpha' }, { id: 'B', name: 'Player Beta' }],
            },
            pool: [{ id: 'EXISTING', projectId: 'P', instrumentId: 'I', musicianId: 'A', musicDuration: '01:00' }],
            tasks: [],
        }));
    });
    await bootApp(page);
    await page.getByRole('button', { name: 'New Task' }).click();
    const modal = page.locator('.modal-overlay').filter({ has: page.getByRole('heading', { name: '添加新任务' }) });
    await expect(modal).toBeVisible();

    await pickQuickAddOption(modal, 'Project', '搜索项目...', 'Demo project');
    await pickQuickAddOption(modal, 'Instrument', '搜索乐器...', 'Violin');
    await pickQuickAddOption(modal, 'REC / 演奏员（可稍后分配）', '搜索人员...', 'Player Alpha');
    const add = modal.getByRole('button', { name: '添加任务' });
    await expect(modal.getByRole('status')).toHaveText('已创建任务');
    await expect(add).toBeDisabled();

    await pickQuickAddOption(modal, 'REC / 演奏员（可稍后分配）', '搜索人员...', 'Player Beta');
    await expect(modal.getByRole('status')).toHaveCount(0);
    await expect(add).toBeEnabled();
    await modal.getByPlaceholder('00:00').fill('01:30');
    await add.click();
    await expect(modal).toBeHidden();

    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('v11_data')).pool
        .map(({ projectId, instrumentId, musicianId }) => [projectId, instrumentId, musicianId])))
        .toEqual([['P', 'I', 'A'], ['P', 'I', 'B']]);
    await page.reload();
    await expect(page.locator('#global-loader')).toBeHidden({ timeout: 15_000 });
    await expect(page.getByText('Player Alpha', { exact: true })).toBeVisible();
    await expect(page.getByText('Player Beta', { exact: true })).toBeVisible();
});

test('月视图与周视图切换', async ({ page }) => {
    await bootApp(page);
    // 默认月视图：无小时刻度
    await expect(page.getByText('14:00', { exact: true })).toBeHidden();
    await page.locator('#tour-view-switch').click();
    // 周视图：出现小时刻度（默认 10:00-22:00）
    await expect(page.getByText('14:00', { exact: true }).first()).toBeVisible();
    await page.locator('#tour-view-switch').click();
    await expect(page.getByText('14:00', { exact: true })).toBeHidden();
});

test('新手引导可手动启动并关闭', async ({ page }) => {
    await bootApp(page);
    await page.locator('button[title="新手引导"]').click();
    await expect(page.locator('.driver-popover')).toBeVisible();
    await expect(page.getByText('欢迎使用 Musche')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.driver-popover')).toBeHidden();
});
