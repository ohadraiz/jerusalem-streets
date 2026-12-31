"use strict";

/* בדיקות תכנון ההליכה: רשת קטנה (צמתים, חיתוכים, עליות, רחובות שלמים) ונתוני אמת. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "..");
const Routing = require(path.join(root, "assets/js/routing.js"));

const LAT0 = 31.78, LNG0 = 35.21;
const KX = Math.cos((LAT0 * Math.PI) / 180) * 111320;
function ll(x, y) { return [LAT0 + y / 111320, LNG0 + x / KX]; }
const ids = (trip) => trip.streets.map((row) => row.id);
function pt(x, y) { const p = ll(x, y); return { lat: p[0], lng: p[1] }; }

/* ---------- רשת סינתטית ---------- */
// south: קו תחתון שטוח; west/east: מחברים; hill: קיצור תלול מעליו
const geo = [
  { id: "south", paths: [[ll(-100, -50), ll(0, -50), ll(100, -50)]] },
  { id: "west", paths: [[ll(-100, -50), ll(-100, 0)]] },
  { id: "east", paths: [[ll(100, -50), ll(100, 0)]] },
  { id: "hill", paths: [[ll(-100, 0), ll(0, 0), ll(100, 0)]] },
  { id: "branch", paths: [[ll(30, 40), ll(30, 3)]] },       // T: הקצה 3 מ' מעל hill
  { id: "diag", paths: [[ll(-60, -90), ll(60, 30)]] },      // חוצה את south/hill בלי צומת
  { id: "island", paths: [[ll(900, 0), ll(1000, 0)]] }      // מנותק
];
const elev = {
  south: [[700, 700, 700]],
  west: [[700, 700]],
  east: [[700, 700]],
  hill: [[700, 760, 700]],
  branch: [[720, 710]],
  diag: [[690, 705]],
  island: [[500, 500]]
};
const graph = Routing.buildGraph(geo, elev);
assert.equal(graph.nodes.length, new Set(graph.nodes.map((n) => n.lat.toFixed(5) + n.lng.toFixed(5))).size, "a shared point is one junction");
assert.ok(graph.stats.edges > 10, "edges: " + graph.stats.edges);

const short = Routing.route(graph, pt(-100, 0), pt(100, 0), "short");
assert.ok(short, "short route exists");
assert.ok(short.meters < 260, "short takes the hill shortcut: " + short.meters + "m");
assert.ok(short.gain >= 30, "short includes the climb: gain " + short.gain);
assert.ok(ids(short).includes("hill"), "short streets: " + ids(short));

const gentle = Routing.route(graph, pt(-100, 0), pt(100, 0), "gentle");
assert.ok(gentle, "gentle route exists");
assert.ok(gentle.meters > short.meters, "gentle detours around the climb: " + gentle.meters + "m vs " + short.meters + "m");
assert.ok(gentle.gain < 10, "gentle gain small: " + gentle.gain);
assert.ok(ids(gentle).includes("south"), "gentle streets: " + ids(gentle));

const viaBranch = Routing.route(graph, pt(30, 40), pt(100, 0), "short");
assert.ok(viaBranch, "route from T-branch endpoint exists");
assert.ok(ids(viaBranch)[0] === "branch", "starts on branch: " + ids(viaBranch));

const viaCross = Routing.route(graph, pt(-60, -90), pt(100, 0), "short");
assert.ok(viaCross, "route through segment crossing exists");

assert.equal(Routing.route(graph, pt(-100, 0), pt(950, 0), "short"), null, "disconnected island -> null");
assert.equal(Routing.route(graph, pt(-100, 0), pt(5000, 5000), "short"), null, "far from network -> null");

const noElev = Routing.buildGraph(geo, null);
const flat = Routing.route(noElev, pt(-100, 0), pt(100, 0), "gentle");
assert.ok(flat, "route without elevation data works");
assert.equal(flat.gain, 0);

