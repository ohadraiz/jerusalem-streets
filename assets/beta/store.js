/**
 * שכבת אחסון: טעינה, שמירה, ניקוי וייבוא/ייצוא של המצב.
 * כל הנתונים נשמרים ב-localStorage תחת מפתח אחד, והם עוברים סניטציה בכל טעינה.
 * לצידו, במפתח נפרד: מתי כל פריט השתנה או נמחק (הכנה לחיבור בין מכשירים).
 */
(function (global) {
  "use strict";

  // סביבת הבטא (beta.html) משתמשת במפתח נפרד — נתוני הבדיקה לא נוגעים ביומן האמיתי.
  // לכל משתמש במכשיר מפתחות משלו (user.js). בלי משתמשים, ובבדיקות, אלה המפתחות הרגילים.
  function scope(key) { return global.JLMUser ? global.JLMUser.scope(key) : key; }
  var KEY = scope(global.JLM_BETA ? "jlm-street-journal-beta-v1" : "jlm-street-journal-v1");
  /* מתי כל פריט השתנה, ועותק חד-פעמי של היומן מלפני שהרישום הזה התחיל */
  var CHANGES_KEY = scope(global.JLM_BETA ? "jlm-street-journal-beta-changes-v1" : "jlm-street-journal-changes-v1");
  var FIRST_COPY_KEY = KEY + ":before-changes";
  var SCHEMA = 1;
  var MAX_NOTE = 500;
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var MAX_FILE_MB = 5; // יומן מלא, עם הערה ארוכה בכל רחוב, קטן מזה

  function isPlainObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  /** מפת ביקורים ללא אב-טיפוס, כדי שמזהים כמו __proto__ לא ייפלו ל-prototype chain */
  function emptyVisited() {
    return Object.create(null);
  }

  function emptyState() {
    return {
      schema: SCHEMA,
      visited: emptyVisited(),
      custom: [],
      deleted: [],
      manualCompletions: {},
      settings: { voice: true, sound: true }
    };
  }

  function cleanText(value, maxLength) {
    if (typeof value !== "string") return "";
    return value.trim().slice(0, maxLength);
  }

  function validId(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 120;
  }

  /** תאריך שקיים בלוח השנה, ולא רק נראה כמו תאריך (2026-02-30) */
  function isDate(value) {
    if (typeof value !== "string" || !DATE_RE.test(value)) return false;
    var date = new Date(value + "T00:00:00Z");
    return !isNaN(date) && date.toISOString().slice(0, 10) === value;
  }

  /** יומן שגרסה חדשה יותר של האתר שמרה: ייתכן שיש בו שדות שהגרסה הזאת לא מכירה */
  function isNewer(input) {
    return isPlainObject(input) && typeof input.schema === "number" && input.schema > SCHEMA;
  }

  /** ממיר קלט לא אמין (מקומי או מיובא) למצב תקין */
  function sanitize(input) {
    var out = emptyState();
    if (!isPlainObject(input)) return out;

    if (isPlainObject(input.visited)) {
      Object.keys(input.visited).forEach(function (id) {
        var record = input.visited[id];
        if (!validId(id) || !isPlainObject(record)) return;
        var date = isDate(record.date) ? record.date : "";
        var rating = typeof record.rating === "number" ? Math.max(0, Math.min(5, Math.round(record.rating))) : 0;
         var mood = cleanText(record.mood, 20);
         out.visited[id] = { date: date, note: cleanText(record.note, MAX_NOTE), rating: rating, mood: mood };
      });
    }

    if (Array.isArray(input.custom)) {
      var seen = Object.create(null);
      input.custom.forEach(function (street) {
        if (!isPlainObject(street) || !validId(street.id)) return;
        var name = cleanText(street.name, 80);
        if (!name || seen[street.id]) return;
        seen[street.id] = true;
        out.custom.push({ id: street.id, name: name, area: cleanText(street.area, 80) || "אחר" });
      });
    }

    // רחובות שנמחקו ידנית: מזהים בלבד, בלי כפילות. הרשומה המקורית נשארת ב-data.js
    // כדי שאפשר יהיה לשחזר אותה ואת הביקור שלה.
    if (Array.isArray(input.deleted)) {
      var seenDeleted = Object.create(null);
      input.deleted.forEach(function (id) {
        if (!validId(id) || seenDeleted[id]) return;
        seenDeleted[id] = true;
        out.deleted.push(id);
      });
    }

    // סיום ידני של שכונות: area -> { note, completedAt }
    if (isPlainObject(input.manualCompletions)) {
      Object.keys(input.manualCompletions).forEach(function (area) {
        if (!validId(area) || area === "__proto__" || area === "constructor" || area === "prototype") return;
        var rec = input.manualCompletions[area];
        if (!isPlainObject(rec)) return;
        var note = cleanText(rec.note, MAX_NOTE);
        var completedAt = isDate(rec.completedAt) ? rec.completedAt : new Date().toISOString().split("T")[0];
        out.manualCompletions[area] = { note: note, completedAt: completedAt };
      });
    }

    /* הגדרות המשתמש (חיווי קולי + צלילים) — ברירת המחדל: שניהם מופעלים. שדה אופציונלי לאחור */
    out.settings = { voice: true, sound: true };
    if (isPlainObject(input.settings)) {
      if (typeof input.settings.voice === "boolean") out.settings.voice = input.settings.voice;
      if (typeof input.settings.sound === "boolean") out.settings.sound = input.settings.sound;
    }

    return out;
  }

  /** מחזיר את מספר הרשומות הגולמיות בקלט, כדי לזהות אובדן תוכן בסניטציה */
  function countRawEntries(input) {
    var count = 0;
    if (isPlainObject(input.visited)) count += Object.keys(input.visited).length;
    if (Array.isArray(input.custom)) count += input.custom.length;
    if (Array.isArray(input.deleted)) count += input.deleted.length;
    if (isPlainObject(input.manualCompletions)) count += Object.keys(input.manualCompletions).length;
    return count;
  }

  /**
   * טוען את המצב ומחזיר גם את מצב האחסון, כדי שהיישום לא ידרוס בשקט נתונים פגומים:
   * status = "empty" | "ok" | "newer" | "corrupt" | "unavailable"
   * newer — היומן נשמר בגרסה חדשה יותר של האתר: מציגים אותו, ו-save מסרב לדרוס אותו.
   */
  function load() {
    var raw;
    try {
      raw = global.localStorage.getItem(KEY);
    } catch (error) {
      return { state: emptyState(), status: "unavailable", raw: "" };
    }
    return parse(raw);
  }

  /** הטקסט השמור כרגע, בלי לפענח אותו — "" אם אין או שאין גישה */
  function readRaw() {
    try {
      return global.localStorage.getItem(KEY) || "";
    } catch (error) {
      return "";
    }
  }

  function parse(raw) {
    if (raw === null || raw === "") {
      return { state: emptyState(), status: "empty", raw: "" };
    }

    var parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return { state: emptyState(), status: "corrupt", raw: raw };
    }

    if (!isPlainObject(parsed)) {
      return { state: emptyState(), status: "corrupt", raw: raw };
    }

    var state = sanitize(parsed);
    var kept =
      Object.keys(state.visited).length +
      state.custom.length +
      state.deleted.length +
      Object.keys(state.manualCompletions).length;

    // JSON תקין אבל הסניטציה זרקה את כל התוכן — נתייחס לזה כקורופציה, לא כמצב ריק
    if (countRawEntries(parsed) > 0 && kept === 0) {
      return { state: emptyState(), status: "corrupt", raw: raw };
    }

    return { state: state, status: isNewer(parsed) ? "newer" : "ok", raw: raw };
  }

  /** replace: true — המשתמש אישר להחליף את כל היומן, ולכן מותר לדרוס גם יומן מגרסה חדשה יותר */
  function save(state, options) {
    return commit(state, Date.now(), options && options.replace);
  }

  /** changedAt — הזמן שנרשם לכל פריט שהשתנה בשמירה הזאת */
  function commit(state, changedAt, replace) {
    if (global.JLMUser && !global.JLMUser.exists()) return false; // נמחק בלשונית אחרת: לא מחזירים את היומן שלו
    var before = readRaw();
    var stored = parse(before);
    if (stored.status === "newer" && !(replace && backup(before))) return false;
    if (!write(KEY, JSON.stringify(state))) {
      // אולי נגמר המקום: היומן חשוב מהרישום ומהעותק הישן, אז מפנים אותם ומנסים שוב
      if (!dropChanges() || !write(KEY, JSON.stringify(state))) return false;
    }
    recordChanges(before, stored, state, changedAt);
    return true;
  }

  /**
   * מצרף יומן שהגיע מהכתובת הקודמת של האתר (receive.html): מה שרשום כאן קובע, ומה שחסר מתווסף.
   * לא ידוע מתי הפריטים השתנו שם, ולכן הם נרשמים בזמן 0 — שינוי אמיתי תמיד ייחשב חדש מהם.
   * מחזיר את היומן המאוחד, או null אם אין מה לצרף או שהשמירה נכשלה.
   */
  function adopt(raw) {
    var incoming = parse(raw || "");
    var here = load();
    if (incoming.status !== "ok" || here.status === "unavailable") return null;
    if (here.status === "corrupt" && !backup(here.raw)) return null;
    var state = here.status === "ok" ? merge(emptyState(), incoming.state, here.state) : incoming.state;
    return commit(state, 0) ? state : null;
  }

  function write(key, text) {
    try {
      global.localStorage.setItem(key, text);
      return true;
    } catch (error) {
      return false;
    }
  }

  /* ---------- מתי כל פריט השתנה ----------
     כשיהיו שני מכשירים, צריך לדעת איזה מידע חדש יותר, ואם ביקור שחסר נמחק או שעוד לא הגיע.
     לכל פריט נשמר [זמן, טביעת אצבע של התוכן]; לפריט שנמחק נשמר [זמן] בלבד.
     זמן 0 = היה ביומן עוד לפני שהרישום התחיל. היומן עצמו והגיבוי לקובץ לא משתנים.
     משווים את היומן לרישום בכל שמירה, ולכן גם שינוי שנעשה בגרסה ישנה של האתר מתגלה. */

  var CHANGE_KINDS = ["visited", "custom", "deleted", "manualCompletions"];

  /** FNV-1a: מספיק כדי לזהות שתוכן של פריט השתנה */
  function fingerprint(value) {
    var text = JSON.stringify(value);
    var hash = 0x811c9dc5;
    for (var i = 0; i < text.length; i++) {
      hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    }
    return (hash >>> 0).toString(36);
  }

  function eachKind(make) {
    var out = {};
    CHANGE_KINDS.forEach(function (kind) { out[kind] = make(kind); });
    return out;
  }

  /** טביעת אצבע לכל פריט ביומן. הסניטציה קובעת צורה אחידה, כמו בטעינה הבאה. */
  function fingerprints(input) {
    var state = sanitize(input);
    return eachKind(function (kind) {
      var items = state[kind];
      if (kind === "custom") items = byId(items);
      if (kind === "deleted") items = byId(items.map(function (id) { return { id: id }; }));
      var out = Object.create(null);
      Object.keys(items).forEach(function (id) { out[id] = fingerprint(items[id]); });
      return out;
    });
  }

  /** הרישום השמור, או null אם אין כזה או שהוא פגום */
  function readChanges() {
    try {
      var parsed = JSON.parse(global.localStorage.getItem(CHANGES_KEY));
      if (!isPlainObject(parsed)) return null;
      return eachKind(function (kind) {
        var out = Object.create(null);
        Object.keys(parsed[kind]).forEach(function (id) {
          if (Array.isArray(parsed[kind][id])) out[id] = parsed[kind][id];
        });
        return out;
      });
    } catch (error) {
      return null;
    }
  }

  /** מעדכן ברישום רק את מה ששונה מהיומן. now = 0 לפריטים שקדמו לרישום. */
  function markChanges(log, state, now) {
    var current = fingerprints(state);
    // הזמן של פריט תמיד עולה, גם אם השעון במכשיר הוזז לאחור
    function time(old) { return old ? Math.max(now, old[0] + 1) : now; }
    CHANGE_KINDS.forEach(function (kind) {
      var marks = log[kind];
      Object.keys(current[kind]).forEach(function (id) {
        if (!marks[id] || marks[id][1] !== current[kind][id]) marks[id] = [time(marks[id]), current[kind][id]];
      });
      Object.keys(marks).forEach(function (id) {
        if (marks[id].length > 1 && !current[kind][id]) marks[id] = [time(marks[id])];
      });
    });
  }

  /** before, stored — מה שהיה שמור לפני השמירה הזאת, כטקסט וכמצב. כשל כאן לא פוגע ביומן, שכבר נשמר. */
  function recordChanges(before, stored, state, changedAt) {
    try {
      var log = readChanges();
      // יומן שנעלם או ניזוק אינו מחיקה: מתחילים רישום חדש במקום לסמן שהכול נמחק
      if (!log || stored.status !== "ok") {
        log = eachKind(function () { return Object.create(null); });
        if (stored.status === "ok") {
          if (global.localStorage.getItem(FIRST_COPY_KEY) === null) write(FIRST_COPY_KEY, before);
          markChanges(log, stored.state, 0);
        }
      }
      markChanges(log, state, changedAt);
      write(CHANGES_KEY, JSON.stringify(log));
    } catch (error) {
      /* השמירה הבאה תשלים את הרישום */
    }
  }

  /** מוחק את הרישום ואת העותק הראשון. מחזיר true אם היה מה למחוק. */
  function dropChanges() {
    try {
      var had = global.localStorage.getItem(CHANGES_KEY) !== null || global.localStorage.getItem(FIRST_COPY_KEY) !== null;
      global.localStorage.removeItem(CHANGES_KEY);
      global.localStorage.removeItem(FIRST_COPY_KEY);
      return had;
    } catch (error) {
      return false;
    }
  }

  /* ---------- מיזוג בין לשוניות ----------
     שלוש גרסאות: base = מה שהלשונית הזאת קראה או שמרה לאחרונה, mine = המצב שבזיכרון,
     theirs = מה ששמור עכשיו. רק מה שהשתנה כאן גובר על מה ששמרה לשונית אחרת. */

  function own(map, key) {
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
  }

  function sameRecord(a, b) {
    if (!a || !b) return !a && !b;
    var keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(function (key) { return a[key] === b[key]; });
  }

  function mergeRecord(base, mine, theirs) {
    if (sameRecord(base, mine)) return theirs;
    if (sameRecord(base, theirs)) return mine;
    /* שינוי כאן מול מחיקה שם (או להפך): הרשומה נשארת, כדי שלא תאבד הערה */
    if (!mine || !theirs) return mine || theirs;
    var out = {};
    Object.keys(theirs).forEach(function (field) {
      /* רשומה חדשה בשתי הלשוניות: מה שכבר נשמר קובע, וכאן רק משלימים שדות ריקים */
      if (!base) out[field] = theirs[field] || mine[field];
      else out[field] = base[field] === mine[field] ? theirs[field] : mine[field];
    });
    return out;
  }

  function mergeMap(base, mine, theirs, out) {
    Object.keys(theirs).concat(Object.keys(mine)).forEach(function (key) {
      if (own(out, key)) return;
      var record = mergeRecord(own(base, key), own(mine, key), own(theirs, key));
      if (record) out[key] = record;
    });
    return out;
  }

  function byId(list) {
    var map = Object.create(null);
    list.forEach(function (item) { map[item.id] = item; });
    return map;
  }

  function merge(base, mine, theirs) {
    var out = emptyState();
    mergeMap(base.visited, mine.visited, theirs.visited, out.visited);
    mergeMap(base.manualCompletions, mine.manualCompletions, theirs.manualCompletions, out.manualCompletions);

    var custom = mergeMap(byId(base.custom), byId(mine.custom), byId(theirs.custom), Object.create(null));
    out.custom = Object.keys(custom).map(function (id) { return custom[id]; });

    out.deleted = theirs.deleted
      .concat(mine.deleted.filter(function (id) { return theirs.deleted.indexOf(id) === -1; }))
      .filter(function (id) {
        var here = mine.deleted.indexOf(id) !== -1;
        var changedHere = here !== (base.deleted.indexOf(id) !== -1);
        return changedHere ? here : theirs.deleted.indexOf(id) !== -1;
      });

    ["voice", "sound"].forEach(function (name) {
      out.settings[name] = mine.settings[name] !== base.settings[name] ? mine.settings[name] : theirs.settings[name];
    });
    return out;
  }

  /**
   * מצרף למצב שבזיכרון את מה שלשונית אחרת שמרה מאז baseRaw.
   * newRaw — מה שהיא שמרה, לפי אירוע storage; בלעדיו קוראים את האחסון.
   * אחסון ריק או פגום אינו "שינוי": הנתונים שבזיכרון נשארים.
   */
  function sync(state, baseRaw, newRaw) {
    var raw = newRaw === undefined ? readRaw() : newRaw;
    if (!raw || raw === baseRaw) return { state: state, changed: false, raw: baseRaw };
    var theirs = parse(raw);
    if (theirs.status !== "ok") return { state: state, changed: false, raw: baseRaw };
    return { state: merge(parse(baseRaw).state, sanitize(state), theirs.state), changed: true, raw: raw };
  }

  function clear() {
    try {
      global.localStorage.removeItem(KEY);
      global.localStorage.removeItem(KEY + ":corrupt:last");
      dropChanges();
      return true;
    } catch (error) {
      return false;
    }
  }

  /** שומר עותק של נתונים פגומים לפני שמשהו דורס אותם (מפתח קבוע — לא מצטבר) */
  function backup(raw) {
    if (!raw) return "";
    var key = KEY + ":corrupt:last";
    try {
      global.localStorage.setItem(key, raw);
      return key;
    } catch (error) {
      return "";
    }
  }

  function toJSON(state) {
    return JSON.stringify(state, null, 2);
  }

  /** סיבה לא לקרוא את הקובץ שנבחר, או "" אם הגודל סביר */
  function fileError(file) {
    return file.size > MAX_FILE_MB * 1024 * 1024
      ? "הקובץ גדול מ-" + MAX_FILE_MB + " מגה־בייט, ולכן הוא לא גיבוי של היומן."
      : "";
  }

  /** מחזיר { ok, state, error } — לא זורק חריגה ודוחה קבצים שאינם גיבוי של היומן */
  function fromJSON(text) {
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      return { ok: false, state: emptyState(), error: "הקובץ אינו JSON תקין" };
    }

    if (!isPlainObject(parsed)) {
      return { ok: false, state: emptyState(), error: "הקובץ אינו במבנה תקין" };
    }

    if (isNewer(parsed)) {
      return { ok: false, state: emptyState(), error: "הקובץ נשמר בגרסה חדשה יותר של האתר. רעננו את הדף ונסו שוב." };
    }

    var hasVisited = isPlainObject(parsed.visited);
    var hasCustom = Array.isArray(parsed.custom);
    var hasDeleted = Array.isArray(parsed.deleted);
    var hasManual = isPlainObject(parsed.manualCompletions);
    if (!hasVisited && !hasCustom && !hasDeleted && !hasManual) {
      return {
        ok: false,
        state: emptyState(),
        error: "הקובץ אינו נראה כגיבוי של היומן (חסרים שדות visited, custom, deleted או manualCompletions)"
      };
    }

    var state = sanitize(parsed);
    var entries =
      Object.keys(state.visited).length +
      state.custom.length +
      state.deleted.length +
      Object.keys(state.manualCompletions).length;
    if (entries === 0) {
      return { ok: false, state: emptyState(), error: "הקובץ תקין אבל ריק — לא בוצעה החלפה" };
    }

    return { ok: true, state: state, error: "" };
  }

  global.JLMStore = {
    KEY: KEY,
    CHANGES_KEY: CHANGES_KEY,
    emptyState: emptyState,
    load: load,
    save: save,
    adopt: adopt,
    readRaw: readRaw,
    sync: sync,
    clear: clear,
    backup: backup,
    toJSON: toJSON,
    fromJSON: fromJSON,
    fileError: fileError,
    sanitize: sanitize
  };
})(window);
