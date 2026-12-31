/**
 * משתמשים במכשיר אחד: לכל שם יש יומן, תמונות, מסלולים והעדפות משלו.
 *
 * זו הפרדה ולא הגנה. אין סיסמה ואין שרת, וכל מי שמחזיק במכשיר יכול להחליף משתמש.
 * היומן שהיה כאן לפני שנוספו משתמשים הוא "היומן הראשון" (מזהה ריק), והמפתחות שלו לא השתנו:
 * מי שנכנס בשם ואומר שהיומן הזה שלו, רק השם נרשם. שום נתון לא מועתק ולא מועבר.
 *
 * חייב להיטען לפני store.js, prefs.js ו-album.js, שמבקשים כאן את שם המפתח שלהם (scope).
 * המשתמש נקבע בטעינת הדף ולא מתחלף באמצע: החלפה בלשונית אחרת טוענת את הדף מחדש.
 */
(function (global) {
  "use strict";

  var BETA = Boolean(global.JLM_BETA);
  var LIST_KEY = BETA ? "jlm-users-beta-v1" : "jlm-users-v1";
  var JOURNAL_KEY = BETA ? "jlm-street-journal-beta-v1" : "jlm-street-journal-v1";
  var ALBUM_DB = BETA ? "jlm-album-beta-v1" : "jlm-album-v1";
  var MARK = ":user:";
  var ID_RE = /^u[a-z0-9]{8,24}$/;
  var MAX_NAME = 30;

  function cleanName(name) {
    return String(name || "").normalize("NFC").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "")
      .replace(/\s+/g, " ").trim().slice(0, MAX_NAME).trim();
  }
  function sameName(a, b) { return cleanName(a).toLowerCase() === cleanName(b).toLowerCase(); }

  /** { current, users: [{ id, name }] }. רשימה פגומה נקראת כריקה, והיומנים עצמם לא נפגעים. */
  function read() {
    var out = { current: "", users: [] };
    try {
      var saved = JSON.parse(global.localStorage.getItem(LIST_KEY) || "{}") || {};
      (Array.isArray(saved.users) ? saved.users : []).forEach(function (user) {
        var name = user && cleanName(user.name);
        var known = !user || !name || out.users.some(function (other) { return other.id === user.id; });
        if (!known && (user.id === "" || ID_RE.test(user.id))) out.users.push({ id: user.id, name: name });
      });
      if (out.users.some(function (user) { return user.id === saved.current; })) out.current = saved.current;
    } catch (error) { /* בלי אחסון, או רשימה פגומה: היומן הראשון */ }
    return out;
  }

  function write(state) {
    try {
      global.localStorage.setItem(LIST_KEY, JSON.stringify({ schema: 1, current: state.current, users: state.users }));
      return true;
    } catch (error) {
      return false;
    }
  }

  var id = read().current;

  function scoped(key, user) { return user ? key + MARK + user : key; }

  /** כמה רחובות מסומנים ביומן של משתמש. null אם יש שם משהו שאי אפשר לקרוא. */
  function visits(user) {
    try {
      var raw = global.localStorage.getItem(scoped(JOURNAL_KEY, user));
      return raw ? Object.keys(JSON.parse(raw).visited || {}).length : 0;
    } catch (error) {
      return null;
    }
  }

  function byId(state, user) { return state.users.find(function (item) { return item.id === user; }) || null; }

  /** כל המשתמשים, ואיתם היומן הראשון כל עוד יש בו ביקורים ואין לו שם (name ריק) */
  function list() {
    var state = read();
    var users = state.users.slice();
    if (!byId(state, "") && (visits("") !== 0 || state.current === "")) users.unshift({ id: "", name: "" });
    return users.map(function (user) {
      return { id: user.id, name: user.name, visits: visits(user.id), current: user.id === state.current };
    });
  }

  /**
   * כניסה לפי שם. מחזיר { status }:
   * "ok" — נכנסו; "empty" — אין שם; "full" — אין מקום לשמור;
   * "ask" — שם חדש, ובמכשיר כבר יש יומן בלי שם: צריך לשאול אם הוא שלו, ולקרוא שוב עם mine.
   */
  function enter(rawName, mine) {
    var name = cleanName(rawName);
    if (!name) return { status: "empty" };
    var state = read();
    var known = state.users.find(function (user) { return sameName(user.name, name); });
    if (!known) {
      var firstVisits = byId(state, "") ? 0 : visits("");
      var free = !byId(state, "");
      if (free && firstVisits !== 0 && mine === undefined) return { status: "ask", visits: firstVisits };
      known = { id: free && (firstVisits === 0 || mine) ? "" : newId(), name: name };
      state.users.push(known);
    }
    state.current = known.id;
    return { status: write(state) ? "ok" : "full" };
  }

  function newId() {
    return "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8).padEnd(6, "0");
  }

  function choose(user) {
    var state = read();
    if (user !== "" && !byId(state, user)) return false;
    state.current = user;
    return write(state);
  }

  /** false אם השם ריק או שייך כבר למשתמש אחר */
  function rename(user, rawName) {
    var name = cleanName(rawName);
    var state = read();
    var target = byId(state, user);
    if (!name || !target || state.users.some(function (other) { return other !== target && sameName(other.name, name); })) return false;
    target.name = name;
    return write(state);
  }

  /**
   * מוחק משתמש וכל מה ששמור תחתיו. היומן הראשון לא נמחק מכאן, אלא רק באיפוס שביומן עצמו.
   * מחזיר הבטחה: true רק אחרי שגם התמונות נמחקו, או שהמחיקה שלהן כבר מחכה ללשונית שעוד מציגה אותן.
   */
  function remove(user) {
    var state = read();
    if (!ID_RE.test(user) || !byId(state, user)) return Promise.resolve(false);
    state.users = state.users.filter(function (item) { return item.id !== user; });
    if (state.current === user) state.current = "";
    if (!write(state)) return Promise.resolve(false);
    [global.localStorage, global.sessionStorage].forEach(function (storage) {
      try {
        Object.keys(storage).forEach(function (key) {
          var at = key.indexOf(MARK + user);
          if (at !== -1 && /^(:|$)/.test(key.slice(at + MARK.length + user.length))) storage.removeItem(key);
        });
      } catch (error) { /* אין גישה לאחסון */ }
    });
    return new Promise(function (resolve) {
      function done() { resolve(true); }
      if (!global.indexedDB) return done();
      var request = global.indexedDB.deleteDatabase(scoped(ALBUM_DB, user));
      request.onsuccess = request.onerror = request.onblocked = done;
    });
  }

  global.JLMUser = {
    LIST_KEY: LIST_KEY,
    MAX_NAME: MAX_NAME,
    id: id,
    name: (byId(read(), id) || { name: "" }).name,
    /** false אם המשתמש של הדף הזה נמחק בינתיים בלשונית אחרת */
    exists: function () { return !id || Boolean(byId(read(), id)); },
    /** שם המפתח באחסון של המשתמש שהדף הזה נטען בשבילו */
    scope: function (key) { return scoped(key, id); },
    /** לשם של קובץ: "-נועה", או כלום כשאין שם */
    fileTag: function () {
      var name = this.name.replace(/[\\/:*?"<>|.\s]+/g, "-").replace(/^-+|-+$/g, "");
      return name ? "-" + name : "";
    },
    list: list, enter: enter, choose: choose, rename: rename, remove: remove
  };

  /* החליפו משתמש בלשונית אחרת, או חזרו לכאן ב"אחורה": הדף הזה עוד מציג את היומן הקודם */
  function refresh() {
    var hidden = global.document.visibilityState === "hidden";
    if (hidden ? !global.JLMUser.exists() : read().current !== id) global.location.reload();
  }
  if (global.document && global.addEventListener) {
    global.addEventListener("storage", function (event) { if (event.key === LIST_KEY) refresh(); });
    global.addEventListener("pageshow", refresh);
    global.document.addEventListener("visibilitychange", refresh);
  }
})(typeof window !== "undefined" ? window : globalThis);
