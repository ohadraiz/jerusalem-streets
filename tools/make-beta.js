#!/usr/bin/env node
/**
 * יוצר את סביבת הבטא: beta.html, עותקי בטא של שאר הדפים (beta-welcome.html, beta-constellation.html,
 * beta-gallery.html), ועותק מבודד של הקבצים שהם טוענים ב-assets/beta/.
 *
 * beta.html נראה כמו app.html אבל טוען את קובצי הבטא (assets/beta/*) במקום את
 * קובצי האתר הציבורי, וכך גם הדפים האחרים. כך אפשר לבדוק שינוי גדול בלי לגעת באתר החי: האתר הציבורי
 * ממשיך לטעון את assets/* כפי שפורסמו.
 *
 * שימוש:
 *   node tools/make-beta.js                    # בונה מ-app.html ומעותק את קובצי העבודה
 *   node tools/make-beta.js --source=<file>    # בונה את beta.html מקובץ מקור אחר (העותקים מהעץ)
 *   node tools/make-beta.js --check            # נכשל אם אחד הדפים או העותקים לא מעודכן
 *   node tools/make-beta.js --check --allow-ahead
 *                                              # כמו --check, אבל מתיר בטא חדשה מהאתר הציבורי (GitHub Actions)
 *
 * אין לערוך את beta*.html או את assets/beta/ ביד.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const SOURCE = path.join(ROOT, "app.html");
/* הדפים הנפרדים. עותק הבטא של כל אחד נקרא beta-<שם>.html */
const PAGES = ["welcome.html", "constellation.html", "gallery.html"];
const ASSETS = path.join(ROOT, "assets");
const BETA_ASSETS = path.join(ASSETS, "beta");

const BETA_TITLE = "סביבת בטא — ירושלים ברגל";
const NOINDEX = '<meta name="robots" content="noindex" />';
const BETA_HEAD =
  '<meta charset="utf-8" />\n' +
  "    " + NOINDEX + "\n" +
  '    <script>window.JLM_BETA = true; document.documentElement.classList.add("is-beta");</script>';
/* ב-beta.html יש תגית של beta-tools.js. בדפים האחרים מספיק סימן קטן, כדי שלא יתבלבלו עם האתר הציבורי. */
const BETA_MARK =
  '<p style="position:fixed;z-index:2000;top:0;left:50%;margin:0;padding:0 .7rem .1rem;transform:translateX(-50%);' +
  'border-radius:0 0 8px 8px;background:#7a2e8f;color:#fff;font:700 12px/1.6 Arial,sans-serif;pointer-events:none">בטא</p>';
const BETA_SCRIPT = '    <script src="assets/js/beta-tools.js" defer></script>\n';

/* קובצי האפליקציה והנתונים שמקבלים עותק מבודד. גם נתוני הרחובות, הגיאומטריה,
   הגבהים ודירוג הרחובות הראשיים מועתקים, כדי שבטא עם מאגר מעודכן לא תשנה
   את האתר הציבורי (שקורא את אותם קבצים מהשורש). vendor/leaflet וקובצי data/ אחרים נשארים משותפים. */
const COPIES = [
  "css/base.css",
  "css/styles.css",
  "css/pwa.css",
  "css/extras.css",
  "css/photos.css",
  "css/users.css",
  "css/landing.css",
  "css/constellation.css",
  "css/gallery.css",
  "js/user.js",
  "js/user-panel.js",
  "js/store.js",
  "js/street-search.js",
  "js/journal-progress.js",
  "js/street-geo.js",
  "js/album.js",
  "js/photo-viewer.js",
  "js/routing.js",
  "js/trip-view.js",
  "js/planner.js",
  "js/prefs.js",
  "js/app.js",
  "js/buildings.js",
  "js/fog.js",
  "js/places.js",
  "js/places-panel.js",
  "js/address-search.js",
  "js/gpx.js",
  "js/gpx-import.js",
  "js/map.js",
  "js/map-tools.js",
  "js/ui.js",
  "js/dyk-facts.js",
  "js/journal-extras.js",
  "js/constellation.js",
  "js/gallery.js",
  "js/sw-register.js",
  "data.js",
  "geo.js",
  "elev.js",
  "main-streets.js"
];

/* ב-beta אין התקנת PWA: המניפסט מוסר והסקריפט הזה אינו נטען. */
const PWA_SCRIPT = '<script src="assets/js/pwa.js" defer></script>';

function fail(message) {
  console.error("make-beta: " + message);
  process.exit(1);
}

function argValue(prefix) {
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : "";
}

function build(source) {
  let output = source;

  if (!/<title>[\s\S]*?<\/title>/.test(output)) fail("לא נמצא <title> ב-app.html");
  output = output.replace(/<title>[\s\S]*?<\/title>/, "<title>" + BETA_TITLE + "</title>");

  if (!output.includes('<meta charset="utf-8" />')) fail("לא נמצא meta charset ב-app.html");
  output = output.replace('<meta charset="utf-8" />', BETA_HEAD);

  const manifestRemoved = output.replace(/\s*<link rel="manifest"[^>]*\/?>/i, "");
  if (manifestRemoved === output) fail("לא נמצא link rel=manifest ב-app.html");
  output = manifestRemoved;

  const pwaScriptRegex = /<script src="assets\/js\/pwa\.js" defer><\/script>/;
  if (!pwaScriptRegex.test(output)) fail("לא נמצאה שורת pwa.js ב-app.html");
  output = output.replace(pwaScriptRegex, "");

  output = isolate(output, "app.html");

  if (!output.includes("</body>")) fail("לא נמצא </body> ב-app.html");
  if (output.includes("assets/js/beta-tools.js")) fail("app.html כבר טוען את beta-tools.js — בדוק את המקור");
  output = output.replace("</body>", BETA_SCRIPT + "  </body>");

  return output;
}

