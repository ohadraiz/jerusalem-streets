/**
 * טביעות האצבע שרשומות ב-sw.js: של קובצי PRECACHE (שם המטמון) ושל קובצי העובדות (FACTS_EDITION).
 * כל שינוי בקבצים האלה מחייב ערך חדש, אחרת מבקרים חוזרים נשארים עם הגרסה הישנה.
 *
 * הרצה:  npm run stamp     # כותב את שני הערכים הנכונים ב-sw.js
 */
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

module.exports.facts = function factsHash(root) {
  const folder = path.join(root, "data", "didyouknow");
  const hash = createHash("sha256");
  for (const id of JSON.parse(fs.readFileSync(path.join(folder, "index.json"), "utf8")).ids) {
    hash.update(id + "\0").update(fs.readFileSync(path.join(folder, id + ".txt"), "utf8").replace(/\r\n/g, "\n"));
  }
  return hash.digest("hex").slice(0, 8);
};

if (require.main === module) {
  const root = path.join(__dirname, "..");
  const file = path.join(root, "sw.js");
  const before = fs.readFileSync(file, "utf8");
  const shell = module.exports(root);
  const facts = module.exports.facts(root);
  const after = before
    .replace(/(const CACHE_NAME = "[^"]*-)[0-9a-f]{8}"/, (_, name) => name + shell + '"')
    .replace(/(const FACTS_EDITION = ")[0-9a-f]{8}"/, (_, name) => name + facts + '"');
  if (after !== before) fs.writeFileSync(file, after);
  console.log((after === before ? "sw.js כבר מעודכן: " : "sw.js עודכן: ") + shell + ", עובדות " + facts);
}
