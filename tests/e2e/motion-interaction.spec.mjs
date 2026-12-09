import { test, expect } from '@playwright/test';

async function openCalendar(page) {
  await page.addInitScript(() => localStorage.setItem('musche_tour_seen', '1'));
  await page.goto('/');
  await expect(page.locator('#global-loader')).toBeHidden();
}

test('sidebar task cards respond to a press and expand or collapse on release', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openCalendar(page);
  const card = page.locator('#tour-first-stat-card');
  const title = card.getByText('Musician A', { exact: true });
  const details = card.locator('[data-stat-details]');
  const restingColor = await card.evaluate(element => getComputedStyle(element).backgroundColor);
  await expect(card).toHaveCSS('backdrop-filter', 'none');
  await title.hover();
  await page.mouse.down();
  expect(await card.evaluate(element => new DOMMatrix(getComputedStyle(element).transform).a)).toBeCloseTo(.985, 3);
  await expect(card).toHaveCSS('background-color', restingColor);
  await expect(details).toHaveCount(0);
  await page.mouse.up();
  await expect(details).toBeVisible();
  await expect(card).toHaveCSS('transform', 'none');
  await expect(card).toHaveCSS('background-color', restingColor);

  // A click that takes place entirely within one frame should still show feedback.
  const feedback = await card.evaluate(element => {
    element.click();
    const effect = element.getAnimations()[0]?.effect;
    return { duration: effect?.getTiming().duration, changesColor: effect?.getKeyframes().some(frame => 'backgroundColor' in frame) };
  });
  expect(feedback).toEqual({ duration: 150, changesColor: false });
  await expect(details).toHaveCount(0);
  await expect(card).toHaveCSS('transform', 'none');

  const jumpButton = card.getByTitle('点击跳转到日程');
  await jumpButton.hover();
  await page.mouse.down();
  await expect(card).toHaveCSS('transform', 'none');
  await expect(card).toHaveCSS('background-color', restingColor);
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await expect(details).toHaveCount(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const feedbackCount = await card.evaluate(element => {
    element.click();
    return element.getAnimations().length;
  });
  expect(feedbackCount).toBe(0);
  await expect(details).toBeVisible();
});

test('desktop resizing updates sidebar width on the next frame and preserves manual visibility', async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await openCalendar(page);
  const sidebar = page.locator('#sidebar');
  const fullWidth = await sidebar.evaluate(element => element.offsetWidth);
  expect(fullWidth).toBeGreaterThan(0);

  async function resizeAndRead(width) {
    await page.evaluate(() => {
      window.sidebarResizeFrame = new Promise(resolve => {
        window.addEventListener('resize', () => requestAnimationFrame(() => {
          const sidebar = document.getElementById('sidebar');
          const scroller = document.querySelector('.calendar-month-view');
          resolve({
            width: sidebar.offsetWidth,
            mainRight: document.getElementById('main-content').getBoundingClientRect().right,
            gridFits: scroller.querySelector('[data-scrolled-month-grid]').offsetWidth === scroller.clientWidth,
            transition: getComputedStyle(sidebar).transitionProperty,
          });
        }), { once: true });
      });
    });
    await page.setViewportSize({ width, height: 900 });
    return page.evaluate(() => window.sidebarResizeFrame);
  }

  expect(await resizeAndRead(1090)).toEqual({ width: fullWidth, mainRight: 1090, gridFits: true, transition: 'none' });
  const compact = await resizeAndRead(1060);
  expect(compact.width).toBeLessThanOrEqual(1);
  expect(compact.mainRight).toBe(1060);
  expect(compact.transition).toBe('none');
  expect((await resizeAndRead(1110)).width).toBe(compact.width);
  expect((await resizeAndRead(1140)).width).toBe(fullWidth);

  await expect(sidebar).toHaveCSS('transition-property', 'width, opacity');
  await page.getByTitle('收起侧边栏').click();
  await expect.poll(() => sidebar.evaluate(element => element.offsetWidth)).toBeLessThanOrEqual(1);
  expect((await resizeAndRead(1060)).width).toBeLessThanOrEqual(1);
  await expect(sidebar).toHaveCSS('transition-property', 'width, opacity');
  await page.getByTitle('展开侧边栏').click();
  await expect.poll(() => sidebar.evaluate(element => element.offsetWidth)).toBe(fullWidth);
  expect((await resizeAndRead(1070)).width).toBe(fullWidth);
  expect((await resizeAndRead(1140)).width).toBeLessThanOrEqual(1);
});

