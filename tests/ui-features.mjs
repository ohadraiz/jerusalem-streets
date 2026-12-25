// Run: node tests/ui-features.mjs      (JLM_PAGE=beta.html for the beta build, JLM_ONLY=<text> for some scenarios)
// Regression checks for search, opening a street, the 3D building layer, narrow screens and journal data safety.
// Requires Playwright and Chrome exactly like tests/ui-smoke.mjs. External requests (map tiles) are blocked.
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
try { playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright'); }
catch {
  const globalRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8', shell: process.platform === 'win32' }).trim();
  playwright = require(path.join(globalRoot, '@playwright/cli/node_modules/playwright'));
}
const reserve = createServer();
reserve.listen(0, '127.0.0.1');
await once(reserve, 'listening');
const port = reserve.address().port;
await new Promise(resolve => reserve.close(resolve));
const server = spawn(process.execPath, ['serve.js'], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });

const pageName = process.env.JLM_PAGE || 'app.html';
const KEY = pageName === 'beta.html' ? 'jlm-street-journal-beta-v1' : 'jlm-street-journal-v1';
const base = `http://127.0.0.1:${port}`;
const DESKTOP = { width: 1280, height: 800 };
const REHAVIA = [31.7765, 35.2135];

// A journal as version 1.6.1 saved it, using every field of schema 1.
const JOURNAL = JSON.stringify({
  schema: 1,
  visited: {
    'ben-yehuda': { date: '2026-11-02', note: 'הערה עם "מרכאות", פסיק ו<b>', rating: 4, mood: '' },
    yafo: { date: '2026-10-20', note: '=1+1', rating: 0, mood: '' },
    'custom-1': { date: '2026-09-01', note: '', rating: 5, mood: '' }
  },
  custom: [{ id: 'custom-1', name: 'סמטה שלי', area: 'אחר' }],
  deleted: ['jlm-4d8aba63cd'],
  manualCompletions: {},
  settings: { voice: false, sound: false }
});

