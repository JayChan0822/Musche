import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 402, height: 812 }, isMobile: true, hasTouch: true, colorScheme: 'dark' });
async function boot(page, theme = 'dark') {
    await page.addInitScript(theme => { localStorage.setItem('musche_tour_seen', '1'); localStorage.setItem('theme_mode', theme); }, theme);
    await page.goto('/');
    await expect(page.locator('#global-loader')).toBeHidden({ timeout: 20000 });
    await expect(page.locator('.mc-calendar')).toBeVisible();
}
async function dateKey(page, delta = 0) {
    return page.evaluate(delta => { const d = new Date(); d.setDate(d.getDate()+delta); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }, delta);
}
async function openToday(page) {
    const key = await dateKey(page);
    await page.locator(`[data-month-date="${key}"]`).click();
    await expect(page.locator('.mc-calendar')).toHaveAttribute('data-mode', 'multiday');
    await expect(page.locator('.mc-calendar')).toHaveAttribute('data-depth', '1.0000');
    return key;
}
async function changeMode(page, name) {
    await page.getByRole('button', { name: '切换日历视图' }).click();
    await page.getByRole('menuitemradio', { name, exact: false }).click();
    await expect(page.getByRole('menu')).toBeHidden();
}

for (const target of ['月历日期', '单日时间轴']) {
    test(`长按任务池卡片后可放置到${target}`, async ({ page, browserName }) => {
        await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
        await page.addInitScript(() => {
            localStorage.setItem('v9_data', JSON.stringify({
                settings: { musicians: [{ id: 'A', name: 'Ada' }] },
                pool: [{ id: 'track', name: 'Track', musicianId: 'A', musicDuration: '01:00' }],
                tasks: [],
            }));
        });
        await boot(page);
        const day = '2026-11-24';
        if (target === '单日时间轴') {
            await openToday(page);
            await changeMode(page, '单日');
        }
        const calendar = page.locator('.mc-calendar');
        const slot = calendar.locator(target === '月历日期'
            ? `[data-month-date="${day}"]` : `[data-active-date="${day}"] [data-time-grid]`);
        if (target === '月历日期') await slot.scrollIntoViewIfNeeded();
        await page.locator('.mobile-tab-bar').getByRole('button', { name: '任务池' }).click();
        const card = page.locator('#sidebar [data-stat-id="A"]');
        await expect(card).toBeVisible();
        const client = browserName === 'chromium' ? await page.context().newCDPSession(page) : null;
        const touch = (type, x, y) => {
            const ended = type === 'touchEnd' || type === 'touchCancel';
            if (client) return client.send('Input.dispatchTouchEvent', { type, touchPoints: ended ? [] : [{ x, y, id: 1 }] });
            // Desktop WebKit does not expose the Touch constructor. Dispatch the same coordinates to the retained source.
            return card.evaluate((element, { type, x, y, ended }) => {
                const point = { identifier: 1, target: element, clientX: x, clientY: y };
                const event = new Event(type.toLowerCase(), { bubbles: true, cancelable: true });
                Object.defineProperties(event, {
                    changedTouches: { value: [point] }, touches: { value: ended ? [] : [point] },
                });
                element.dispatchEvent(event);
            }, { type, x, y, ended });
        };
        const holdCard = async () => {
            const box = await card.boundingBox();
            await touch('touchStart', box.x + box.width / 2, box.y + box.height / 2);
            await expect(calendar).toBeVisible();
            await expect(page.locator('#sidebar')).toHaveCSS('pointer-events', 'none');
        };
        const moveToSlot = async () => {
            const point = await slot.evaluate((element, monthly) => {
                const rect = element.getBoundingClientRect();
                return { x: rect.left + rect.width * .65, y: rect.top + rect.height * (monthly ? .5 : 10 / 24) };
            }, target === '月历日期');
            await touch('touchMove', point.x, point.y);
            await expect(slot).toHaveClass(/drag-over/);
            return point;
        };
        try {
            await holdCard();
            let point = await moveToSlot();
            if (target === '月历日期') {
                await touch('touchCancel', point.x, point.y);
                await expect(slot).not.toHaveClass(/drag-over/);
                await expect(slot).toHaveAccessibleName(/0项日程/);
                await page.locator('.mobile-tab-bar').getByRole('button', { name: '任务池' }).click();
                await holdCard();
                point = await moveToSlot();
            }
            await touch('touchEnd', point.x, point.y);
            await expect(slot).not.toHaveClass(/drag-over/);
            if (target === '月历日期') await expect(slot).toHaveAccessibleName(/1项日程/);
            else await expect(slot.getByRole('button', { name: /^Ada 10:00/ })).toBeVisible();
            const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('v11_data')));
            expect(saved.tasks).toHaveLength(1);
            expect(saved.tasks[0]).toMatchObject({ date: day, musicianId: 'A', stage: 'rec' });
            expect(saved.settings.workflow.allocations).toEqual(expect.arrayContaining([
                expect.objectContaining({ scheduleId: saved.tasks[0].scheduleId, stage: 'rec' }),
            ]));
        } finally {
            await client?.detach();
        }
    });
}

