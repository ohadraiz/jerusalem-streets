/* הרצה: node tests/street-geo.test.js — חישובי מרחק, אורך, סיבוב, וחיפוש באנגלית ועם שגיאות כתיב. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Geo = require("../assets/js/street-geo");
const Search = require("../assets/js/street-search");

const root = path.resolve(__dirname, "..");
function load(file) {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(root, file), "utf8"), sandbox);
  return JSON.parse(JSON.stringify(sandbox.window));
}

/* קילומטר אחד צפונה הוא 1000/111320 מעלות */
const km = 1000 / 111320;
const at = (north, east) => [31.78 + north * km, 35.21 + (east * km) / Math.cos((31.78 * Math.PI) / 180)];
const street = (id, ...paths) => ({ id, lat: paths[0][0][0], lng: paths[0][0][1], paths });
const near = (value, expected, tolerance) => assert.ok(Math.abs(value - expected) <= tolerance, `${value} ולא ${expected}`);

near(Geo.length(street("one", [at(0, 0), at(1, 0)])), 1000, 1);
near(Geo.length(street("two parts", [at(0, 0), at(0.5, 0)], [at(0.5, 0), at(1, 0)])), 1000, 1);
near(Geo.length(street("divided road", [at(0, 0), at(1, 0)], [at(1, 0.015), at(0, 0.015)])), 1000, 2);
near(Geo.length(street("two far lines", [at(0, 0), at(1, 0)], [at(0, 0.2), at(1, 0.2)])), 2000, 2);
assert.equal(Geo.length({ id: "none", paths: [] }), 0);

const rows = [street("far", [at(0.6, 0), at(0.7, 0)]), street("close", [at(0.1, 0), at(0.2, 0)]), street("mid", [at(0.3, 0), at(0.4, 0)])];
near(Geo.distance(rows[1], ...at(0, 0)), 100, 1);
assert.deepEqual(Geo.nearest(rows, ...at(0, 0), { limit: 2, within: 500 }).map((row) => row.street.id), ["close", "mid"]);
const walk = Geo.walk(rows, ...at(0, 0), { count: 3, within: 900 });
assert.deepEqual(walk.stops.map((stop) => stop.id), ["close", "mid", "far"]);
assert.ok(walk.meters > 700 && walk.minutes > 8);
assert.equal(Geo.metersText(344), "340 מ׳");
assert.equal(Geo.metersText(1234), "1.2 ק״מ");
assert.equal(Geo.metersText(0), "");

const streets = load("assets/data.js").JLM_DATA.streets;
const index = Search.createIndex(streets);
const find = (text) => {
  const query = Search.queryText(text);
  return Search.sorted(streets.filter((item) => Search.matches(index, item, query)), index, query, "asc").map((item) => item.name);
};
const guess = (text) => Search.suggest(streets, index, Search.queryText(text), 3).map((item) => item.name);
assert.equal(find("עמק רפאים")[0], "עמק רפאים");
assert.equal(find("Emek Refaim")[0], "עמק רפאים");
assert.equal(find("jaffa")[0], "יפו");
assert.equal(guess("עמק ריפאים")[0], "עמק רפאים");
assert.equal(guess("בן יאודה")[0], "בן יהודה");
assert.deepEqual(guess("xyzq"), []);

/* נתוני המבנים: כל ריבוע ברשימה קיים, תקין, ומפנה רק לרחובות שקיימים */
const dir = path.join(root, "data", "buildings");
const meta = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
const ids = new Set(load("assets/geo.js").JLM_GEO.streets.map((item) => item.id));
assert.deepEqual(fs.readdirSync(dir).filter((file) => file !== "index.json").sort(), meta.tiles.map((name) => name + ".json").sort());
assert.match(meta.source, /OpenStreetMap/);
let count = 0;
for (const name of meta.tiles) {
  const tile = JSON.parse(fs.readFileSync(path.join(dir, name + ".json"), "utf8"));
  assert.ok(tile.s.every((id) => ids.has(id)), name + ": רחוב לא מוכר");
  for (const row of tile.b) {
    assert.ok(row.length >= 8 && row.length % 2 === 0 && row.every(Number.isFinite), name + ": צורה פגומה");
    assert.ok(row[0] >= 2 && row[0] <= 250, name + ": גובה לא סביר");
    assert.ok(row[1] >= -1 && row[1] < tile.s.length, name + ": אינדקס רחוב");
  }
  count += tile.b.length;
}
assert.equal(count, meta.buildings);
assert.ok(meta.knownHeights / meta.buildings < 0.1, "אם רוב הגבהים ידועים, צריך לעדכן את ההבהרה 'הגובה משוער'");
console.log(`street-geo: עבר (${count} מבנים, ${meta.tiles.length} ריבועים)`);
