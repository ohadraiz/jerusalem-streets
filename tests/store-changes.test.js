"use strict";

// The record of when each journal item changed. It sits beside the journal and must never alter it.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const code = fs.readFileSync(path.join(__dirname, "..", "assets", "js", "store.js"), "utf8");
const JOURNAL = "jlm-street-journal-v1";
const CHANGES = "jlm-street-journal-changes-v1";
const COPY = "jlm-street-journal-v1:before-changes";

let now;
/** room: the most characters this storage can hold */
function open(saved = {}, { beta = false, room = Infinity } = {}) {
  const mem = new Map(Object.entries(saved));
  const window = {
    JLM_BETA: beta,
    localStorage: {
      getItem: (key) => mem.has(key) ? mem.get(key) : null,
      setItem(key, value) {
        let used = String(value).length;
        for (const [name, text] of mem) if (name !== key) used += text.length;
        if (used > room) throw new Error("QuotaExceededError");
        mem.set(key, String(value));
      },
      removeItem: (key) => { mem.delete(key); }
    }
  };
  new Function("window", "Date", code)(window, class extends Date { static now() { return now; } });
  return { mem, Store: window.JLMStore, log: () => JSON.parse(mem.get(CHANGES)) };
}
const visit = (note = "", rating = 0) => ({ date: "2026-12-01", note, rating, mood: "" });
const journal = () => JSON.stringify({
  schema: 1,
  visited: { yafo: visit("הערה", 4), agron: visit(), "custom-1": visit() },
  custom: [{ id: "custom-1", name: "סמטה שלי", area: "אחר" }],
  deleted: ["aza"],
  manualCompletions: { "רחביה": { note: "", completedAt: "2026-12-01" } },
  settings: { voice: false, sound: true }
});
const times = (marks) => Object.fromEntries(Object.entries(marks).map(([id, mark]) => [id, mark[0]]));
const gone = (mark) => mark.length === 1;

// An existing journal: untouched, copied once, and nothing in it looks new.
{
  now = 1000;
  const { mem, Store, log } = open({ [JOURNAL]: journal() });
  const state = Store.load().state;
  assert.equal(mem.size, 1, "opening the journal writes nothing");
  assert.equal(Store.save(state), true);
  assert.equal(mem.get(JOURNAL), journal(), "the journal stays byte for byte the same");
  assert.equal(mem.get(COPY), journal());
  assert.deepEqual(times(log().visited), { yafo: 0, agron: 0, "custom-1": 0 });
  assert.deepEqual([times(log().custom), times(log().deleted), times(log().manualCompletions)], [{ "custom-1": 0 }, { aza: 0 }, { "רחביה": 0 }]);
  assert.ok(!Store.toJSON(state).includes("before-changes") && !("changes" in JSON.parse(Store.toJSON(state))), "the backup file is unchanged");

  // Only what changed gets a time.
  now = 2000;
  state.visited.yafo.note = "הערה חדשה";
  state.visited.bezalel = visit();
  delete state.visited.agron;
  state.deleted = [];
  state.custom[0].name = "סמטה אחרת";
  delete state.manualCompletions["רחביה"];
  Store.save(state);
  assert.deepEqual(times(log().visited), { yafo: 2000, bezalel: 2000, agron: 2000, "custom-1": 0 });
  assert.deepEqual(Object.keys(log().visited).filter((id) => gone(log().visited[id])), ["agron"], "a cancelled visit is recorded as deleted");
  assert.ok(gone(log().deleted.aza), "a restored street is no longer deleted");
  assert.ok(gone(log().manualCompletions["רחביה"]));
  assert.equal(log().custom["custom-1"][0], 2000);
  assert.equal(mem.get(COPY), journal(), "the first copy is not replaced");

  // Saving again changes nothing, and neither does spacing that the next load removes.
  now = 3000;
  const before = mem.get(CHANGES);
  Store.save(state);
  state.visited.yafo.note += " ";
  Store.save(state);
  Store.save(Store.load().state);
  assert.equal(mem.get(CHANGES), before);

  // Marked again after a clock moved back: still later than the cancellation.
  now = 500;
  state.visited.agron = visit();
  Store.save(state);
  assert.equal(log().visited.agron.length, 2);
  assert.equal(log().visited.agron[0], 2001);
}