test('手机任务池双击编辑并通过编辑按钮删除指定任务', async ({ page }) => {
    await page.addInitScript(() => {
        // Some touch browsers deliver both taps but omit the native dblclick event.
        document.addEventListener('dblclick', event => event.stopPropagation(), true);
        if (localStorage.getItem('v11_data')) return;
        localStorage.setItem('v9_data', JSON.stringify({
            settings: { musicians: [{ id: 'A', name: 'Ada' }] },
            pool: ['Opening Cue', 'Closing Cue'].map((name, id) => ({
                id: `track-${id}`, name, musicianId: 'A', musicDuration: '01:00',
            })),
            tasks: [],
        }));
    });
    await boot(page);
    await page.locator('.mobile-tab-bar').getByRole('button', { name: '任务池' }).tap();
    const group = page.locator('#sidebar [data-stat-id="A"]');
    await group.getByText('Ada', { exact: true }).tap();
    const opening = group.getByText('Opening Cue', { exact: true });
    const closing = group.getByText('Closing Cue', { exact: true });
    const editor = page.locator('.modal-window').filter({ has: page.getByRole('heading', { name: 'Edit Event' }) });

    await closing.tap();
    await opening.tap();
    await expect(editor).toBeHidden();
    const title = await opening.boundingBox();
    await page.touchscreen.tap(title.x + title.width / 2, title.y + title.height / 2);
    await expect(editor).toBeVisible();
    const status = editor.getByLabel('EDIT 剪辑状态');
    await status.selectOption('in-progress');
    await editor.getByRole('button', { name: 'Save', exact: true }).tap();
    await expect(editor).toBeHidden();

    const savedPool = () => page.evaluate(() => JSON.parse(localStorage.getItem('v11_data')).pool);
    await expect.poll(async () => (await savedPool()).find(item => item.id === 'track-0').workflowStatus.edit)
        .toBe('in-progress');

    const row = group.locator('[data-pool-item-id="track-0"]');
    await row.getByRole('button', { name: '编辑任务' }).tap();
    await expect(status).toHaveValue('in-progress');
    await editor.getByRole('button', { name: 'Delete', exact: true }).tap();
    await expect(row).toHaveCount(0);
    await expect(closing).toBeVisible();
    await expect.poll(async () => (await savedPool()).map(item => item.id)).toEqual(['track-1']);
});

