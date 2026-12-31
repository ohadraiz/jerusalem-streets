/**
 * בדיקת שפיות אחת לכל הפרויקט.
 * הרצה: npm run verify
 *
 * בודק: תחביר, אחסון, שלמות הנתונים (מזהים, קואורדינטות, קווים, גודל), טביעות האצבע
 * של המטמון, וכל בדיקות ה-Node. זה גם מה ש-npm test ו-GitHub Actions מריצים.
 * בדיקות הדפדפן (Playwright ו-Chrome) רצות בנפרד: ראו README.
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const shellHash = require("./shell-hash.js");

const root = path.resolve(__dirname, "..");
const failures = [];
const checks = [];

function check(name, condition, detail) {
  checks.push({ name, ok: Boolean(condition), detail });
  if (!condition) failures.push(name + (detail ? " — " + detail : ""));
}

/* ---------- 1. תחביר ---------- */

const jsFiles = [
  "serve.js",
  "assets/data.js",
  "assets/geo.js",
  "assets/elev.js",
  "assets/js/user.js",
  "assets/js/user-panel.js",
  "assets/js/store.js",
  "assets/js/street-search.js",
  "assets/js/journal-progress.js",
  "assets/js/street-geo.js",
  "assets/js/routing.js",
  "assets/js/planner.js",
  "assets/js/trip-view.js",
  "assets/js/album.js",
  "assets/js/photo-viewer.js",
  "assets/js/gallery.js",
  "assets/js/prefs.js",
  "assets/js/app.js",
  "assets/js/buildings.js",
  "assets/js/fog.js",
  "assets/js/places.js",
  "assets/js/places-panel.js",
  "assets/js/address-search.js",
  "assets/js/gpx.js",
  "assets/js/gpx-import.js",
  "assets/js/map.js",
  "assets/js/map-tools.js",
  "assets/js/journal-extras.js",
  "assets/js/constellation.js",
  "assets/js/receive.js",
  "tools/moved/move.js",
  "tools/moved/sw.js",
  "sw.js",
  ...fs.readdirSync(path.join(root, "tools")).filter((f) => f.endsWith(".js")).map((f) => "tools/" + f)
];

for (const file of jsFiles) {
  try {
    execFileSync(process.execPath, ["--check", path.join(root, file)], { stdio: "pipe" });
    check("תחביר: " + file, true);
  } catch (error) {
    check("תחביר: " + file, false, String(error.stderr || error.message).split("\n")[0]);
  }
}

/* ---------- 2. בדיקות אחסון ---------- */

try {
  const output = execFileSync(process.execPath, [path.join(root, "tests", "store.test.js")], { encoding: "utf8" });
  check("בדיקות אחסון", /(\d+)\/\1 עברו/.test(output), output.trim().split("\n").pop());
} catch (error) {
  check("בדיקות אחסון", false, String(error.stdout || error.message).slice(-200));
}

/* ---------- 3. טעינת נתונים ---------- */

/* באותו סדר כמו בדפים: geo.js לוקח שמות ומיקומים מ-data.js */
const sandbox = { window: {} };
for (const file of ["assets/data.js", "assets/geo.js", "assets/elev.js"]) {
  vm.runInNewContext(fs.readFileSync(path.join(root, file), "utf8"), sandbox, { filename: file, timeout: 20000 });
}
const data = sandbox.window.JLM_DATA;
const geo = sandbox.window.JLM_GEO;

check("JLM_DATA קיים", data && Array.isArray(data.streets), data ? data.streets.length + " רחובות" : "חסר");
check("JLM_GEO קיים", geo && Array.isArray(geo.streets), geo ? geo.streets.length + " רחובות" : "חסר");

