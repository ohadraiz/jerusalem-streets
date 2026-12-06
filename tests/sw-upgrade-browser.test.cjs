"use strict";

// Local, isolated browser test: committed v7 shell -> working-tree v8.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const root = path.resolve(__dirname, "..");
const oldRevision = process.env.JLM_TEST_OLD_REV || "8f6aad0";
const modulePath = process.env.PLAYWRIGHT_MODULE || path.join(process.env.APPDATA || "", "npm/node_modules/@playwright/cli/node_modules/playwright");
const { chromium } = require(modulePath);
const oldWorker = execFileSync("git", ["show", `${oldRevision}:sw.js`], { cwd: root });
const newWorker = fs.readFileSync(path.join(root, "sw.js"));
const oldFiles = new Map();
let phase = "old";

const server = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, "http://localhost").pathname).replace(/^\/+/, "") || "index.html";
  if (name === "harness.html") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end("<!doctype html><title>upgrade test</title>");
  }
  if (name === "data/didyouknow/index.json") {
    res.setHeader("Content-Type", "application/json");
    return res.end('{"ids":[]}');
  }
  if (name === "sw.js") {
    res.setHeader("Content-Type", "text/javascript");
    res.setHeader("Cache-Control", "no-store");
    return res.end(phase === "old" ? oldWorker : newWorker);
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
    const base = `http://127.0.0.1:${server.address().port}`;
    const chrome = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
    browser = await chromium.launch({ headless: true, executablePath: chrome });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${base}/harness.html`);
    await page.evaluate(() => navigator.serviceWorker.register("/sw.js"));
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 30000 });
    assert((await page.evaluate(() => caches.keys())).includes("jlm-shell-v7"));

    phase = "failed";
    await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
    await page.waitForFunction(async () => { const r = await navigator.serviceWorker.getRegistration(); return !r.installing; }, null, { timeout: 30000 });
    assert((await page.evaluate(() => caches.keys())).includes("jlm-shell-v7"), "old shell must survive failed update");
    await context.setOffline(true);
    await page.goto(`${base}/app.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.JLM_DATA && window.JLM_DATA.streets.length === 2424, null, { timeout: 30000 });
    console.log("PASS failed update: previous app and data load offline");

    await context.setOffline(false);
    phase = "new";
    await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
    await page.waitForFunction(async () => (await caches.keys()).includes("jlm-shell-v8") && !(await caches.keys()).includes("jlm-shell-v7"), null, { timeout: 30000 });
    await page.goto(`${base}/app.html`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => window.JLM_DATA && window.JLM_DATA.streets.length === 2424 && window.JLMStore, null, { timeout: 30000 });
    await context.setOffline(true);
    await page.reload({ waitUntil: "commit", timeout: 15000 });
    await page.waitForFunction(() => window.JLM_DATA && window.JLM_DATA.streets.length === 2424 && window.JLMStore, null, { timeout: 30000 });
    await page.locator('input[type="search"]').fill("יפו");
    await page.waitForFunction(() => document.querySelector("#street-list li.street .street__name")?.textContent.trim() === "יפו");
    console.log("PASS successful update: offline ranked search");
    await context.close();
  } finally {
    if (browser) await browser.close();
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
