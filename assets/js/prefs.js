/**
 * העדפות תצוגה קטנות של המכשיר (שכבת מבנים, מקום אחרון במפה, יעד יומי, מועד הגיבוי).
 * נשמרות במפתח נפרד מהיומן: סכמת הביקורים לא משתנה, וההעדפות אינן חלק מקובץ הגיבוי.
 */
(function () {
  "use strict";
  var KEY = (window.JLM_BETA ? "jlm-street-journal-beta" : "jlm-street-journal") + "-prefs-v1";
  if (window.JLMUser) KEY = window.JLMUser.scope(KEY); // לכל משתמש העדפות משלו

  function read() {
    try {
      var value = JSON.parse(window.localStorage.getItem(KEY) || "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch (error) {
      return {};
    }
  }

  window.JLMPrefs = {
    KEY: KEY,
    get: function (name, fallback) {
      var all = read();
      return Object.prototype.hasOwnProperty.call(all, name) ? all[name] : fallback;
    },
    set: function (name, value) {
      var all = read(); // קוראים מחדש בכל פעם, כדי לא לדרוס העדפה מלשונית אחרת
      all[name] = value;
      try {
        window.localStorage.setItem(KEY, JSON.stringify(all));
        return true;
      } catch (error) {
        return false; // בלי אחסון ההעדפה פשוט לא תיזכר
      }
    }
  };
})();