// Two tabs, and a visit saved by an older version that keeps no record.
{
  now = 1000;
  const { mem, Store, log } = open({ [JOURNAL]: journal() });
  const a = Store.load();
  const b = Store.load();
  a.state.visited.a = visit();
  Store.save(a.state);
  now = 2000;
  b.state.visited.b = visit();
  Store.save(Store.sync(b.state, b.raw).state);
  assert.deepEqual([log().visited.a[0], log().visited.b[0], log().visited.yafo[0]], [1000, 2000, 0]);

  const old = JSON.parse(mem.get(JOURNAL));
  old.visited.c = visit();
  delete old.visited.a;
  mem.set(JOURNAL, JSON.stringify(old));
  now = 3000;
  Store.save(Store.load().state);
  assert.equal(log().visited.c[0], 3000);
  assert.ok(gone(log().visited.a));
}

// A journal that disappeared or was damaged is a loss, not a deletion of everything.
for (const lost of [null, "{broken"]) {
  now = 1000;
  const { mem, Store, log } = open({ [JOURNAL]: journal() });
  Store.save(Store.load().state);
  if (lost === null) mem.delete(JOURNAL); else mem.set(JOURNAL, lost);
  now = 2000;
  const fresh = Store.load().state;
  fresh.visited.d = visit();
  Store.save(fresh);
  assert.deepEqual(times(log().visited), { d: 2000 });
}

// A damaged record starts over without touching the journal or the first copy.
for (const damaged of ["{broken", "null", "[]", '{"visited":{}}', '{"visited":null}']) {
  now = 1000;
  const { mem, Store, log } = open({ [JOURNAL]: journal(), [CHANGES]: damaged, [COPY]: "first" });
  Store.save(Store.load().state);
  assert.deepEqual(times(log().visited), { yafo: 0, agron: 0, "custom-1": 0 });
  assert.equal(mem.get(JOURNAL), journal());
  assert.equal(mem.get(COPY), "first");
}

// Storage with little room: the journal always comes first.
{
  now = 1000;
  const { mem, Store } = open({ [JOURNAL]: journal() }, { room: journal().length + 60 });
  const state = Store.load().state;
  state.visited.yafo.note = "הערה ארוכה יותר";
  assert.equal(Store.save(state), true);
  assert.equal(mem.size, 1, "no room for the record or the copy");
}
{
  now = 1000;
  const { mem, Store } = open({ [JOURNAL]: journal() }, { room: 1500 });
  const state = Store.load().state;
  Store.save(state);
  assert.ok(mem.has(COPY) && mem.has(CHANGES));
  state.visited.yafo.note = "א".repeat(500);
  assert.equal(Store.save(state), true, "the record makes room for the journal");
  assert.equal(JSON.parse(mem.get(JOURNAL)).visited.yafo.note.length, 500);
}

// The beta keeps its own record, and clearing the beta removes it.
{
  now = 1000;
  const { mem, Store } = open({ [JOURNAL]: journal(), "jlm-street-journal-beta-v1": journal() }, { beta: true });
  Store.save(Store.load().state);
  assert.ok(mem.has("jlm-street-journal-beta-changes-v1") && !mem.has(CHANGES));
  Store.clear();
  assert.deepEqual([...mem.keys()], [JOURNAL]);
}

// A journal arriving from the site's previous address: what is written here wins, what is missing is added,
// and nothing that arrives may look newer than a real edit made here.
{
  now = 5000;
  const { mem, Store, log } = open();
  const first = Store.adopt(journal());
  assert.deepEqual(Object.keys(first.visited).sort(), ["agron", "custom-1", "yafo"]);
  assert.deepEqual(JSON.parse(mem.get(JOURNAL)), JSON.parse(journal()), "an empty browser receives the journal as it was");
  assert.deepEqual(times(log().visited), { yafo: 0, agron: 0, "custom-1": 0 });

  const state = Store.load().state;
  state.visited.yafo.note = "נכתב כאן";
  state.visited.jaffa2 = visit("רק כאן");
  Store.save(state);
  const again = Store.adopt(JSON.stringify({ visited: { yafo: visit("הערה", 4), late: visit() }, custom: [], deleted: [] }));
  assert.equal(again.visited.yafo.note, "נכתב כאן");
  assert.deepEqual(Object.keys(again.visited).sort(), ["agron", "custom-1", "jaffa2", "late", "yafo"]);
  assert.deepEqual(again.settings, { voice: false, sound: true });
  assert.deepEqual(times(log().visited), { yafo: 5000, agron: 0, "custom-1": 0, jaffa2: 5000, late: 0 });

  for (const bad of ["", "{", "[]", undefined]) assert.equal(Store.adopt(bad), null);
  assert.equal(open({}, { room: 50 }).Store.adopt(journal()), null, "no room: nothing is reported as saved");
}

console.log("PASS store changes: untouched journal, edits, deletions, two tabs, older version, damaged or full storage, arriving journal");