for (const layout of ['week', 'paged', 'scrolled']) {
  test(`${layout} calendar pages move together when a swipe reverses`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-16T12:00:00'));
    await openCalendar(page);
    if (layout === 'week') await page.locator('#tour-view-switch').click();
    if (layout === 'paged') await page.getByRole('button', { name: '切换月历排布' }).click();
    const calendar = page.locator(layout === 'week' ? '.calendar-week-view' : '.calendar-month-view');
    await expect(calendar).toHaveCSS('opacity', '1');

    const gestures = await calendar.evaluate(async (scroller, layout) => {
      const pageSelector = layout === 'week' ? '[data-week-page]' : '[data-month-page]';
      const incomingSelector = layout === 'scrolled' ? '[data-scrolled-month-grid]' : `${pageSelector}:not([inert])`;
      const outgoingSelector = layout === 'scrolled' ? '[data-month-slide-snapshot]' : `${pageSelector}[inert]`;
      const swipe = async (direction) => {
        const init = { bubbles: true, button: 0, clientX: 500, clientY: 300 };
        scroller.dispatchEvent(new MouseEvent('mousedown', init));
        scroller.dispatchEvent(new MouseEvent('mouseup', { ...init, clientX: init.clientX + direction * 180 }));
        const frames = [];
        const deadline = performance.now() + 800;
        // Under load, the browser can deliver frames before a new animation's clock advances.
        while (performance.now() < deadline) {
          await new Promise(requestAnimationFrame);
          const incoming = scroller.querySelector(incomingSelector);
          const outgoing = [...scroller.querySelectorAll(outgoingSelector)].at(-1);
          if (!incoming || !outgoing) continue;
          const alignment = layout === 'week' ? [incoming, outgoing].map(element => {
            const header = element.querySelector('[data-week-header]');
            const grid = element.querySelector('[data-date-str]');
            return Math.abs(header.getBoundingClientRect().left - grid.getBoundingClientRect().left);
          }) : [];
          frames.push({ incoming: incoming.getBoundingClientRect().left, outgoing: outgoing.getBoundingClientRect().left, alignment });
          const first = frames[0];
          const last = frames.at(-1);
          if (frames.length >= 3 && ['incoming', 'outgoing'].every(layer => (last[layer] - first[layer]) * direction > 5)) break;
        }
        return frames;
      };
      const left = await swipe(-1);
      const right = await swipe(1);
      return [left, right];
    }, layout);

    for (const [frames, direction] of [[gestures[0], -1], [gestures[1], 1]]) {
      expect(frames.length).toBeGreaterThan(2);
      for (const layer of ['incoming', 'outgoing']) {
        expect((frames.at(-1)[layer] - frames[0][layer]) * direction).toBeGreaterThan(5);
      }
      expect(frames.flatMap(frame => frame.alignment).every(delta => delta < 1)).toBe(true);
    }
    await expect(calendar.locator('[data-month-slide-snapshot], [data-week-page][inert], [data-month-page][inert]')).toHaveCount(0);
  });
}

test('vertical scrolling crossfades the outgoing and incoming month highlights', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.clock.setFixedTime(new Date('2026-10-16T12:00:00'));
  await openCalendar(page);
  const scroller = page.locator('.calendar-month-view');
  const outgoing = scroller.locator('[data-date="2026-10-31"]');
  const incoming = scroller.locator('[data-date="2026-11-01"]');
  await scroller.evaluate(element => {
    const header = element.querySelector('[data-calendar-weekdays]').offsetHeight;
    const anchor = header + (element.clientHeight - header) * .382;
    element.scrollTop = element.querySelector('[data-date="2026-10-31"]').offsetTop + 2 - anchor;
  });
  await expect(outgoing).toHaveCSS('opacity', '1');
  await expect(incoming).toHaveCSS('opacity', '0.6');

  const frames = await scroller.evaluate(async element => {
    const oldCell = element.querySelector('[data-date="2026-10-31"]');
    const newCell = element.querySelector('[data-date="2026-11-01"]');
    element.scrollTop += newCell.offsetTop - oldCell.offsetTop;
    const samples = [];
    const start = performance.now();
    do {
      await new Promise(requestAnimationFrame);
      samples.push({
        outgoing: Number(getComputedStyle(oldCell).opacity),
        incoming: Number(getComputedStyle(newCell).opacity),
        tint: Number(getComputedStyle(newCell, '::before').opacity),
      });
    } while (performance.now() - start < 220);
    return samples;
  });
  expect(frames.some(({ outgoing, incoming, tint }) =>
    outgoing > .6 && outgoing < 1 && incoming > .6 && incoming < 1 && tint > 0 && tint < 1
  )).toBe(true);
  await expect(outgoing).toHaveCSS('opacity', '0.6');
  await expect(incoming).toHaveCSS('opacity', '1');
  await expect(incoming).toHaveCSS('transition-property', 'opacity');
  await expect(incoming).toHaveCSS('transition-duration', '0.36s');
  await expect(incoming).toHaveCSS('transition-timing-function', 'ease-in-out');
});