if (data && geo) {
  const dataIds = new Set(data.streets.map((street) => street.id));
  const geoIds = new Set(geo.streets.map((street) => street.id));
  const seeds = JSON.parse(fs.readFileSync(path.join(root, "tools", "seed-ids.json"), "utf8"));
  const retired = new Set(
    JSON.parse(fs.readFileSync(path.join(root, "tools", "retired-seed-ids.json"), "utf8"))
  );
  const retiredStreets = JSON.parse(
    fs.readFileSync(path.join(root, "tools", "retired-streets.json"), "utf8")
  ).streets;
  const retiredStreetIds = new Set(retiredStreets.map((street) => street.id));
  const presentRetired = [...dataIds].filter((id) => retiredStreetIds.has(id));

  check("data ו-geo מאותו מקור", Boolean(data.source) && data.source === geo.source, data.source + " מול " + geo.source);
  check("כמות רחובות", data.streets.length === 2408, String(data.streets.length));
  check("כמות רחובות ב-geo", geo.streets.length === 2408, String(geo.streets.length));
  check("רחובות שהוצאו אינם פעילים", presentRetired.length === 0, presentRetired.join(", "));
  check("ארכיון ההסרה מלא", retiredStreets.length === 134, String(retiredStreets.length));
  check("מזהים ייחודיים", dataIds.size === data.streets.length, dataIds.size + " מול " + data.streets.length);
  check("geo ⊆ data", [...geoIds].every((id) => dataIds.has(id)));

  const missingSeeds = seeds.filter((id) => !dataIds.has(id) && !retired.has(id));
  check("כל מזהי הזרע קיימים", missingSeeds.length === 0, missingSeeds.join(", "));

  const attribution = data.attribution || "";
  check("ייחוס OSM", /OpenStreetMap/.test(attribution), attribution);

  const excluded = [
    "א־סוואחרה אל־ע'רביה",
    "אבו תור",
    "א-טור",
    "אום טובא",
    "באב א-זהרה",
    "בית חנינא",
    "בית צפאפא",
    "כפר עקב",
    "מחנה פליטים שועפט",
    "אבו טור",
    "בית חולים הדסה עין כרם",
    "סילוואן",
    "קרית אונסדורף",
    "ג'בל מוכאבר",
    "מזרח ירושלים",
    "שרפאת",
    "שועפט",
    "ואדי ג'וז",
    "צור באהר",
    "עיסוויה"
  ];
  const presentExcluded = data.streets.map((street) => street.area).filter((area) => excluded.includes(area));
  check("שכונות מוחרגות נעדרות", presentExcluded.length === 0, presentExcluded.join(", "));

  const areaCounts = new Map();
  for (const street of data.streets) {
    areaCounts.set(street.area, (areaCounts.get(street.area) || 0) + 1);
  }
  check("כמות שכונות", areaCounts.size === 95, String(areaCounts.size));
  const singleStreetAreas = [...areaCounts.entries()]
    .filter(([, count]) => count === 1)
    .map(([area]) => area);
  check("אין שכונות חד-רחוב", singleStreetAreas.length === 0, singleStreetAreas.join(", "));

  const bbox = { minLat: 31.5, maxLat: 31.95, minLng: 35.0, maxLng: 35.4 };
  const badCoords = data.streets.filter(
    (street) =>
      street.lat !== null &&
      (!Number.isFinite(street.lat) ||
        !Number.isFinite(street.lng) ||
        street.lat < bbox.minLat ||
        street.lat > bbox.maxLat ||
        street.lng < bbox.minLng ||
        street.lng > bbox.maxLng)
  );
  check("קואורדינטות בתיחום ירושלים", badCoords.length === 0, badCoords.slice(0, 3).map((s) => s.name).join(", "));

  const withPaths = geo.streets.filter((street) => Array.isArray(street.paths) && street.paths.length > 0);
  check("כל הרחובות עם קו", withPaths.length === geo.streets.length, withPaths.length + "/" + geo.streets.length);
  check("data ו-geo באותו גודל", data.streets.length === geo.streets.length, data.streets.length + " מול " + geo.streets.length);

  const badLen = data.streets.filter((street) => !Number.isInteger(street.len) || street.len <= 0 || street.len > 30000);
  check("אורך תקין לכל רחוב", badLen.length === 0, badLen.slice(0, 3).map((s) => s.name).join(", "));
  const dataLenById = new Map(data.streets.map((street) => [street.id, street.len]));
  const lenMismatch = geo.streets.filter((street) => street.len !== dataLenById.get(street.id));
  check("אורך ב-geo תואם data", lenMismatch.length === 0, lenMismatch.slice(0, 3).map((s) => s.id).join(", "));

  const elev = sandbox.window.JLM_ELEV;
  check("JLM_ELEV קיים", Boolean(elev && elev.elev && typeof elev.elev === "object"), elev ? String(elev.source || "") : "חסר");
  if (elev && elev.elev) {
    const elevIds = Object.keys(elev.elev);
    check("גבהים לכל רחוב", elevIds.length === data.streets.length && elevIds.every((id) => dataLenById.has(id)), elevIds.length + " רחובות");
    let badElev = 0, elevPoints = 0;
    for (const street of geo.streets) {
      const eLines = elev.elev[street.id];
      const gLines = street.paths || [];
      if (!Array.isArray(eLines) || eLines.length !== gLines.length) { badElev += 1; continue; }
      for (let i = 0; i < gLines.length; i++) {
        if (!Array.isArray(eLines[i]) || eLines[i].length !== gLines[i].length) { badElev += 1; break; }
        elevPoints += eLines[i].length;
        if (eLines[i].some((v) => !Number.isFinite(v) || v < -100 || v > 2000)) badElev += 1;
      }
    }
    check("גבהים מקבילים לגיאומטריה", badElev === 0, badElev + " רחובות לא תואמים");
    check("נקודות גובה", elevPoints > 20000, elevPoints.toLocaleString());
  }

  const genericLeft = data.streets.filter((street) =>
    /^(כביש שירות|כביש גישה|דרך שירות|דרך גישה|כביש פנימי)/.test(street.name)
  );
  check("אין שמות גנריים", genericLeft.length === 0, genericLeft.slice(0, 3).map((s) => s.name).join(", "));

  let badPaths = 0;
  let points = 0;
  for (const street of withPaths) {
    for (const line of street.paths) {
      if (!Array.isArray(line) || line.length < 2) {
        badPaths += 1;
        continue;
      }
      points += line.length;
      for (const point of line) {
        if (
          !Array.isArray(point) ||
          point.length !== 2 ||
          point[0] < bbox.minLat ||
          point[0] > bbox.maxLat ||
          point[1] < bbox.minLng ||
          point[1] > bbox.maxLng
        ) {
          badPaths += 1;
          break;
        }
      }
    }
  }
  check("קווים תקינים", badPaths === 0, badPaths + " קווים פגומים");
  check("נקודות בקווים", points > 10000, points.toLocaleString());

  const dataSize = fs.statSync(path.join(root, "assets", "data.js")).size;
  const geoSize = fs.statSync(path.join(root, "assets", "geo.js")).size;
  check("data.js עד 1MB", dataSize < 1024 * 1024, Math.round(dataSize / 1024) + "KB");
  check("geo.js עד 3MB", geoSize < 3 * 1024 * 1024, Math.round(geoSize / 1024) + "KB");
}

