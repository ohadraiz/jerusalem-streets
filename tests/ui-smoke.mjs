// Run: node tests/ui-smoke.mjs
// Requires Playwright installed separately. Set PLAYWRIGHT_MODULE to its module
// path if it is not resolvable normally, and CHROME_PATH if necessary.
// JLM_PAGE=beta.html runs the same suite against the beta build (the beta tooling
// aside is hidden and the beta storage key is used); JLM_ONLY=<text> runs only the
// scenarios whose label contains that text.
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
let playwright;
try {
  try { playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright'); }
  catch (error) {
    if (process.env.PLAYWRIGHT_MODULE) throw error;
    const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();
    playwright = require(path.join(globalRoot, '@playwright/cli/node_modules/playwright'));
  }
} catch (error) {
  console.error('FAIL: Playwright unavailable. Install it separately or set PLAYWRIGHT_MODULE:', error.message);
  process.exit(1);
}

const reserve = createServer();
reserve.listen(0, '127.0.0.1');
await once(reserve, 'listening');
const port = reserve.address().port;
await new Promise(resolve => reserve.close(resolve));
const server = spawn(process.execPath, ['serve.js'], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverOutput = '';
server.stdout.on('data', data => { serverOutput += data; });
server.stderr.on('data', data => { serverOutput += data; });
let browser;
let failures = 0;
const pageName = process.env.JLM_PAGE || 'app.html';
const storageKey = process.env.JLM_STORAGE_KEY || (pageName === 'beta.html' ? 'jlm-street-journal-beta-v1' : 'jlm-street-journal-v1');
const url = `http://127.0.0.1:${port}/${pageName}`;

async function waitForServer() {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw new Error(`serve.js exited: ${serverOutput}`);
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`serve.js did not start: ${serverOutput}`);
}
async function scenario(label, viewport, fn, options = {}) {
  if (process.env.JLM_ONLY && !label.includes(process.env.JLM_ONLY)) return;
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce', ...(options.touch ? { hasTouch: true } : {}) });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    if (options.captureLeaflet) {
      // Capture the actual map for read-only projection; do not invoke selection APIs.
      await page.addInitScript(() => {
        let leaflet;
        Object.defineProperty(window, 'L', { configurable: true, get: () => leaflet, set: value => {
          leaflet = value;
          if (value && value.Map) value.Map.addInitHook(function () { window.__smokeMap = this; });
        } });
      });
    }
    await page.route('**/*', route => {
      const request = new URL(route.request().url());
      return request.origin === `http://127.0.0.1:${port}` && !(options.blockLeaflet && request.pathname.endsWith('/assets/vendor/leaflet/leaflet.js')) ? route.continue() : route.abort();
    });
    if (pageName === 'beta.html') {
      // The beta tooling aside sits over the app and is not part of the public UI.
      await page.goto(url, { waitUntil: 'load' });
      await page.evaluate(() => {
        const style = document.createElement('style');
        style.textContent = '.beta-panel { display: none !important; }';
        document.head.append(style);
      });
    } else {
      await page.goto(url, { waitUntil: 'load' });
    }
    await page.locator('#street-list').waitFor({ state: 'attached' });
    if (viewport.width > 900) {
      assert.equal(await page.locator('#list-toggle').getAttribute('aria-expanded'), 'false', 'desktop list starts closed');
      await page.locator('#list-toggle').click();
    }
    await page.locator('#street-list').waitFor({ state: 'visible' });
    await fn(page);
    assert.deepEqual(errors, [], 'uncaught page errors');
    console.log(`PASS ${label}`);
  } catch (error) {
    failures++;
    console.error(`FAIL ${label}: ${error.stack || error}`);
    if (errors.length) console.error('Uncaught page errors:', errors);
  } finally { await context.close(); }
}
async function panels(page, selected) {
  for (const name of ['streets', 'filters', 'progress']) {
    assert.equal(await page.locator(`#tab-${name}`).getAttribute('aria-selected'), String(name === selected), `${name} selected`);
    assert.equal(await page.locator(`#panel-${name}`).isVisible(), name === selected, `${name} panel visible`);
  }
}
async function stored(page) {
  return page.evaluate(key => Object.keys(JSON.parse(localStorage.getItem(key) || '{"visited":{}}').visited || {}), storageKey);
}
async function selectStreet(page) {
  const options = page.locator('.list-options');
  if (!(await options.evaluate(node => node.open))) await page.locator('.list-options__summary').click();
  await page.locator('[data-view="all"]').click();
  const row = page.locator('#street-list .street[data-id]').first();
  await row.waitFor({ state: 'visible' });
  const id = await row.getAttribute('data-id');
  await row.locator('[data-action="goto"]').click();
  await page.locator('#street-card').waitFor({ state: 'visible' });
  return id;
}
async function state(page, id, visited) {
  await page.waitForFunction(({ id, visited, key }) => {
    const data = JSON.parse(localStorage.getItem(key) || '{"visited":{}}');
    return Boolean((data.visited || {})[id]) === visited;
  }, { id, visited, key: storageKey });
  assert.deepEqual(await stored(page), visited ? [id] : [], 'stored visit IDs');
  assert.equal(await page.locator(`#street-list .street[data-id="${id}"] [data-action="toggle-visit"]`).getAttribute('aria-pressed'), String(visited), 'list row visit state');
  assert.equal(await page.locator('#street-card').getByRole('button', { name: visited ? 'בטל סימון ביקור' : 'הייתי ברחוב הזה', exact: true }).count(), 1, 'card visit control');
  assert.equal(await page.locator('#first-visit-prompt').evaluate(prompt => prompt.hidden), visited, 'first-visit prompt follows the journal');
  await page.locator('#tab-progress').click();
  assert.equal((await page.locator('#panel-progress #stat-visited').innerText()).trim(), visited ? '1' : '0', 'progress visited count');
  await page.locator('#tab-streets').click();
}

