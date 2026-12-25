/** טביעת האצבע של קובצי PRECACHE ב-sw.js: כל שינוי בהם מחייב שם מטמון חדש. */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

module.exports = function shellHash(root) {
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const files = worker.match(/const PRECACHE = \[([\s\S]*?)\n\s*\];/)[1].match(/"\.\/[^"]*"/g).map((file) => file.slice(3, -1) || "index.html");
  const hash = createHash("sha256");
  for (const file of files) {
    const body = fs.readFileSync(path.join(root, file));
    // Git may store CRLF locally and LF on the server; only text files are normalized.
    hash.update(file + "\0").update(/\.(png|webp)$/.test(file) ? body : body.toString("utf8").replace(/\r\n/g, "\n"));
  }
  return hash.digest("hex").slice(0, 8);
};
