// Run: node tests/walks-and-album.mjs   (JLM_PAGE=beta.html for the beta build, JLM_ONLY=<text> for some scenarios,
//                                        JLM_SHOTS=<folder> to keep screenshots)
// Planning a walk, photos on a street card, and the gallery page with its backup. Requires Playwright and Chrome like tests/ui-smoke.mjs.
import { createRequire } from 'node:module';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
const BETA = pageName === 'beta.html';
const KEY = BETA ? 'jlm-street-journal-beta-v1' : 'jlm-street-journal-v1';
const GALLERY = BETA ? 'beta-gallery.html?beta=1' : 'gallery.html';
const base = `http://127.0.0.1:${port}`;
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 780 };
const CENTER = [31.7785, 35.217];
const JOURNAL = JSON.stringify({
  schema: 1,
  visited: { 'ben-yehuda': { date: '2026-11-05', note: 'הערה', rating: 4, mood: '' }, yafo: { date: '2026-10-20', note: '', rating: 0, mood: '' } },
  custom: [], deleted: [], manualCompletions: {}, settings: { voice: false, sound: false }
});

const ready = async page => {
  await page.waitForFunction(() => window.JLMMap?.leaflet() && window.JLMMapTools);
  await page.addStyleTag({ content: '.beta-panel, .beta-badge, .beta-toggle { display: none !important; }' });
};
let failures = 0;
let browser;
const jobs = [];
function scenario(label, viewport, fn, options = {}) {
  if (process.env.JLM_ONLY && !label.includes(process.env.JLM_ONLY)) return;
  jobs.push(async () => {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce', acceptDownloads: true, ...options });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await context.route('**/*', route => /^(blob|data):/.test(route.request().url()) || route.request().url().startsWith(base) ? route.continue() : route.abort());
      await context.addInitScript(([key, value]) => { if (!localStorage.getItem(key)) localStorage.setItem(key, value); }, [KEY, JOURNAL]);
      await page.goto(`${base}/${pageName}`);
      await ready(page);
      await fn(page, context);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), KEY), JOURNAL, 'the journal is the same, byte for byte');
      assert.deepEqual(errors, [], 'uncaught page errors');
      console.log(`PASS ${label}`);
    } catch (error) {
      failures++;
      console.error(`FAIL ${label}: ${error.message}\nVISIBLE: ${(await page.locator('body').innerText().catch(() => '')).slice(0, 700)}`);
    } finally { await context.close(); }
  });
}

const shot = async (page, name) => { if (process.env.JLM_SHOTS) await page.screenshot({ path: path.join(process.env.JLM_SHOTS, `${name}.png`) }); };
const center = (page, zoom = 16) => page.evaluate(([at, z]) => { window.JLMMap.leaflet().setView(at, z, { animate: false }); }, [CENTER, zoom]);
const planned = page => page.locator('.plan .trip-facts').waitFor();
const streets = page => page.locator('.plan .map-panel__name strong').allTextContents();
const wide = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

/** A JPEG or PNG made in the page; with a date, the JPEG also gets the EXIF block a camera writes. */
async function picture(page, name, color, { width = 2400, height = 1800, type = 'image/jpeg', taken } = {}) {
  let buffer = Buffer.from(await page.evaluate(async ([fill, w, h, mime]) => {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const c = canvas.getContext('2d');
    const sky = c.createLinearGradient(0, 0, w, h);
    sky.addColorStop(0, fill); sky.addColorStop(1, '#f3e3c4');
    c.fillStyle = sky; c.fillRect(0, 0, w, h);
    c.fillStyle = 'rgba(80,50,20,.55)';
    for (let i = 0; i < 9; i++) c.fillRect(i * w / 9, h * (0.45 + (i * 37 % 20) / 100), w / 10, h);
    const blob = await new Promise(done => canvas.toBlob(done, mime, 0.9));
    return [...new Uint8Array(await blob.arrayBuffer())];
  }, [color, width, height, type]));
  if (taken) {
    const tiff = Buffer.alloc(64);
    tiff.write('II*\0', 0, 'latin1'); tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8); tiff.writeUInt16LE(0x8769, 10); tiff.writeUInt16LE(4, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt32LE(26, 18);
    tiff.writeUInt16LE(1, 26); tiff.writeUInt16LE(0x9003, 28); tiff.writeUInt16LE(2, 30); tiff.writeUInt32LE(20, 32); tiff.writeUInt32LE(44, 36);
    tiff.write(`${taken.replaceAll('-', ':')} 09:30:00\0`, 44, 'latin1');
    const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 0]), Buffer.from('Exif\0\0', 'latin1'), tiff]);
    app1.writeUInt16BE(app1.length - 2, 2);
    buffer = Buffer.concat([buffer.subarray(0, 2), app1, buffer.subarray(2)]);
  }
  return { name, mimeType: type, buffer };
}