test('手机从任务池跳转时滚动到对应排期', async ({ page }) => {
    await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
    await page.addInitScript(() => {
        const rows = [
            { id: 'A', name: 'Ada', date: '2026-11-24', startTime: '06:00' },
            { id: 'B', name: 'Bo', date: '2026-11-25', startTime: '20:00' },
        ];
        localStorage.setItem('v9_data', JSON.stringify({
            settings: { musicians: rows.map(({ id, name }) => ({ id, name })) },
            pool: rows.map(({ id, name }) => ({ id, musicianId: id, name: `${name} Track`, musicDuration: '01:00' })),
            tasks: [
                ...rows.map(({ id, date, startTime }) => ({ scheduleId: `booking-${id}`, templateId: id,
                    musicianId: id, stage: 'rec', date, startTime, estDuration: '01:00:00' })),
                { scheduleId: 'morning-before-bo', date: '2026-11-25', startTime: '09:00', estDuration: '00:30:00',
                    isCalendarEvent: true, calendarTitle: '更早的日程' },
            ],
        }));
    });
    await boot(page);
    const poolTab = page.locator('.mobile-tab-bar').getByRole('button', { name: '任务池' });
    const calendar = page.locator('.mc-calendar');
    const timeline = calendar.locator('.mc-timeline-scroll');
    const scrollTop = () => timeline.evaluate(element => element.scrollTop);

    await poolTab.tap();
    const ada = page.locator('#sidebar [data-stat-id="A"]');
    await ada.getByText('Ada', { exact: true }).tap();
    await ada.getByText('Ada Track', { exact: true }).tap();
    await expect(calendar).toHaveAttribute('data-depth', '1.0000');
    await expect(calendar.locator('[data-active-date="2026-11-24"]').getByRole('button', { name: /^Ada 06:00/ })).toBeInViewport();
    const morning = await scrollTop();

    await poolTab.tap();
    await page.locator('#sidebar [data-stat-id="B"]').getByTitle('点击跳转到日程').tap();
    await expect(calendar.locator('[data-active-date="2026-11-25"]').getByRole('button', { name: /^Bo 20:00/ })).toBeInViewport();
    expect(await scrollTop()).toBeGreaterThan(morning);

    await poolTab.tap();
    await ada.getByText('Ada Track', { exact: true }).tap();
    await expect(calendar.locator('[data-active-date="2026-11-24"]').getByRole('button', { name: /^Ada 06:00/ })).toBeInViewport();
    expect(await scrollTop()).toBe(morning);
});

test('同一时段的两个录音排期在手机时间轴可分别选中', async ({ page }) => {
    await page.clock.setFixedTime(new Date(2026, 10, 24, 12));
    await page.addInitScript(() => {
        localStorage.setItem('v9_data', JSON.stringify({
            settings: { musicians: [{ id: 'A', name: 'Ada' }, { id: 'B', name: 'Bo' }] },
            pool: [],
            tasks: ['A', 'B'].map((musicianId, i) => ({
                scheduleId: musicianId, date: '2026-11-24', stage: 'rec', musicianId,
                startTime: '10:00', estDuration: '01:00:00', recordingInfo: { studio: ['Blue Studio', 'Green Studio'][i] },
            })),
        }));
    });
    await boot(page);
    const date = await openToday(page);
    const day = page.locator(`[data-active-date="${date}"]`);
    const first = day.getByRole('button', { name: /^Ada / });
    const second = day.getByRole('button', { name: /^Bo / });
    const left = await first.boundingBox();
    const right = await second.boundingBox();
    expect(left.x + left.width).toBeLessThan(right.x);
    await first.tap();
    await expect(first).toHaveClass(/is-selected/);
    await second.tap();
    await expect(second).toHaveClass(/is-selected/);
});

test('保留原应用导航：日历表两列多日、单日、列表与返回', async ({ page }) => {
    const errors=[]; page.on('pageerror',e=>errors.push(e.message));
    await boot(page);
    await expect(page.locator('header')).toBeVisible();
    await expect(page.locator('.mobile-tab-bar')).toBeVisible();
    await expect(page.locator('.mc-toolbar,.mc-bottom-toolbar')).toHaveCount(0);
    const monthCount=await page.locator('[data-month-section]').count(); expect(monthCount).toBe(11);
    await page.screenshot({path:'/tmp/musche-fidelity-month.png'});
    const key=await openToday(page);
    await expect(page.locator('[data-active-date]')).toHaveCount(2);
    await page.screenshot({path:'/tmp/musche-fidelity-multi.png'});
    await changeMode(page,'单日');
    await expect(page.locator('[data-active-date]')).toHaveCount(1);
    await expect(page.locator(`[data-week-date="${key}"]`)).toHaveAttribute('aria-pressed','true');
    await page.screenshot({path:'/tmp/musche-fidelity-day.png'});
    await changeMode(page,'列表'); await expect(page.locator('.mc-calendar')).toHaveAttribute('data-mode','list');
    await page.getByRole('button',{name:'返回月视图'}).click();
    await expect(page.locator('.mc-calendar')).toHaveAttribute('data-mode','month');
    expect(errors).toEqual([]);
});

