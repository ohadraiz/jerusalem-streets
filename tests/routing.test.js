"use strict";

// Read-only route regression checks; no browser profile or user data is modified.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");

async function main() {
  const index = read("index.html");
  const redirect = [...index.matchAll(/<script>([\s\S]*?)<\/script>/g)][0][1];
  for (const [standalone, ios, expected] of [
    [false, false, "welcome.html"],
    [true, false, "app.html"],
    [false, true, "app.html"]
  ]) {
    let actual;
    vm.runInNewContext(redirect, { window: {
      matchMedia: () => ({ matches: standalone }),
      navigator: { standalone: ios },
      location: { search: "?pwa=1", hash: "#faq", replace: (url) => { actual = url; } }
    } });
    assert.strictEqual(actual, expected + "?pwa=1#faq");
  }
  assert.doesNotMatch(index, /name="robots" content="[^"]*noindex/);
  assert.match(index, /rel="canonical" href="https:\/\/[^"]+\/welcome\.html"/);
  // Older browsers may lack matchMedia; iOS standalone detection still works.
  for (const [ios, expected] of [[false, "welcome.html"], [true, "app.html"]]) {
    let actual;
    vm.runInNewContext(redirect, { window: {
      navigator: { standalone: ios },
      location: { search: "?q=%D7%99&source=home", hash: "#map-section", replace: (url) => { actual = url; } }
    } });
    assert.strictEqual(actual, expected + "?q=%D7%99&source=home#map-section");
    assert.strictEqual(new URL(actual, "https://test/jerusalem-streets/").pathname,
      "/jerusalem-streets/" + expected);
  }
  const manifest = JSON.parse(read("manifest.webmanifest"));
  assert.strictEqual(manifest.start_url, "./app.html");
  assert.strictEqual(manifest.id, "./");
  assert.strictEqual(manifest.scope, "./");

  const beta = read("beta.html");
  assert.match(beta, /window.JLM_BETA = true/);
  assert.doesNotMatch(beta, /rel="manifest"|src="assets\/js\/pwa.js"/);
  const loadStore = (isBeta) => {
    const saved = JSON.stringify({ schema: 1, visited: { yafo: { date: "2026-10-20", note: "existing" } } });
    const values = new Map([["jlm-street-journal-v1", saved]]);
    const window = { JLM_BETA: isBeta, localStorage: {
      getItem: (key) => values.get(key) || null,
      setItem: (key, value) => values.set(key, value)
    } };
    vm.runInNewContext(read("assets/js/store.js"), { window });
    const loaded = window.JLMStore.load().state;
    if (!isBeta) assert.strictEqual(loaded.visited.yafo.note, "existing");
    else {
      assert.strictEqual(Object.keys(loaded.visited).length, 0);
      window.JLMStore.save(loaded);
      assert(values.has("jlm-street-journal-beta-v1"));
      assert.strictEqual(values.get("jlm-street-journal-v1"), saved);
    }
  };
  loadStore(false);
  loadStore(true);

  // Exercise the real SW fetch handler with offline and HTTP 503 responses.
  for (const serverError of [false, true]) {
    const listeners = {};
    const cached = new Map([
      ["https://test/jerusalem-streets/", "ROOT"],
      ["https://test/jerusalem-streets/index.html", "ROOT"],
      ["https://test/jerusalem-streets/welcome.html", "LANDING"],
      ["https://test/jerusalem-streets/app.html", "JOURNAL"]
    ]);
    vm.runInNewContext(read("sw.js"), {
      self: { location: new URL("https://test/jerusalem-streets/sw.js"), addEventListener: (name, fn) => { listeners[name] = fn; } },
      URL, Response, setTimeout, clearTimeout,
      fetch: async () => { if (serverError) return { status: 503 }; throw new Error("offline"); },
      caches: { match: async (request, options = {}) => {
        const url = new URL(typeof request === "string" ? request : request.url, "https://test/jerusalem-streets/");
        if (options.ignoreSearch) url.search = "";
        return cached.get(url.href);
      } }
    });
    for (const [route, expected] of [["", "ROOT"], ["index.html", "ROOT"], ["welcome.html", "LANDING"], ["app.html", "JOURNAL"], ["unknown", "JOURNAL"]]) {
      let response;
      listeners.fetch({ request: { method: "GET", mode: "navigate", url: "https://test/jerusalem-streets/" + route + "?pwa=1" }, respondWith: (value) => { response = value; }, waitUntil() {} });
      assert.strictEqual(await response, expected, route);
    }
  }

  // A network that accepts the request but never answers must not leave a blank screen.
  {
    const listeners = {};
    const waits = [];
    vm.runInNewContext(read("sw.js"), {
      self: { location: new URL("https://test/jerusalem-streets/sw.js"), addEventListener: (name, fn) => { listeners[name] = fn; } },
      URL, Response, clearTimeout,
      setTimeout: (fn, ms) => { waits.push(ms); return setTimeout(fn, 0); },
      fetch: () => new Promise(() => {}),
      caches: { match: async (request) => (request.url.includes("app.html") ? "JOURNAL" : request.url.includes("versions.html") ? "HISTORY" : undefined) }
    });
    const visit = (url) => {
      let response;
      listeners.fetch({ request: { method: "GET", mode: "navigate", url }, respondWith: (value) => { response = value; }, waitUntil() {} });
      return response;
    };
    assert.strictEqual(await visit("https://test/jerusalem-streets/app.html"), "JOURNAL");
    assert.strictEqual(waits.length, 0, "the installed app does not wait for the network");
    assert.strictEqual(await visit("https://test/jerusalem-streets/versions.html"), "HISTORY");
    assert.strictEqual(await visit("https://test/jerusalem-streets/versions.html"), "HISTORY");
    assert.ok(waits[0] >= 1000 && waits[0] <= 5000, "first request gives the network a few seconds");
    assert.strictEqual(waits[1], 0, "later requests do not wait again");
    const uncached = await Promise.race([visit("https://test/jerusalem-streets/new.html"), new Promise((done) => setTimeout(() => done("WAITING"), 30))]);
    assert.strictEqual(uncached, "WAITING", "an uncached page keeps waiting for the network");
  }
  // After a release the server already has new files. A visitor must get all files from the
  // installed version, while beta and localhost must see the server's files.
  for (const [origin, page, expected] of [
    ["https://test", "app.html", "installed"],
    ["https://test", "constellation.html", "installed"],
    ["https://test", "beta.html", "server"],
    ["https://test", "constellation.html?beta=1", "server"],
    ["https://test", "beta-constellation.html", "server"],
    ["https://test", "gallery.html", "installed"],
    ["https://test", "gallery.html?beta=1", "server"],
    ["http://localhost:8787", "app.html", "server"]
  ]) {
    const listeners = {};
    const stored = [];
    const base = origin + "/jerusalem-streets/";
    vm.runInNewContext(read("sw.js"), {
      self: { location: new URL(base + "sw.js"), addEventListener: (name, fn) => { listeners[name] = fn; } },
      URL, Response, setTimeout, clearTimeout,
      fetch: async () => ({ ok: true, status: 200, type: "basic", from: "server", clone() { return this; } }),
      caches: { match: async () => ({ from: "installed" }), open: async () => ({ put: async (request) => stored.push(request.url) }) }
    });
    const load = async (file, mode) => {
      let response;
      listeners.fetch({ request: { method: "GET", mode, url: base + file, referrer: mode === "navigate" ? base + "beta.html" : base + page }, respondWith: (value) => { response = value; }, waitUntil() {} });
      return (await response).from;
    };
    assert.strictEqual(await load(page, "navigate"), expected, origin + " " + page);
    for (const file of ["assets/js/store.js", "assets/js/app.js", "assets/data.js"]) {
      assert.strictEqual(await load(file, "no-cors"), expected, page + " " + file);
    }
    await new Promise((done) => setTimeout(done, 0));
    assert.deepStrictEqual(stored.filter((url) => !/\/beta[^/]*\.html$/.test(url)), [], "single files never replace part of the installed version");
  }
  console.log("PASS routing: redirects, PWA identity, existing visits, beta isolation, offline/503/hanging routes, one version per visit");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