/* ---------- 4. גרסת המטמון ---------- */

// The worker serves one complete installed version, so changed files need a new cache name.
{
  const worker = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const expected = shellHash(root);
  const name = worker.match(/const CACHE_NAME = "([^"]*)"/)[1];
  check("גרסת המטמון ב-sw.js מתאימה לקבצים", name.endsWith("-" + expected), "הסיומת של CACHE_NAME צריכה להיות " + expected + " (npm run stamp)");
}

// The worker saves the facts in the background; changed facts need a new edition to be saved again.
{
  const expected = shellHash.facts(root);
  const edition = fs.readFileSync(path.join(root, "sw.js"), "utf8").match(/const FACTS_EDITION = "([^"]*)"/)[1];
  check("מהדורת העובדות ב-sw.js מתאימה לקבצים", edition === expected, "FACTS_EDITION צריך להיות " + expected + " (npm run stamp)");
}

/* ---------- 5. קישורי המקור בעובדות ---------- */

// dyk-facts.js מציג כקישור רק כתובת https; מקור אחר היה מופיע בכרטיס כטקסט בלבד.
{
  const folder = path.join(root, "data", "didyouknow");
  const sources = fs.readdirSync(folder).filter((file) => file.endsWith(".txt"))
    .flatMap((file) => [...fs.readFileSync(path.join(folder, file), "utf8").matchAll(/^source:[ \t]*(.*)$/gm)].map((match) => [file, match[1].trim()]));
  const rejected = sources.filter(([, source]) => !/^https:\/\//i.test(source));
  check("מקורות העובדות הם כתובות https", rejected.length === 0, rejected.length + " מתוך " + sources.length + ": " + rejected.slice(0, 3).join(" "));
}

/* ---------- 6. Leaflet ---------- */

// המפה נשענת על פונקציות פנימיות של Leaflet. מחליפים גרסה רק אחרי בדיקה לפי docs/LEAFLET.md.
{
  const version = fs.readFileSync(path.join(root, "assets", "vendor", "leaflet", "leaflet.js"), "utf8").match(/Leaflet (\d+\.\d+\.\d+)/)[1];
  const recorded = fs.readFileSync(path.join(root, "docs", "LEAFLET.md"), "utf8").match(/Version checked: (\d+\.\d+\.\d+)/)[1];
  check("גרסת Leaflet היא זו שנבדקה", version === recorded, version + " מול " + recorded + " ב-docs/LEAFLET.md");
}

/* ---------- סיכום ---------- */

for (const [name, file] of [
  ["Journal domain regression", "journal-domain.test.js"],
  ["מיזוג בין לשוניות", "store-sync.test.js"],
  ["כמה משתמשים במכשיר אחד", "user.test.js"],
  ["מתי כל פריט ביומן השתנה", "store-changes.test.js"],
  ["SEO ומספרים בדף הבית", "seo.test.js"],
  ["ניווט ועבודה בלי רשת", "routing.test.js"],
  ["תכנון מסלול", "routing-graph.test.js"],
  ["עדכון Service Worker", "sw-upgrade.test.js"],
  ["בטיחות הכנת פרסום", "prepare-publish.test.js"],
  ["מעבר לכתובת אחרת", "move-address.test.js"],
  ["בטא שמקדימה את האתר", "beta-ahead.test.js"],
  ["אורך, מרחק וחיפוש", "street-geo.test.js"],
  ["שרת הפיתוח", "serve.test.js"],
  ["ייבוא מסלול מוקלט", "gpx.test.js"],
  ["המקומות שלי וחיפוש כתובת", "places.test.js"]
]) {
  try {
    execFileSync(process.execPath, [path.join(root, "tests", file)], { stdio: "pipe" });
    check(name, true);
  } catch (error) {
    check(name, false, (String(error.stderr || "").match(/^.*Error.*$/m) || [error.message])[0]);
  }
}
const failed = checks.filter((entry) => !entry.ok);
for (const entry of checks) {
  if (!entry.ok) console.log("FAIL  " + entry.name + (entry.detail ? " — " + entry.detail : ""));
}
console.log("\n" + (checks.length - failed.length) + "/" + checks.length + " בדיקות עברו");
process.exit(failed.length === 0 ? 0 : 1);
