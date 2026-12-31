/**
 * הכנת תיקיית פריסה להעלאה לרשת — "רחובות ירושלים".
 *
 * מה הבעיה שזה פותר: ב-`file://` אפשר לפתוח את `app.html` ישירות, אבל כשמעלים
 * למארח סטטי מעלים את **כל התיקייה** — כולל `docs/agents/`, `tools/`, `.opencode/`
 * והדשבורדים הפנימיים. הקבצים האלה אינם חלק מהאפליקציה שהמשתמש רוצה לראות.
 *
 * הסקריפט מאסף **רק את קבצי האפליקציה** לתיקיית יעד נקייה, מוכנה לגרירה
 * ל-`app.netlify.com/drop` (או לכל מארח סטטי).
 *
 * הרצה:  node tools/prepare-publish.js [תיקיית-יעד]
 * דוגמה: node tools/prepare-publish.js C:\Users\me\Desktop\publish
 *
 * תיקיית היעד מתרוקנת לפני ההעתקה, ולכן הסקריפט מוכן לרוקן רק תיקייה שהוא עצמו
 * יצר (יש בה קובץ סימון) או את publish/ שבפרויקט. תיקייה אחרת שיש בה קבצים — נעצר.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_TARGET = path.join(ROOT, "publish");
const MARKER = ".jlm-publish";
const target = path.resolve(process.argv[2] || DEFAULT_TARGET);

/* מה נכנס לפריסה: רק מה שהדפדפן צריך כדי להריץ את האפליקציה */
const FILES = ["index.html", "app.html", "welcome.html", "constellation.html", "gallery.html", "receive.html", "manifest.webmanifest", "sw.js",
  "walking-hero-silent.mp4", "robots.txt", "sitemap.xml"];
const DIRS = ["assets", "data/didyouknow", "data/buildings"];
/* עותקי הבטא: beta.html לא נכנס לפריסה, ולכן גם הם לא */
const SKIP = new Set([path.join(ROOT, "assets", "beta")]);

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  const size = fs.statSync(to).size;
  console.log(`  ${path.relative(target, to)} — ${size} בייט`);
}

function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (SKIP.has(src)) continue;
    if (entry.isDirectory()) copyDir(src, dst);
    else if (entry.isFile()) copyFile(src, dst);
  }
}

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** סיבה לא לגעת בתיקיית היעד, או "" אם מותר לרוקן אותה */
function refusal() {
  if (contains(target, ROOT)) return "היעד הוא תיקיית הפרויקט או תיקייה שמכילה אותה";
  if (contains(ROOT, target) && target !== DEFAULT_TARGET) return "בתוך הפרויקט מותר רק publish/";
  if (!fs.existsSync(target)) return "";
  if (!fs.statSync(target).isDirectory()) return "היעד הוא קובץ ולא תיקייה";
  if (target === DEFAULT_TARGET || fs.readdirSync(target).length === 0) return "";
  if (fs.existsSync(path.join(target, MARKER))) return "";
  return "כבר יש בתיקייה קבצים שהסקריפט לא יצר";
}

const reason = refusal();
if (reason) {
  console.error(`לא נגעתי ב-${target}: ${reason}. בחרו תיקייה חדשה או ריקה.`);
  process.exit(1);
}

fs.rmSync(target, { recursive: true, force: true });
fs.mkdirSync(target, { recursive: true });
fs.writeFileSync(path.join(target, MARKER), "נוצר על ידי tools/prepare-publish.js — הרצה חוזרת מרוקנת את התיקייה הזאת.\n");

console.log(`מכינים תיקיית פריסה ב: ${target}`);
for (const file of FILES) {
  const src = path.join(ROOT, file);
  if (!fs.existsSync(src)) {
    console.error(`  חסר: ${file}`);
    continue;
  }
  copyFile(src, path.join(target, file));
}
for (const dir of DIRS) {
  const src = path.join(ROOT, dir);
  if (!fs.existsSync(src)) {
    console.error(`  חסר: ${dir}/`);
    continue;
  }
  copyDir(src, path.join(target, dir));
}
console.log("מוכן. גרור את התיקייה ל-app.netlify.com/drop");
