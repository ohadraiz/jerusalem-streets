"use strict";

// Several people on one device: every name has its own journal, and the journal that was here first is never moved or changed.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (name) => fs.readFileSync(path.join(__dirname, "..", "assets", "js", name), "utf8");
const code = { user: read("user.js"), store: read("store.js"), prefs: read("prefs.js") };
const JOURNAL = "jlm-street-journal-v1";
const USERS = "jlm-users-v1";
const journal = (...ids) => JSON.stringify({
  schema: 1, visited: Object.fromEntries(ids.map((id) => [id, { date: "2026-12-01", note: "", rating: 0, mood: "" }])),
  custom: [], deleted: [], manualCompletions: {}, settings: { voice: false, sound: false }
});

/** Opens a page on this device. mem is what the browser keeps between pages. */
function open(mem, { beta = false, full = false } = {}) {
  const storage = new Proxy({
    getItem: (key) => mem.has(key) ? mem.get(key) : null,
    setItem(key, value) { if (full) throw new Error("QuotaExceededError"); mem.set(key, String(value)); },
    removeItem: (key) => { mem.delete(key); }
  }, { ownKeys: () => [...mem.keys()], getOwnPropertyDescriptor: (_, key) => ({ value: mem.get(key), enumerable: true, configurable: true }) });
  const deleted = [];
  const window = {
    JLM_BETA: beta, localStorage: storage, sessionStorage: { removeItem() {} },
    indexedDB: { deleteDatabase(name) { deleted.push(name); const request = {}; setImmediate(() => request.onsuccess()); return request; } }
  };
  for (const part of Object.values(code)) new Function("window", part)(window);
  return { User: window.JLMUser, Store: window.JLMStore, Prefs: window.JLMPrefs, deleted };
}

