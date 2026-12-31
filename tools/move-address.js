#!/usr/bin/env node
/**
 * מעביר את האתר לכתובת אחרת. הכול במחשב: הכלי לא מפרסם ולא פונה לרשת.
 *
 * הרצה:  node tools/move-address.js https://<שם-הארגון>.github.io/
 *
 * מה הוא עושה:
 *   1. מחליף את כתובת האתר בכל הקבצים שמזכירים אותה, ומעדכן את הבטא ואת שם המטמון.
 *   2. מכין ב-publish/old-address/ את הקבצים שמחליפים את האתר בכתובת הישנה: דף מעבר
 *      שמעביר את היומן (tools/moved), בכל הדפים שמבקרים מכירים.
 *
 * הסדר המלא של המעבר מתואר ב-docs/ARCHITECTURE.md, בפרק "Moving to another address".
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const shellHash = require("./shell-hash.js");

const ROOT = path.resolve(__dirname, "..");
const OLD_FOLDER = path.join(ROOT, "publish", "old-address");
const MOVED = path.join(__dirname, "moved");

const MENTIONS = ["app.html", "index.html", "welcome.html", "constellation.html", "robots.txt", "sitemap.xml", "README.md", "README.en.md", "AGENTS.md"];
/* דף המעבר מוגש בכל אחת מהכתובות האלה; 404.html תופס את כל השאר */
const OLD_PAGES = ["index.html", "app.html", "welcome.html", "constellation.html", "versions.html", "beta.html", "404.html"];

const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const write = (file, text) => fs.writeFileSync(path.join(ROOT, file), text);

function fail(message) {
  console.error("move-address: " + message);
  process.exit(1);
}

function newAddress(text) {
  let url;
  try {
    url = new URL(text);
  } catch (error) {
    fail("צריך כתובת מלאה, למשל https://name.github.io/");
  }
  if (url.protocol !== "https:" || url.search || url.hash) fail("הכתובת צריכה להתחיל ב-https:// ולהיות בלי ? או #");
  return url.origin + url.pathname.replace(/\/*$/, "/");
}

const site = newAddress(process.argv[2]);
const old = read("app.html").match(/<link rel="canonical" href="([^"]+)app\.html"/)[1];
if (site === old) fail("האתר כבר רשום בכתובת הזאת");
if (new URL(site).origin === new URL(old).origin) fail("זו אותה כתובת בסיס, ולכן האחסון בדפדפן יישאר משותף עם האתרים האחרים שבה");

/* ---------- 1. הכתובת בקבצים ---------- */

// בלי https:// ובלי הלוכסן האחרון, כדי לתפוס גם את הכתובת כשהיא כתובה כטקסט
const short = (address) => address.replace(/^https:\/\//, "").replace(/\/$/, "");
for (const file of MENTIONS) {
  const text = read(file);
  if (!text.includes(short(old))) fail("הכתובת הישנה לא נמצאה ב-" + file);
  write(file, text.replaceAll(short(old), short(site)));
}
execFileSync(process.execPath, [path.join(__dirname, "make-beta.js")], { stdio: "pipe" });
const worker = read("sw.js").replace(/(const CACHE_NAME = "[^"]*-)[0-9a-f]{8}"/, (_, name) => name + shellHash(ROOT) + '"');
write("sw.js", worker);

/* ---------- 2. מה שמחליף את האתר בכתובת הישנה ---------- */

const template = fs.readFileSync(path.join(MOVED, "page.html"), "utf8");
const assets = {
  "move.css": fs.readFileSync(path.join(ROOT, "assets/css/move.css")),
  "move.js": fs.readFileSync(path.join(MOVED, "move.js")),
  "icon-192.png": fs.readFileSync(path.join(ROOT, "assets/icons/icon-192.png"))
};
const page = (name) => template
  .replaceAll("{{CANONICAL}}", site + (/^(app|constellation)\.html$/.test(name) ? name : "welcome.html"))
  .replaceAll("{{BASE}}", new URL(old).pathname)
  .replaceAll("{{SITE}}", site)
  .replaceAll("{{NAME}}", short(site));

fs.rmSync(OLD_FOLDER, { recursive: true, force: true });
fs.mkdirSync(OLD_FOLDER, { recursive: true });
const edition = createHash("sha256").update(page("index.html"));
for (const [name, body] of Object.entries(assets)) {
  fs.writeFileSync(path.join(OLD_FOLDER, name), body);
  edition.update(body);
}
for (const name of OLD_PAGES) fs.writeFileSync(path.join(OLD_FOLDER, name), page(name));
fs.writeFileSync(
  path.join(OLD_FOLDER, "sw.js"),
  fs.readFileSync(path.join(MOVED, "sw.js"), "utf8").replace("{{EDITION}}", edition.digest("hex").slice(0, 8))
);
fs.writeFileSync(path.join(OLD_FOLDER, ".nojekyll"), "");
fs.writeFileSync(path.join(OLD_FOLDER, "README.md"), "# ירושלים ברגל\n\nהאתר עבר לכתובת חדשה: " + site + "\n\nהדף שכאן מעביר את היומן ממי שהשתמש בכתובת הישנה. אין למחוק אותו.\n");

console.log("הכתובת בקבצים הוחלפה: " + old + " -> " + site);
console.log("הדפים לכתובת הישנה מוכנים ב-publish/old-address/");
console.log("עכשיו: node tools/verify.js. שום דבר לא פורסם.");
