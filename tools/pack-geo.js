#!/usr/bin/env node
/**
 * כותב את assets/geo.js בצורה דחוסה: פחות להוריד ופחות לקרוא בזמן הפתיחה של האתר.
 *
 * window.JLM_GEO נשאר בדיוק אותו אובייקט: { source, collectedAt, streets: [{ id, name, area, lat, lng, paths }] }.
 * רק הכתיבה בקובץ שונה:
 * - שם, שכונה ומיקום נלקחים לפי המזהה מ-window.JLM_DATA (assets/data.js), שנטען לפניו. רק מה ששונה שם נכתב כאן.
 * - כל קו הוא רשימת מספרים שלמים: כמה ספרות אחרי הנקודה (5 או 7), הנקודה הראשונה, ואז ההפרש של
 *   כל נקודה מקודמתה. נקודה עם יותר מ-7 ספרות מעוגלת — פחות מסנטימטר.
 *
 * הרצה:  node tools/pack-geo.js    # דוחס מחדש את assets/geo.js הקיים
 * tools/build-app-data.js ו-tools/prune-excluded.js כותבים דרכו.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const FILE = path.join(ROOT, "assets", "geo.js");
const FIELDS = ["name", "area", "lat", "lng", "len"];

function packLine(line) {
  const short = line.every((point) => point.every((value) => value === Math.round(value * 1e5) / 1e5));
  const digits = short ? 5 : 7;
  const step = 10 ** digits;
  const out = [digits];
  let lat = 0;
  let lng = 0;
  for (const point of line) {
    const y = Math.round(point[0] * step);
    const x = Math.round(point[1] * step);
    out.push(y - lat, x - lng);
    lat = y;
    lng = x;
  }
  return out;
}

/* רץ בדפדפן, ולכן נכתב בסגנון של שאר קובצי האתר */
const UNPACK = `function (geo) {
  var known = Object.create(null);
  ((window.JLM_DATA && window.JLM_DATA.streets) || []).forEach(function (street) { known[street.id] = street; });
  geo.streets = geo.streets.map(function (row) {
    var from = known[row[0]] || {}, own = row[2] || {}, street = { id: row[0] };
    ${JSON.stringify(FIELDS)}.forEach(function (key) { street[key] = key in own ? own[key] : from[key]; });
    if (row[1]) street.paths = row[1].map(function (line) {
      var step = line[0] === 5 ? 1e5 : 1e7, lat = 0, lng = 0, points = [];
      for (var i = 1; i < line.length; i += 2) {
        lat += line[i];
        lng += line[i + 1];
        points.push([lat / step, lng / step]);
      }
      return points;
    });
    return street;
  });
  return geo;
}`;

/** התוכן של assets/geo.js. header — הערת הפתיחה של הקובץ, listed — הרחובות שנכתבים ב-assets/data.js. */
function packGeo(geo, header, listed) {
  const known = new Map(listed.map((street) => [street.id, street]));
  const rows = geo.streets.map((street) => {
    const from = known.get(street.id) || {};
    const own = FIELDS.filter((key) => street[key] !== from[key]).map((key) => [key, street[key]]);
    const row = [street.id, street.paths ? street.paths.map(packLine) : 0];
    if (own.length) row.push(Object.fromEntries(own));
    return JSON.stringify(row);
  });
  const { streets, ...rest } = geo;
  const json = JSON.stringify(rest).slice(0, -1) + ',"streets":[\n' + rows.join(",\n") + "\n]}";
  return header.trim() + "\nwindow.JLM_GEO = (" + UNPACK + ")(JSON.parse(`" + json.replace(/[\\`]|\$\{/g, "\\$&") + "`));\n";
}

/** טוען את שני קובצי הנתונים לפי הסדר, כמו בדפדפן: { JLM_DATA, JLM_GEO } */
function loadStreets() {
  const window = {};
  for (const file of ["data.js", "geo.js"]) {
    new Function("window", fs.readFileSync(path.join(ROOT, "assets", file), "utf8"))(window);
  }
  return window;
}

module.exports = { packGeo, loadStreets };

if (require.main === module) {
  const text = fs.readFileSync(FILE, "utf8");
  const { JLM_DATA: data, JLM_GEO: geo } = loadStreets();
  const header = (text.match(/^\s*\/\*[\s\S]*?\*\//) || [
    "/**\n * גיאומטריית הרחובות לשכבת המפה, דחוסה. נוצר ב-tools/pack-geo.js — לא לערוך ביד.\n" +
    " * אחרי הטעינה paths הוא מערך של קווים, וכל נקודה היא [lat, lng] ב-WGS84.\n" +
    " * מקור: " + geo.source + "\n * ייחוס: © OpenStreetMap contributors (ODbL)\n */"
  ])[0];
  const packed = packGeo(geo, header, data.streets);
  fs.writeFileSync(FILE, packed);
  console.log("geo.js: " + Math.round(text.length / 1024) + "KB -> " + Math.round(packed.length / 1024) + "KB");
}