async function openCard(page, id) {
  await page.goto(`${base}/${pageName}?street=${id}`);
  await ready(page);
  await page.locator('.map-popup:visible').first().waitFor();
  return page.locator('.map-popup:visible').first();
}

async function addThree(page) {
  const card = await openCard(page, 'ben-yehuda');
  await card.locator('input[type=file]').setInputFiles([
    await picture(page, 'one.jpg', '#4d8fc4', { taken: '2026-11-02' }),
    await picture(page, 'two.png', '#c46a4d', { width: 900, height: 1400, type: 'image/png' }),
    { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') },
    await picture(page, 'three.jpg', '#5a9a6a')
  ]);
  await page.waitForFunction(() => /3 תמונות נשמרו/.test([...document.querySelectorAll('.photo-card__status')].map(x => x.textContent).join()));
  return card;
}

scenario('walk: a loop of whole streets, another offer, save and reopen', DESKTOP, async (page, context) => {
  await center(page);
  await page.click('#map-tool-walk');
  await planned(page);
  const first = await page.evaluate(() => ({ note: document.querySelector('.plan__status').textContent, whole: document.querySelectorAll('.plan .is-whole').length, facts: document.querySelector('.trip-facts').innerText }));
  assert.ok(first.whole >= 2, `whole streets: ${first.whole}`);
  assert.match(first.note, /רחובות שלמים/);
  assert.match(first.facts, /ק״מ/);
  assert.match(first.facts, /עלייה/);
  assert.ok(await page.locator('.trip-profile svg').isVisible());
  await shot(page, 'walk-desktop');
  await page.locator('.trip-profile svg').hover({ position: { x: 60, y: 20 } });
  assert.match(await page.locator('.trip-profile figcaption').innerText(), /מההתחלה · גובה \d+ מ׳/);
  assert.equal(await page.locator('.map-here--walk').count(), 1, 'the place on the height line is marked on the map');
  const before = await streets(page);
  await page.getByRole('button', { name: 'הצעה אחרת' }).click();
  await page.waitForFunction(old => { const now = [...document.querySelectorAll('.plan .map-panel__name strong')].map(x => x.textContent).join(); return now && now !== old; }, before.join());
  const google = new URL(await page.locator('.plan a[href*="google.com/maps"]').getAttribute('href'));
  assert.equal(google.searchParams.get('waypoints').split('|').length, 9);
  assert.equal(google.searchParams.get('origin'), google.searchParams.get('destination'), 'a loop ends where it began');

  await page.locator('.plan__settings summary').click();
  await page.getByRole('button', { name: '5 ק״מ' }).click();
  await page.waitForFunction(() => /[45](\.\d)? ק״מ/.test(document.querySelector('.trip-facts dd')?.textContent || ''));
  const saved = await streets(page);
  await page.getByRole('button', { name: 'שמירה לאלבום' }).click();
  await page.locator('.plan__form input').fill('סיבוב "בדיקה" <b>');
  await page.keyboard.press('Enter');
  await page.locator('.plan__save a, .map-panel__actions a', { hasText: 'לאלבום' }).click();
  await page.locator('#album-title').waitFor();
  assert.equal(await page.locator('#album-title').innerText(), 'סיבוב "בדיקה" <b>');
  assert.deepEqual(await page.locator('.g-streets a').allTextContents(), saved, 'the album keeps the streets in order');
  await shot(page, 'gallery-trip-desktop');
  await page.getByRole('link', { name: 'פתיחה במפה' }).click();
  await planned(page);
  assert.deepEqual(await streets(page), saved, 'the saved walk opens on the map');
  assert.match(await page.locator('.plan__status').innerText(), /בדיקה/);
});

scenario('walk: between two points picked on the map', DESKTOP, async page => {
  await center(page);
  await page.keyboard.press('p');
  await page.locator('.plan').waitFor();
  assert.match(await page.locator('.plan__status').innerText(), /איפה מתחילים/);
  await page.mouse.click(520, 300);
  await page.waitForFunction(() => /לאן מגיעים/.test(document.querySelector('.plan__status').textContent));
  await page.mouse.click(700, 620);
  await planned(page);
  assert.equal(await page.locator('.leaflet-popup').count(), 0, 'picking a point does not open a street card');
  const meters = () => page.evaluate(() => { const [n, unit] = document.querySelector('.trip-facts dd').textContent.split(' '); return Number(n) * (unit === 'ק״מ' ? 1000 : 1); });
  const balanced = await meters();
  await shot(page, 'route-desktop');
  await page.locator('.plan__settings summary').click();
  await page.getByRole('button', { name: 'בכלל לא' }).click();
  await planned(page);
  await page.waitForTimeout(300);
  assert.ok(await meters() <= balanced, 'the shortest way is not longer');
  assert.equal(await page.getByRole('button', { name: 'הצעה אחרת' }).count(), 0, 'there is only one shortest way');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.map-panel').count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'map-tool-walk');
  assert.equal(await page.locator('.map-stop').count(), 0, 'closing clears the map');
});

scenario('walk: from a street card', DESKTOP, async page => {
  await openCard(page, 'hillel');
  const start = page.locator('.map-popup__plan:visible');
  await start.click();
  await planned(page);
  assert.equal((await streets(page))[0], 'הלל');
  assert.ok(await page.locator('.plan .map-panel__row').first().evaluate(row => row.classList.contains('is-whole')), 'the whole street comes first');
  assert.match(await page.locator('.plan__settings summary').innerText(), /מרחוב הלל/);
  await shot(page, 'card-walk-desktop');
  await page.getByRole('button', { name: 'הצעה אחרת' }).click();
  await planned(page);
  assert.equal((await streets(page))[0], 'הלל', 'another offer still starts there');
  await page.getByRole('button', { name: 'מנקודה לנקודה' }).click();
  await page.waitForFunction(() => /לאן מגיעים/.test(document.querySelector('.plan__status').textContent));
  await page.mouse.click(560, 560);
  await planned(page);
  assert.ok((await streets(page)).includes('הלל'), 'the route goes through the street');
  await page.locator('.plan__settings summary').press('Escape');
  assert.ok(await start.evaluate(button => button === document.activeElement), 'focus returns to the card');
  await page.click('#map-tool-walk');
  await planned(page);
  assert.doesNotMatch(await page.locator('.plan__settings summary').innerText(), /הלל/, 'the map button starts afresh');
});

scenario('walk: from a street card on a phone', PHONE, async page => {
  await openCard(page, 'hillel');
  const start = page.locator('.map-popup__plan:visible');
  await start.scrollIntoViewIfNeeded();
  await shot(page, 'card-button-phone');
  await start.click();
  await planned(page);
  assert.equal((await streets(page))[0], 'הלל');
  await page.waitForTimeout(500);
  await shot(page, 'card-walk-phone');
  assert.ok(await wide(page));
});

const PLACES = [
  ['work', 'העבודה', 31.7853, 35.2126], ['home', 'הבית', 31.78049, 35.21369], ['fun', 'Gym', 31.776, 35.218], ['people', 'סבתא', 31.7702, 35.2205],
  ['study', 'לימודים', 31.7745, 35.197], ['other', 'הבריכה', 31.7625, 35.22], ['other', 'הספרייה', 31.776, 35.196]
];
const savePlaces = (page, places) => page.evaluate(list => { for (const [kind, name, lat, lng] of list) JLMPlaces.save({ kind, name, address: '', lat, lng }); }, places);
const walkFrom = async (page, name) => {
  await page.click('#map-tool-places');
  await page.locator('.places__row', { hasText: name }).getByText('הליכה', { exact: true }).click();
  await planned(page);
};
const labels = page => page.locator('.plan__settings .plan__label').allTextContents();
/** The start, a few points on the way and the end, as the Google link has them */
const way = page => page.getByRole('link', { name: /Google Maps/ }).evaluate(link => {
  const query = new URL(link.href).searchParams;
  return [query.get('origin'), ...query.get('waypoints').split('|'), query.get('destination')].map(text => text.split(',').map(Number));
});
const metersFrom = (page, at, place) => page.evaluate(([a, b]) => JLMMap.leaflet().distance(a, b), [at, place.slice(2)]);

scenario('walk: from home, and from home to work', DESKTOP, async page => {
  await page.click('#map-tool-walk');
  await planned(page);
  assert.equal(await page.locator('.plan__place').count(), 0, 'nothing is added for someone who has no places');
  await page.keyboard.press('Escape');
  await savePlaces(page, PLACES);
  const [work, home] = PLACES;

  await walkFrom(page, 'הבית');
  assert.match(await page.locator('.plan__settings summary').innerText(), /3 ק״מ, מהבית$/);
  let points = await way(page);
  assert.ok(await metersFrom(page, points[0], home) < 100 && await metersFrom(page, points.at(-1), home) < 100, 'the loop starts and ends at home');
  assert.match(await page.locator('.plan__source').innerText(), /כוללת נקודה ליד הבית\.$/);
  assert.equal(await page.locator('.map-stop--end').count(), 0, 'the pin of the place already marks the start');

  await page.getByRole('button', { name: 'מנקודה לנקודה' }).click();
  await page.waitForFunction(() => /לאן מגיעים.*מקום ששמרתם/.test(document.querySelector('.plan__status').textContent));
  await page.getByRole('group', { name: 'יעד' }).getByRole('button', { name: 'העבודה' }).click();
  await planned(page);
  points = await way(page);
  assert.ok(await metersFrom(page, points[0], home) < 100 && await metersFrom(page, points.at(-1), work) < 100, 'from home to work');
  assert.match(await page.locator('.plan__source').innerText(), /ליד הבית וליד העבודה\.$/);
  await shot(page, 'home-to-work-desktop');

  await page.locator('.plan__settings summary').click();
  await page.getByRole('group', { name: 'התחלה' }).getByRole('button', { name: 'העבודה' }).click();
  await planned(page);
  assert.deepEqual((await labels(page)).slice(1, 3), ['התחלה: העבודה', 'יעד: הבית'], 'choosing the destination as the start turns the walk around');

  await page.locator('.plan__settings summary').click();
  const start = page.getByRole('group', { name: 'התחלה' });
  assert.deepEqual(await start.locator('.plan__place').allTextContents(), ['הבית', 'העבודה', 'Gym', 'סבתא']);
  await start.getByRole('button', { name: 'עוד 3 מקומות' }).press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'לימודים', 'the focus moves to the first place that was added');
  await start.getByRole('button', { name: 'Gym' }).click();
  await planned(page);
  await page.getByRole('button', { name: 'סיבוב', exact: true }).click();
  await planned(page);
  assert.match(await page.locator('.plan__settings summary').innerText(), /מ־Gym$/, 'the place stays when the kind of walk changes');

  await page.getByRole('button', { name: 'שמירה לאלבום' }).click();
  await page.locator('.plan__form button[type=submit]').click();
  await page.getByRole('link', { name: /לאלבום/ }).waitFor();
  const stored = await page.evaluate(async () => JSON.stringify([await JLMAlbum.trips(), JLMPlaces.list().map(place => place.id)]));
  const [trips, ids] = JSON.parse(stored);
  assert.equal(trips.length, 1);
  assert.ok(!/Gym|הבית|העבודה/.test(JSON.stringify(trips)) && !ids.some(id => JSON.stringify(trips).includes(id)), 'the saved walk does not say which place it started from');

  await page.keyboard.press('Escape');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'map-tool-walk');
  await page.click('#map-tool-walk');
  await planned(page);
  assert.doesNotMatch(await page.locator('.plan__settings summary').innerText(), /Gym/, 'the map button starts afresh');
});