test('date hover fades in and out in both month layouts', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-10-16T12:00:00'));
  await openCalendar(page);
  const toolbar = page.locator('#tour-view-switch');

  async function observeHover(cell, event, move) {
    await cell.evaluate((element, event) => {
      window.dateHoverFrameSamples = new Promise(resolve => {
        element.addEventListener(event, async () => {
          const samples = [];
          const start = performance.now();
          do {
            await new Promise(requestAnimationFrame);
            samples.push(Number(getComputedStyle(element, '::before').opacity));
          } while (performance.now() - start < 190);
          resolve(samples);
        }, { once: true });
      });
    }, event);
    await move();
    const samples = await page.evaluate(() => window.dateHoverFrameSamples);
    expect(samples.some(opacity => opacity > 0 && opacity < 1)).toBe(true);
  }

  for (const layout of ['[data-scrolled-month-grid]', '[data-month-page]']) {
    const cell = page.locator(`${layout} [data-date="2026-10-16"]`);
    const duration = await cell.evaluate(element => getComputedStyle(element, '::before').transitionDuration);
    expect(duration).toBe('0.26s');
    await toolbar.hover();
    await observeHover(cell, 'pointerenter', () => cell.hover());
    await observeHover(cell, 'pointerleave', () => toolbar.hover());
    if (layout === '[data-scrolled-month-grid]') {
      await page.getByRole('button', { name: '切换月历排布' }).click();
    }
  }
});

test('month/week transitions mount immediately and settle after rapid reversal', async ({ page }) => {
  await openCalendar(page);
  await page.evaluate(async () => {
    document.querySelector('#tour-view-switch').click();
    await new Promise(requestAnimationFrame);
  });
  await expect(page.locator('.calendar-week-view')).toHaveCount(1);
  // Reverse while the outgoing month is still present.
  await page.locator('#tour-view-switch').click();
  await expect(page.locator('.calendar-month-view')).toHaveCount(1);
  await expect(page.locator('.calendar-week-view')).toHaveCount(0);
  await expect(page.locator('.calendar-month-view')).toHaveCSS('opacity', '1');
  await page.locator('#tour-view-switch').click();
  await expect(page.locator('.calendar-week-view')).toHaveCSS('opacity', '1');
  await expect(page.locator('.calendar-month-view')).toHaveCount(0);
  const slider = page.locator('.week-zoom-slider');
  await slider.evaluate(el => {
    for (const value of ['60', '90', '70']) {
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await expect(slider).toHaveValue('70');
  await expect(page.locator('.calendar-week-view')).toHaveCSS('--slot-height', '70px');
  expect(await page.locator('#main-content').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('reduced motion reaches the final calendar state without a visible transition', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openCalendar(page);
  const highlightDuration = await page.locator('.month-cell').first()
    .evaluate(cell => parseFloat(getComputedStyle(cell).transitionDuration));
  expect(highlightDuration).toBeLessThanOrEqual(.001);
  await page.locator('#tour-view-switch').click();
  await expect(page.locator('.calendar-week-view')).toHaveCSS('opacity', '1');
  await expect(page.locator('.calendar-month-view')).toHaveCount(0);
  const durations = await page.locator('.week-day-column').first().evaluate(el => getComputedStyle(el).transitionDuration);
  expect(durations.split(',').every(value => parseFloat(value) <= .001)).toBe(true);
});

test('drawer and modal visibly overshoot and settle', async ({ page }) => {
  await openCalendar(page);
  const scales = await page.evaluate(async () => {
    document.querySelector('#library-toggle').click();
    const samples = [];
    const start = performance.now();
    while (performance.now() - start < 850) {
      await new Promise(requestAnimationFrame);
      const panel = document.querySelector('#resource-library');
      if (panel) samples.push(new DOMMatrix(getComputedStyle(panel).transform).a);
    }
    return samples;
  });
  expect(Math.max(...scales)).toBeGreaterThan(1.005);
  expect(scales.at(-1)).toBeCloseTo(1, 3);
  await page.locator('#resource-library').press('Escape');
  await expect(page.locator('#resource-library')).toHaveCount(0);
  const modalScales = await page.evaluate(async () => {
    document.querySelector('#tour-new-task').click();
    const samples = [];
    const start = performance.now();
    while (performance.now() - start < 750) {
      await new Promise(requestAnimationFrame);
      const modal = document.querySelector('.modal-window');
      if (modal) samples.push(new DOMMatrix(getComputedStyle(modal).transform).a);
    }
    return samples;
  });
  expect(Math.max(...modalScales)).toBeGreaterThan(1.001);
  expect(modalScales.at(-1)).toBeCloseTo(1, 3);
});

test('reopening a closing drawer continues its position instead of restarting offscreen', async ({ page }) => {
  await openCalendar(page);
  await page.locator('#library-toggle').click();
  await expect(page.locator('#resource-library')).toHaveCSS('transform', 'none');
  const positions = await page.evaluate(async () => {
    const toggle = document.querySelector('#library-toggle');
    toggle.click();
    for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    const before = new DOMMatrix(getComputedStyle(document.querySelector('#resource-library')).transform).m41;
    toggle.click();
    await new Promise(requestAnimationFrame);
    const after = new DOMMatrix(getComputedStyle(document.querySelector('#resource-library')).transform).m41;
    return { before, after };
  });
  expect(Math.abs(positions.after - positions.before)).toBeLessThan(80);
  await expect(page.locator('#resource-library')).toHaveCSS('transform', 'none');
});
