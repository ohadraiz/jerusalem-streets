"use strict";

// Reading a recorded walk and deciding which streets it followed, on small made-up maps and on real streets.
const assert = require("node:assert/strict");
const Gpx = require("../assets/js/gpx.js");
const { loadStreets } = require("../tools/pack-geo.js");

const M = 1 / 111320;
const at = (north, east) => [31.78 + north * M, 35.21 + (east * M) / Math.cos((31.78 * Math.PI) / 180)];
const street = (id, ...paths) => ({ id, name: id, paths });
/** a recording along these corners, with a point every 20 metres as a phone or a watch writes it */
const walk = (...corners) => corners.slice(1).flatMap((to, i) => {
  const from = corners[i];
  const steps = Math.ceil(Math.hypot((to[0] - from[0]) / M, ((to[1] - from[1]) / M) * 0.85) / 20);
  return Array.from({ length: steps + 1 }, (_, k) => [from[0] + ((to[0] - from[0]) * k) / steps, from[1] + ((to[1] - from[1]) * k) / steps]);
});
const found = (streets, ...lines) => Object.fromEntries(Gpx.match(streets, lines).map((row) => [row.street.id, Math.round(row.part * 100)]));

/* ---------- reading the file ---------- */

const gpx = (body) => `<?xml version="1.0"?><gpx xmlns="http://www.topografix.com/GPX/1/1"><metadata><time>2020-01-01T10:00:00Z</time></metadata>${body}</gpx>`;
const read = Gpx.parse(gpx(`<trk><trkseg>
  <trkpt lat="31.78" lon="35.21"><ele>780</ele><time>2026-12-30T10:00:00Z</time></trkpt>
  <trkpt lon='35.22' lat='31.79'><time>2026-12-30T10:05:00Z</time></trkpt></trkseg>
  <trkseg><trkpt lat="31.70" lon="35.20"/></trkseg></trk>`));
assert.deepEqual(read, { lines: [[[31.78, 35.21], [31.79, 35.22]], [[31.7, 35.2]]], date: "2026-12-30" });
assert.deepEqual(Gpx.parse(gpx('<rte><rtept lat="31.7" lon="35.2"></rtept></rte>')).lines, [[[31.7, 35.2]]], "a planned route works too");
for (const broken of ["", "not a gpx file", gpx(""), gpx('<trk><trkseg><trkpt lat="x" lon="35"/><trkpt lat="95" lon="35"/></trkseg></trk>')]) {
  assert.deepEqual(Gpx.parse(broken).lines, []);
}
assert.deepEqual(Gpx.match([street("any", [at(0, 0), at(100, 0)])], []), []);

/* ---------- which streets ---------- */

const main = street("main", [at(0, 0), at(400, 0)]);
const city = [
  main,
  street("crossing alley", [at(200, -15), at(200, 15)]), // כולה במרחק של פחות מ-25 מטר מהמסלול, אבל רק חצינו אותה
  street("half", [at(400, 0), at(400, 300)]),
  street("parallel far", [at(0, 60), at(400, 60)]),
  street("elsewhere", [at(5000, 0), at(5400, 0)])
];
assert.deepEqual(found(city, walk(at(-20, 5), at(420, 5))), { main: 100 });
assert.deepEqual(found(city, walk(at(420, 5), at(-20, 5))), { main: 100 }, "walking the other way counts");
const turn = found(city, walk(at(0, 0), at(400, 0), at(400, 200)));
assert.equal(turn.main, 100);
assert.ok(turn.half > 60 && turn.half < 90, "part of a street is reported as a part: " + turn.half);
assert.deepEqual(found(city, walk(at(0, 0), at(150, 0))), {}, "less than half of a street is not suggested");

// רעש של GPS: הנקודות קופצות עד 8 מטר לצדדים
const noisy = Array.from({ length: 100 }, (_, i) => at(i * 4, ((i * 7919) % 17) - 8));
assert.ok(found(city, noisy).main >= 95, "a noisy recording still follows the street");

// הפסקה בהקלטה: לא מחברים בקו ישר שתי נקודות רחוקות
assert.deepEqual(found(city, [at(0, 0), at(400, 0)]), {}, "two points 400 m apart are not a walk");

const avenue = street("avenue", [at(0, 0), at(600, 0)], [at(600, 28), at(0, 28)]);
assert.deepEqual(found([avenue], walk(at(0, -3), at(600, -3))), { avenue: 100 }, "one side of a divided avenue is the whole avenue");

/* ---------- real streets: walking along one suggests it ---------- */

const real = loadStreets().JLM_GEO.streets;
for (const name of ["עזה", "בן יהודה", "עמק רפאים"]) {
  const target = real.find((item) => item.name === name);
  const rows = Gpx.match(real, target.paths.map((line) => walk(...line)));
  const own = rows.find((row) => row.street.id === target.id);
  assert.ok(own && own.part >= Gpx.WHOLE, name + " is suggested in full");
  assert.ok(rows.filter((row) => row.part >= Gpx.WHOLE).length <= 4, name + ": few other streets: " + rows.map((row) => row.street.name));
}
console.log("PASS gpx: reading files, crossing and partial streets, noise, gaps, divided avenues, real streets");
