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
const BETA = pageName === 'beta.html';
const other = name => BETA ? `beta-${name}` : name; // the same page, in the build under test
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
    const look = () => page.evaluate(() => {
      const card = document.querySelector('.leaflet-popup-content-wrapper').getBoundingClientRect();
      const hit = node => { const r = node.getBoundingClientRect(), at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return Boolean(at && (at === node || node.contains(at))); };
      const covering = [...document.querySelectorAll('.map-tools__button, .leaflet-control-zoom, #map-heights-note, .map-legend, .topbar, .topbar__progress')].filter(node => {
        const r = node.getBoundingClientRect();
        return r.width && r.left < card.right - 1 && r.right > card.left + 1 && r.top < card.bottom - 1 && r.bottom > card.top + 1;
      }).map(node => node.id || node.className);
      const wide = [...document.querySelectorAll('.leaflet-popup .btn')].filter(node => { const r = node.getBoundingClientRect(); return r.width && (r.left < card.left || r.right > card.right); }).length;
      return { covering, wide, inside: card.left >= 0 && card.right <= innerWidth, title: hit(document.querySelector('.leaflet-popup .map-popup__title')), close: hit(document.querySelector('.leaflet-popup-close-button')) };
    });
    let state = await look();
    for (let i = 0; i < 12 && (state.covering.length || !state.title || !state.close); i++) { // on a busy computer it takes longer
      await page.waitForTimeout(250);
      state = await look();
    }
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
  await page.locator('#search-suggestions [role="option"]', { hasText: 'עמק רפאים' }).first().click();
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
    for (const tool of ['buildings', 'locate', 'places', 'walk', 'fog', 'city']) {
      const box = await page.locator(`#map-tool-${tool}`).boundingBox();
      assert.ok(box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width, `${tool} is a full touch target on screen`);
      assert.ok(await reachable(page, `#map-tool-${tool}`), `${tool} is not covered`);
    }
    // The backup reminder opens shortly after the page and would cover the street that is clicked below.
    await page.locator('#toast-close').click();
    await page.locator('#toast').waitFor({ state: 'hidden' });
    await goTo(page, [31.7762, 35.2122], 17); // a lone street below the row of map buttons, on both widths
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
  await page.click('#map-tool-fog');
  await page.click('#tab-progress');
  await page.selectOption('#daily-goal-size', '5');
  await page.click('#tab-streets');
  await page.click('.list-options__summary');
  for (const sort of ['recent', 'rating', 'length', 'near', 'desc', 'asc']) await page.selectOption('#street-sort', sort);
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

scenario('streets and scale are drawn', DESKTOP, async page => {
  // The street layer and the scale use internal Leaflet functions (docs/LEAFLET.md): after an upgrade, this is what fails.
  const inked = () => page.evaluate(() => {
    const canvas = document.querySelector('.leaflet-overlay-pane canvas');
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let sum = 0, on = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i]) { on++; sum = (sum * 31 + data[i - 3] + data[i - 1]) % 1000003; }
    return { on, sum };
  });
  await goTo(page, REHAVIA, 16);
  let before;
  for (let i = 0; i < 50; i++) { before = await inked(); if (before.on > 5000) break; await page.waitForTimeout(100); }
  assert.ok(before.on > 5000, `street lines are on the canvas: ${before.on} pixels`);
  await page.evaluate(() => {
    const center = window.JLMMap.leaflet().getCenter();
    JLMAPI.toggle(JLMStreetGeo.nearest(JLM_GEO.streets, center.lat, center.lng, { limit: 1 })[0].street.id);
  });
  for (let i = 0; i < 30 && (await inked()).sum === before.sum; i++) await page.waitForTimeout(100);
  assert.notEqual((await inked()).sum, before.sum, 'marking a visit redraws its line');
  assert.match(await page.locator('.leaflet-control-scale-line').textContent(), /^\d+ (מ׳|ק״מ)$/);
});