scenario('walk: from home on a very small phone, the whole way is on the visible part of the map', { width: 320, height: 640 }, async page => {
  await savePlaces(page, PLACES.slice(0, 2));
  await walkFrom(page, 'הבית');
  await page.waitForTimeout(400);
  await shot(page, 'home-walk-small');
  const outside = await page.evaluate(points => {
    const map = JLMMap.leaflet(), box = map.getContainer().getBoundingClientRect();
    const top = document.querySelector('.topbar').getBoundingClientRect().bottom, bottom = document.querySelector('.map-panel').getBoundingClientRect().top;
    return points.map(point => map.latLngToContainerPoint(point)).filter(at => at.x < 0 || at.x > innerWidth || at.y + box.top < top || at.y + box.top > bottom).length;
  }, await way(page));
  assert.equal(outside, 0);
  assert.ok(await wide(page), 'no sideways scroll');
}, { hasTouch: true, isMobile: true });

scenario('walk: first use on a phone, with the whole city on the map', PHONE, async page => {
  await page.click('#map-tool-walk');
  await planned(page);
  assert.ok(await page.locator('.plan .is-whole').count() >= 2);
});

scenario('walk: narrow screen', PHONE, async page => {
  await center(page);
  await page.click('#map-tool-walk');
  await planned(page);
  await shot(page, 'walk-phone');
  assert.ok(await wide(page), 'no sideways scroll');
  await page.locator('.plan__settings summary').click();
  await shot(page, 'walk-phone-settings');
  const small = await page.evaluate(() => [...document.querySelectorAll('.map-panel button, .map-panel summary, .map-panel a, .plan__check')].filter(x => x.offsetParent && x.getBoundingClientRect().height < 43.5).map(x => x.textContent));
  assert.deepEqual(small, [], 'touch targets');
}, { hasTouch: true, isMobile: true });

