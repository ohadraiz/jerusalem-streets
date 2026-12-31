"use strict";

// When may the beta differ from the public files? Checked on a small temporary Git repository.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { isAhead } = require("../tools/make-beta.js");

const repo = fs.mkdtempSync(path.join(os.tmpdir(), "jlm-ahead-"));
const git = (...args) => execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=", ...args], { cwd: repo, stdio: "pipe" });
const commit = (files) => {
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(repo, name), text);
    git("add", name);
  }
  git("commit", "-q", "-m", "step");
};
const ahead = () => isAhead("beta.js", ["public.js"], repo);

try {
  git("init", "-q");
  commit({ "public.js": "1", "beta.js": "1" });
  commit({ "beta.js": "2" });
  assert.equal(ahead(), true, "the beta was published first");
  commit({ "other.txt": "1" });
  assert.equal(ahead(), true, "other changes while the beta waits");

  fs.writeFileSync(path.join(repo, "public.js"), "3");
  assert.equal(ahead(), false, "a public change that is not committed yet");
  commit({ "public.js": "3" });
  assert.equal(ahead(), false, "the public file changed and the beta was not rebuilt");
  commit({ "public.js": "4", "beta.js": "5" });
  assert.equal(ahead(), false, "both changed together and still differ");
  assert.equal(isAhead("missing.js", ["public.js"], repo), false, "a beta file that does not exist");
} finally {
  fs.rmSync(repo, { recursive: true, force: true });
}
console.log("PASS a beta that is ahead of the public site is told apart from a forgotten one");
