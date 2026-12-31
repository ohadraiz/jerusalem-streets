"use strict";

// The development server must serve the site and nothing else from the project folder.
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const port = 18700 + Math.floor(Math.random() * 900);
const server = spawn(process.execPath, ["serve.js"], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: ["ignore", "pipe", "inherit"] });

// http.request sends the path as written; fetch would tidy ".." before sending it.
const get = (url, method = "GET") => new Promise((resolve, reject) => {
  http.request({ host: "127.0.0.1", port, path: url, method }, (res) => {
    res.resume();
    res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"], nosniff: res.headers["x-content-type-options"] }));
  }).on("error", reject).end();
});

(async () => {
  await new Promise((resolve, reject) => { server.stdout.once("data", resolve); server.once("exit", () => reject(new Error("serve.js did not start"))); });
  for (const [url, type] of [["/", "text/html"], ["/app.html?street=yafo", "text/html"], ["/walking-hero-silent.mp4", "video/mp4"],
    ["/sitemap.xml", "application/xml"], ["/manifest.webmanifest", "application/manifest+json"], ["/data/didyouknow/index.json", "application/json"]]) {
    const answer = await get(url);
    assert.equal(answer.status, 200, url);
    assert.ok(answer.type.startsWith(type), url + ": " + answer.type);
    assert.equal(answer.nosniff, "nosniff", url);
  }
  for (const url of ["/.git/config", "/%2egit/config", "/.gitignore", "/assets/../.git/config", "/tools/verify.js", "/TOOLS/verify.js", "/tests/serve.test.js", "/..%2f..%2fsecret.txt", "/..%5cx"]) {
    assert.equal((await get(url)).status, 403, url);
  }
  assert.equal((await get("/missing.html")).status, 404);
  assert.equal((await get("/assets")).status, 404, "a folder is not listed");
  assert.equal((await get("/%")).status, 400);
  assert.equal((await get("/app.html", "HEAD")).status, 200);
  assert.equal((await get("/app.html", "POST")).status, 405);
  console.log("PASS serve: site files and types, hidden and private folders refused, read only");
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => server.kill());