let failures = 0;
let browser;
const jobs = [];
function scenario(label, viewport, fn, options = {}) {
  if (process.env.JLM_ONLY && !label.includes(process.env.JLM_ONLY)) return;
  jobs.push(async () => {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce', acceptDownloads: true, ...(options.context || {}) });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.route('**/*', route => route.request().url().startsWith(base) || route.request().url().startsWith('blob:') ? route.continue() : route.abort());
      if (options.journal) await page.addInitScript(([key, value]) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, [KEY, options.journal]);
      await page.goto(`${base}/${pageName}${options.query || ''}`, { waitUntil: 'load' });
      await page.addStyleTag({ content: '.beta-panel, .beta-badge, .beta-toggle { display: none !important; }' });
      await page.waitForFunction(() => window.JLMMap?.leaflet());
      await fn(page, context);
      assert.deepEqual(errors, [], 'uncaught page errors');
      console.log(`PASS ${label}`);
    } catch (error) {
      failures++;
      console.error(`FAIL ${label}: ${error.stack || error}`);
      if (errors.length) console.error('Uncaught page errors:', errors);
    } finally { await context.close(); }
  });
}

// textContent: rows below the screen are not laid out (content-visibility), and innerText is empty for them.
const names = page => page.locator('#street-list .street__name').allTextContents();
const journal = page => page.evaluate(key => localStorage.getItem(key), KEY);
const goTo = async (page, center, zoom) => {
  await page.evaluate(([c, z]) => { window.JLMMap.leaflet().setView(c, z, { animate: false }); }, [center, zoom]);
};
/** How much of the building canvas is painted, and how much of it is blue (visited streets). */
const painted = page => page.evaluate(() => {
  const canvas = document.querySelector('.map-buildings');
  if (!canvas || canvas.style.opacity !== '1' || !canvas.width) return { share: 0, blue: 0 };
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  let on = 0, blue = 0, total = 0;
  for (let i = 0; i < data.length; i += 4 * 37) { total++; if (data[i + 3] > 200) { on++; if (data[i + 2] > data[i] + 25) blue++; } }
  return { share: on / total, blue: blue / total };
});
const waitPainted = async page => {
  for (let i = 0; i < 60; i++) { const now = await painted(page); if (now.share > 0.1) return now; await page.waitForTimeout(100); }
  throw new Error('no buildings were painted');
};
/** True when the element itself is what a finger would hit at its centre. */
const reachable = (page, selector) => page.locator(selector).evaluate(node => {
  const r = node.getBoundingClientRect();
  const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return Boolean(hit && (hit === node || node.contains(hit)));
});

/** Centre of a street segment with no other street near it, inside the given part of the map (container pixels). */
const isolatedStreet = (page, box, gap = 40) => page.evaluate(([box, wanted]) => {
  const map = window.JLMMap.leaflet(), canvas = document.querySelector('#map-canvas'), rect = canvas.getBoundingClientRect();
  const all = window.JLM_GEO.streets.flatMap(street => street.paths.flatMap(line => line.slice(1).map((b, i) => ({ name: street.name, a: map.latLngToContainerPoint(line[i]), b: map.latLngToContainerPoint(b) }))));
  const away = (x, y, s) => { const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y, t = Math.max(0, Math.min(1, ((x - s.a.x) * dx + (y - s.a.y) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(x - s.a.x - t * dx, y - s.a.y - t * dy); };
  for (const s of all) {
    const x = (s.a.x + s.b.x) / 2, y = (s.a.y + s.b.y) / 2;
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) continue;
    if (!canvas.contains(document.elementFromPoint(rect.x + x, rect.y + y))) continue;
    if (all.every(o => o.name === s.name || away(x, y, o) > wanted)) return { x: rect.x + x, y: rect.y + y, name: s.name };
  }
  return null;
}, [box, gap]);
/** Opens the card of a street by clicking the map, then its extra details; nothing may hide the card or be hidden by it. */
const checkMapCard = async (page, box, gap) => {
  const target = await isolatedStreet(page, box, gap);
  assert.ok(target, 'an isolated street segment is on screen');
  await page.mouse.click(target.x, target.y);
  const card = page.locator('.leaflet-popup');
  await card.locator('.map-popup__title', { hasText: target.name }).waitFor();
  const clear = async when => {
    await page.waitForTimeout(500); // the map may still be moving the card into view
    const state = await page.evaluate(() => {
      const card = document.querySelector('.leaflet-popup-content-wrapper').getBoundingClientRect();
      const hit = node => { const r = node.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return Boolean(at && (at === node || node.contains(at))); };
      const covering = [...document.querySelectorAll('.map-tools__button, .leaflet-control-zoom, #map-heights-note, .map-legend, .topbar, .topbar__progress')].filter(node => {
        const r = node.getBoundingClientRect();
        return r.width && r.left < card.right - 1 && r.right > card.left + 1 && r.top < card.bottom - 1 && r.bottom > card.top + 1;
      }).map(node => node.id || node.className);
      const wide = [...document.querySelectorAll('.leaflet-popup .btn')].filter(node => { const r = node.getBoundingClientRect(); return r.width && (r.left < card.left || r.right > card.right); }).length;
      return { covering, wide, inside: card.left >= 0 && card.right <= innerWidth, title: hit(document.querySelector('.leaflet-popup .map-popup__title')), close: hit(document.querySelector('.leaflet-popup-close-button')) };
    });
    assert.deepEqual(state, { covering: [], wide: 0, inside: true, title: true, close: true }, `the card is fully visible ${when}`);
  };
  await clear('when it opens');
  assert.equal(await page.locator('#map-heights-note').isVisible(), true, 'the estimate note stays while a card is open');
  await card.locator('.map-popup__extra summary').click();
  await card.locator('.map-popup__links').waitFor();
  await clear('with the extra details');
  await card.locator('.leaflet-popup-close-button').click();
  await card.waitFor({ state: 'detached' });
  assert.ok(await reachable(page, '#map-tool-buildings'), 'the map buttons are back after closing the card');
};

scenario('search in Hebrew, English and with a typo', DESKTOP, async page => {
  await page.click('#list-toggle');
  const search = async (text, expected) => {
    await page.fill('#search', text);
    await page.waitForFunction(name => document.querySelector('#street-list .street__name')?.textContent.trim() === name, expected);
  };
  await search('עמק רפאים', 'עמק רפאים');
  await search('emek refaim', 'עמק רפאים');
  await search('Jaffa', 'יפו');
  await page.fill('#search', 'עמק ריפאים');
  await page.locator('[data-action="search-guess"]', { hasText: 'עמק רפאים' }).click();
  await page.waitForFunction(() => document.querySelector('#street-list .street__name')?.textContent.trim() === 'עמק רפאים');
  await page.fill('#search', 'רחביה');
  await page.locator('.search-suggestion--area').first().click();
  assert.equal(await page.locator('#area-filter').inputValue(), 'רחביה');
  assert.equal(await page.locator('#search').inputValue(), '');
  await page.fill('#search', 'רחוב שלא קיים בכלל');
  await page.click('[data-action="add-from-search"]');
  assert.equal(await page.locator('#add-name').inputValue(), 'רחוב שלא קיים בכלל');
});

scenario('open a street from search and from a link', DESKTOP, async page => {
  await page.locator('#street-card .map-popup__title', { hasText: 'בן יהודה' }).waitFor({ state: 'visible' }); // the shared link opens its street
  await page.fill('#search', 'emek refaim');
  await page.locator('#search-suggestions button', { hasText: 'עמק רפאים' }).first().click();
  // A search result only moves the map; the card opens from the list row (or a map click).
  await page.locator('#street-list .street', { hasText: 'עמק רפאים' }).first().locator('[data-action="goto"]').click();
  await page.waitForFunction(() => document.querySelector('#street-card .map-popup__title')?.textContent.trim() === 'עמק רפאים');
  await page.locator('#street-card .map-popup__extra summary').click();
  const href = await page.locator('#street-card .map-popup__links a').getAttribute('href');
  assert.match(href, /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&travelmode=walking&destination=31\.\d+%2C35\.\d+$/);
  const distance = await page.evaluate(() => {
    const street = window.JLM_GEO.streets.find(row => row.name === 'עמק רפאים');
    return window.JLMStreetGeo.distance(street, window.JLMMap.leaflet().getCenter().lat, window.JLMMap.leaflet().getCenter().lng);
  });
  assert.ok(distance < 600, `the map moved to the street: ${Math.round(distance)} m`);
}, { query: '?street=ben-yehuda' });

for (const [label, viewport, context] of [['desktop', DESKTOP, {}], ['phone', { width: 390, height: 740 }, { hasTouch: true, isMobile: true }]]) {
  scenario(`street link opens its card when the map and list load late, ${label}`, viewport, async page => {
    await page.route(/\/(map|ui)\.js/, async route => { await new Promise(resolve => setTimeout(resolve, 500)); await route.continue(); });
    await page.goto(`${base}/${pageName}?street=ben-yehuda`, { waitUntil: 'load' });
    await page.locator('#street-card .map-popup__title', { hasText: 'בן יהודה' }).waitFor({ state: 'visible' });
    assert.doesNotMatch(await page.locator('#toast').textContent(), /אינה זמינה/, 'no false "map unavailable" message');
  }, { context });
}

scenario('3D: fly in, estimate note, blue buildings, off and on, remembered', DESKTOP, async page => {
  const button = page.locator('#map-tool-buildings');
  const note = page.locator('#map-heights-note');
  assert.equal(await button.getAttribute('aria-pressed'), 'true', 'on by default');
  assert.equal(await note.isVisible(), false, 'no note while no building is shown');
  await button.click();
  await page.waitForFunction(() => window.JLMMap.leaflet().getZoom() === 17);
  await goTo(page, REHAVIA, 17);
  const before = await waitPainted(page);
  assert.equal(before.blue, 0, 'nothing visited, nothing blue');
  assert.equal(await note.isVisible(), true, 'note is shown with the buildings');
  assert.match(await note.innerText(), /הגובה של רוב המבנים משוער/);
  // A street under the layer is still what a click selects.
  const id = await page.evaluate(() => {
    const map = window.JLMMap.leaflet(), size = map.getSize();
    const street = window.JLM_GEO.streets.find(row => row.paths.some(line => line.some(p => {
      const c = map.latLngToContainerPoint(p);
      return c.x > 300 && c.x < size.x - 300 && c.y > 250 && c.y < size.y - 200;
    })));
    window.JLMAPI.setVisited(street.id, true);
    return street.id;
  });
  await page.waitForFunction(() => window.JLMBuildings.state().close);
  for (let i = 0; i < 30 && !(await painted(page)).blue; i++) await page.waitForTimeout(100);
  assert.ok((await painted(page)).blue > 0, 'buildings by the visited street turned blue');
  await page.evaluate(street => window.JLMAPI.setVisited(street, false), id);
  await button.click();
  assert.equal(await button.getAttribute('aria-pressed'), 'false');
  await page.waitForFunction(() => document.querySelector('.map-buildings').style.opacity === '0');
  assert.equal(await note.isVisible(), false, 'note leaves with the buildings');
  await page.waitForTimeout(900); // the last map position is saved after a short pause
  await page.reload();
  await page.waitForFunction(() => window.JLMMap?.leaflet());
  assert.equal(await button.getAttribute('aria-pressed'), 'false', 'off is remembered');
  assert.equal(await page.evaluate(() => window.JLMMap.leaflet().getZoom()), 17, 'the last position is remembered');
  await page.keyboard.press('b');
  await waitPainted(page);
  assert.equal(await note.isVisible(), true);
});

scenario('3D: a map click still selects the street', DESKTOP, async page => {
  await goTo(page, REHAVIA, 18);
  await waitPainted(page);
  await checkMapCard(page, { left: 200, right: 1080, top: 250, bottom: 600 });
  // Next to the zoom and the map buttons, on the left edge.
  await goTo(page, REHAVIA, 18);
  await waitPainted(page);
  await checkMapCard(page, { left: 60, right: 200, top: 200, bottom: 700 }, 20);
});

for (const width of [390, 320]) {
  scenario(`narrow window ${width}px`, { width, height: 740 }, async page => {
    const fits = async when => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `no sideways scroll ${when}`);
    await fits('at start');
    for (const tool of ['buildings', 'locate', 'walk', 'city']) {
      const box = await page.locator(`#map-tool-${tool}`).boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width, `${tool} is a full touch target on screen`);
      assert.ok(await reachable(page, `#map-tool-${tool}`), `${tool} is not covered`);
    }
    await goTo(page, REHAVIA, 17);
    await waitPainted(page);
    const note = await page.locator('#map-heights-note').boundingBox();
    assert.ok(note.x >= 0 && note.x + note.width <= width, 'estimate note is on screen');
    assert.ok(await reachable(page, '#map-heights-note'), 'estimate note is not covered by the list');
    await checkMapCard(page, { left: 20, right: width - 20, top: 120, bottom: 360 }, 15);
    await page.click('.sheet-expand'); // a map selection folds the list; open it again
    await page.click('#map-tool-walk');
    const panel = await page.locator('.map-panel').boundingBox();
    assert.ok(panel.y > 740 * 0.4, 'the walk list leaves the map visible');
    assert.ok(await reachable(page, '.map-panel__close'));
    await fits('with the walk');
    await page.click('.map-panel__close');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'map-tool-walk', 'focus returns to the button');
    for (const tab of ['filters', 'progress', 'streets']) { await page.click(`#tab-${tab}`); await fits(`in ${tab}`); }
    await page.locator('#street-list .street [data-action="goto"]').first().click();
    await page.locator('#street-card').waitFor({ state: 'visible' });
    await page.locator('#street-card .map-popup__extra summary').click();
    await fits('with a street card');
  }, { journal: JOURNAL, context: { hasTouch: true, isMobile: true } });
}

scenario('journal: looking around never changes saved data', DESKTOP, async page => {
  await page.click('#list-toggle');
  await page.fill('#search', 'hillel');
  await page.press('#search', 'Escape');
  await page.click('#map-tool-buildings');
  await page.click('#map-tool-walk');
  await page.click('.map-panel__close');
  await page.click('[data-legend="visited"]');
  await page.click('[data-legend="visited"]');
  await page.click('#map-tool-city');
  await page.click('#tab-progress');
  await page.selectOption('#daily-goal-size', '5');
  await page.click('#tab-streets');
  await page.click('.list-options__summary');
  for (const sort of ['recent', 'rating', 'length', 'desc', 'asc']) await page.selectOption('#street-sort', sort);
  await page.reload();
  await page.waitForFunction(() => window.JLMMap?.leaflet());
  assert.equal(await journal(page), JOURNAL, 'byte for byte the same journal');
  assert.deepEqual(await page.evaluate(() => { const v = window.JLMAPI.getVisit('ben-yehuda'); return [v.date, v.note, v.rating]; }), ['2026-11-02', 'הערה עם "מרכאות", פסיק ו<b>', 4]);
  assert.equal(await page.evaluate(() => window.JLMAPI.getStreets().some(s => s.id === 'custom-1') && window.JLMAPI.isDeleted('jlm-4d8aba63cd')), true, 'custom and deleted streets kept');
}, { journal: JOURNAL });

scenario('journal: when each visit changed is kept beside it, from two tabs', DESKTOP, async (page, context) => {
  const log = () => page.evaluate(() => JSON.parse(localStorage.getItem(JLMStore.CHANGES_KEY)));
  const toggle = (tab, id) => tab.evaluate(street => { JLMAPI.toggle(street); }, id);
  assert.equal(await journal(page), JOURNAL);
  const second = await context.newPage();
  await second.route('**/*', route => route.request().url().startsWith(base) ? route.continue() : route.abort());
  await second.goto(`${base}/${pageName}`, { waitUntil: 'load' });
  await second.waitForFunction(() => window.JLMMap?.leaflet());

  const started = Date.now();
  await toggle(page, 'bezalel');
  await toggle(second, 'agron');
  await page.waitForFunction(() => JLMAPI.isVisited('agron'));
  await toggle(page, 'bezalel');
  await second.waitForFunction(() => !JLMAPI.isVisited('bezalel'));

  const { visited, deleted, custom } = await log();
  assert.ok(visited.agron.length === 2 && visited.agron[0] >= started, 'a visit from the other tab has a time');
  assert.ok(visited.bezalel.length === 1 && visited.bezalel[0] >= started, 'a cancelled visit is recorded');
  for (const id of ['ben-yehuda', 'yafo', 'custom-1']) assert.equal(visited[id][0], 0, `${id} was there before`);
  assert.deepEqual([deleted['jlm-4d8aba63cd'][0], custom['custom-1'][0]], [0, 0]);
  const saved = JSON.parse(await journal(page));
  delete saved.visited.agron;
  assert.deepEqual(saved, JSON.parse(JOURNAL), 'the rest of the journal is as it was');
  assert.equal(await page.evaluate(() => localStorage.getItem(JLMStore.KEY + ':before-changes')), JOURNAL, 'the first copy is the old journal');
}, { journal: JOURNAL });

scenario('journal: sorts, table export, replace and bring back', DESKTOP, async page => {
  await page.click('#list-toggle');
  await page.click('.list-options__summary');
  await page.selectOption('#street-sort', 'recent');
  assert.deepEqual((await names(page)).slice(0, 3).map(s => s.trim()), ['בן יהודה', 'יפו', 'סמטה שלי']);
  await page.selectOption('#street-sort', 'rating');
  assert.deepEqual((await names(page)).slice(0, 2).map(s => s.trim()), ['סמטה שלי', 'בן יהודה']);
  await page.click('#info-toggle');
  const read = async download => { const chunks = []; for await (const chunk of await download.createReadStream()) chunks.push(chunk); return Buffer.concat(chunks).toString('utf8'); };
  const [csvFile] = await Promise.all([page.waitForEvent('download'), page.click('#export-csv-btn')]);
  const csv = await read(csvFile);
  assert.ok(csv.startsWith('\ufeffרחוב,שכונה,תאריך'), 'Hebrew header with a BOM');
  assert.ok(csv.includes('"הערה עם ""מרכאות"", פסיק ו<b>"') && csv.includes("'=1+1"), 'quotes escaped and formulas disarmed');
  const [jsonFile] = await Promise.all([page.waitForEvent('download'), page.click('#export-btn')]);
  assert.deepEqual(JSON.parse(await read(jsonFile)).visited, JSON.parse(JOURNAL).visited, 'backup holds every visit');
  let question = '';
  page.on('dialog', dialog => { question = dialog.message(); dialog.accept(); });
  const incoming = JSON.stringify({ ...JSON.parse(JOURNAL), visited: { yafo: { date: '2026-01-01', note: '', rating: 1, mood: '' } } });
  await page.setInputFiles('#import-input', { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(incoming) });
  await page.waitForFunction(() => !window.JLMAPI.isVisited('ben-yehuda'));
  assert.ok(question.includes('בקובץ: 1') && question.includes('עכשיו: 3'), 'both counts are shown before replacing');
  await page.click('#info-close');
  await page.click('#toast-undo');
  assert.deepEqual(JSON.parse(await journal(page)).visited, JSON.parse(JOURNAL).visited, 'the previous journal is back');
}, { journal: JOURNAL });

scenario('location: nearby streets, nothing stored', DESKTOP, async (page, context) => {
  await context.grantPermissions(['geolocation'], { origin: base });
  await context.setGeolocation({ latitude: 31.7765, longitude: 35.2135, accuracy: 12 });
  await page.click('#map-tool-locate');
  await page.locator('.map-panel__row').first().waitFor();
  await page.waitForTimeout(800);
  await page.click('#map-tool-locate');
  assert.equal(await page.locator('.map-here, .map-panel').count(), 0, 'turning it off removes the dot and the list');
  await page.click('.leaflet-control-zoom-out'); // the map is still centred on the user
  await page.waitForTimeout(1000);
  assert.ok(!(await page.evaluate(() => JSON.stringify(localStorage))).includes('31.77'), 'the location is not stored, not even as the last map position');
}, { journal: JOURNAL });

try {
  for (let i = 0; ; i++) {
    try { if ((await fetch(`${base}/${pageName}`)).ok) break; } catch {}
    if (i > 100) throw new Error('serve.js did not start');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const executablePath = process.env.CHROME_PATH || (process.platform === 'win32' ? path.join(process.env.PROGRAMFILES, 'Google/Chrome/Application/chrome.exe') : undefined);
  browser = await playwright.chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const total = jobs.length;
  await Promise.all(Array.from({ length: 3 }, async () => { while (jobs.length) await jobs.shift()(); }));
  console.log(`${pageName}: ${total - failures}/${total} passed`);
} catch (error) { failures++; console.error('FAIL setup:', error); }
finally {
  if (browser) await browser.close();
  if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
}
process.exitCode = failures ? 1 : 0;
