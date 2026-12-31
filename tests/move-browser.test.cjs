"use strict";

// A visitor with a journal, from the site at its old address to the journal open at the new one.
// Local and isolated: a temporary copy is moved with tools/move-address.js, and both addresses are served from here.
// JLM_TEST_OLD_REV picks the release the visitor has installed (the default is 1.7.1); JLM_SHOTS=<folder> saves pictures.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const root = path.resolve(__dirname, "..");
// Found by its message, because commit ids change if the history is ever cleaned.
const oldRevision = process.env.JLM_TEST_OLD_REV || execFileSync("git", ["log", "--all", "-1", "--format=%H", "--grep=^Add version 1.7.1 record"], { cwd: root, encoding: "utf8" }).trim();
assert.ok(oldRevision, "the commit of version 1.7.1 was not found; set JLM_TEST_OLD_REV");
const modulePath = process.env.PLAYWRIGHT_MODULE || path.join(process.env.APPDATA || "", "npm/node_modules/@playwright/cli/node_modules/playwright");
const { chromium } = require(modulePath);

const copy = fs.mkdtempSync(path.join(os.tmpdir(), "jlm-move-"));
for (const name of ["app.html", "index.html", "welcome.html", "constellation.html", "gallery.html", "receive.html", "beta.html", "manifest.webmanifest",
  "robots.txt", "sitemap.xml", "README.md", "README.en.md", "AGENTS.md", "sw.js", "tools", "assets", "data/didyouknow/index.json"]) {
  fs.cpSync(path.join(root, name), path.join(copy, name), { recursive: true });
}
execFileSync(process.execPath, ["tools/move-address.js", "https://name.github.io/"], { cwd: copy, stdio: "pipe" });

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png" };
const released = new Map();
let moved = false;
let base = {};
const server = http.createServer((req, res) => {
  const host = req.headers.host.split(":")[0];
  let name = decodeURIComponent(new URL(req.url, "http://x").pathname).slice(1);
  let body;
  try {
    if (host === "stranger.test") body = "<!doctype html><title>stranger</title>";
    else if (host === "old.test" && name === "bookshelf/") body = "<!doctype html><title>another site here</title>";
    else {
      if (host === "old.test") {
        if (!name.startsWith("jerusalem-streets/")) throw new Error("outside the site");
        name = name.slice("jerusalem-streets/".length);
      }
      name = name || "index.html";
      if (name === "data/didyouknow/index.json") body = '{"ids":[]}';
      else if (host === "old.test" && !moved) {
        if (!released.has(name)) released.set(name, execFileSync("git", ["show", `${oldRevision}:${name}`], { cwd: root, maxBuffer: 10 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }));
        body = released.get(name);
      } else {
        const folder = host === "old.test" ? path.join(copy, "publish/old-address") : copy;
        const file = path.resolve(folder, name);
        if (!file.startsWith(folder + path.sep)) throw new Error("invalid path");
        if (fs.existsSync(file)) body = fs.readFileSync(file);
        else if (host === "old.test") { body = fs.readFileSync(path.join(folder, "404.html")); res.statusCode = 404; name = "404.html"; }
        else throw new Error("missing");
        // The real addresses are replaced by the ones this test can serve.
        if (/^(receive\.js|move\.js|.*\.html)$/.test(path.basename(name))) {
          body = body.toString().replaceAll("https://name.github.io", base.fresh).replaceAll("https://ohadraiz.github.io", base.old);
        }
      }
    }
  } catch (_) { res.statusCode = 404; return res.end("missing"); }
  res.setHeader("Content-Type", TYPES[path.extname(name)] || (typeof body === "string" ? "text/html; charset=utf-8" : "application/octet-stream"));
  res.setHeader("Cache-Control", "no-store");
  res.end(body);
});