scenario('search suggestions by keyboard only', DESKTOP, async page => {
  const input = page.locator('#search');
  const active = () => page.evaluate(() => { const node = document.getElementById(document.getElementById('search').getAttribute('aria-activedescendant')); return node && node.getAttribute('aria-selected') === 'true' ? node.textContent : null; });
  assert.equal(await input.getAttribute('aria-expanded'), 'false');
  await input.focus();
  await page.keyboard.type('עמק רפ');
  await page.locator('#search-suggestions [role="option"]').first().waitFor();
  assert.equal(await input.getAttribute('aria-expanded'), 'true');
  assert.equal(await active(), null, 'typing selects nothing yet');
  await page.keyboard.press('ArrowDown');
  assert.match(await active(), /עמק רפאים/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'search', 'focus stays in the field');
  await page.keyboard.press('ArrowUp');
  assert.equal(await active(), null, 'up from the first option returns to the text');
  await page.keyboard.press('ArrowUp');
  assert.ok(await active(), 'up again goes to the last option');
  await page.keyboard.press('Escape');
  assert.equal(await input.getAttribute('aria-expanded'), 'false');
  await input.fill('רחביה');
  await page.locator('.search-suggestion--area').first().waitFor();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#area-filter').inputValue(), 'רחביה', 'Enter opens the marked option');
});

scenario('near: what is left, sorted from the map centre or from my location', DESKTOP, async (page, context) => {
  await page.click('#list-toggle');
  await page.click('#tab-filters');
  await page.click('[data-status="pending"]');
  await page.click('#tab-streets');
  await page.click('.list-options__summary');
  const rows = () => page.locator('#street-list .street__area').allTextContents();
  await goTo(page, REHAVIA, 17);
  await page.selectOption('#street-sort', 'near');
  const first = await names(page);
  assert.match((await rows())[0], / · (ממש כאן|\d+ מ׳)$/);
  assert.match(await page.locator('#list-hint').textContent(), /בקו אווירי ממרכז המפה/);
  await page.evaluate(() => { window.JLMMap.leaflet().panBy([400, 0], { animate: false }); });
  await page.waitForTimeout(300);
  assert.deepEqual(await names(page), first, 'moving the map does not shuffle the list');
  await context.grantPermissions(['geolocation'], { origin: base });
  await context.setGeolocation({ latitude: 31.7655, longitude: 35.2205, accuracy: 10 });
  await page.click('#map-tool-locate');
  await page.waitForFunction(() => /מהמיקום שלכם/.test(document.getElementById('list-hint').textContent));
  assert.notDeepEqual(await names(page), first);
}, { journal: JOURNAL });

scenario('fog: opens around visited streets only, remembered, off again', DESKTOP, async page => {
  const share = () => page.evaluate(() => {
    const canvas = document.querySelector('.map-fog');
    if (canvas.style.opacity !== '1') return -1;
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let open = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] < 20) open++;
    return open / (data.length / 4);
  });
  const settled = async test => { for (let i = 0; i < 40; i++) { const now = await share(); if (test(now)) return now; await page.waitForTimeout(50); } throw new Error('fog: ' + await share()); };
  assert.equal(await share(), -1, 'off by default');
  await goTo(page, REHAVIA, 16);
  await page.keyboard.press('f');
  assert.equal(await page.locator('#map-tool-fog').getAttribute('aria-pressed'), 'true');
  assert.equal(await settled(value => value >= 0), 0, 'nothing visited here, all covered');
  await page.evaluate(() => JLM_GEO.streets.filter(street => street.area === 'רחביה').forEach(street => JLMAPI.toggle(street.id)));
  const open = await settled(value => value > 0.05);
  assert.ok(open < 0.8, `only the streets are open: ${open}`);
  await page.waitForTimeout(900); // the last map position is saved after a short pause
  await page.reload();
  await page.waitForFunction(() => window.JLMMap?.leaflet());
  await settled(value => value > 0.05);
  await page.click('#map-tool-fog');
  await settled(value => value === -1);
});