/* עלייה וירידה מתחלפות כשהולכים הפוך, ורעש קטן במדידה הוא לא עלייה */
const slope = Routing.buildGraph([{ id: "slope", paths: [[ll(0, 0), ll(200, 0), ll(400, 0)]] }], { slope: [[700, 720, 740]] });
const up = Routing.route(slope, pt(0, 0), pt(400, 0)), down = Routing.route(slope, pt(400, 0), pt(0, 0));
assert.deepEqual([up.gain, up.loss, down.gain, down.loss], [40, 0, 0, 40], "up one way is down the other way");
assert.ok(up.minutes > down.minutes, "climbing takes longer");
const bumpy = Routing.buildGraph([{ id: "bumpy", paths: [[0, 1, 2, 3, 4, 5].map((i) => ll(i * 80, 0))] }], { bumpy: [[700, 701, 700, 701, 700, 701]] });
assert.equal(Routing.route(bumpy, pt(0, 0), pt(400, 0)).gain, 0, "a metre of noise is not a climb");

/* הרחוב כולו: מקצה לקצה. שדרה עם שני מסלולים היא רחוב אחד, ורחוב מסועף אי אפשר ללכת כולו ברצף */
const kinds = Routing.spines(Routing.buildGraph([
  { id: "plain", paths: [[ll(0, 0), ll(300, 0)]] },
  { id: "avenue", paths: [[ll(0, 200), ll(500, 200)], [ll(500, 212), ll(0, 212)]] },
  { id: "star", paths: [[ll(0, 500), ll(200, 500)], [ll(0, 500), ll(-200, 500)], [ll(0, 500), ll(0, 700)], [ll(0, 500), ll(0, 300)]] }
], null));
assert.deepEqual(["plain", "avenue", "star"].map((id) => kinds.get(id).whole), [true, true, false]);
assert.ok(Math.abs(kinds.get("plain").len - 300) < 1);

/* סיבוב בשכונה של משבצות: חוזר להתחלה, לא חורג מהאורך, ועובר רחובות שלמים */
const blocks = [];
for (let i = 0; i <= 4; i += 1) {
  blocks.push({ id: "row" + i, paths: [[0, 1, 2, 3, 4].map((j) => ll(j * 100, i * 100))] }, { id: "col" + i, paths: [[0, 1, 2, 3, 4].map((j) => ll(i * 100, j * 100))] });
}
const town = Routing.buildGraph(blocks, null);
const loop = Routing.plan(town, { from: pt(0, 0), meters: 2000 });
assert.deepEqual(loop.points[0], loop.points[loop.points.length - 1], "a loop returns to its start");
assert.ok(loop.meters >= 1500 && loop.meters <= 2200, "loop length: " + loop.meters);
assert.ok(loop.streets.filter((row) => row.whole).length >= 3 && loop.wholeMeters >= loop.meters * 0.7, "mostly whole streets: " + JSON.stringify(loop.streets));
const taken = new Set(loop.streets.filter((row) => row.whole).map((row) => row.id));
const other = Routing.plan(town, { from: pt(0, 0), meters: 2000, avoid: (id) => taken.has(id) });
assert.notDeepEqual(ids(other), ids(loop), "another offer is different");
const fresh = Routing.plan(town, { from: pt(0, 0), meters: 1700, seen: (id) => id.startsWith("row") });
assert.ok(fresh.streets.filter((row) => row.whole && row.id.startsWith("col")).length >= 2, "new streets are preferred: " + JSON.stringify(fresh.streets));
const across = Routing.plan(town, { from: pt(0, 0), to: pt(400, 400), meters: 1200 });
assert.ok(across.meters <= 1320 && across.streets.some((row) => row.whole), "a route with a detour budget: " + across.meters);
assert.equal(Routing.plan(town, { from: pt(9000, 9000), meters: 2000 }), null);

/* הליכה שמתחילה ברחוב מסוים: עוברים קודם אותו, מהקצה הקרוב לנקודה ועד הקצה השני */
const led = Routing.plan(town, { from: pt(400, 390), first: "row4", meters: 2000 });
assert.deepEqual([ids(led)[0], led.streets[0].whole], ["row4", true]);
assert.ok(Math.abs(led.points[0][1] - pt(400, 0).lng) < 1e-5, "starts at the near end");
assert.deepEqual(led.points[0], led.points[led.points.length - 1]);
assert.equal(Routing.plan(town, { from: pt(0, 0), first: "row0", meters: 700 }), null, "a street that does not fit is refused");
const ledTo = Routing.plan(town, { from: pt(0, 0), first: "row0", to: pt(200, 300), meters: 1200 });
assert.ok(ids(ledTo)[0] === "row0" && ledTo.streets[0].whole && ledTo.meters <= 1320, "whole street, then on to the target");

