#!/usr/bin/env node
/**
 * בונה את data/addresses.json: מספרי הבתים של OpenStreetMap, לפי הרחובות שביומן.
 * הקובץ משמש את חיפוש הכתובת ב"המקומות שלי", כדי שהכתובת שמחפשים לא תישלח לשום שירות.
 *
 * קלט: קובץ תשובה של Overpass (`out tags center`) לשאילתה:
 *   node["addr:housenumber"](bbox); way["addr:housenumber"](bbox); relation["addr:housenumber"](bbox);
 *   bbox: 31.7152,35.1484,31.8658,35.2830
 * שימוש: node tools/build-addresses.js <קובץ-הקלט>
 *
 * פלט: { source, updatedAt, origin: [lat, lng], streets: { <מזהה רחוב>: "מספר dy dx ..." } }
 * dy ו-dx הם הפרש ממיקום הבית הקודם באותו רחוב (והראשון מ-origin), ביחידות של 0.00001 מעלה, כמטר.
 *
 * כתובת נכנסת רק אם שם הרחוב שלה מתאים לרחוב ביומן שעובר לידה. מספר בלי שם רחוב לא מנוחש.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const Search = require("../assets/js/street-search.js");
const Geo = require("../assets/js/street-geo.js");

const ROOT = path.resolve(__dirname, "..");
const ORIGIN = [31.7, 35.1];
const UNIT = 1e5;
const SAME_NAME_M = 150; // שם זהה: גם בית שעומד רחוק מהכביש
const LIKE_NAME_M = 60; // שם חלקי ("אריה אלטמן" ו"אלטמן"): רק אם הבית ממש ליד הרחוב
const TITLES = /^(רחוב|רח|דרך|שדרות|שד|סמטת|כיכר|מדרחוב) /;

const input = process.argv[2];
if (!input) {
  console.error("שימוש: node tools/build-addresses.js <תשובת Overpass>");
  process.exit(1);
}

global.window = global;
require(path.join(ROOT, "assets", "data.js"));
require(path.join(ROOT, "assets", "geo.js"));

const key = (name) => Search.queryText(name).replace(/[.,()]/g, "").replace(TITLES, "");
const geometry = new Map(global.JLM_GEO.streets.map((street) => [street.id, street]));
const streets = global.JLM_DATA.streets.filter((street) => geometry.has(street.id)).map((street) => {
  const points = geometry.get(street.id).paths.flat();
  const lats = points.map((point) => point[0]);
  const lngs = points.map((point) => point[1]);
  return {
    id: street.id, key: key(street.name), words: new Set(key(street.name).split(" ")), geo: geometry.get(street.id),
    box: [Math.min(...lats) - 0.002, Math.max(...lats) + 0.002, Math.min(...lngs) - 0.002, Math.max(...lngs) + 0.002]
  };
});

/** "12א", "12-14" ו-"12;14" → רשימת מספרים. מספר דירה או טקסט אחר לא נכנסים. */
function numbers(value) {
  return String(value).split(/[;,\-–]/).map((part) => {
    const match = /^\s*(\d{1,4})\s*([א-תa-dA-D])?\s*$/.exec(part);
    if (!match || match[1] === "0") return "";
    const letter = match[2] ? "אבגד"["abcd".indexOf(match[2].toLowerCase())] || match[2] : "";
    return Number(match[1]) + letter;
  }).filter(Boolean);
}

const contains = (all, some) => [...some].every((word) => all.has(word));

function streetFor(names, lat, lng) {
  const near = streets.filter((street) => lat > street.box[0] && lat < street.box[1] && lng > street.box[2] && lng < street.box[3]);
  const closest = (list, within) => list.map((street) => ({ street, distance: Geo.distance(street.geo, lat, lng) }))
    .filter((row) => row.distance <= within).sort((a, b) => a.distance - b.distance)[0];
  const same = closest(near.filter((street) => names.includes(street.key)), SAME_NAME_M);
  if (same) return same.street;
  const words = names.map((name) => new Set(name.split(" "))).filter((set) => [...set].some((word) => word.length > 2));
  const like = closest(near.filter((street) => words.some((set) => contains(set, street.words) || contains(street.words, set))), LIKE_NAME_M);
  return like && like.street;
}

const response = JSON.parse(fs.readFileSync(input, "utf8"));
const houses = new Map(); // מזהה רחוב → (מספר → נקודות)
const count = { read: 0, used: 0, noStreet: 0, noMatch: 0 };
for (const item of response.elements) {
  const tags = item.tags || {};
  const lat = item.lat !== undefined ? item.lat : item.center && item.center.lat;
  const lng = item.lon !== undefined ? item.lon : item.center && item.center.lon;
  if (!isFinite(lat) || !isFinite(lng)) continue;
  count.read += 1;
  const names = [tags["addr:street"], tags["addr:street:he"]].filter(Boolean).map(key).filter(Boolean);
  if (!names.length) { count.noStreet += 1; continue; }
  const street = streetFor(names, lat, lng);
  if (!street) { count.noMatch += 1; continue; }
  if (!houses.has(street.id)) houses.set(street.id, new Map());
  const list = houses.get(street.id);
  for (const number of numbers(tags["addr:housenumber"])) {
    if (!list.has(number)) list.set(number, []);
    list.get(number).push({ lat, lng, distance: Geo.distance(street.geo, lat, lng) });
    count.used += 1;
  }
}

const out = {};
let written = 0;
for (const id of [...houses.keys()].sort()) {
  let last = [0, 0];
  const parts = [...houses.get(id)].sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10) || a[0].localeCompare(b[0], "he")).map(([number, points]) => {
    const point = points.sort((a, b) => a.distance - b.distance)[0]; // כמה כניסות באותו מספר: הקרובה לרחוב
    const at = [Math.round((point.lat - ORIGIN[0]) * UNIT), Math.round((point.lng - ORIGIN[1]) * UNIT)];
    const text = number + " " + (at[0] - last[0]) + " " + (at[1] - last[1]);
    last = at;
    return text;
  });
  written += parts.length;
  if (parts.length) out[id] = parts.join(" ");
}

const file = path.join(ROOT, "data", "addresses.json");
const stamp = String((response.osm3s || {}).timestamp_osm_base || "").slice(0, 10);
fs.writeFileSync(file, JSON.stringify({ source: "OpenStreetMap contributors, ODbL", updatedAt: stamp, origin: ORIGIN, streets: out }).replace('"streets":{', '"streets":{\n').replace(/","/g, '",\n"') + "\n");
console.log(count);
console.log(written + " מספרי בתים ב-" + Object.keys(out).length + " רחובות, " + Math.round(fs.statSync(file).size / 1024) + " KB");
