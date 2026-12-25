"use strict";

// Two tabs share one localStorage key: a save in one must keep what the other saved.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const code = fs.readFileSync(path.join(__dirname, "..", "assets", "js", "store.js"), "utf8");
let stored = null;
const other = new Map();
const JOURNAL = "jlm-street-journal-v1";
const window = {
  localStorage: {
    getItem: (key) => key === JOURNAL ? stored : other.has(key) ? other.get(key) : null,
    setItem: (key, value) => { if (key === JOURNAL) stored = String(value); else other.set(key, String(value)); },
    removeItem: (key) => { if (key === JOURNAL) stored = null; else other.delete(key); }
  }
};
new Function("window", code)(window);
const Store = window.JLMStore;

const visit = (note = "", rating = 0) => ({ date: "2026-12-01", note, rating, mood: "" });
const names = (map) => Object.keys(map).sort();

/** Starts both tabs from the same saved state, lets each change it, and saves A before B. */
function twoTabs(start, changeA, changeB) {
  stored = null;
  Store.save(Object.assign(Store.emptyState(), start));
  const base = Store.readRaw();
  const a = Store.load().state;
  const b = Store.load().state;
  changeA(a);
  Store.save(a);
  changeB(b);
  const result = Store.sync(b, base);
  assert.equal(result.changed, true);
  Store.save(result.state);
  return Store.load().state;
}

let state = twoTabs({}, (a) => { for (const id of ["a", "b", "c", "d", "e"]) a.visited[id] = visit(); }, (b) => { b.visited.f = visit(); });
assert.deepEqual(names(state.visited), ["a", "b", "c", "d", "e", "f"], "visits from both tabs survive");

state = twoTabs({ visited: { a: visit(), b: visit() } }, (a) => { delete a.visited.a; }, (b) => { b.visited.c = visit(); });
assert.deepEqual(names(state.visited), ["b", "c"], "a visit cancelled in the other tab stays cancelled");

state = twoTabs({ visited: { a: visit() } }, (a) => { a.visited.a.note = "הערה"; }, (b) => { b.visited.a.rating = 4; });
assert.equal(state.visited.a.note, "הערה");
assert.equal(state.visited.a.rating, 4, "different fields of one visit are combined");

state = twoTabs({ visited: { a: visit() } }, (a) => { a.visited.a.note = "הערה"; }, (b) => { delete b.visited.a; });
assert.equal(state.visited.a.note, "הערה", "a note is not lost to a simultaneous cancel");

state = twoTabs({}, (a) => { a.visited.a = Object.assign(visit("הערה", 4), { date: "2025-05-11" }); }, (b) => { b.visited.a = visit(); });
assert.deepEqual(state.visited.a, { date: "2025-05-11", note: "הערה", rating: 4, mood: "" }, "a blank new visit keeps what the other tab already saved");

state = twoTabs(
  { custom: [{ id: "custom-x", name: "x", area: "אחר" }], deleted: ["p", "q"] },
  (a) => { a.deleted = ["p"]; a.custom.push({ id: "custom-y", name: "y", area: "אחר" }); },
  (b) => { b.deleted.push("r"); b.custom.push({ id: "custom-z", name: "z", area: "אחר" }); b.settings.sound = false; }
);
assert.deepEqual(state.deleted.sort(), ["p", "r"], "restored and deleted streets are combined");
assert.deepEqual(state.custom.map((s) => s.id).sort(), ["custom-x", "custom-y", "custom-z"]);
assert.deepEqual(state.settings, { voice: true, sound: false });

state = twoTabs({}, (a) => { a.manualCompletions["רחביה"] = { note: "", completedAt: "2026-12-01" }; }, (b) => { b.visited.a = visit(); });
assert.deepEqual(names(state.manualCompletions), ["רחביה"]);

// A save made here before the other tab's change arrived: the late event still delivers that change.
{
  const before = JSON.stringify(Store.emptyState());
  const other = JSON.stringify(Object.assign(Store.emptyState(), { visited: { a: visit("הערה"), b: visit() } }));
  const here = Object.assign(Store.emptyState(), { visited: { a: visit(), c: visit() } });
  Store.save(here);
  const late = Store.sync(here, before, other);
  assert.equal(late.changed, true);
  assert.deepEqual(names(late.state.visited), ["a", "b", "c"]);
  assert.equal(late.state.visited.a.note, "הערה");
  assert.equal(Store.sync(late.state, before, "").changed, false, "a cleared storage is not a change");
}

// Nothing new, emptied or damaged storage must leave the tab's own state alone.
const mine = Object.assign(Store.emptyState(), { visited: { a: visit() } });
Store.save(mine);
const raw = Store.readRaw();
assert.equal(Store.sync(mine, raw).changed, false);
stored = null;
assert.equal(Store.sync(mine, raw).state, mine);
stored = "{broken";
assert.equal(Store.sync(mine, raw).state, mine);

console.log("PASS store sync: two tabs, conflicts, deleted/custom streets, damaged storage");