test('跟手分页保留时间位置；动画中再次按住并反向接管', async ({ page }) => {
    await boot(page); const key=await openToday(page); await changeMode(page,'单日');
    const scroll=page.locator('.mc-timeline-scroll'); await scroll.evaluate(el=>el.scrollTop=300);
    const top=await scroll.evaluate(el=>el.scrollTop);
    await page.mouse.move(300,620); await page.mouse.down(); await page.mouse.move(140,622,{steps:8});
    const offset=await page.locator('.mc-calendar').evaluate(el=>parseFloat(el.style.getPropertyValue('--mc-page-offset')));
    expect(offset).toBeLessThan(-402);
    await page.mouse.up();
    await page.mouse.move(230,620); await page.mouse.down();
    const before=await page.locator('.mc-calendar').evaluate(el=>parseFloat(el.style.getPropertyValue('--mc-page-offset')));
    await page.mouse.move(330,620,{steps:8});
    const after=await page.locator('.mc-calendar').evaluate(el=>parseFloat(el.style.getPropertyValue('--mc-page-offset')));
    expect(after-before).toBeCloseTo(100,0); await page.mouse.up();
    await expect.poll(()=>page.locator('.mc-calendar').evaluate(el=>parseFloat(el.style.getPropertyValue('--mc-page-offset')))).toBe(-402);
    expect(await scroll.evaluate(el=>el.scrollTop)).toBe(top);
    await expect(page.locator('[data-week-date][aria-pressed="true"]')).toHaveAttribute('data-week-date',key);
});

test('长按新建确认才持久化，取消不会创建，原搜索入口可筛选', async ({page})=>{
    test.setTimeout(60000);
    await boot(page); await openToday(page);
    const createDraft=async()=>{ await page.mouse.move(310,550); await page.mouse.down(); await expect(page.locator('.mc-draft')).toBeVisible(); await page.mouse.up(); await expect(page.locator('.mc-editor-sheet')).toBeVisible(); };
    await createDraft(); await page.getByRole('textbox',{name:'日程标题'}).fill('不应保存的日程');
    await page.getByRole('button',{name:'取消编辑'}).click(); await expect(page.locator('.mc-editor-sheet')).toBeHidden();
    await createDraft(); await page.getByRole('textbox',{name:'日程标题'}).fill('Calendar motion review');
    await page.locator('.mc-form-group input[type="time"]').fill('15:00');
    await page.getByRole('textbox',{name:'结束时间'}).fill('15:30');
    await page.getByRole('button',{name:'保存日程'}).click(); await expect(page.locator('.mc-editor-sheet')).toBeHidden();
    await page.reload(); await expect(page.locator('#global-loader')).toBeHidden({timeout:20000}); await expect(page.locator('.mc-calendar')).toBeVisible(); await openToday(page);
    await expect(page.locator('.mobile-tab-bar').getByRole('button',{name:'搜索'})).toHaveCount(0);
    await expect(page.getByRole('textbox',{name:'搜索日程和任务'})).toBeVisible();
    await page.getByPlaceholder('Search...').filter({visible:true}).fill('Calendar motion review');
    await expect(page.locator('[data-active-date] .mc-event strong')).toHaveText(['Calendar motion review']);
    await page.getByPlaceholder('Search...').filter({visible:true}).fill('不应保存');
    await expect(page.locator('[data-active-date] .mc-event')).toHaveCount(0);
    await page.getByRole('button',{name:'清空搜索'}).click();
    const search=page.locator('.mobile-search-bar');
    await expect(search).toBeVisible();
    const searchBox=await search.boundingBox(), dockBox=await page.locator('.mobile-tab-bar').boundingBox();
    expect(searchBox.y+searchBox.height).toBeLessThan(dockBox.y);
    await page.getByRole('textbox',{name:'搜索日程和任务'}).blur();
    await expect(search).toBeVisible();
    await page.screenshot({path:'/tmp/musche-persistent-search.png'});
});

