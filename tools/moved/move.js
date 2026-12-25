/**
 * דף המעבר בכתובת הישנה של האתר. tools/move-address.js מכין ממנו את התיקייה שמחליפה שם את האתר.
 *
 * היומן שמור בדפדפן לפי כתובת, ולכן רק דף בכתובת הישנה יכול לקרוא אותו. הוא נמסר ישירות
 * ל-receive.html בכתובת החדשה, שנפתח בלשונית נוספת. כאן שום דבר לא נמחק ולא משתנה.
 */
(function () {
  "use strict";

  var KEY = "jlm-street-journal-v1";
  var PREFS_KEY = "jlm-street-journal-prefs-v1";
  var MOVED_KEY = "jlm-street-journal-moved-v1";
  /* דפים שקיימים באותו שם גם בכתובת החדשה */
  var PAGES = ["app.html", "welcome.html", "constellation.html", "versions.html", "beta.html"];
  var WAIT_MS = 20000;

  var site = document.body.dataset.site;
  var siteOrigin = new URL(site).origin;
  var receiver = null;
  var timer = 0;

  function byId(id) {
    return document.getElementById(id);
  }

  function read(key) {
    try {
      return window.localStorage.getItem(key) || "";
    } catch (error) {
      return "";
    }
  }

  function parse(text) {
    try {
      var value = JSON.parse(text);
      return value && typeof value === "object" ? value : null;
    } catch (error) {
      return null;
    }
  }

  function count(list) {
    return list && typeof list === "object" ? Object.keys(list).length : 0;
  }

  /** אותו דף בכתובת החדשה, עם הרחוב או החיפוש שהיו בקישור */
  function sameThere() {
    var page = window.location.pathname.split("/").pop();
    return site + (PAGES.indexOf(page) === -1 ? "" : page) + window.location.search + window.location.hash;
  }

  function say(text) {
    byId("move-status").textContent = text;
  }

  function failed() {
    window.clearTimeout(timer);
    say("ההעברה לא הושלמה, והיומן נשאר כאן כמו שהיה. אפשר לנסות שוב, או להוריד אותו כקובץ ולבחור \"ייבוא\" ביומן שבכתובת החדשה, בלשונית \"התקדמות\".");
  }

  function describe(journal) {
    if (!journal) return "היומן ששמור כאן לא נקרא כמו שצריך, ולכן אי אפשר להעביר אותו בלחיצה. כדאי להוריד אותו כקובץ ולשמור אותו.";
    var visits = count(journal.visited);
    if (read(MOVED_KEY)) return "היומן שלך כבר הועבר לכתובת החדשה. אם משהו חסר שם, אפשר להעביר אותו שוב.";
    return "היומן שלך עדיין שמור כאן" +
      (visits === 0 ? "" : visits === 1 ? ", עם ביקור אחד" : ", עם " + visits.toLocaleString("he-IL") + " ביקורים") +
      ". כדי להמשיך איתו בכתובת החדשה צריך להעביר אותו פעם אחת.";
  }

  function move() {
    if (navigator.onLine === false) {
      say("אין עכשיו חיבור לאינטרנט. היומן שמור כאן, ואפשר להעביר אותו כשהחיבור יחזור.");
      return;
    }
    window.clearTimeout(timer);
    receiver = window.open(site + "receive.html", "_blank");
    if (!receiver) {
      failed();
      return;
    }
    say("מעבירים את היומן…");
    timer = window.setTimeout(failed, WAIT_MS);
  }

  function download() {
    var url = URL.createObjectURL(new Blob([read(KEY)], { type: "application/json" }));
    var link = document.createElement("a");
    link.href = url;
    link.download = "jlm-streets.json";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    say("היומן ירד כקובץ.");
  }

  window.addEventListener("message", function (event) {
    if (event.origin !== siteOrigin || !receiver || event.source !== receiver) return;
    var type = event.data && event.data.type;
    if (type === "jlm-move-ready") {
      var prefs = parse(read(PREFS_KEY)) || {};
      receiver.postMessage({ type: "jlm-move-journal", journal: read(KEY), dailyGoal: prefs.dailyGoal }, siteOrigin);
    } else if (type === "jlm-move-saved") {
      window.clearTimeout(timer);
      try {
        window.localStorage.setItem(MOVED_KEY, new Date().toISOString());
      } catch (error) { /* בלי הסימון הדף פשוט יציע שוב להעביר */ }
      byId("journal-text").textContent = describe(parse(read(KEY)));
      say("היומן הועבר. אפשר להמשיך בלשונית של הכתובת החדשה ולסגור את הדף הזה.");
    } else if (type === "jlm-move-failed") {
      failed();
    }
  });

  var saved = read(KEY);
  var journal = parse(saved);
  var empty = journal && !count(journal.visited) && !count(journal.custom) && !count(journal.deleted) && !count(journal.manualCompletions);
  if (!saved || empty) {
    window.location.replace(sameThere());
    return;
  }

  byId("journal-text").textContent = describe(journal);
  byId("move").hidden = !journal;
  byId("move").addEventListener("click", move);
  byId("download").addEventListener("click", download);
  byId("journal").hidden = false;
})();