scenario('photos: add on a visited street, enlarge, and stay out of the journal', DESKTOP, async page => {
  let card = await openCard(page, 'hillel');
  assert.ok(await card.locator('.photo-card').isHidden(), 'a street without a visit has no photo button');
  card = await addThree(page);
  assert.match(await page.locator('.photo-card__status:visible').innerText(), /קובץ אחד לא נפתח/);
  assert.equal(await card.locator('.photo-card__thumb').count(), 3);
  await shot(page, 'card-desktop');
  const list = await page.evaluate(async () => (await JLMAlbum.photos('ben-yehuda')).map(p => ({ date: p.date, width: p.width, height: p.height })));
  assert.deepEqual(list.map(p => p.date).sort(), ['2026-11-02', '2026-11-05', '2026-11-05'], 'the date is from the camera, otherwise the visit');
  assert.ok(list.every(p => Math.max(p.width, p.height) <= 1600), 'photos are made smaller');
  const clean = await page.evaluate(async () => { for (const p of await JLMAlbum.photos()) { const text = new TextDecoder('latin1').decode(await (await JLMAlbum.file(p.id)).arrayBuffer()); if (/Exif/.test(text)) return false; } return true; });
  assert.ok(clean, 'camera details, including the location, are removed');

  const first = card.locator('.photo-card__thumb').first();
  await first.click();
  await page.locator('.photo-view[open]').waitFor();
  await page.waitForFunction(() => document.querySelector('.photo-view__image').naturalWidth > 300);
  await shot(page, 'photo-desktop');
  assert.match(await page.locator('.photo-view__note').innerText(), /תמונה 1 מתוך 3/);
  await page.keyboard.press('ArrowLeft');
  assert.match(await page.locator('.photo-view__note').innerText(), /תמונה 2 מתוך 3/);
  await page.keyboard.press('v');
  await page.keyboard.press('Escape');
  await page.locator('.photo-view').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement.className), 'photo-card__thumb', 'focus returns to the small photo');
  await card.locator('.photo-card__album').click();
  assert.equal(await page.locator('#album-title').innerText(), 'בן יהודה');
  assert.equal(await page.locator('.g-photo').count(), 3);
});

