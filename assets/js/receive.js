/**
 * קבלת היומן מהכתובת הישנה של האתר (receive.html).
 *
 * הדפדפן שומר את היומן לפי כתובת, ולכן דף המעבר בכתובת הישנה (tools/moved/move.js) פותח את
 * הדף הזה ומוסר לו את היומן ישירות, מלשונית ללשונית. הוא לא עובר דרך שרת ולא נרשם בכתובת.
 */
(function () {
  "use strict";

  /* רק משם מקבלים יומן. הכתובת הזאת קבועה, גם אחרי שהאתר עובר. */
  var OLD_ORIGIN = "https://ohadraiz.github.io";
  var WAIT_MS = 15000;

  var status = document.getElementById("receive-status");
  var help = document.getElementById("receive-help");
  var sender = window.opener;
  var received = false;

  function show(text, needsHelp) {
    status.textContent = text;
    help.hidden = !needsHelp;
  }

  function answer(type) {
    sender.postMessage({ type: type }, OLD_ORIGIN);
  }

  function missing() {
    show("היומן לא הגיע. בכתובת הישנה שום דבר לא השתנה.", true);
  }

  if (!sender) {
    missing();
    return;
  }

  var timer = window.setTimeout(missing, WAIT_MS);

  window.addEventListener("message", function (event) {
    var data = event.data;
    if (event.origin !== OLD_ORIGIN || event.source !== sender || received) return;
    if (!data || data.type !== "jlm-move-journal" || typeof data.journal !== "string") return;
    received = true;
    window.clearTimeout(timer);

    var journal = window.JLMStore.adopt(data.journal);
    if (!journal) {
      show("לא הצלחנו לשמור את היומן בדפדפן הזה. בכתובת הישנה שום דבר לא השתנה.", true);
      answer("jlm-move-failed");
      return;
    }
    if (data.dailyGoal && window.JLMPrefs.get("dailyGoal", null) === null) {
      window.JLMPrefs.set("dailyGoal", data.dailyGoal);
    }
    var visits = Object.keys(journal.visited).length;
    show("היומן הגיע ונשמר. יש בו עכשיו " + (visits === 1 ? "ביקור אחד" : visits.toLocaleString("he-IL") + " ביקורים") + ".");
    answer("jlm-move-saved");
  });

  answer("jlm-move-ready");
})();
