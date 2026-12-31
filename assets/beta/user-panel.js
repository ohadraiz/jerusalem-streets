/**
 * הכניסה לפי שם משתמש: תיבה אחת, בדף הבית ובהגדרות של היומן (user.js מחזיק את הנתונים).
 *
 * <div data-user-panel="app.html"> בדף: אחרי הכניסה עוברים לכתובת הזאת. ריק = נשארים בדף, שנטען מחדש.
 * <span data-user-title="הרחובות של "> : הכותרת מתחלפת לשם המשתמש, אם יש כזה.
 */
(function () {
  "use strict";
  var User = window.JLMUser;
  if (!User) return;

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }
  function button(className, text, action) {
    var element = node("button", className, text);
    element.type = "button";
    element.addEventListener("click", action);
    return element;
  }
  function streets(count) {
    return count === null ? "" : count === 0 ? "יומן ריק" : count === 1 ? "רחוב אחד" : count.toLocaleString("he-IL") + " רחובות";
  }
  function label(user) { return user.name || "היומן בלי שם"; }

  function panel(host) {
    var target = host.dataset.userPanel;
    var status = node("p", "users__status");
    status.setAttribute("role", "status");
    var box = node("div", "users__box");
    host.classList.add("users");
    host.replaceChildren(box, status);
    host.hidden = false;

    function go() {
      if (target) window.location.href = target;
      else window.location.reload();
    }
    function say(text) { status.textContent = text; }

    function submit(name, mine) {
      var result = User.enter(name, mine);
      if (result.status === "ok") return go();
      if (result.status === "ask") return ask(name, result.visits);
      say(result.status === "empty" ? "כתבו שם כדי להיכנס." : "אין מקום לשמור בדפדפן הזה. אם אתם בגלישה פרטית, נסו בחלון רגיל.");
    }

    /** שם חדש, ובמכשיר כבר יש יומן שלא שייך לאף שם */
    function ask(name, count) {
      var question = node("p", "users__question", "במכשיר הזה כבר יש יומן" + (count ? " עם " + streets(count) : "") + ". הוא שלך, " + name + "?");
      question.tabIndex = -1;
      var actions = node("div", "users__row");
      actions.append(
        button("users__button users__button--main", "כן, זה היומן שלי", function () { submit(name, true); }),
        button("users__button", "לא, יומן חדש", function () { submit(name, false); }),
        button("users__button", "חזרה", function () { draw(); box.querySelector("input").focus(); })
      );
      box.replaceChildren(question, actions);
      say("");
      question.focus();
    }

    function entryForm(first) {
      var form = node("form", "users__form");
      var field = node("label", "users__field", first ? "שם משתמש" : "שם אחר");
      var input = node("input");
      input.type = "text";
      input.maxLength = User.MAX_NAME;
      input.autocomplete = "off";
      input.setAttribute("enterkeyhint", "go");
      field.append(input);
      var send = node("button", "users__button" + (first ? " users__button--main" : ""), "כניסה");
      send.type = "submit";
      form.append(field, send);
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        submit(input.value);
        if (status.textContent) input.focus();
      });
      return form;
    }

    function manage(user) {
      var details = node("details", "users__manage");
      details.append(node("summary", "", "שינוי שם" + (user.id ? " או מחיקה" : "")));
      var form = node("form", "users__form");
      var field = node("label", "users__field", "שם חדש");
      var input = node("input");
      input.type = "text";
      input.maxLength = User.MAX_NAME;
      input.autocomplete = "off";
      input.value = user.name;
      field.append(input);
      var save = node("button", "users__button", "שמירת השם");
      save.type = "submit";
      form.append(field, save);
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (User.rename(user.id, input.value)) window.location.reload();
        else say("אי אפשר לשמור את השם: הוא ריק, או ששמו של משתמש אחר זהה.");
      });
      details.append(form);
      if (user.id) {
        details.append(button("users__button users__button--danger", "מחיקת " + user.name, function () {
          if (!window.confirm("למחוק את " + user.name + "?\n\nהיומן" + (user.visits === null ? "" : " (" + streets(user.visits) + ")") + ", התמונות והמסלולים של השם הזה יימחקו מהמכשיר. אי אפשר לשחזר אותם בלי קובץ גיבוי.")) return;
          User.remove(user.id).then(function (done) {
            if (done) window.location.reload();
            else say("המחיקה לא הצליחה.");
          });
        }));
      }
      return details;
    }

    function draw() {
      var users = User.list();
      var named = users.filter(function (user) { return user.name; });
      var current = users.find(function (user) { return user.current; });
      box.replaceChildren();

      if (!named.length) {
        box.append(node("h2", "users__title", "כניסה לפי שם משתמש"),
          node("p", "users__note", "לכל שם יש יומן, תמונות והגדרות משלו במכשיר הזה. בלי סיסמה, והכול נשאר אצלכם."),
          entryForm(true));
        return;
      }

      box.append(node("h2", "users__title", current && current.name ? "שלום, " + current.name : "מי יוצא להליכה?"));
      var others = users.filter(function (user) { return target ? true : !user.current; });
      if (others.length) {
        var row = node("div", "users__row");
        others.forEach(function (user) {
          var pick = button("users__pick" + (user.current ? " is-current" : ""), "", function () {
            if (User.choose(user.id)) go();
            else say("אין מקום לשמור בדפדפן הזה.");
          });
          pick.append(node("strong", "", label(user)), node("span", "", streets(user.visits)));
          row.append(pick);
        });
        box.append(node("p", "users__note", target ? "בחרו שם, והיומן שלו ייפתח:" : "מעבר למשתמש אחר:"));
        box.append(row);
      }
      box.append(entryForm(false));
      if (current && current.name) box.append(manage(current));
    }

    draw();
  }

  if (User.name) {
    document.querySelectorAll("[data-user-title]").forEach(function (title) { title.textContent = title.dataset.userTitle + User.name; });
  }
  document.querySelectorAll("[data-user-panel]").forEach(panel);
})();