(async () => {
  let browser;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = server.address().port;
    base = { old: `http://old.test:${port}`, fresh: `http://new.test:${port}`, stranger: `http://stranger.test:${port}` };
    const site = base.old + "/jerusalem-streets/";
    const chrome = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
    browser = await chromium.launch({ headless: true, executablePath: chrome, args: ["--host-resolver-rules=MAP *.test 127.0.0.1", `--unsafely-treat-insecure-origin-as-secure=${base.old},${base.fresh}`] });
    const errors = [];
    const visitor = async (options = {}) => {
      const context = await browser.newContext({ acceptDownloads: true, reducedMotion: "reduce", ...options });
      context.on("page", (page) => page.on("pageerror", (error) => errors.push(page.url() + ": " + error.message)));
      await context.route((url) => !url.hostname.endsWith(".test"), (route) => route.abort());
      return context;
    };
    const shot = async (page, name) => { if (process.env.JLM_SHOTS) await page.screenshot({ path: path.join(process.env.JLM_SHOTS, name + ".png") }); };
    const journalOf = (page) => page.evaluate(() => localStorage.getItem("jlm-street-journal-v1"));

    // A regular visitor: the released site is installed, with two visits. Another site shares the address.
    const context = await visitor();
    const page = await context.newPage();
    await page.goto(base.old + "/bookshelf/");
    await page.evaluate(async () => { localStorage.setItem("bookshelf", "books"); await (await caches.open("bookshelf-v1")).put("/bookshelf/", new Response("books")); });
    await page.goto(site + "app.html");
    await page.waitForFunction(() => navigator.serviceWorker.controller && window.JLMAPI, null, { timeout: 40000 });
    await page.evaluate(() => {
      const free = JLMAPI.getStreets().filter((street) => !JLMAPI.isVisited(street.id)).slice(0, 2);
      free.forEach((street) => JLMAPI.toggle(street.id));
      JLMPrefs.set("dailyGoal", 5);
    });
    const saved = await journalOf(page);
    const ids = Object.keys(JSON.parse(saved).visited);
    assert.equal(ids.length, 2);

    // The site moves. The installed app still opens once; the next visit shows the moving page, even offline.
    moved = true;
    await page.reload();
    let kept = [];
    for (const end = Date.now() + 30000; Date.now() < end; await new Promise((done) => setTimeout(done, 200))) {
      kept = (await page.evaluate(() => caches.keys())).map((key) => key.replace(/^(jlm-moved)-.*/, "$1")).sort();
      if (kept.length === 2) break;
    }
    assert.deepEqual(kept, ["bookshelf-v1", "jlm-moved"], "the app's files are replaced, the other site's files stay");
    await context.setOffline(true);
    await page.goto(site + "app.html?street=" + ids[0]);
    await page.locator("#move").waitFor();
    assert.match(await page.locator("#journal-text").innerText(), /2 ביקורים/);
    await page.locator("#move").click();
    assert.match(await page.locator("#move-status").innerText(), /אין עכשיו חיבור/);
    assert.equal(context.pages().length, 1);
    await context.setOffline(false);
    assert.equal(await journalOf(page), saved, "the moving page does not touch the journal");
    console.log("PASS installed visitor: the moving page replaces the app, also offline, and keeps the journal");
    await shot(page, "old-desktop");

    const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#download").click()]);
    assert.equal(fs.readFileSync(await download.path(), "utf8"), saved);
    await page.evaluate(() => { window.realOpen = window.open; window.open = () => null; });
    await page.locator("#move").click();
    assert.match(await page.locator("#move-status").innerText(), /לא הושלמה/);
    await page.evaluate(() => { window.open = window.realOpen; });
    console.log("PASS other ways: the journal downloads as a file, and a blocked tab is explained");

    const [arrival] = await Promise.all([context.waitForEvent("page"), page.locator("#move").click()]);
    await arrival.getByText("היומן הגיע ונשמר. יש בו עכשיו 2 ביקורים.").waitFor();
    await page.getByText("היומן הועבר.").waitFor();
    assert.equal(new URL(arrival.url()).origin, base.fresh);
    assert.deepEqual(JSON.parse(await journalOf(arrival)), JSON.parse(saved), "the same journal at the new address");
    assert.equal(await journalOf(page), saved, "and still at the old one");
    assert.ok(!arrival.url().includes("#") && !arrival.url().includes("?"), "nothing from the journal in the address");
    await shot(arrival, "new-desktop");
    await arrival.getByRole("link", { name: "פתיחת היומן" }).click();
    await arrival.waitForFunction(() => window.JLMAPI);
    assert.deepEqual(await arrival.evaluate((list) => list.map((id) => JLMAPI.isVisited(id)), ids), [true, true]);
    assert.equal(await arrival.locator("#daily-goal-size").inputValue(), "5");
    await page.reload();
    assert.match(await page.locator("#journal-text").innerText(), /כבר הועבר/);
    assert.equal(await page.evaluate(() => localStorage.getItem("bookshelf")), "books");
    console.log("PASS the journal arrives and opens in the app at the new address, with the daily goal");

    // Only the old address may hand over a journal.
    const before = await journalOf(arrival);
    const stranger = await context.newPage();
    await stranger.goto(base.stranger + "/");
    const [target] = await Promise.all([context.waitForEvent("page"), stranger.evaluate((url) => { window.tab = window.open(url); }, base.fresh + "/receive.html")]);
    await target.waitForLoadState();
    await stranger.evaluate(() => window.tab.postMessage({ type: "jlm-move-journal", journal: '{"visited":{"evil":{"date":"2026-01-01"}}}' }, "*"));
    await target.waitForTimeout(500);
    assert.equal(await journalOf(target), before);
    assert.match(await target.locator("#receive-status").innerText(), /מחכים/);
    await target.goto(base.fresh + "/receive.html");
    console.log("PASS another site cannot send a journal");

    // Without a journal there is nothing to ask: every old link goes to the same page at the new address.
    const guests = await visitor();
    const guest = await guests.newPage();
    for (const [from, to] of [["app.html?street=yafo", "/app.html?street=yafo"], ["", "/welcome.html"], ["no/such/page", "/welcome.html"], ["constellation.html#x", "/constellation.html#x"]]) {
      await guest.goto(site + from);
      await guest.waitForURL(base.fresh + to, { timeout: 15000 });
    }
    console.log("PASS visitors without a journal go straight to the new address");

    // Phone width, dark, large journal text; every control is big enough and nothing overflows.
    const phones = await visitor({ viewport: { width: 320, height: 640 }, colorScheme: "dark" });
    await phones.addInitScript(() => { if (location.hostname === "old.test") localStorage.setItem("jlm-street-journal-v1", '{"visited":{"yafo":{"date":"2026-10-20"}}}'); });
    const phone = await phones.newPage();
    for (const [name, url] of [["old-phone", site], ["new-phone", base.fresh + "/receive.html"]]) {
      await phone.goto(url);
      const layout = await phone.evaluate(() => ({ wide: document.documentElement.scrollWidth > innerWidth, small: [...document.querySelectorAll(".action")].filter((node) => node.getBoundingClientRect().height < 44).length }));
      assert.deepEqual(layout, { wide: false, small: 0 }, name);
      await shot(phone, name);
    }
    assert.deepEqual(errors, [], "no page errors");
    console.log("PASS phone layout");
  } finally {
    if (browser) await browser.close();
    server.close();
    fs.rmSync(copy, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
