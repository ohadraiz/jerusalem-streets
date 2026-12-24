"use strict";

// Exercise the real worker lifecycle with a previous shell cache present.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const worker = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");
const shell = worker.match(/const CACHE_NAME = "(jlm-shell-v9-[^"]+)"/)[1];
class Request { constructor(url, options) { this.url = url; this.cache = options.cache; } }

async function runScenario(failShell) {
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
        // The browser cancels an installation that takes over 5 minutes, so it must not wait for the facts.
        async add() { throw new Error("the installation must not download facts"); }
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
    fetch: () => { throw new Error("the installation needs only the shell files"); }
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
  let activation;
  listeners.activate({ waitUntil(promise) { activation = promise; } });
  await activation;
  assert.equal(claimed, true);
  assert.equal(stored.has("jlm-shell-v7"), false);
  assert.equal(stored.has(shell), true);
  assert.equal(stored.has("jlm-facts-v1"), true);
  assert.equal(stored.has("unrelated-cache"), true);
}

// The facts are saved in the background, one run per message from the page.
function factWorker(source, ids, facts = new Map()) {
  const listeners = {};
  const state = { facts, attempts: 0, waits: [], fails: () => false, clock: 0, step: 0, waiting: null };
  const key = (request) => request.url || request;
  vm.runInNewContext(source, {
    self: { location: new URL("https://test/sw.js"), addEventListener(name, handler) { listeners[name] = handler; }, registration: { get waiting() { return state.waiting; } } },
    URL, Response, Request,
    Date: { now: () => state.clock },
    setTimeout: (fn, ms) => { state.waits.push(ms); setImmediate(fn); },
    caches: {
      async match(url, options) {
        assert.equal(options.cacheName, shell, "the list comes from the installed release");
        return new Response(JSON.stringify({ ids }));
      },
      async open(name) {
        assert.equal(name, "jlm-facts-v1");
        return {
          async match(request) { return facts.get(key(request))?.clone(); },
          async put(request, response) { facts.set(key(request), response); },
          async add(request) {
            state.attempts += 1;
            state.clock += state.step;
            if (state.fails(request.url, state.attempts)) throw new Error("fact request failed");
            facts.set(request.url, new Response("fact"));
          }
        };
      }
    }
  });
  state.ask = () => new Promise((resolve, reject) => {
    listeners.message({ data: { type: "save-facts" }, ports: [{ postMessage: (data) => resolve(data.left) }], waitUntil: (promise) => promise.catch(reject) });
  });
  state.saved = () => [...facts.keys()].filter((name) => name.endsWith(".txt")).length;
  return state;
}

async function runFacts() {
  const ids = Array.from({ length: 60 }, (_, i) => "f" + i);

  const good = factWorker(worker, ids);
  assert.deepEqual(await Promise.all([good.ask(), good.ask()]), [0, 0]);
  assert.equal(good.attempts, 60, "two tabs share one run");
  assert.equal(good.saved(), 60);
  assert.equal(await good.ask(), 0);
  assert.equal(good.attempts, 60, "saved facts are not downloaded again");

  const changed = factWorker(worker.replace(/(const FACTS_EDITION = ")[^"]*/, "$1next"), ids, good.facts);
  assert.equal(await changed.ask(), 0);
  assert.equal(changed.attempts, 60, "changed facts are downloaded again");

  const broken = factWorker(worker, ids);
  broken.fails = (url) => url.endsWith("/f5.txt");
  assert.equal(await broken.ask(), 1);
  assert.equal(broken.saved(), 59, "one failed fact must not discard the others");

  const brief = factWorker(worker, ids);
  brief.fails = (url, attempt) => attempt > 20 && attempt <= 40;
  assert.equal(await brief.ask(), 0, "a short outage must not lose the remaining facts");
  assert.equal(brief.waits.length, 1);

  const lasting = factWorker(worker, ids);
  lasting.fails = (url, attempt) => attempt > 20;
  assert.equal(await lasting.ask(), 40);
  assert.equal(lasting.attempts, 20 + 3 * 20, "a lasting outage stops early");
  const later = factWorker(worker, ids, lasting.facts);
  assert.equal(await later.ask(), 0);
  assert.equal(later.attempts, 40, "the next visit continues where the last one stopped");

  const slow = factWorker(worker, ids);
  slow.step = 3000;
  assert.equal(await slow.ask(), 40, "a slow run ends in time and leaves the rest to the next one");
  assert.equal(await slow.ask(), 20);

  const replaced = factWorker(worker, ids);
  replaced.waiting = {};
  assert.equal(await replaced.ask(), 60, "a waiting release goes first");
}

(async () => {
  await runScenario(true);
  await runScenario(false);
  await runFacts();
  console.log("PASS service worker upgrade: failed shell, successful update, facts saved in the background");
})().catch((error) => { console.error(error); process.exitCode = 1; });