test('返回手势中途取消，长按草稿取消，拉伸取消与提交', async ({page})=>{
    await boot(page); await openToday(page);
    await page.mouse.move(10,420); await page.mouse.down(); await page.mouse.move(115,420,{steps:6});
    const depth=Number(await page.locator('.mc-calendar').getAttribute('data-depth')); expect(depth).toBeGreaterThan(0); expect(depth).toBeLessThan(1);
    await page.locator('.mc-time-panel').dispatchEvent('pointercancel',{pointerId:1}); await page.mouse.up();
    await expect(page.locator('.mc-calendar')).toHaveAttribute('data-depth','1.0000');
    await page.mouse.move(310,450); await page.mouse.down();
    await expect(page.locator('.mc-draft')).toBeVisible();
    await page.locator('.mc-time-panel').dispatchEvent('pointercancel',{pointerId:1}); await page.mouse.up();
    await expect(page.locator('.mc-draft')).toBeHidden(); await expect(page.locator('.mc-editor-sheet')).toBeHidden();
    const event=page.locator('[data-active-date] .mc-event').first(); await event.click();
    const before=await event.locator('.mc-event-range').textContent();
    let box=await event.locator('.mc-event-resize').boundingBox();
    await page.mouse.move(box.x+14,box.y+14); await page.mouse.down(); await page.mouse.move(box.x+14,box.y+61,{steps:5});
    await expect(event.locator('.mc-event-range')).not.toHaveText(before);
    await event.dispatchEvent('pointercancel',{pointerId:1}); await page.mouse.up();
    await expect(event.locator('.mc-event-range')).toHaveText(before);
    box=await event.locator('.mc-event-resize').boundingBox();
    await page.mouse.move(box.x+14,box.y+14); await page.mouse.down(); await page.mouse.move(box.x+14,box.y+61,{steps:5}); await page.mouse.up();
    await expect(event.locator('.mc-event-range')).not.toHaveText(before);
    const after=await event.locator('.mc-event-range').textContent();
    await page.reload(); await expect(page.locator('.mc-calendar')).toBeVisible(); await openToday(page);
    await expect(page.locator('[data-active-date] .mc-event-range').first()).toHaveText(after);
});

test('窄屏与减少动态效果保留可用布局', async ({page})=>{
    await page.setViewportSize({width:320,height:720}); await page.emulateMedia({reducedMotion:'reduce'});
    await boot(page); await openToday(page); await changeMode(page,'单日');
    expect(await page.locator('.mc-calendar').evaluate(el=>el.scrollWidth)).toBe(320);
    await page.getByRole('button',{name:'返回月视图'}).click();
    await expect(page.locator('.mc-calendar')).toHaveAttribute('data-mode','month');
});

test('真实触摸横向分页与纵向滚动分流', async ({page})=>{
    await boot(page); await openToday(page);
    const client=await page.context().newCDPSession(page);
    const touch=async(type,x,y)=>client.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y,id:1}]});
    await touch('touchStart',310,450);
    for(let x=290;x>=170;x-=20) await touch('touchMove',x,450);
    expect(await page.locator('.mc-calendar').evaluate(el=>parseFloat(el.style.getPropertyValue('--mc-page-offset')))).toBeLessThan(-337);
    await touch('touchEnd');
    await expect.poll(()=>page.locator('.mc-calendar').evaluate(el=>parseFloat(el.style.getPropertyValue('--mc-page-offset')))).toBe(-337);
    const before=await page.locator('.mc-timeline-scroll').evaluate(el=>el.scrollTop);
    await touch('touchStart',300,560); for(let y=540;y>=380;y-=20) await touch('touchMove',300,y); await touch('touchEnd');
    await expect.poll(()=>page.locator('.mc-timeline-scroll').evaluate(el=>el.scrollTop)).toBeGreaterThan(before);
    await expect(page.locator('.mc-editor-sheet')).toBeHidden(); await client.detach();
});