scenario('GPX: suggests the streets that were walked, marks only what was approved', DESKTOP, async page => {
  const track = await page.evaluate(() => {
    const line = name => JLM_GEO.streets.find(street => street.name === name).paths.flat();
    const points = [];
    line('בצלאל').forEach((p, i, all) => { if (i) for (let k = 0; k < 20; k++) points.push([0, 1].map(axis => all[i - 1][axis] + (p[axis] - all[i - 1][axis]) * k / 20)); });
    return points;
  });
  const file = points => ({ name: 'walk.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from('<gpx><trk><trkseg>' + points.map(p => `<trkpt lat="${p[0]}" lon="${p[1]}"><time>2026-12-28T08:00:00Z</time></trkpt>`).join('') + '</trkseg></trk></gpx>') });
  const sent = [];
  page.on('request', request => { if (request.method() !== 'GET') sent.push(request.url()); });
  await page.click('#info-toggle');
  assert.ok(await page.locator('#gpx-btn').isVisible());
  await page.setInputFiles('#gpx-input', { name: 'broken.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from('hello') });
  await page.locator('.map-panel__note', { hasText: 'לא מצאנו בקובץ מסלול' }).waitFor();
  await page.locator('#info-drawer').waitFor({ state: 'hidden' }); // the map is in view
  assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('.map-panel'))), true, 'focus is in the panel, not back on the settings button');
  await page.setInputFiles('#gpx-input', file(track));
  await page.locator('.walk-import__row', { hasText: 'בצלאל' }).waitFor();
  assert.equal(await page.locator('.walk-import__row', { hasText: 'בצלאל' }).locator('input').isChecked(), true);
  assert.equal(await page.locator('.walk-import__date input').inputValue(), '2026-12-28');
  assert.equal(await journal(page), JOURNAL, 'nothing is marked before the button');
  while (await page.locator('.walk-import__row input:checked').count()) await page.locator('.walk-import__row input:checked').first().click();
  assert.equal(await page.locator('.walk-import button[type="submit"]').isDisabled(), true);
  await page.locator('.walk-import__row', { hasText: 'בצלאל' }).locator('input').check();
  await page.click('.walk-import button[type="submit"]');
  await page.waitForFunction(() => JLMAPI.isVisited('bezalel'));
  assert.equal(await page.evaluate(() => JLMAPI.getVisit('bezalel').date), '2026-12-28');
  assert.equal(await page.locator('.map-panel').count(), 0);
  assert.equal(Object.keys(JSON.parse(await journal(page)).visited).length, 4, 'one street was added');
  await page.click('#toast-undo');
  assert.deepEqual(JSON.parse(await journal(page)).visited, JSON.parse(JOURNAL).visited, 'one undo removes it');
  assert.deepEqual(sent, [], 'the file was not sent anywhere');
}, { journal: JOURNAL });

const placesKey = KEY.replace(/-v1$/, '-places-v1');
const savedPlaces = page => page.evaluate(key => (JSON.parse(localStorage.getItem(key) || '{}').places || []).map(({ kind, name, address, lat, lng }) => ({ kind, name, address, lat, lng })), placesKey);
scenario('places: home by address, on the map after a reload, moved, deleted and restored', DESKTOP, async page => {
  const asked = [];
  page.on('request', request => asked.push(decodeURIComponent(request.url())));
  const pins = page.locator('.map-place');
  await page.keyboard.press('h');
  await page.getByRole('button', { name: 'הוספת הבית' }).click();
  await page.getByRole('button', { name: 'שמירה' }).click();
  await page.locator('.places__status', { hasText: 'עוד לא נבחר מקום' }).waitFor();
  assert.deepEqual(await savedPlaces(page), [], 'nothing is saved without a spot');
  await page.getByLabel('כתובת', { exact: true }).fill('רחוב בצלאל 7, ירושלים');
  await page.locator('.places__results button', { hasText: 'נחלאות' }).first().waitFor();
  assert.equal(await page.locator('.places__results button').first().locator('strong').innerText(), 'בצלאל 7');
  await page.keyboard.press('Enter');
  await page.locator('.map-place--draft').waitFor();
  assert.deepEqual(await savedPlaces(page), [], 'choosing an address is not saving');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await page.locator('.places__row.is-current', { hasText: 'בצלאל 7' }).waitFor();
  const [home] = await savedPlaces(page);
  assert.deepEqual([home.kind, home.name, home.address], ['home', 'הבית', 'בצלאל 7']);
  const near = await page.evaluate(([lat, lng]) => JLMStreetGeo.distance(JLM_GEO.streets.find(street => street.name === 'בצלאל'), lat, lng), [home.lat, home.lng]);
  assert.ok(near < 60, `the pin is ${near} m from the street`);
  assert.equal(await page.getByRole('button', { name: 'הוספת הבית' }).count(), 0, 'home is offered once');
  assert.ok(!asked.some(url => /בצלאל|7,/.test(url)), 'the address was not sent anywhere');
  assert.equal(await journal(page), JOURNAL, 'the journal did not change');

  await page.reload();
  await pins.waitFor();
  assert.equal(await pins.getAttribute('aria-label'), 'הבית, מקום שסימנתם');
  await pins.focus();
  await page.keyboard.press('Enter');
  await page.locator('.places__row.is-current', { hasText: 'הבית' }).waitFor();
  assert.equal(await page.locator('.leaflet-popup').count(), 0);
  await page.locator('.places__row .map-panel__name').click();
  await page.getByRole('button', { name: 'עריכת הבית' }).click();
  assert.equal(await pins.count(), 1, 'the old pin makes way for the one that is moved');
  await page.waitForTimeout(300);
  const box = await page.locator('.map-place--draft .map-place__pin').boundingBox();
  await page.mouse.move(box.x + 19, box.y + 19);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 80, { steps: 6 });
  await page.mouse.up();
  await page.locator('.places__status', { hasText: 'ליד ' }).waitFor();
  await page.getByRole('button', { name: 'שמירה' }).click();
  await page.locator('.places__row', { hasText: 'ליד ' }).waitFor();
  const [moved] = await savedPlaces(page);
  assert.ok(Math.abs(moved.lng - home.lng) > 0.0002 && moved.name === 'הבית');

  await page.getByRole('button', { name: 'עריכת הבית' }).click();
  await page.getByRole('button', { name: 'מחיקה' }).click();
  await page.locator('.places__done', { hasText: 'נמחק: הבית' }).waitFor();
  assert.deepEqual([await savedPlaces(page), await pins.count()], [[], 0]);
  await page.getByRole('button', { name: 'החזרה' }).click();
  assert.deepEqual(await savedPlaces(page), [moved]);
  await page.keyboard.press('Escape');
  await page.locator('.map-panel').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'map-tool-places');
}, { journal: JOURNAL });

