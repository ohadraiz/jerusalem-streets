/**
 * רישום Service Worker — "רחובות ירושלים".
 *
 * רק ב-HTTPS או ב-localhost. ב-`file://` אין רישום כלל (אין הקשר מאובטח),
 * והאפליקציה עובדת במלואה גם כך.
 *
 * הרישום נכשל אינו מפיל דבר: האפליקציה עובדת גם בלי Service Worker.
 */
(function () {
  "use strict";

  // סביבת הבטא: בלי Service Worker — כדי שכל בדיקה תיטען תמיד מהרשת, בלי מטמון ישן.
  if (window.JLM_BETA) return;

  if (!("serviceWorker" in navigator)) return;

  var protocol = window.location.protocol;
  if (protocol !== "https:" && protocol !== "http:") return; // file:// — לא נרשמים

  function register() {
    navigator.serviceWorker.register("sw.js").catch(function () {
      /* שקט: אין SW = אין עבודה במצב לא מקוון, והכול עובד */
    });
    saveFacts();
    /* גרסה חדשה נכנסה לפעולה: מעכשיו מבקשים ממנה */
    navigator.serviceWorker.addEventListener("controllerchange", saveFacts);
  }

  /* קובצי "הידעת?" יורדים ברקע אחרי שהאתר מותקן, מנה אחר מנה, כל עוד יש התקדמות.
     מה שלא הספיק לרדת ימשיך בביקור הבא. */
  var latest = 0;
  function saveFacts() {
    var turn = latest += 1;
    var before = Infinity;
    function ask() {
      navigator.serviceWorker.ready.then(function (registration) {
        var channel = new MessageChannel();
        channel.port1.onmessage = function (event) {
          var left = event.data.left;
          if (turn !== latest || !left || left >= before) return;
          before = left;
          ask();
        };
        registration.active.postMessage({ type: "save-facts" }, [channel.port2]);
      }).catch(function () { /* העובדות עדיין נפתחות מהרשת */ });
    }
    ask();
  }

  if (document.readyState === "complete") {
    register();
  } else {
    window.addEventListener("load", register);
  }
})();