test('触摸拖动日程在边缘滚动、连续翻页并提交到目标日期', async ({page}) => {
    await boot(page);
    const key = await openToday(page);
    await changeMode(page, '单日');
    const card = page.locator(`[data-active-date="${key}"] .mc-event`).first();
    const title = await card.locator('strong').innerText();
    const originalLabel = await card.getAttribute('aria-label');
    const duration = await card.locator('.schedule-block-duration').innerText();
    const box = await card.boundingBox();
    const timeline = page.locator('.mc-timeline-scroll');
    const bounds = await timeline.boundingBox();
    const search = await page.locator('.mobile-search-bar').boundingBox();
    const dock = await page.locator('.mobile-tab-bar').boundingBox();
    const scrollTop = () => timeline.evaluate(el => el.scrollTop);
    const start = await scrollTop();
    const next = await dateKey(page, 1), afterNext = await dateKey(page, 2);
    const client = await page.context().newCDPSession(page);
    const touch = (type, x, y) => client.send('Input.dispatchTouchEvent', {
        type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }],
    });
    const preview = page.locator('.mc-event-drag-preview');
    const active = page.locator('[data-active-date]');
    await touch('touchStart', box.x + box.width / 2, box.y + 10);
    await expect(preview).toBeVisible();
    await touch('touchMove', bounds.x + bounds.width / 2, Math.min(search.y, dock.y) - 6);
    await expect.poll(scrollTop).toBeGreaterThan(start + 20);
    await touch('touchMove', bounds.x + bounds.width / 2, bounds.y + 6);
    await expect.poll(scrollTop).toBeLessThan(start);
    await touch('touchMove', bounds.x + bounds.width - 5, bounds.y + 190);
    await expect(active).toHaveAttribute('data-active-date', afterNext);
    await expect(page.locator(`[data-page-date="${key}"]`)).toHaveCount(0);
    await expect(preview).toBeVisible();
    await touch('touchMove', bounds.x + 5, bounds.y + 190);
    await expect(active).toHaveAttribute('data-active-date', next);
    await touch('touchMove', bounds.x + bounds.width / 2, bounds.y + 190);
    const startTime = await preview.locator('[data-schedule-start]').innerText();
    await touch('touchEnd');
    await expect(preview).toHaveCount(0);
    const moved = active.locator('.mc-event').filter({ has: page.getByText(title, { exact: true }) });
    await expect(moved.locator('[data-schedule-start]')).toHaveText(startTime);
    await expect(moved.locator('.schedule-block-duration')).toHaveText(duration);
    const originalLabels = await page.locator(`[data-page-date="${key}"] .mc-event`)
        .evaluateAll(cards => cards.map(card => card.getAttribute('aria-label')));
    expect(originalLabels).not.toContain(originalLabel);
    await client.detach();
});

test('浅色日历与桌面原界面切换',async({page})=>{
    await boot(page,'light');
    await expect(page.locator('.mc-calendar')).toBeVisible();
    await expect(page.locator('.mc-calendar')).toHaveCSS('background-color','rgb(245, 245, 247)');
    await page.screenshot({path:'/tmp/musche-fidelity-light.png'});
    await page.setViewportSize({width:1400,height:900});
    await expect(page.locator('.mc-calendar')).toBeHidden(); await expect(page.locator('header')).toBeVisible();
    await expect(page.locator('#tour-view-switch')).toBeVisible(); await page.locator('#tour-view-switch').click();
    await expect(page.getByText('14:00',{exact:true}).first()).toBeVisible();
});

test('原日期导航、任务详情与任务池入口继续可用',async({page})=>{
    await boot(page);
    const nav=page.locator('.mobile-header-nav'); const original=await nav.innerText();
    await nav.locator('button').last().click(); await expect(nav).not.toHaveText(original);
    await nav.locator('button').nth(1).click(); await openToday(page);
    await page.locator('[data-active-date] .mc-event').first().dblclick();
    await expect(page.locator('.modal-overlay').first()).toBeVisible();
    await expect(page.locator('.mc-editor-sheet')).toBeHidden();
    await page.keyboard.press('Escape');
    await page.locator('.mobile-tab-bar').getByRole('button',{name:'任务池'}).click();
    await expect(page.locator('.mc-calendar')).toBeHidden();
    await page.locator('.mobile-tab-bar').getByRole('button',{name:'日程表'}).click();
    await expect(page.locator('#main-content .mc-calendar')).toBeVisible();
});