scenario('places: a touch on the map on a phone, a name is needed, no street card opens', { width: 390, height: 740 }, async page => {
  await goTo(page, REHAVIA, 17);
  await page.click('#map-tool-places');
  await page.getByRole('button', { name: 'הוספת מקום' }).click();
  await page.locator('.places__status', { hasText: 'געו במפה' }).waitFor();
  const small = await page.evaluate(() => [...document.querySelectorAll('.map-panel button, .map-panel input')].filter(node => { const r = node.getBoundingClientRect(); return r.width < 44 || r.height < 44; }).map(node => node.textContent || node.type));
  assert.deepEqual(small, [], 'full touch targets');
  assert.ok(await reachable(page, '.places__save .btn--primary'), 'saving is on screen without scrolling');
  await page.mouse.click(200, 300);
  await page.locator('.map-place--draft').waitFor();
  assert.equal(await page.locator('.leaflet-popup, .map-popup').count(), 0);
  await page.click('.places__save .btn--primary');
  await page.locator('.places__status', { hasText: 'חסר שם' }).waitFor();
  assert.deepEqual(await savedPlaces(page), []);
  await page.keyboard.type('סבתא <b>');
  await page.locator('.places__kind', { hasText: 'משפחה' }).click();
  await page.click('.places__save .btn--primary');
  await page.locator('.places__row strong', { hasText: 'סבתא <b>' }).waitFor();
  assert.deepEqual((await savedPlaces(page)).map(place => [place.kind, place.name]), [['people', 'סבתא <b>']]);
  assert.equal(await page.locator('.map-place__name').innerText(), 'סבתא <b>');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll');
  await page.click('.map-panel__close');
  await page.mouse.click(120, 330); // the map belongs to the streets again
  assert.equal(await page.evaluate(() => JLMMapTools.picking()), false);
});

if (BETA) scenario('beta tools: do not cover the buttons of a map panel on a phone', { width: 390, height: 740 }, async page => {
  await page.evaluate(() => [...document.querySelectorAll('style')].filter(style => style.textContent.startsWith('.beta-panel, .beta-badge')).forEach(style => style.remove()));
  const close = page.locator('.beta-panel h2 button');
  if (await close.isVisible()) await close.click();
  await page.locator('.beta-toggle').waitFor();
  await page.click('#map-tool-places');
  await page.getByRole('button', { name: 'הוספת הבית' }).click();
  assert.ok(await reachable(page, '.places__save .btn--primary'), 'saving is not covered');
  await page.click('.map-panel__close');
  await page.locator('.beta-toggle').waitFor();
});