scenario('gallery: albums, edit, delete, backup and restore', DESKTOP, async page => {
  const albums = count => page.waitForFunction(n => document.querySelectorAll('.g-album').length === n, count);
  await addThree(page);
  await page.goto(`${base}/${GALLERY}`);
  await page.locator('.g-album').waitFor();
  assert.match(await page.locator('.g-album').innerText(), /בן יהודה\s*3 תמונות/);
  await shot(page, 'gallery-streets-desktop');
  await page.getByRole('link', { name: 'ימים' }).click();
  await albums(2); // one for each day
  for (const [tab, text] of [['סיבובים', 'עוד לא שמרתם סיבובים'], ['מסלולים', 'עוד לא שמרתם מסלולים']]) {
    await page.getByRole('link', { name: tab, exact: true }).click();
    await page.getByRole('heading', { name: text }).waitFor();
  }
  await page.getByRole('link', { name: 'ימים' }).click();
  await page.locator('.g-album').last().click();
  await page.locator('.g-photo').click();
  await page.getByRole('button', { name: 'תאריך ומסלול' }).click();
  await page.locator('.photo-view input[type=date]').fill('2026-11-05');
  await page.getByRole('button', { name: 'שמירה' }).click();
  await page.waitForFunction(() => /השינוי נשמר/.test(document.querySelector('.photo-view__note').textContent));
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'ימים', exact: true }).click();
  await albums(1); // the photo moved to the other day

  const download = page.waitForEvent('download');
  await page.click('#backup-button');
  const file = await (await download).path();
  const zip = fs.readFileSync(file);
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  if (process.platform === 'win32') {
    const out = path.join(path.dirname(file), `unzipped-${Date.now()}`);
    fs.copyFileSync(file, `${out}.zip`);
    execFileSync('powershell', ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${out}.zip' -DestinationPath '${out}'`]);
    assert.equal(fs.readdirSync(path.join(out, 'תמונות', 'בן יהודה')).length, 3, 'any program can open the backup');
  }

  await page.locator('.g-album').click();
  for (let left = 2; left >= 0; left--) {
    await page.locator('.g-photo').first().click();
    await page.getByRole('button', { name: 'מחיקה' }).click();
    await page.getByRole('button', { name: 'כן, למחוק' }).click();
    await page.waitForFunction(count => document.querySelectorAll('.g-photo').length === count, left);
    if (left) await page.keyboard.press('Escape');
  }
  await page.setInputFiles('#restore-input', { name: 'x.zip', mimeType: 'application/zip', buffer: Buffer.from('nothing like a backup') });
  await page.waitForFunction(() => /זה לא קובץ גיבוי/.test(document.getElementById('status').textContent));
  await page.setInputFiles('#restore-input', { name: 'album.zip', mimeType: 'application/zip', buffer: zip });
  await page.waitForFunction(() => /נוספו 3 תמונות/.test(document.getElementById('status').textContent));
  await page.setInputFiles('#restore-input', { name: 'album.zip', mimeType: 'application/zip', buffer: zip });
  await page.waitForFunction(() => /הכול כבר נמצא/.test(document.getElementById('status').textContent));
  await page.goto(`${base}/${GALLERY}#streets`);
  await page.locator('.g-album').click();
  await page.waitForFunction(() => document.querySelectorAll('.g-photo').length === 3);
});