/** מפנה דף לעותקי הבטא של הקבצים שהוא טוען ושל הדפים שהוא מקשר אליהם */
function isolate(source, page) {
  const output = COPIES.reduce((html, name) => html.split("assets/" + name).join("assets/beta/" + path.basename(name)), source)
    .replace(/(["'])(app|welcome|constellation|gallery)\.html(#[^"']*)?\1/g, (_, quote, name, hash) =>
      quote + betaName(name + ".html") + (name === "app" ? "" : "?beta=1") + (hash || "") + quote);
  const shared = output.match(/assets\/(?:js|css)\/[\w.-]+/);
  if (shared) fail(page + " טוען את " + shared[0] + ", ואין לו עותק בטא (COPIES)");
  return output;
}

function betaName(page) {
  return page === "app.html" ? "beta.html" : "beta-" + page;
}

function buildPage(name) {
  let output = fs.readFileSync(path.join(ROOT, name), "utf8");
  if (!output.includes('<meta charset="utf-8" />') || !/<title>/.test(output) || !/<body[^>]*>/.test(output)) fail("חסר charset, title או body ב-" + name);
  output = output.replace(NOINDEX, "").replace('<meta charset="utf-8" />', BETA_HEAD)
    .replace("<title>", "<title>בטא: ")
    .replace(/[ \t]*<link rel="canonical"[^>]*>\r?\n/, "")
    .replace(/<body[^>]*>/, (body) => body + "\n  " + BETA_MARK);
  return isolate(output, name);
}

function copyAssets() {
  fs.mkdirSync(BETA_ASSETS, { recursive: true });
  COPIES.forEach((name) => {
    const from = path.join(ASSETS, name);
    const to = path.join(BETA_ASSETS, path.basename(name));
    if (!fs.existsSync(from)) fail("קובץ חסר: " + from);
    fs.copyFileSync(from, to);
  });
}

function staleCopies() {
  return COPIES.filter((name) => {
    const from = path.join(ASSETS, name);
    const to = path.join(BETA_ASSETS, path.basename(name));
    if (!fs.existsSync(to)) return true;
    return !fs.readFileSync(from).equals(fs.readFileSync(to));
  });
}

/**
 * האם עותק הבטא חדש מהמקור שלו, לפי היסטוריית Git. כך נראה שחרור: הבטא עולה קודם, והאתר הציבורי
 * אחריה. אם המקור השתנה אחרי הבטא, או יחד איתה ובכל זאת הם שונים, הבטא לא נבנתה מחדש וזו תקלה.
 */
function isAhead(beta, sources, cwd) {
  const git = (...args) => spawnSync("git", args, { cwd, encoding: "utf8" });
  const last = (files) => {
    const log = git("log", "-1", "--format=%H", "--", ...files);
    return log.status === 0 ? log.stdout.trim() : "";
  };
  if (git("status", "--porcelain", "--", beta, ...sources).stdout) return false; // עוד לא נשמר ב-Git
  const betaCommit = last([beta]);
  const sourceCommit = last(sources);
  if (!betaCommit || !sourceCommit || betaCommit === sourceCommit) return false;
  return git("merge-base", "--is-ancestor", sourceCommit, betaCommit).status === 0;
}

/** שם ברשימת הלא מעודכנים -> הקובץ בבטא והקבצים שממנו הוא נבנה */
function origin(name) {
  if (COPIES.includes(name)) return { beta: "assets/beta/" + path.basename(name), sources: ["assets/" + name] };
  return { beta: name, sources: [name === "beta.html" ? "app.html" : name.replace("beta-", ""), "tools/make-beta.js"] };
}

function main() {
  const sourceArg = argValue("--source=");
  const sourcePath = sourceArg ? path.resolve(ROOT, sourceArg) : SOURCE;
  if (!fs.existsSync(sourcePath)) fail("קובץ המקור לא נמצא: " + sourcePath);

  const built = new Map([["beta.html", build(fs.readFileSync(sourcePath, "utf8"))]]);
  PAGES.forEach((page) => built.set(betaName(page), buildPage(page)));
  const all = [...built.values()].join("");
  COPIES.forEach((name) => {
    if (!all.includes("assets/beta/" + path.basename(name))) fail("אף דף אינו טוען את assets/" + name);
  });

  if (process.argv.includes("--check")) {
    const stalePages = [...built.keys()].filter((name) => {
      const file = path.join(ROOT, name);
      return !fs.existsSync(file) || fs.readFileSync(file, "utf8") !== built.get(name);
    });
    const different = stalePages.concat(staleCopies());
    const ahead = process.argv.includes("--allow-ahead")
      ? different.filter((name) => isAhead(origin(name).beta, origin(name).sources, ROOT)) : [];
    const stale = different.filter((name) => !ahead.includes(name));
    if (stale.length) {
      console.error("make-beta: עותקי הבטא לא מעודכנים (" + stale.join(", ") + "). הרץ node tools/make-beta.js");
      process.exit(1);
    }
    console.log(ahead.length
      ? "make-beta: הבטא חדשה מהאתר הציבורי ומחכה לשחרור (" + ahead.join(", ") + ")"
      : "make-beta: דפי הבטא והעותקים מעודכנים");
    return;
  }

  copyAssets();
  built.forEach((html, name) => fs.writeFileSync(path.join(ROOT, name), html, "utf8"));
  console.log("make-beta: נכתבו " + [...built.keys()].join(", ") + ", והועתקו " + COPIES.length + " קבצים ל-assets/beta/");
}

if (require.main === module) main();
module.exports = { isAhead };