// Find a visible midpoint on real street geometry, at least 35 CSS pixels from
// every other street. This avoids assuming a particular winner in overlapping
// hit areas or main-street priority. Use the real map projection for Leaflet;
// reproduce the fallback's documented fit/zoom Mercator projection for canvas.
async function mapPoint(page, fallbackZooms) {
  return page.evaluate(({ fallbackZooms }) => {
    const container = document.querySelector('#map-canvas');
    const rect = container.getBoundingClientRect();
    const merc = ([lat, lng]) => [(lng + 180) / 360, (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2];
    const active = new Set(window.JLMAPI.getStreets().map(street => street.id));
    const streets = window.JLM_GEO.streets.filter(street => active.has(street.id) && Number.isFinite(street.lat) && Number.isFinite(street.lng)).map(street => {
      const paths = (street.paths || (street.path ? [street.path] : [])).filter(line => Array.isArray(line) && line.length >= 2);
      return { id: street.id, name: street.name, center: [street.lat, street.lng], paths };
    });
    let project;
    if (fallbackZooms === null) {
      const map = window.__smokeMap;
      if (!map) throw new Error('Leaflet map capture unavailable');
      project = point => { const p = map.latLngToContainerPoint(point); return [p.x, p.y]; };
    } else {
      const all = streets.flatMap(street => [merc(street.center), ...street.paths.flatMap(line => line.map(merc))]);
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [x, y] of all) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
      const scale = Math.min(256 * 2 ** 18, Math.max(256, Math.min(rect.width / (Math.max(maxX - minX, 0.0004) * 1.25), rect.height / (Math.max(maxY - minY, 0.0004) * 1.25))) * 1.4 ** fallbackZooms);
      project = point => { const p = merc(point); return [(p[0] - (minX + maxX) / 2) * scale + rect.width / 2, (p[1] - (minY + maxY) / 2) * scale + rect.height / 2]; };
    }
    const projected = streets.map(street => ({ ...street, lines: street.paths.map(line => line.map(project)), point: project(street.center) }));
    const distance = (p, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
    };
    for (const street of projected) for (const line of street.lines) for (let i = 1; i < line.length; i++) {
      const p = [(line[i - 1][0] + line[i][0]) / 2, (line[i - 1][1] + line[i][1]) / 2];
      if (p[0] < 60 || p[0] > rect.width - 60 || p[1] < 60 || p[1] > rect.height - 60) continue;
      const target = document.elementFromPoint(rect.left + p[0], rect.top + p[1]);
      if (!target || !container.contains(target) || target.closest('.leaflet-control, .map-fallback__controls')) continue;
      const isolated = projected.every(other => other.id === street.id || (other.lines.length ? other.lines.every(path => path.slice(1).every((b, j) => distance(p, path[j], b) > 35)) : Math.hypot(p[0] - other.point[0], p[1] - other.point[1]) > 35));
      if (!isolated) continue;
      // The app picks the nearest visible line within its own hit radius, and at low
      // zoom a main street may win over a closer alley. Accept any street whose line
      // passes within 14px of the tap; anything further away would be a real bug.
      const near = projected.filter(other => {
        if (other.lines.length) return other.lines.some(path => path.slice(1).some((b, j) => distance(p, path[j], b) <= 14));
        return Math.hypot(p[0] - other.point[0], p[1] - other.point[1]) <= 14;
      }).map(other => other.name);
      return { x: rect.left + p[0], y: rect.top + p[1], id: street.id, name: street.name, near };
    }
    throw new Error('No isolated visible street segment found');
  }, { fallbackZooms });
}
async function assertMapSelection(page, point) {
  // A map tap opens the map's own card: a Leaflet popup, or the canvas card when
  // Leaflet is unavailable. The rail card is reserved for list selection.
  const card = page.locator('.leaflet-popup .map-popup, .map-fallback-card .map-popup').first();
  await card.waitFor({ state: 'visible' });
  // The card can be visible while its content is still being filled in, and innerText
  // depends on layout that a zoom animation is still moving; read textContent instead.
  const title = await card.locator('.map-popup__title').evaluate(node => node.textContent.trim());
  assert.ok(title, 'card shows a street name');
  assert.ok(point.near.includes(title), `tap at ${Math.round(point.x)},${Math.round(point.y)} selected "${title}"; streets within 14px: ${point.near.join(', ') || 'none'}`);
  assert.equal(await card.getByRole('button', { name: 'הייתי ברחוב הזה', exact: true }).count(), 1, 'card remains unvisited');
  assert.deepEqual(await stored(page), [], 'map tap must not record a visit');
}
async function runViewport(name, viewport) {
  if (name === 'desktop') await scenario('desktop ranked search', viewport, async page => {
    const input = page.locator('input[type="search"]');
    for (const [query, ids] of [
      ['יפו', ['yafo','jlm-4d8aba63cd','jlm-a7ce72f236','jlm-571c8a3f26','jlm-49d0327d14','jlm-751760881b','jlm-96503193e0','jlm-24c08b61eb']],
      ['בן־יהודה', ['ben-yehuda']], ['בןיהודה', []]
    ]) {
      await input.fill(query);
      await page.waitForFunction(expected => JSON.stringify(Array.from(document.querySelectorAll('#street-list li.street'), el => el.dataset.id)) === JSON.stringify(expected), ids);
    }
    assert.deepEqual(await stored(page), []);
  });
  await scenario(`${name} 1 load`, viewport, async page => { await panels(page, 'streets'); assert.deepEqual(await stored(page), []); });
  await scenario(`${name} 2 select without visit`, viewport, async page => { const id = await selectStreet(page); await state(page, id, false); });
  await scenario(`${name} 3 mark visit`, viewport, async page => {
    const id = await selectStreet(page);
    await page.locator('#street-card').getByRole('button', { name: 'הייתי ברחוב הזה', exact: true }).click();
    await state(page, id, true);
    await page.reload();
    assert.deepEqual(await stored(page), [id], 'first visit survives reload');
    assert.equal(await page.locator('#stat-visited').textContent(), '1', 'saved visit restored');
    assert.equal(await page.locator('#first-visit-prompt').isHidden(), true, 'returning journal skips the prompt');
  });
  await scenario(`${name} 4 remove visit`, viewport, async page => {
    const id = await selectStreet(page);
    await page.locator('#street-card').getByRole('button', { name: 'הייתי ברחוב הזה', exact: true }).click();
    await state(page, id, true);
    await page.locator('#street-card').getByRole('button', { name: 'בטל סימון ביקור', exact: true }).click();
    await state(page, id, false);
    await page.locator('#toast-undo').click();
    await state(page, id, true);
  });
  await scenario(`${name} 5 tabs and RTL keyboard`, viewport, async page => {
    for (const name of ['filters', 'progress', 'streets']) { await page.locator(`#tab-${name}`).click(); await panels(page, name); }
    await page.locator('#tab-streets').focus();
    for (const [key, target] of [['ArrowLeft', 'filters'], ['ArrowRight', 'streets'], ['End', 'progress'], ['Home', 'streets'], ['ArrowRight', 'progress']]) {
      await page.keyboard.press(key); await panels(page, target);
      assert.equal(await page.evaluate(() => document.activeElement.id), `tab-${target}`, `${key} focus`);
    }
  });
}
try {
  await waitForServer();
  const executablePath = process.env.CHROME_PATH || (process.platform === 'win32' ? path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe') : undefined);
  browser = await playwright.chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  await runViewport('desktop', { width: 1280, height: 800 });
  await runViewport('mobile', { width: 390, height: 844 });
  await scenario('map Leaflet touch selects without visit', { width: 1280, height: 800 }, async page => {
    await page.waitForFunction(() => window.__smokeMap && window.JLMMap?.isReady());
    assert.equal(await page.locator('.leaflet-container').count(), 1, 'Leaflet renderer active');
    assert.equal(await page.locator('.map-fallback__canvas').count(), 0, 'fallback not active');
    assert.deepEqual(await stored(page), [], 'initial visits');
    await page.locator('#list-toggle').click();
    // Zoom through the map UI so segment separation is measurable.
    // Zoom through the map UI so segment separation is measurable. The zoom is
    // animated, so measure only after it settles, or the tap lands on stale geometry.
    for (let i = 0; i < 5; i++) await page.locator('.leaflet-control-zoom-in').click();
    await page.waitForTimeout(1200);
    const point = await mapPoint(page, null);
    await page.touchscreen.tap(point.x, point.y);
    await assertMapSelection(page, point);
  }, { touch: true, captureLeaflet: true });
  await scenario('map fallback touch and drag without visit', { width: 1280, height: 800 }, async page => {
    await page.locator('.map-fallback__canvas').waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => typeof window.L), 'undefined', 'Leaflet script blocked');
    assert.equal(await page.locator('.leaflet-container').count(), 0, 'Leaflet renderer inactive');
    assert.deepEqual(await stored(page), [], 'initial visits');
    await page.locator('#list-toggle').click();
    const zooms = 7;
    for (let i = 0; i < zooms; i++) await page.getByRole('button', { name: 'התקרבות', exact: true }).click();
    const point = await mapPoint(page, zooms);
    const cdp = await page.context().newCDPSession(page);
    // 24px exceeds the fallback's 8px threshold; release directly on the
    // shifted segment, so treating the drag as a tap would select it.
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: point.x, y: point.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x + 24, y: point.y }] });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    assert.equal(await page.locator('#street-card').isVisible(), false, 'drag beyond threshold must not select');
    assert.deepEqual(await stored(page), [], 'drag must not record a visit');
    await page.touchscreen.tap(point.x + 24, point.y);
    await assertMapSelection(page, point);
    await cdp.detach();
  }, { touch: true, blockLeaflet: true });
  await scenario('mobile 6 sheet states and focus', { width: 390, height: 844 }, async page => {
    for (const target of ['expanded', 'half', 'collapsed']) {
      await page.locator(`.sheet-states [data-sheet-target="${target}"]`).click();
      assert.equal(await page.locator('#rail').getAttribute('data-sheet'), target, 'sheet state');
      for (const state of ['collapsed', 'half', 'expanded']) assert.equal(await page.locator(`.sheet-states [data-sheet-target="${state}"]`).getAttribute('aria-pressed'), String(state === target), `${state} pressed`);
      if (target === 'collapsed') assert.equal(await page.evaluate(() => document.activeElement.classList.contains('sheet-expand')), true, 'focus moved to the expand control');
    }
    await page.locator('.sheet-expand').click();
    assert.equal(await page.locator('#rail').getAttribute('data-sheet'), 'half', 'reopen collapsed sheet');
  });
  await scenario('mobile 8 bottom sheet keeps the map and the card', { width: 390, height: 844 }, async page => {
    const rail = page.locator('#rail');
    assert.equal(await rail.getAttribute('data-sheet'), 'half', 'rail opens at half');
    const box = await rail.boundingBox();
    assert.ok(box.height <= 844 * 0.6, `bottom sheet leaves the map visible: ${Math.round(box.height)}px`);
    assert.ok(box.y >= 844 * 0.35, `bottom sheet sits low: ${Math.round(box.y)}px`);
    const id = await selectStreet(page);
    assert.equal(await rail.getAttribute('data-sheet'), 'half', 'listing a street keeps the sheet open');
    const card = page.locator('#street-card');
    assert.equal(await card.isVisible(), true, 'the street card is visible in the sheet');
    assert.equal((await card.locator('.map-popup__title').innerText()).trim(), (await page.locator(`#street-list .street[data-id="${id}"] .street__name`).innerText()).trim(), 'card names the selected street');
    assert.equal(await page.locator(`#street-list .street[data-id="${id}"]`).getAttribute('aria-current'), 'true', 'selected row marked');
    await page.locator('#rail .sheet-handle').click();
    assert.equal(await rail.getAttribute('data-sheet'), 'expanded', 'the handle cycles the sheet');
  }, { touch: true });
  await scenario('desktop 7 panel toggle focus', { width: 1280, height: 800 }, async page => {
    const toggle = page.locator('#list-toggle');
    await toggle.focus(); await page.keyboard.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false', 'panel closed');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'list-toggle', 'focus after close');
    await page.keyboard.press('Enter');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true', 'panel reopened');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'list-toggle', 'focus after reopen');
  });
} catch (error) { failures++; console.error('FAIL setup:', error.stack || error); }
finally {
  if (browser) await browser.close();
  if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  console.log(`serve.js stopped (pid ${server.pid}); failures: ${failures}`);
}
if (failures) process.exitCode = 1;