scenario('places: with the keyboard open on an Android phone every suggested address is in view', { width: 390, height: 780 }, async page => {
  await page.click('#map-tool-places');
  await page.getByRole('button', { name: 'הוספת הבית' }).click();
  await page.locator('.places input[type=search]').tap();
  await page.setViewportSize({ width: 390, height: 440 }); // what Chrome does to the page, because of interactive-widget=resizes-content
  await page.locator('.map-panel.is-typing').waitFor();
  await page.keyboard.type('בצלאל 7');
  await page.locator('.places__results button').nth(3).waitFor();
  for (let i = 1; i <= 4; i++) assert.ok(await reachable(page, `.places__results li:nth-child(${i}) button`), `address ${i} is in view`);
  await page.locator('.places__results button').first().tap();
  assert.equal(await page.evaluate(() => /INPUT/.test(document.activeElement.tagName)), false, 'the keyboard closes');
  await page.setViewportSize({ width: 390, height: 780 });
  await page.locator('.map-panel:not(.is-typing)').waitFor();
  await page.waitForFunction(() => {
    const pin = document.querySelector('.map-place--draft').getBoundingClientRect(), panel = document.querySelector('.map-panel').getBoundingClientRect(), tools = document.querySelector('.map-tools').getBoundingClientRect();
    return pin.top > tools.bottom && pin.bottom < panel.top && pin.left > 0 && pin.right < innerWidth;
  });
  await page.click('.places__save .btn--primary');
  await page.locator('.places__row', { hasText: 'בצלאל 7' }).waitFor();
}, { context: { hasTouch: true, isMobile: true } });

scenario('places: on an iPhone, where the keyboard covers the page, the panel moves to the part that is seen', { width: 390, height: 740 }, async page => {
  await page.evaluate(() => { // only this part of the browser is imitated here
    window.seen = Object.assign(new EventTarget(), { width: 390, height: 740, offsetTop: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { value: window.seen, configurable: true });
  });
  const look = part => page.evaluate(async part => {
    Object.assign(window.seen, part);
    window.seen.dispatchEvent(new Event('resize'));
    const panel = document.querySelector('.map-panel');
    await Promise.all(panel.getAnimations().map(move => move.finished)); // the reduced-motion rule gives every change a 0.01 ms transition
    const r = panel.getBoundingClientRect();
    return [Math.round(r.top), Math.round(r.bottom)];
  }, part);
  await page.click('#map-tool-places');
  await page.getByRole('button', { name: 'הוספת הבית' }).click();
  const before = await look({});
  await page.locator('.places input[type=search]').focus();
  assert.deepEqual(await look({ height: 390, offsetTop: 110 }), [116, 500]);
  assert.deepEqual(await look({ height: 370, offsetTop: 0, scale: 2 }), before, 'zooming in with two fingers is not a keyboard');
  await look({ height: 390, offsetTop: 110, scale: 1 });
  await page.getByRole('button', { name: 'ביטול' }).evaluate(button => button.click());
  await page.locator('.places__add').first().waitFor();
  assert.deepEqual(await look({ height: 740, offsetTop: 0 }), before, 'the list is back in its place');
});

scenario('places: without the house numbers the street is still found, and the panel says so', DESKTOP, async page => {
  await page.route('**/data/addresses.json', route => route.abort());
  await page.click('#map-tool-places');
  await page.getByRole('button', { name: 'הוספת העבודה' }).click();
  await page.getByLabel('כתובת', { exact: true }).fill('יפו 97');
  await page.locator('.places__results', { hasText: 'מספרי הבתים לא נטענו' }).waitFor();
  await page.locator('.places__results button').first().click();
  await page.locator('.places__status', { hasText: 'באמצע הרחוב' }).waitFor();
  await page.getByLabel('כתובת', { exact: true }).fill('אין רחוב כזה');
  await page.locator('.places__results', { hasText: 'לא מצאנו רחוב כזה' }).waitFor();
});

scenario('welcome back: a street marked in the first second keeps its undo button', DESKTOP, async page => {
  await page.evaluate(() => sessionStorage.clear());
  await page.addInitScript(() => { const wait = setInterval(() => { if (window.JLMAPI) { clearInterval(wait); JLMAPI.toggle('bezalel'); } }, 5); });
  await page.reload();
  await page.waitForFunction(() => window.JLMAPI?.isVisited('bezalel'));
  await page.waitForTimeout(1300); // the greeting is due after 0.8 seconds
  assert.equal(await page.locator('#toast-undo').isVisible(), true);
}, { journal: JOURNAL });

scenario('map file: visited streets as lines, without notes', DESKTOP, async page => {
  await page.click('#info-toggle');
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#export-geojson-btn')]);
  assert.match(file.suggestedFilename(), /\.geojson$/);
  const chunks = []; for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  const map = JSON.parse(text);
  assert.equal(map.type, 'FeatureCollection');
  assert.deepEqual(map.features.map(f => [f.properties.name, f.properties.visited]).sort(), [['בן יהודה', '2026-11-02'], ['יפו', '2026-10-20']]);
  for (const feature of map.features) {
    assert.equal(feature.geometry.type, 'MultiLineString');
    assert.ok(feature.geometry.coordinates.flat().every(([lng, lat]) => lng > 35 && lng < 35.4 && lat > 31.5 && lat < 32), 'longitude first');
  }
  assert.ok(!text.includes('מרכאות') && !text.includes('=1+1') && !text.includes('rating'), 'notes and ratings stay private');
}, { journal: JOURNAL });

scenario('milestones: neighbourhoods at each step and the next step', DESKTOP, async page => {
  await page.click('#list-toggle');
  await page.evaluate(() => {
    const area = name => JLM_DATA.streets.filter(street => street.area === name);
    area('רחביה').slice(0, 12).forEach(street => JLMAPI.toggle(street.id)); // 12 of 26: past 25%, one short of 50%
  });
  await page.click('#tab-progress');
  const steps = await page.locator('.ladder__step').allTextContents();
  assert.deepEqual(steps, ['25%שכונה אחת', '50%0 שכונות', '75%0 שכונות', '90%0 שכונות', '100%0 שכונות']);
  await page.locator('.extra__row', { hasText: 'עוד רחוב אחד ל־50%' }).filter({ hasText: 'רחביה' }).waitFor();
});

const NEWER = JSON.stringify({ ...JSON.parse(JOURNAL), schema: 2, future: ['keep me'] });
scenario('journal from a newer version is shown and never overwritten', DESKTOP, async page => {
  assert.match(await page.locator('#storage-banner').textContent(), /גרסה חדשה יותר/);
  assert.equal(await page.evaluate(() => JLMAPI.isVisited('ben-yehuda')), true, 'its visits are shown');
  await page.evaluate(() => JLMAPI.toggle('bezalel'));
  assert.equal(await journal(page), NEWER);
  assert.match(await page.locator('#storage-banner').textContent(), /גרסה חדשה יותר/);
}, { journal: NEWER });

scenario('glowing map: heading and a skip link that works', DESKTOP, async page => {
  await page.goto(`${base}/${other('constellation.html')}`, { waitUntil: 'load' });
  assert.equal(await page.locator('h1').count(), 1);
  await page.locator('.skip-link').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'constellation-map');
});

