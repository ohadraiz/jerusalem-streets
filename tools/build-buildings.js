#!/usr/bin/env node
/**
 * בונה את נתוני שכבת המבנים (data/buildings/) מקווי מתאר של OpenStreetMap.
 *
 * קלט: תיקייה עם תשובות Overpass בפורמט JSON (`out tags geom`) לשאילתה:
 *   way["building"](bbox); relation["building"]["type"="multipolygon"](bbox);
 * שימוש: node tools/build-buildings.js <תיקיית-הקלט>
 *
 * פלט: קובץ לכל ריבוע מפה בזום 15 ששמו <x>_<y>.json, ו-index.json עם רשימת הריבועים.
 *   { s: [מזהי רחובות], b: [[גובה במטרים, אינדקס הרחוב ב-s או -1, x0, y0, dx, dy, ...]] }
 * הקואורדינטות הן ב-1/4096 של הריבוע (כ-25 ס"מ), מהפינה הצפון-מערבית, וההפרשים מצטברים.
 * הטבעת תמיד עם כיוון השעון על המסך, כדי שהדפדפן ידע אילו קירות פונים לצופה.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const Geo = require("../assets/js/street-geo.js");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "data", "buildings");
const ZOOM = 15;
const EXTENT = 4096;
const MIN_AREA_M2 = 14; // מחסנים ומכולות קטנים לא נראים ממילא
const STREET_LINK_M = 45; // מבנה "שייך" לרחוב עד המרחק הזה
const KEEP_WITHIN_M = 160; // מבנים רחוקים מכל רחוב ברשימה נשארים בחוץ
const SIMPLIFY_M = 0.5;
const LEVEL_M = 3.2;

/* כשאין גובה או מספר קומות ב-OSM — הערכה לפי סוג המבנה */
const DEFAULT_HEIGHT = {
  apartments: 13, residential: 11, house: 7, detached: 7, terrace: 8, semidetached_house: 7, hotel: 20,
  office: 18, commercial: 12, retail: 8, industrial: 9, warehouse: 9, school: 10, university: 13,
  hospital: 18, synagogue: 10, church: 13, mosque: 11, public: 11, civic: 11, garage: 3, garages: 3,
  carport: 3, shed: 3, roof: 5, kiosk: 3, hut: 3, greenhouse: 4, service: 4, ruins: 3, construction: 10
};

/** מבנה בלי סוג: ככל שהשטח גדול יותר, סביר שיש בו יותר קומות (בית פרטי מול בניין מגורים) */
function heightByArea(area) {
  if (area < 60) return 4;
  if (area < 140) return 7;
  if (area < 260) return 10;
  if (area < 1200) return 13;
  return 11;
}

function number(value) {
  const match = /^\s*(\d+(?:[.,]\d+)?)/.exec(String(value || ""));
  return match ? Number(match[1].replace(",", ".")) : NaN;
}

function heightOf(tags, area) {
  const height = number(tags.height || tags["building:height"]);
  if (height >= 2 && height <= 250) return { value: height, known: true };
  const levels = number(tags["building:levels"]);
  if (levels >= 1 && levels <= 60) return { value: levels * LEVEL_M + 1, known: true };
  return { value: DEFAULT_HEIGHT[tags.building] || heightByArea(area), known: false };
}

const same = (a, b) => a.lat === b.lat && a.lon === b.lon;

/** מחבר את קטעי הגבול החיצוני של יחס לטבעות סגורות */
function relationRings(relation) {
  const parts = (relation.members || [])
    .filter((m) => m.type === "way" && m.role !== "inner" && Array.isArray(m.geometry) && m.geometry.length > 1)
    .map((m) => m.geometry.filter(Boolean));
  const rings = [];
  while (parts.length) {
    let ring = parts.shift().slice();
    let joined = true;
    while (joined && !same(ring[0], ring[ring.length - 1])) {
      joined = false;
      for (let i = 0; i < parts.length; i += 1) {
        const part = parts[i];
        const tail = ring[ring.length - 1];
        if (same(part[0], tail)) ring = ring.concat(part.slice(1));
        else if (same(part[part.length - 1], tail)) ring = ring.concat(part.slice().reverse().slice(1));
        else continue;
        parts.splice(i, 1);
        joined = true;
        break;
      }
    }
    if (ring.length > 3 && same(ring[0], ring[ring.length - 1])) rings.push(ring);
  }
  return rings;
}