(async () => {
  // A device that never used names: the same keys as before, and opening a page writes nothing.
  {
    const mem = new Map([[JOURNAL, journal("yafo", "agron")]]);
    const { User, Store, Prefs } = open(mem);
    assert.equal(Store.KEY, JOURNAL);
    assert.equal(Prefs.KEY, "jlm-street-journal-prefs-v1");
    assert.deepEqual([User.id, User.name, User.fileTag()], ["", "", ""]);
    assert.deepEqual(User.list(), [{ id: "", name: "", visits: 2, current: true }]);
    assert.deepEqual([...mem.keys()], [JOURNAL]);

    // A new name must not take or hide a journal that is already here: the page asks first.
    assert.deepEqual(User.enter("  אוהד "), { status: "ask", visits: 2 });
    assert.deepEqual([...mem.keys()], [JOURNAL], "asking writes nothing");
    assert.deepEqual(User.enter(" \u200f "), { status: "empty" });

    // "Mine": only the name is recorded.
    assert.deepEqual(User.enter("  אוהד ", true), { status: "ok" });
    assert.equal(mem.get(JOURNAL), journal("yafo", "agron"));
    assert.deepEqual([open(mem).User.name, open(mem).Store.KEY], ["אוהד", JOURNAL]);

    // The second name gets an empty journal of its own.
    assert.deepEqual(User.enter("Noa"), { status: "ok" });
    const noa = open(mem);
    assert.equal(noa.User.name, "Noa");
    assert.equal(noa.Store.load().status, "empty");
    const state = noa.Store.load().state;
    state.visited.aza = { date: "2026-12-02", note: "", rating: 0, mood: "" };
    assert.equal(noa.Store.save(state), true);
    noa.Prefs.set("fog", true);
    assert.equal(mem.get(JOURNAL), journal("yafo", "agron"), "the first journal is the same, byte for byte");
    const own = [...mem.keys()].filter((key) => key.includes(":user:"));
    assert.equal(new Set(own).size, 3, "journal, record of changes and preferences, each under its own key: " + own);
    assert.deepEqual(Object.keys(JSON.parse(mem.get(noa.Store.KEY)).visited), ["aza"]);
    assert.equal(open(mem).Store.load().state.visited.aza.date, "2026-12-02", "stays signed in on the next visit");

    // The same name in other letters or spacing is the same person.
    assert.deepEqual(noa.User.enter("אוהד"), { status: "ok" });
    assert.equal(open(mem).Store.KEY, JOURNAL);
    noa.User.enter(" noa  ");
    assert.equal(open(mem).User.name, "Noa");
    assert.equal(open(mem).User.list().length, 2);

    // Names stay unique, and a rename keeps the journal.
    const id = noa.User.id;
    assert.equal(noa.User.rename(id, "אוהד"), false);
    assert.equal(noa.User.rename(id, "   "), false);
    assert.equal(noa.User.rename(id, "נועה"), true);
    assert.deepEqual([open(mem).User.name, open(mem).Store.KEY], ["נועה", noa.Store.KEY]);
    assert.equal(open(mem).User.fileTag(), "-נועה");

    // Deleting removes everything of that name, and a page that still shows it cannot bring it back.
    const page = open(mem);
    assert.equal(await page.User.remove(""), false, "the first journal is never deleted from here");
    assert.equal(await page.User.remove("u1234"), false);
    assert.equal(await page.User.remove(id), true);
    assert.deepEqual(page.deleted, ["jlm-album-v1:user:" + id]);
    assert.deepEqual([...mem.keys()].filter((key) => key.includes(":user:")), []);
    assert.equal(noa.User.exists(), false);
    assert.equal(noa.Store.save(state), false);
    assert.deepEqual([...mem.keys()].filter((key) => key.includes(":user:")), []);
    assert.equal(open(mem).User.name, "אוהד");
    assert.equal(mem.get(JOURNAL), journal("yafo", "agron"));
  }

  // "Not mine": the journal that was here stays, without a name, and can still be opened.
  {
    const mem = new Map([[JOURNAL, journal("yafo")]]);
    open(mem).User.enter("נועה", false);
    const { User, Store } = open(mem);
    assert.notEqual(Store.KEY, JOURNAL);
    assert.deepEqual(User.list().map((user) => [user.name, user.visits, user.current]), [["", 1, false], ["נועה", 0, true]]);
    assert.equal(User.choose(""), true);
    assert.equal(open(mem).Store.KEY, JOURNAL);
    assert.equal(User.choose("nobody"), false);
  }

  // A new device: the first name simply uses the regular journal. The beta has names of its own.
  {
    const mem = new Map();
    assert.deepEqual(open(mem).User.enter("אוהד"), { status: "ok" });
    assert.equal(open(mem).Store.KEY, JOURNAL);
    const beta = open(mem, { beta: true });
    assert.equal(beta.User.name, "");
    beta.User.enter("בודק");
    beta.User.enter("בודקת");
    assert.match(open(mem, { beta: true }).Store.KEY, /^jlm-street-journal-beta-v1:user:u/);
    assert.equal(open(mem).User.name, "אוהד");
  }

  // Damaged journals and lists, and a full device.
  {
    const damaged = new Map([[JOURNAL, "{oops"]]);
    assert.deepEqual(open(damaged).User.enter("אוהד"), { status: "ask", visits: null }, "a damaged journal is still somebody's");
    for (const list of ["{oops", "null", "[]", '{"users":{}}', '{"current":"u12345678","users":[null,{"id":"../x","name":"א"},{"id":"u12345678"}]}']) {
      const mem = new Map([[USERS, list], [JOURNAL, journal("yafo")]]);
      assert.equal(open(mem).Store.KEY, JOURNAL, list);
      assert.equal(mem.get(USERS), list);
    }
    const mem = new Map();
    assert.deepEqual(open(mem, { full: true }).User.enter("אוהד"), { status: "full" });
    assert.equal(mem.size, 0);
  }
  console.log("PASS users: first journal untouched, asking, separate keys, same name, rename, delete, beta, damaged and full storage");
})().catch((error) => { console.error(error); process.exitCode = 1; });