/* How much of the glowing map is drawn in amber */
const amber = page => page.evaluate(() => {
  const canvas = document.querySelector('.leaflet-jlm-light-pane canvas');
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  let count = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200 && data[i] > 200 && data[i] - data[i + 2] > 60) count++;
  return count;
});

scenario('glowing map: glows from the whole city down, time line, street card, search by keyboard', DESKTOP, async (page, context) => {
  await page.goto(`${base}/${other('constellation.html')}`, { waitUntil: 'load' });
  await page.waitForTimeout(300);
  assert.ok(await amber(page) > 20, 'visited streets glow in the city view');
  assert.match(await page.locator('#map-progress').textContent(), /^3 מתוך/);
  assert.equal(await page.locator('#empty').isVisible(), false);

  const range = page.locator('#time-range');
  assert.equal(await range.inputValue(), '3');
  await range.focus();
  await page.keyboard.press('Home');
  for (let i = 0; i < 20 && await amber(page); i++) await page.waitForTimeout(100); // the next frame draws it
  assert.equal(await amber(page), 0, 'before the first visit the city is dark');
  await page.keyboard.press('ArrowUp');
  assert.match(await range.getAttribute('aria-valuetext'), /ספטמבר 2026 · רחוב אחד/);
  await page.locator('#play').click();
  await page.waitForFunction(() => document.getElementById('time-range').value === '3', null, { timeout: 9000 });
  await page.waitForFunction(() => document.getElementById('play').textContent === 'הצגה מההתחלה');

  await page.locator('#search-toggle').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('בן יהודה');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.locator('#street-card h2').waitFor();
  assert.match(await page.locator('#street-card').textContent(), /בן יהודה.*2 בנובמבר 2026/);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'search-toggle');
  assert.equal(await page.locator('#street-card a').getAttribute('href'), `${pageName}?street=ben-yehuda`);
  await page.locator('#street-card button').click();
  assert.equal(await page.locator('#street-card').isVisible(), false);
  await page.keyboard.press('Tab');
  await page.locator('#search-toggle').click();
  await page.fill('#street-input', 'קקקקק');
  assert.match(await page.locator('#search-count').textContent(), /לא נמצא/);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#search-panel').isVisible(), false);

  const [image] = await Promise.all([page.waitForEvent('download'), page.locator('#save-image').click()]);
  assert.equal(image.suggestedFilename(), 'jerusalem-lights.png');

  assert.equal(await journal(page), JOURNAL, 'looking never changes the journal');
  const app = await context.newPage();
  await app.goto(`${base}/${pageName}`);
  await app.waitForFunction(() => window.JLMAPI);
  await app.evaluate(() => JLMAPI.toggle('bezalel'));
  await page.waitForFunction(() => /^4 מתוך/.test(document.getElementById('map-progress').textContent));
}, { journal: JOURNAL });

