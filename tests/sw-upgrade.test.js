"use strict";

// Exercise the real worker lifecycle with a previous shell cache present.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const worker = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");
const shell = worker.match(/const CACHE_NAME = "(jlm-shell-v9-[^"]+)"/)[1];
class Request { constructor(url, options) { this.url = url; this.cache = options.cache; } }

async function runScenario(failShell, failFacts) {
  const listeners = {};
  const stored = new Map([
    ["jlm-shell-v7", new Map([["./app.html", "old offline app"]])],
    ["jlm-facts-v1", new Map()],
    ["unrelated-cache", new Map()]
  ]);
  let skipped = false;
  let claimed = false;
  const caches = {
    async open(name) {
      if (!stored.has(name)) stored.set(name, new Map());
      return {
        async addAll(requests) {
          if (name === shell && failShell) throw new Error("shell request failed");
          for (const request of requests) {
            assert.equal(request.cache, "reload", "a release must not be built from files the browser kept earlier");
            stored.get(name).set(request.url, "cached");
          }
        },
        async add(url) {
          if (failFacts && url.includes("broken")) throw new Error("fact request failed");
          stored.get(name).set(url, "cached");
        }
      };
    },
    async keys() { return [...stored.keys()]; },
    async delete(name) { return stored.delete(name); }
  };
  const self = {
    location: new URL("https://test/sw.js"),
    addEventListener(name, handler) { listeners[name] = handler; },
    async skipWaiting() { skipped = true; },
    clients: { async claim() { claimed = true; } }
  };
  vm.runInNewContext(worker, {
    self, caches, URL, Response, Request,
    fetch: async () => ({ ok: true, async json() { return { ids: ["example", "broken", "another"] }; } })
  });
  let install;
  listeners.install({ waitUntil(promise) { install = promise; } });
  if (failShell) {
    await assert.rejects(install, /shell request failed/);
    assert.equal(skipped, false, "failed shell install must not activate");
    assert.equal(stored.get("jlm-shell-v7").get("./app.html"), "old offline app");
    assert.equal(claimed, false);
    return;
  }
  await install;
  assert.equal(skipped, true);
  for (const resource of ["./app.html", "./assets/css/styles.css", "./assets/js/app.js", "./assets/js/street-search.js", "./assets/js/journal-progress.js", "./assets/data.js", "./constellation.html", "./assets/js/constellation.js", "./assets/css/constellation.css"]) {
    assert(stored.get(shell).has(resource), `missing ${resource}`);
  }
  // One failed fact must not discard the others.
  const facts = stored.get("jlm-facts-v1");
  assert.equal(facts.has("./data/didyouknow/example.txt"), true);
  assert.equal(facts.has("./data/didyouknow/another.txt"), true);
  assert.equal(facts.has("./data/didyouknow/broken.txt"), !failFacts);
  let activation;
  listeners.activate({ waitUntil(promise) { activation = promise; } });
  await activation;
  assert.equal(claimed, true);
  assert.equal(stored.has("jlm-shell-v7"), false);
  assert.equal(stored.has(shell), true);
  assert.equal(stored.has("jlm-facts-v1"), true);
  assert.equal(stored.has("unrelated-cache"), true);
}

// A short outage drops a whole batch: wait, retry, and still save every fact.
// A lasting outage must end the installation instead of trying all the files.
async function runOutage(failures) {
  let install;
  let attempts = 0;
  const saved = new Set();
  const waits = [];
  const ids = Array.from({ length: 60 }, (_, i) => "f" + i);
  vm.runInNewContext(worker, {
    self: { location: new URL("https://test/sw.js"), addEventListener(name, handler) { if (name === "install") handler({ waitUntil(promise) { install = promise; } }); }, async skipWaiting() {} },
    URL, Response, Request,
    setTimeout: (fn, ms) => { waits.push(ms); setImmediate(fn); },
    fetch: async () => ({ ok: true, async json() { return { ids }; } }),
    caches: { async open() { return {
      async addAll() {},
      async add(url) {
        attempts += 1;
        if (attempts > 20 && attempts <= 20 + failures) throw new Error("offline");
        saved.add(url);
      }
    }; } }
  });
  await install;
  return { saved: saved.size, attempts, waits };
}

(async () => {
  const brief = await runOutage(20);
  assert.equal(brief.saved, 60, "a short outage must not lose the remaining facts");
  assert.equal(brief.waits.length, 1);
  const lasting = await runOutage(Infinity);
  assert.equal(lasting.saved, 20);
  assert.ok(lasting.attempts <= 20 + 6 * 20, "a lasting outage stops early");
  assert.ok(lasting.waits.reduce((a, b) => a + b, 0) <= 10000, "installation is not delayed for long");
  await runScenario(true, false);
  await runScenario(false, false);
  await runScenario(false, true);
  console.log("PASS service worker upgrade: failed shell, successful update, optional facts failure");
})().catch((error) => { console.error(error); process.exitCode = 1; });
