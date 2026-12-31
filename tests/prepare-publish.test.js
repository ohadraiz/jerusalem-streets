"use strict";

// The publish helper empties its target, so it must refuse folders it did not create.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "jlm-publish-"));
const run = (target) => spawnSync(process.execPath, [path.join(root, "tools", "prepare-publish.js"), target], { encoding: "utf8" });

try {
  const precious = path.join(sandbox, "desktop");
  fs.mkdirSync(precious);
  fs.writeFileSync(path.join(precious, "photo.txt"), "keep me");
  assert.equal(run(precious).status, 1, "a folder with other files is refused");
  assert.deepEqual(fs.readdirSync(precious), ["photo.txt"]);

  // A copy of the script stands in for the project, so a regression cannot delete the real one.
  const project = path.join(sandbox, "project");
  fs.mkdirSync(path.join(project, "tools"), { recursive: true });
  const script = path.join(project, "tools", "prepare-publish.js");
  fs.copyFileSync(path.join(root, "tools", "prepare-publish.js"), script);
  for (const target of [project, sandbox, path.join(project, "docs")]) {
    assert.equal(spawnSync(process.execPath, [script, target]).status, 1, "refused: " + target);
  }
  assert.equal(fs.existsSync(script), true);

  const target = path.join(sandbox, "publish");
  assert.equal(run(target).status, 0);
  for (const file of ["app.html", "welcome.html", "constellation.html", "gallery.html", "sw.js"]) {
    assert.equal(fs.existsSync(path.join(target, file)), true, "missing " + file);
  }
  fs.writeFileSync(path.join(target, "stale.txt"), "old");
  assert.equal(run(target).status, 0, "its own folder can be rebuilt");
  assert.equal(fs.existsSync(path.join(target, "stale.txt")), false);
  console.log("PASS prepare-publish: refuses foreign folders, includes every linked page");
} finally {
  fs.rmSync(sandbox, { recursive: true, force: true });
}