for (const [name, viewport] of [['desktop', DESKTOP], ['phone', { width: 360, height: 700 }]]) {
  scenario(`glowing map, ${name}: an empty journal offers a first street and an example, 44px controls`, viewport, async page => {
    await page.goto(`${base}/${other('constellation.html')}`, { waitUntil: 'load' });
    const before = await journal(page);
    const covered = () => page.evaluate(() => [...document.querySelectorAll('button, a.tool, input')].filter(x => x.offsetParent).filter(x => {
      const box = x.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return box.height < 43.5 || box.width < 43.5 || !(top === x || x.contains(top));
    }).map(x => x.id || x.textContent));
    assert.deepEqual(await covered(), [], 'small or covered controls');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#demo').click();
    await page.waitForTimeout(1500);
    assert.ok(await amber(page) > 20);
    assert.match(await page.locator('#map-progress').textContent(), /דוגמה, לא הביקורים שלכם/);
    assert.deepEqual(await covered(), []);
    assert.equal(await journal(page), before, 'the example is not saved');
  });
}

const enter = async (page, name) => {
  await page.goto(`${base}/${other('welcome.html')}`, { waitUntil: 'load' });
  await page.locator('.users input').first().fill(name);
  await page.keyboard.press('Enter');
};
const visitCount = page => page.evaluate(() => JLMAPI.isVisited('ben-yehuda') + JLMAPI.isVisited('bezalel') * 2);

scenario('users: keep the journal under a name, then a second person with a journal of their own', DESKTOP, async page => {
  await enter(page, 'אוהד');
  await page.locator('.users__question').waitFor();
  assert.match(await page.locator('.users__question').textContent(), /3 רחובות.*שלך, אוהד\?/);
  assert.equal(await page.evaluate(() => document.activeElement.className), 'users__question');
  await page.getByRole('button', { name: 'כן, זה היומן שלי' }).click();
  await page.waitForURL(`${base}/${pageName}`);
  await page.waitForFunction(() => window.JLMAPI);
  assert.equal(await visitCount(page), 1);
  assert.equal(await page.locator('.rail__title').textContent(), 'הרחובות של אוהד');
  assert.equal(await page.locator('.topbar__user').innerText(), 'היומן של אוהד');
  assert.equal(await journal(page), JOURNAL);

  await enter(page, 'נועה <b>');
  await page.waitForURL(`${base}/${pageName}`);
  await page.waitForFunction(() => window.JLMAPI);
  assert.equal(await page.locator('.rail__title').textContent(), 'הרחובות של נועה <b>');
  assert.equal(await visitCount(page), 0);
  await page.evaluate(() => { JLMAPI.toggle('bezalel'); JLMPrefs.set('fog', true); });
  assert.equal(await visitCount(page), 2);
  assert.equal(await journal(page), JOURNAL, 'the first journal is the same, byte for byte');

  await page.goto(`${base}/${other('constellation.html')}`, { waitUntil: 'load' });
  assert.match(await page.locator('h1').textContent(), /נועה <b>/);
  assert.match(await page.locator('#map-progress').textContent(), /^1 מתוך/);

  await page.goto(`${base}/${other('welcome.html')}`, { waitUntil: 'load' });
  assert.equal(await page.locator('.users__title').textContent(), 'שלום, נועה <b>');
  await page.locator('.users__pick', { hasText: 'אוהד' }).click();
  await page.waitForURL(`${base}/${pageName}`);
  await page.waitForFunction(() => window.JLMAPI);
  assert.deepEqual([await visitCount(page), await page.evaluate(() => JLMPrefs.get('fog', false))], [1, false]);
}, { journal: JOURNAL });

