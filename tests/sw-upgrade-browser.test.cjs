"use strict";

// Local, isolated browser test: a committed release -> working-tree v9 -> a simulated next release.
// JLM_TEST_OLD_REV picks the committed release (the default is v7).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const root = path.resolve(__dirname, "..");
const oldRevision = process.env.JLM_TEST_OLD_REV || "0dcf7e3";
const modulePath = process.env.PLAYWRIGHT_MODULE || path.join(process.env.APPDATA || "", "npm/node_modules/@playwright/cli/node_modules/playwright");
const { chromium } = require(modulePath);
const oldWorker = execFileSync("git", ["show", `${oldRevision}:sw.js`], { cwd: root });
const newWorker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
const shellName = (worker) => String(worker).match(/const CACHE_NAME = "([^"]+)"/)[1];
const oldShell = shellName(oldWorker);
const newShell = shellName(newWorker);
const nextShell = "jlm-shell-next";
assert.notEqual(oldShell, newShell, `${oldRevision} already holds this release; set JLM_TEST_OLD_REV to an older one`);
const oldFiles = new Map();
let phase = "old";
// The street facts are many small files. Here they hang until the test lets them through:
// the app itself must be installed and work offline without waiting for them.
const factIds = JSON.parse(fs.readFileSync(path.join(root, "data/didyouknow/index.json"), "utf8")).ids.slice(0, 45);
let openFacts;
const factsOpen = new Promise((resolve) => { openFacts = resolve; });