console.log("PASS routing synthetic: crossings, T-junctions, gentle detour, disconnected, no-elev");

/* ---------- נתוני אמת ---------- */
const sandbox = { window: {} };
for (const f of ["assets/data.js", "assets/geo.js", "assets/elev.js"]) {
  vm.runInNewContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f, timeout: 30000 });
}
const realGraph = Routing.buildGraph(sandbox.window.JLM_GEO.streets, sandbox.window.JLM_ELEV.elev);
console.log("real graph:", JSON.stringify(realGraph.stats));
const reach = (() => { const seen = new Set([0]), queue = [0]; while (queue.length) for (const next of realGraph.adj[queue.pop()]) if (!seen.has(next.to)) { seen.add(next.to); queue.push(next.to); } return seen.size; })();
assert.ok(reach > realGraph.nodes.length * 0.95, "almost the whole city is one network: " + reach + " of " + realGraph.nodes.length);
const refused = [], broken = [];
[...Routing.spines(realGraph).values()].forEach((spine, i) => {
  if (i % 24) return; // כמאה רחובות מכל העיר
  const at = realGraph.nodes[spine.a];
  const trip = Routing.plan(realGraph, { from: { lat: at.lat, lng: at.lng }, first: spine.id, meters: 5000, budget: 1 });
  if (!trip) return refused.push([spine.id, Math.round(spine.len)]);
  if (trip.streets[0].id !== spine.id || (spine.whole && !trip.streets[0].whole) || trip.meters > 5600) broken.push([spine.id, trip.meters, JSON.stringify(trip.streets[0])]);
});
assert.deepEqual(broken, [], "a walk from a street begins with that whole street");
assert.ok(refused.length <= 8, "streets with no loop from them: " + JSON.stringify(refused));
const wholeCount = [...Routing.spines(realGraph).values()].filter((spine) => spine.whole).length;
assert.ok(wholeCount > 1900, "streets that can be walked end to end: " + wholeCount);
for (const [name, lat, lng] of [["מרכז העיר", 31.7817, 35.2189], ["גילה", 31.7325, 35.187], ["רמות", 31.812, 35.195], ["פסגת זאב", 31.826, 35.243], ["בית הכרם", 31.7795, 35.1895]]) {
  for (const meters of [2000, 5000]) {
    const trip = Routing.plan(realGraph, { from: { lat, lng }, meters });
    assert.ok(trip && trip.meters <= meters * 1.12 && trip.meters >= meters * 0.7, name + " " + meters + ": " + (trip && trip.meters));
    assert.ok(trip.streets.some((row) => row.whole), name + ": at least one whole street");
    assert.ok(Math.abs(trip.gain - trip.loss) <= 5, name + ": a loop climbs as much as it descends: " + trip.gain + "/" + trip.loss);
  }
}
const zion = { lat: 31.7817, lng: 35.2189 };
const kotel = { lat: 31.7761, lng: 35.2342 };
const rShort = Routing.route(realGraph, zion, kotel, "short");
assert.ok(rShort, "Zion Sq -> Kotel route exists");
assert.ok(rShort.meters > 800 && rShort.meters < 4000, "route metres sane: " + rShort.meters);
assert.ok(rShort.gain >= 0 && rShort.loss >= 0 && isFinite(rShort.gain + rShort.loss), "gain/loss finite");
assert.ok(rShort.streets.length >= 3, "several streets: " + rShort.streets.length);
const rGentle = Routing.route(realGraph, zion, kotel, "gentle");
assert.ok(rGentle, "gentle real route exists");
assert.ok(rGentle.meters >= rShort.meters - 1, "gentle not shorter than shortest: " + rGentle.meters + " vs " + rShort.meters);
/* גילה מתחברת לרשת דרך מסדרון גבעת המטוס בצמתי־קצה וחיתוכים */
const gila = Routing.route(realGraph, { lat: 31.749, lng: 35.206 }, zion, "short");
assert.ok(gila, "Gila route exists via Givat Hamatos corridor");
assert.ok(gila.meters > 3000 && gila.meters < 9000, "Gila route metres sane: " + gila.meters);
assert.ok(gila.streets.length >= 5, "Gila route streets: " + gila.streets.length);
console.log("PASS routing real data: graph built, Zion->Kotel both modes, Gila corridor route exists");
console.log("PASS routing: all assertions");