function worldX(lng) { return ((lng + 180) / 360) * 2 ** ZOOM; }
function worldY(lat) {
  const sin = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 2 ** ZOOM;
}

/** שטח חתום במטרים; חיובי = עם כיוון השעון כשהצפון למעלה */
function signedArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += b[0] * a[1] - a[0] * b[1];
  }
  return sum / 2;
}

/** Douglas–Peucker על טבעת: מסיר נקודות שכמעט על הקו */
function simplify(points, tolerance) {
  if (points.length <= 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  let far = 0;
  let best = -1;
  points.forEach((p, i) => {
    const d = Math.hypot(p[0] - points[0][0], p[1] - points[0][1]);
    if (d > best) { best = d; far = i; }
  });
  keep[far] = 1;
  const stack = [[0, far], [far, points.length]];
  while (stack.length) {
    const [from, to] = stack.pop();
    const a = points[from];
    const b = points[to % points.length];
    let index = -1;
    let max = tolerance;
    for (let i = from + 1; i < to; i += 1) {
      const d = Geo.pointToSegment(points[i][0], points[i][1], a[0], a[1], b[0], b[1]);
      if (d > max) { max = d; index = i; }
    }
    if (index > 0) { keep[index] = 1; stack.push([from, index], [index, to]); }
  }
  return points.filter((_, i) => keep[i]);
}

/** רשת חיפוש של קטעי הרחובות, במטרים */
function streetGrid(streets, project) {
  const cell = KEEP_WITHIN_M;
  const cells = new Map();
  streets.forEach((street) => {
    (street.paths || []).forEach((line) => {
      for (let i = 1; i < line.length; i += 1) {
        const a = project(line[i - 1][0], line[i - 1][1]);
        const b = project(line[i][0], line[i][1]);
        const x0 = Math.floor((Math.min(a[0], b[0]) - cell) / cell);
        const x1 = Math.floor((Math.max(a[0], b[0]) + cell) / cell);
        const y0 = Math.floor((Math.min(a[1], b[1]) - cell) / cell);
        const y1 = Math.floor((Math.max(a[1], b[1]) + cell) / cell);
        for (let x = x0; x <= x1; x += 1) {
          for (let y = y0; y <= y1; y += 1) {
            const key = x + ":" + y;
            if (!cells.has(key)) cells.set(key, []);
            cells.get(key).push([street.id, a[0], a[1], b[0], b[1]]);
          }
        }
      }
    });
  });
  /* המרחק נמדד מכל קודקוד של המבנה, כי מבנה ארוך יכול לגעת ברחוב רק בקצה שלו */
  return function nearest(points) {
    let id = null;
    let best = Infinity;
    points.forEach(([x, y]) => {
      (cells.get(Math.floor(x / cell) + ":" + Math.floor(y / cell)) || []).forEach((s) => {
        const d = Geo.pointToSegment(x, y, s[1], s[2], s[3], s[4]);
        if (d < best) { best = d; id = s[0]; }
      });
    });
    return { id, distance: best };
  };
}

function main() {
  const input = process.argv[2];
  if (!input || !fs.existsSync(input)) {
    console.error("build-buildings: חסרה תיקיית קלט. שימוש: node tools/build-buildings.js <תיקייה>");
    process.exit(1);
  }

  const sandbox = {};
  new Function("window", fs.readFileSync(path.join(ROOT, "assets", "geo.js"), "utf8"))(sandbox);
  const project = Geo.projector(31.78, 35.21);
  const nearest = streetGrid(sandbox.JLM_GEO.streets, project);

  const seen = new Set();
  const tiles = new Map();
  const stats = { read: 0, kept: 0, small: 0, far: 0, known: 0, linked: 0, points: 0 };
  let snapshot = "";

  fs.readdirSync(input).filter((name) => name.endsWith(".json")).sort().forEach((name) => {
    const data = JSON.parse(fs.readFileSync(path.join(input, name), "utf8"));
    const stamp = String((data.osm3s && data.osm3s.timestamp_osm_base) || "");
    if (stamp > snapshot) snapshot = stamp;
    data.elements.forEach((element) => {
      const key = element.type + element.id;
      if (seen.has(key)) return; // מבנה על גבול בין שני קבצים מופיע בשניהם
      seen.add(key);
      stats.read += 1;
      const tags = element.tags || {};
      if (tags.building === "no" || tags.location === "underground") return;
      const rings = element.type === "relation"
        ? relationRings(element)
        : element.geometry && element.geometry.length > 3 ? [element.geometry.filter(Boolean)] : [];
      rings.forEach((ring) => addBuilding(ring, tags));
    });
  });

  function addBuilding(ring, tags) {
    let meters = ring.slice(0, same(ring[0], ring[ring.length - 1]) ? -1 : undefined).map((p) => project(p.lat, p.lon));
    const area = signedArea(meters);
    if (meters.length < 3 || Math.abs(area) < MIN_AREA_M2) { stats.small += 1; return; }
    if (area < 0) meters.reverse();
    meters = simplify(meters, SIMPLIFY_M);
    if (meters.length < 3) { stats.small += 1; return; }

    const street = nearest(meters);
    if (street.distance > KEEP_WITHIN_M) { stats.far += 1; return; }

    const height = heightOf(tags, Math.abs(area));
    const world = meters.map((p) => {
      const point = project.invert(p[0], p[1]);
      return [worldX(point[1]), worldY(point[0])];
    });
    const cx = world.reduce((sum, p) => sum + p[0], 0) / world.length;
    const cy = world.reduce((sum, p) => sum + p[1], 0) / world.length;
    const tx = Math.floor(cx);
    const ty = Math.floor(cy);
    const tileKey = tx + "_" + ty;
    if (!tiles.has(tileKey)) tiles.set(tileKey, { s: [], b: [], index: new Map() });
    const tile = tiles.get(tileKey);

    let link = -1;
    if (street.distance <= STREET_LINK_M) {
      if (!tile.index.has(street.id)) { tile.index.set(street.id, tile.s.length); tile.s.push(street.id); }
      link = tile.index.get(street.id);
      stats.linked += 1;
    }

    const row = [Math.max(2, Math.round(height.value)), link];
    let px = 0;
    let py = 0;
    world.forEach((p) => {
      const x = Math.round((p[0] - tx) * EXTENT);
      const y = Math.round((p[1] - ty) * EXTENT);
      if (row.length > 2 && x === px && y === py) return;
      row.push(x - px, y - py);
      px = x;
      py = y;
    });
    if (row.length < 8) { stats.small += 1; return; }
    tile.b.push(row);
    stats.kept += 1;
    stats.points += (row.length - 2) / 2;
    if (height.known) stats.known += 1;
  }

  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  let bytes = 0;
  const names = [...tiles.keys()].sort();
  names.forEach((name) => {
    const tile = tiles.get(name);
    const text = JSON.stringify({ s: tile.s, b: tile.b });
    bytes += text.length;
    fs.writeFileSync(path.join(OUT, name + ".json"), text);
  });
  fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify({
    source: "OpenStreetMap contributors (ODbL)", snapshot, zoom: ZOOM, extent: EXTENT,
    buildings: stats.kept, knownHeights: stats.known, tiles: names
  }));

  console.log("מבנים שנקראו: " + stats.read + ", נשמרו: " + stats.kept + ", קטנים מדי: " + stats.small + ", רחוקים מרחוב: " + stats.far);
  console.log("גובה או קומות ב-OSM: " + Math.round((stats.known / stats.kept) * 100) + "%, משויכים לרחוב: " + Math.round((stats.linked / stats.kept) * 100) + "%");
  console.log("ריבועים: " + names.length + ", נפח: " + (bytes / 1e6).toFixed(2) + "MB, ממוצע נקודות: " + (stats.points / stats.kept).toFixed(1));
}

main();