const server = http.createServer(async (req, res) => {
  const name = decodeURIComponent(new URL(req.url, "http://localhost").pathname).replace(/^\/+/, "") || "index.html";
  if (name === "harness.html") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end("<!doctype html><title>upgrade test</title>");
  }
  if (name === "data/didyouknow/index.json") {
    res.setHeader("Content-Type", "application/json");
    return res.end(JSON.stringify({ ids: phase === "old" ? [] : factIds }));
  }
  if (phase !== "old" && /^data\/didyouknow\/.+\.txt$/.test(name)) await factsOpen;
  if (name === "sw.js") {
    res.setHeader("Content-Type", "text/javascript");
    res.setHeader("Cache-Control", "no-store");
    return res.end(phase === "old" ? oldWorker : phase === "next" ? newWorker.replace(newShell, nextShell) : newWorker);
  }
  if (phase === "failed" && name === "assets/js/app.js") {
    res.statusCode = 503;
    return res.end("simulated outage");
  }
  try {
    let body;
    if (phase === "old") {
      if (!oldFiles.has(name)) oldFiles.set(name, execFileSync("git", ["show", `${oldRevision}:${name}`], { cwd: root, maxBuffer: 10 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }));
      body = oldFiles.get(name);
    } else {
      const file = path.resolve(root, name);
      if (!file.startsWith(root + path.sep)) throw new Error("invalid path");
      body = fs.readFileSync(file);
      if (phase === "next" && /^assets\/js\/(app|store)\.js$/.test(name)) {
        body = `(window.nextRelease = window.nextRelease || []).push("${name}");\n${body}`;
        if (name.endsWith("store.js")) await new Promise((done) => setTimeout(done, 5000));
      }
    }
    const ext = path.extname(name);
    res.setHeader("Content-Type", ({ ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json" })[ext] || "application/octet-stream");
    res.setHeader("Cache-Control", "no-store");
    res.end(body);
  } catch (_) { res.statusCode = 404; res.end("missing"); }
});

(async () => {
  let browser;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    // The worker treats localhost as a development address, so the test needs another name.
    const base = `http://jlm.test:${server.address().port}`;
    const chrome = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
    browser = await chromium.launch({ headless: true, executablePath: chrome, args: ["--host-resolver-rules=MAP jlm.test 127.0.0.1", `--unsafely-treat-insecure-origin-as-secure=${base}`] });
    const context = await browser.newContext();
    const page = await context.newPage();
    const waitForShell = async (name) => {
      for (const end = Date.now() + 40000; Date.now() < end; await new Promise((done) => setTimeout(done, 200))) {
        const shells = (await page.evaluate(() => caches.keys())).filter((key) => key.startsWith("jlm-shell-"));
        if (shells.length === 1 && shells[0] === name) return;
      }
      throw new Error("the update to " + name + " did not finish");
    };
    await page.goto(`${base}/harness.html`);
    await page.evaluate(() => navigator.serviceWorker.register("/sw.js"));
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30000 });
    assert((await page.evaluate(() => caches.keys())).includes(oldShell));

    phase = "failed";
    await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
    await page.waitForFunction(async () => { const r = await navigator.serviceWorker.getRegistration(); return !r.installing; }, null, { timeout: 30000 });
    assert((await page.evaluate(() => caches.keys())).includes(oldShell), "old shell must survive failed update");
    await context.setOffline(true);
    await page.goto(`${base}/app.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.JLM_DATA && window.JLM_DATA.streets.length === 2424, null, { timeout: 30000 });
    console.log("PASS failed update: previous app and data load offline");

    await context.setOffline(false);
    phase = "new";
    await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
    await waitForShell(newShell);
    await page.goto(`${base}/app.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.JLM_DATA && window.JLM_DATA.streets.length === 2424 && window.JLMStore, null, { timeout: 30000 });
    await context.setOffline(true);
    await page.reload({ waitUntil: "commit", timeout: 15000 });
    await page.waitForFunction(() => window.JLM_DATA && window.JLM_DATA.streets.length === 2424 && window.JLMStore, null, { timeout: 30000 });
    await page.locator('input[type="search"]').fill("יפו");
    await page.waitForFunction(() => document.querySelector("#street-list li.street .street__name")?.textContent.trim() === "יפו");
    console.log("PASS successful update: offline ranked search, without waiting for the facts");

    // The facts then arrive in the background while the app is open, and work offline too.
    await context.setOffline(false);
    openFacts();
    await page.reload({ waitUntil: "load" });
    const savedFacts = () => page.evaluate(async (ids) => {
      const cache = await caches.open("jlm-facts-v1");
      return (await Promise.all(ids.map((id) => cache.match(`./data/didyouknow/${id}.txt`)))).filter(Boolean).length;
    }, factIds);
    for (const end = Date.now() + 20000; Date.now() < end && await savedFacts() < factIds.length; await new Promise((done) => setTimeout(done, 200)));
    assert.equal(await savedFacts(), factIds.length, "every fact is saved in the background");
    await context.setOffline(true);
    assert.ok((await page.evaluate((id) => fetch(`data/didyouknow/${id}.txt`).then((response) => response.text()), factIds[44])).length > 20, "a fact opens offline");
    console.log("PASS facts are saved in the background and open offline");

    // The next release is on the server and one of its files is slow: the visit must run entirely
    // on the installed version, and move to the next one only after all of it has been downloaded.
    await context.setOffline(false);
    phase = "next";
    const visit = () => page.evaluate(() => {
      const street = JLMAPI.getStreets().find((item) => !JLMAPI.isVisited(item.id));
      JLMAPI.toggle(street.id);
      return { files: window.nextRelease || [], saved: Boolean(JLMStore.load().state.visited[street.id]) };
    });
    const opened = Date.now();
    await page.goto(`${base}/app.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.JLMAPI, null, { timeout: 30000 });
    assert(Date.now() - opened < 4000, "a slow file must not delay an installed app");
    assert.deepEqual(await visit(), { files: [], saved: true });
    await waitForShell(nextShell);
    await page.goto(`${base}/app.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.JLMAPI, null, { timeout: 30000 });
    assert.deepEqual(await visit(), { files: ["assets/js/store.js", "assets/js/app.js"], saved: true });
    console.log("PASS next release with a slow file: one complete version per visit");
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