scenario('gallery: narrow screen', PHONE, async page => {
  await addThree(page);
  await page.locator('.photo-card:visible').scrollIntoViewIfNeeded();
  await shot(page, 'card-phone');
  assert.ok(await wide(page), 'card fits');
  await page.goto(`${base}/${GALLERY}`);
  await page.locator('.g-album').waitFor();
  await shot(page, 'gallery-phone');
  assert.ok(await wide(page), 'albums fit');
  await page.locator('.g-album').click();
  await page.locator('.g-photo').first().waitFor();
  await shot(page, 'gallery-street-phone');
  assert.ok(await wide(page), 'photos fit');
  await page.locator('.g-photo').first().click();
  await page.waitForFunction(() => document.querySelector('.photo-view__image')?.naturalWidth > 300);
  await page.getByRole('button', { name: 'תאריך ומסלול' }).click();
  await page.locator('.photo-view__form input').waitFor();
  await shot(page, 'photo-phone');
  const small = await page.evaluate(() => [...document.querySelectorAll('button, a, input, select')].filter(x => x.offsetParent && !x.closest('p') && x.getBoundingClientRect().height < 43.5).map(x => x.textContent || x.type));
  assert.deepEqual(small, [], 'touch targets');
}, { hasTouch: true, isMobile: true });

