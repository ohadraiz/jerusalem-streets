"use strict";

// Moving the site to another address, on a temporary copy: the project itself is never changed.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const shellHash = require("../tools/shell-hash.js");

const root = path.resolve(__dirname, "..");
const copy = fs.mkdtempSync(path.join(os.tmpdir(), "jlm-move-"));
const run = (...args) => spawnSync(process.execPath, args, { cwd: copy, encoding: "utf8" });
const read = (file) => fs.readFileSync(path.join(copy, file), "utf8");

try {
  for (const name of ["app.html", "index.html", "welcome.html", "constellation.html", "gallery.html", "beta.html", "manifest.webmanifest",
    "robots.txt", "sitemap.xml", "README.md", "README.en.md", "AGENTS.md", "sw.js", "tools", "assets", "data/didyouknow/index.json"]) {
    fs.cpSync(path.join(root, name), path.join(copy, name), { recursive: true });
  }
  const old = read("app.html").match(/rel="canonical" href="([^"]+)app\.html"/)[1];
  const before = read("app.html");
  for (const bad of [undefined, "yerushalayim-baregel", "http://name.github.io/", "https://name.github.io/?a=1", old, new URL(old).origin + "/other/"]) {
    assert.equal(run("tools/move-address.js", ...(bad ? [bad] : [])).status, 1, "refused: " + bad);
  }
  assert.equal(read("app.html"), before, "a refused address changes nothing");

  const moved = run("tools/move-address.js", "https://name.github.io");
  assert.equal(moved.status, 0, moved.stderr);
  const bare = old.replace("https://", "").replace(/\/$/, "");
  for (const name of ["app.html", "index.html", "welcome.html", "beta.html", "robots.txt", "sitemap.xml", "README.md", "README.en.md", "AGENTS.md"]) {
    assert.ok(!read(name).includes(bare), name + ": the old address is gone");
    assert.ok(read(name).includes("https://name.github.io/"), name + ": the new address");
  }
  assert.ok(read("app.html").includes('rel="canonical" href="https://name.github.io/app.html"'));
  assert.equal(run("tools/make-beta.js", "--check").status, 0);
  assert.ok(read("sw.js").includes("-" + shellHash(copy) + '"'), "visitors receive the changed files");
  // Journals are stored at the first address, so the new site keeps accepting them from there.
  assert.ok(read("assets/js/receive.js").includes('OLD_ORIGIN = "https://ohadraiz.github.io"'));

  const folder = path.join(copy, "publish/old-address");
  const files = fs.readdirSync(folder);
  for (const name of ["index.html", "app.html", "welcome.html", "constellation.html", "versions.html", "beta.html", "404.html"]) {
    const page = fs.readFileSync(path.join(folder, name), "utf8");
    assert.ok(page.includes('data-site="https://name.github.io/"') && page.includes('<base href="' + new URL(old).pathname + '"'), name);
  }
  for (const name of files.filter((file) => file !== "icon-192.png")) {
    assert.doesNotMatch(fs.readFileSync(path.join(folder, name), "utf8"), /\{\{/, name + ": every placeholder is filled");
  }
  for (const [, name] of fs.readFileSync(path.join(folder, "sw.js"), "utf8").match(/const FILES = \[(.*)\]/)[1].matchAll(/"\.\/([^"]+)"/g)) {
    assert.ok(files.includes(name), "the worker saves a file that exists: " + name);
  }
  console.log("PASS move address: every mention, beta, cache name, pages for the old address, refusals");
} finally {
  fs.rmSync(copy, { recursive: true, force: true });
}