test('本地化农历 day 字段不会在月历和时间轴显示 undefined',async({page})=>{
    await page.clock.setFixedTime(new Date('2026-10-18T12:00:00+08:00'));
    await page.addInitScript(()=>{
        const original=Intl.DateTimeFormat.prototype.formatToParts;
        const days=['初一','初二','初三','初四','初五','初六','初七','初八','初九','初十','十一','十二','十三','十四','十五','十六','十七','十八','十九','二十','廿一','廿二','廿三','廿四','廿五','廿六','廿七','廿八','廿九','三十'];
        Intl.DateTimeFormat.prototype.formatToParts=function(...args){
            const parts=original.apply(this,args);
            return this.resolvedOptions().calendar==='chinese' ? parts.map(part=>part.type==='day' ? {...part,value:days[Number(part.value)-1]||part.value} : part) : parts;
        };
    });
    await boot(page);
    await expect(page.locator('[data-month-date="2026-10-18"] .mc-lunar')).toHaveText('初九');
    expect(await page.locator('.mc-calendar').textContent()).not.toMatch(/undefined|NaN/);
    await openToday(page);
    await expect(page.locator('[data-heading-date="2026-10-18"] .mc-date-subtitle')).toHaveText('丙午年九月初九');
    expect(await page.locator('.mc-calendar').textContent()).not.toMatch(/undefined|NaN/);
});

test('翻日时日程块和表头同向移动，周日期选中态平滑切换',async({page})=>{
    await page.clock.setFixedTime(new Date('2026-10-16T12:00:00+08:00'));
    await boot(page); const key=await openToday(page);
    const selection = day => page.locator(`[data-week-date="${day}"] .mc-week-selection`);
    const marker=selection(key);
    const range=page.locator(`[data-week-date="${key}"] .mc-week-range`);
    const card=page.locator(`[data-active-date="${key}"] .mc-event`).first();
    const heading=page.locator(`[data-heading-date="${key}"]`);
    const start=await marker.boundingBox(), rangeStart=await range.boundingBox();
    const cardStart=await card.boundingBox(), headingStart=await heading.boundingBox();
    await page.mouse.move(310,610); await page.mouse.down(); await page.mouse.move(225.75,610,{steps:6});
    const half=await marker.boundingBox(), rangeHalf=await range.boundingBox();
    expect(half.x).toBeCloseTo(start.x,0); expect(rangeHalf.x).toBeCloseTo(rangeStart.x,0);
    expect((await card.boundingBox()).x-cardStart.x).toBeCloseTo(-84.25,0);
    expect((await heading.boundingBox()).x-headingStart.x).toBeCloseTo(-84.25,0);
    await expect(marker).toHaveCSS('opacity','0.5');
    await expect(range).toHaveCSS('opacity','0.5');
    await page.mouse.move(268,610,{steps:4});
    expect((await card.boundingBox()).x).toBeGreaterThan(cardStart.x-84.25);
    await page.locator('.mc-time-panel').dispatchEvent('pointercancel',{pointerId:1}); await page.mouse.up();
    await expect(marker).toHaveCSS('opacity','1');
    await page.locator('[data-week-date="2026-10-17"]').click();
    const saturday = await selection('2026-10-17').boundingBox();
    await page.mouse.move(310,610); await page.mouse.down(); await page.mouse.move(225.75,610,{steps:6});
    const track=await page.locator('.mc-calendar').evaluate(el=>parseFloat(el.style.getPropertyValue('--mc-week-track')));
    expect(track).toBeCloseTo(-603,0);
    expect((await selection('2026-10-17').boundingBox()).x-saturday.x).toBeCloseTo(-201,0);
    await page.mouse.move(140,610,{steps:5}); await page.mouse.up();
    await expect(page.locator('[data-week-date][aria-pressed="true"]')).toHaveAttribute('data-week-date','2026-10-18');
    const strip=await page.locator('.mc-week-strip').boundingBox();
    const sunday=selection('2026-10-18');
    await expect.poll(async()=>Math.abs((await sunday.boundingBox()).x-strip.x-(402/14-20))).toBeLessThan(.2);
    await changeMode(page,'单日');
    await expect(page.locator('.mc-week-range')).toHaveCount(0);
    await page.mouse.move(300,610); await page.mouse.down(); await page.mouse.move(99,610,{steps:8});
    expect((await sunday.boundingBox()).x-strip.x).toBeCloseTo(402/14-20,0);
    await expect(sunday).toHaveCSS('opacity','0.5');
    await page.locator('.mc-time-panel').dispatchEvent('pointercancel',{pointerId:1}); await page.mouse.up();
    await expect(sunday).toHaveCSS('opacity','1');
});