scenario('gallery: beta and the public journal keep separate albums', DESKTOP, async page => {
  await addThree(page);
  await page.goto(`${base}/${BETA ? 'gallery.html' : 'beta-gallery.html'}`);
  await page.locator('.g-empty').waitFor();
  assert.equal(await page.evaluate(() => JLMAlbum.photos().then(list => list.length)), 0);
  assert.equal(await page.locator('#journal-link').getAttribute('href'), BETA ? 'app.html' : 'beta.html');
});

scenario('gallery: every user has an album of their own, deleted together with the user', DESKTOP, async page => {
  await addThree(page);
  const as = async name => {
    await Promise.all([page.waitForEvent('load'), page.evaluate(name => { JLMUser.enter(name, false); location.reload(); }, name)]);
    return page.evaluate(() => JLMAlbum.photos().then(list => list.length));
  };
  const before = await page.evaluate(() => JLMAlbum.photos().then(list => list.length));
  assert.ok(before > 0);
  assert.equal(await as('נועה'), 0);
  assert.match(await page.locator('h1').first().textContent(), /נועה|ירושלים/);
  const databases = () => page.evaluate(() => indexedDB.databases().then(list => list.map(db => db.name).filter(name => name.includes(':user:')).length));
  assert.equal(await databases(), 1);
  await Promise.all([page.waitForEvent('load'), page.evaluate(() => { JLMUser.remove(JLMUser.id).then(() => location.reload()); })]);
  assert.equal(await databases(), 0);
  assert.equal(await page.evaluate(() => JLMAlbum.photos().then(list => list.length)), before);
});

try {
  browser = await playwright.chromium.launch({ channel: 'chrome' });
  const queue = jobs.slice();
  await Promise.all(Array.from({ length: 2 }, async () => { while (queue.length) await queue.shift()(); }));
} finally {
  await browser?.close();
  server.kill();
}
console.log(failures ? `${failures} failed` : `${jobs.length} scenarios passed (${pageName})`);
process.exitCode = failures ? 1 : 0;
