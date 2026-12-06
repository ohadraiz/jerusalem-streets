"use strict";

// Exercise the real worker lifecycle with a previous shell cache present.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const worker = fs.readFileSync(path.join(__dirname, "..", "sw.js"), "utf8");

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
        async addAll(urls) {
          if (name === "jlm-shell-v8" && failShell) throw new Error("shell request failed");
          if (name === "jlm-facts-v1" && failFacts) throw new Error("fact request failed");
          for (const url of urls) stored.get(name).set(url, "cached");
        }
      };
    },
    async keys() { return [...stored.keys()]; },
    async delete(name) { return stored.delete(name); }
  };
  const self = {
    location: { origin: "https://test" },
    addEventListener(name, handler) { listeners[name] = handler; },
    async skipWaiting() { skipped = true; },
    clients: { async claim() { claimed = true; } }
  };
  vm.runInNewContext(worker, {
    self, caches, URL, Response,
    fetch: async () => ({ ok: true, async json() { return { ids: ["example"] }; } })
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
  for (const resource of ["./app.html", "./assets/css/styles.css", "./assets/js/app.js", "./assets/js/street-search.js", "./assets/js/journal-progress.js", "./assets/data.js"]) {
    assert(stored.get("jlm-shell-v8").has(resource), `missing ${resource}`);
  }
  let activation;
  listeners.activate({ waitUntil(promise) { activation = promise; } });
  await activation;
  assert.equal(claimed, true);
  assert.equal(stored.has("jlm-shell-v7"), false);
  assert.equal(stored.has("jlm-shell-v8"), true);
  assert.equal(stored.has("jlm-facts-v1"), true);
  assert.equal(stored.has("unrelated-cache"), true);
}

(async () => {
  await runScenario(true, false);
  await runScenario(false, false);
  await runScenario(false, true);
  console.log("PASS service worker upgrade: failed shell, successful update, optional facts failure");
})().catch((error) => { console.error(error); process.exitCode = 1; });