scenario('users: switch, rename and delete in the settings, with the journal open in two tabs', DESKTOP, async (page, context) => {
  await page.evaluate(() => { JLMUser.enter('אוהד', true); JLMUser.enter('נועה'); });
  await page.reload();
  await page.waitForFunction(() => window.JLMAPI);
  await page.evaluate(() => JLMAPI.toggle('bezalel'));
  const second = await context.newPage();
  await second.goto(`${base}/${pageName}`);
  await second.waitForFunction(() => window.JLMAPI?.isVisited('bezalel'));

  const settings = async tab => { await tab.addStyleTag({ content: '.beta-badge { display: none !important; }' }); await tab.locator('#info-toggle').click(); await tab.locator('.info-users .users__title').waitFor(); };
  await settings(page);
  await page.locator('.users__manage summary').click();
  await page.locator('.users__manage input').fill('אוהד');
  await page.keyboard.press('Enter');
  assert.match(await page.locator('.users__status').textContent(), /אי אפשר לשמור את השם/);
  await page.locator('.users__manage input').fill('נועה ר');
  await Promise.all([page.waitForEvent('load'), page.keyboard.press('Enter')]);
  await page.waitForFunction(() => window.JLMAPI);
  assert.equal(await page.locator('.rail__title').textContent(), 'הרחובות של נועה ר');
  assert.equal(await visitCount(page), 2);

  await settings(page);
  await page.locator('.users__manage summary').click();
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('.users__button--danger').click();
  assert.equal(await visitCount(page), 2, 'nothing is deleted without a confirmation');
  page.once('dialog', dialog => { assert.match(dialog.message(), /רחוב אחד/); dialog.accept(); });
  await Promise.all([page.waitForEvent('load'), page.locator('.users__button--danger').click()]);
  await page.waitForFunction(() => window.JLMAPI);
  assert.equal(await page.locator('.rail__title').textContent(), 'הרחובות של אוהד');
  await second.waitForFunction(() => document.querySelector('.rail__title')?.textContent === 'הרחובות של אוהד');
  await second.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(key => key.includes(':user:'))), [], 'nothing of the deleted user is left or written again');
  assert.equal(await journal(page), JOURNAL);
}, { journal: JOURNAL });

for (const width of [320, 390]) {
  scenario(`users: sign-in and settings at ${width}px`, { width, height: 740 }, async page => {
    const long = 'אלכסנדרה־אליזבת מונטיפיורי כהן';
    const small = () => page.evaluate(() => [...document.querySelectorAll('.users button, .users input, .users summary')].filter(x => x.offsetParent && x.getBoundingClientRect().height < 43.5).map(x => x.textContent));
    await enter(page, long);
    await page.waitForURL(`${base}/${pageName}`);
    await page.goto(`${base}/${other('welcome.html')}`, { waitUntil: 'load' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
    assert.deepEqual(await small(), []);
    await page.locator('.users__form button').first().click();
    assert.match(await page.locator('.users__status').textContent(), /כתבו שם/);
    await page.goto(`${base}/${pageName}`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.JLMAPI);
    assert.match(await page.locator('.phone-progress-link').innerText(), /אלכסנדרה/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'a long name does not widen the page');
    await page.addStyleTag({ content: '.beta-badge { display: none !important; }' });
    await page.locator('#info-toggle').click();
    await page.locator('.info-users .users__title').waitFor();
    assert.deepEqual(await small(), []);
    assert.ok(await page.evaluate(() => { const box = document.querySelector('.info-users'); return box.scrollWidth <= box.clientWidth; }));
  });
}

for (const [type, expected] of [['4g', true], ['3g', false]]) {
  scenario(`landing page on ${type}: ${expected ? 'prepares' : 'does not fetch'} the journal's files`, DESKTOP, async (page, context) => {
    await context.addInitScript(value => Object.defineProperty(navigator, 'connection', { value: { effectiveType: value, saveData: false } }), type);
    await page.goto(`${base}/${other('welcome.html')}`, { waitUntil: 'load' });
    if (expected) await page.locator('link[rel="prefetch"]').first().waitFor({ state: 'attached' });
    else await page.waitForTimeout(700);
    assert.equal(await page.locator('link[rel="prefetch"]').count() > 0, expected);
  });
}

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