test('日程块沿用原卡片样式，触屏双击打开 TrackList', async ({page})=>{
    await boot(page); await openToday(page);
    const event=page.locator('[data-active-date] .mc-event').first();
    await expect(event).toHaveClass(/task-block/);
    const style=await event.evaluate(el=>({background:getComputedStyle(el).backgroundColor,radius:getComputedStyle(el).borderRadius}));
    expect(style.background).toBe('rgba(45, 45, 48, 0.95)');
    expect(style.radius).toBe('6px');
    await expect(event.locator('.mc-event-range > span')).toHaveCount(2);
    await event.tap();
    await expect(page.locator('.track-list-search-input')).toBeHidden();
    await event.tap();
    await expect(page.locator('.track-list-search-input')).toBeVisible();
    await expect(page.locator('.mc-editor-sheet')).toBeHidden();
    await expect(page.locator('.mc-event-handle,.mc-handle-start,.mc-handle-end')).toHaveCount(0);
    for (const width of [402,320]) {
        await page.setViewportSize({width,height:812});
        await page.locator('.track-list-search-input').focus();
        await page.getByLabel('开始时间',{exact:true}).fill('10:00');
        await page.getByLabel('结束时间',{exact:true}).fill('11:00');
        const overflow=await page.locator('.track-list-modal').evaluate(el=>{
            const bounds=el.getBoundingClientRect();
            return [...el.querySelectorAll('input,button,.track-card')].filter(node=>{
                const r=node.getBoundingClientRect();
                return r.width && (r.left<bounds.left-1 || r.right>bounds.right+1);
            }).map(node=>node.outerHTML);
        });
        expect(overflow).toEqual([]);
        const rows=await page.locator('.track-time-field').evaluateAll(els=>els.map(el=>el.getBoundingClientRect().top));
        expect(Math.abs(rows[0]-rows[1])).toBeLessThan(1);
        await page.screenshot({path:`/tmp/musche-tracklist-${width}.png`});
    }
});

test('键盘缩小和平移可见视口时底栏跟随，搜索聚焦不重置滚动', async ({page})=>{
    await page.addInitScript(()=>{
        const viewport = new EventTarget();
        Object.assign(viewport,{height:window.innerHeight,offsetTop:0,scale:1});
        Object.defineProperty(window,'visualViewport',{value:viewport,configurable:true});
    });
    await boot(page);
    await page.evaluate(()=>{
        window.searchScrollResets=[];
        window.scrollTo=(...args)=>window.searchScrollResets.push(args);
    });
    const search=page.getByRole('textbox',{name:'搜索日程和任务'});
    await search.focus();
    await page.evaluate(()=>{
        window.visualViewport.height=window.innerHeight-300;
        window.visualViewport.dispatchEvent(new Event('resize'));
    });
    const dock=page.locator('.mobile-tab-bar'), bar=page.locator('.mobile-search-bar');
    await expect.poll(()=>dock.evaluate(el=>parseFloat(getComputedStyle(el).bottom))).toBe(312);
    await expect.poll(()=>bar.evaluate(el=>parseFloat(getComputedStyle(el).bottom))).toBe(380);
    await page.evaluate(()=>{
        window.visualViewport.offsetTop=70;
        window.visualViewport.dispatchEvent(new Event('scroll'));
    });
    await expect.poll(()=>dock.evaluate(el=>parseFloat(getComputedStyle(el).bottom))).toBe(242);
    await page.waitForTimeout(400); // 覆盖旧实现 100/300ms 的滚动重置定时器。
    expect(await page.evaluate(()=>window.searchScrollResets)).toEqual([]);
    await expect(search).toBeFocused();
    await search.blur();
    await page.evaluate(()=>{
        window.visualViewport.height=window.innerHeight;
        window.visualViewport.offsetTop=0;
        window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await expect.poll(()=>dock.evaluate(el=>parseFloat(getComputedStyle(el).bottom))).toBe(12);
    await expect.poll(()=>bar.evaluate(el=>parseFloat(getComputedStyle(el).bottom))).toBe(80);
});
