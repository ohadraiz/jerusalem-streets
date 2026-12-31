/**
 * חלונית "המקומות שלי": הרשימה, והטופס שמוסיף או עורך מקום.
 *
 * בוחרים מקום בכתובת, בנגיעה במפה, במרכז המפה או במיקום הנוכחי, ואפשר לגרור את הסימן. חיפוש הכתובת
 * (address-search.js) פועל כולו במכשיר. map-tools.js טוען את הקובץ הזה רק כשפותחים את הכלי.
 */
window.JLMPlacesPanel = function (kit) {
  "use strict";

  var Places = window.JLMPlaces;
  var Address = window.JLMAddress;
  var Geo = window.JLMStreetGeo;
  var node = kit.node;
  var TITLE = "המקומות שלי";
  var NEAR_M = 150;
  var PHONE_WIDTH = 620; // כמו ב-extras.css
  var KEYBOARD_ROOM = 520; // פחות מזה בגובה: המקלדת פתוחה

  var finder = null;
  var form = null; // { id, kind, name, named, point, address, marker, ... } כל עוד הטופס פתוח
  var removed = null;

  function button(className, text, onClick) {
    var element = node("button", className, text);
    element.type = "button";
    element.addEventListener("click", onClick);
    return element;
  }

  function withIcon(element, kind) {
    element.insertAdjacentHTML("afterbegin", Places.icon(kind));
    return element;
  }

  /* ---------- הרשימה ---------- */

  /** current: המקום שנגעו בו במפה. note: מה קרה עכשיו */
  function showList(current, note) {
    var places = Places.list();
    var body = node("div", "places");
    if (note) {
      var status = node("div", "places__done");
      status.append(node("span", "", note));
      if (removed) status.append(button("btn btn--small", "החזרה", function () {
        var place = removed;
        var back = Places.save(place).status === "ok";
        if (back) removed = null;
        showList(place.id, back ? "חזר למפה: " + place.name + "." : "ההחזרה נכשלה. אולי נגמר המקום במכשיר.");
      }));
      body.append(status);
    }
    var list = node("ul", "map-panel__list");
    places.forEach(function (place) {
      var item = node("li", "map-panel__row places__row" + (place.id === current ? " is-current" : ""));
      var show = button("map-panel__name", undefined, function () { kit.fit([[place.lat, place.lng]]); });
      show.append(node("strong", "", place.name), node("span", "", place.address));
      show.setAttribute("aria-label", "הצגת " + place.name + " במפה" + (place.address ? ": " + place.address : ""));
      var edit = button("map-panel__mark", "עריכה", function () { showForm(place); });
      edit.setAttribute("aria-label", "עריכת " + place.name);
      var walk = button("map-panel__mark", "הליכה", function () { kit.walkFrom(place); });
      walk.setAttribute("aria-label", "הליכה שמתחילה כאן: " + place.name);
      item.append(withIcon(node("span", "places__icon"), place.kind), show, walk, edit);
      list.append(item);
    });
    if (places.length) body.append(list);

    var actions = node("div", "map-panel__actions");
    ["home", "work", "other"].forEach(function (kind) {
      if (kind !== "other" && places.some(function (place) { return place.kind === kind; })) return;
      var text = kind === "other" ? "הוספת מקום" : kind === "home" ? "הוספת הבית" : "הוספת העבודה";
      actions.append(withIcon(button("btn btn--small places__add", text, function () { showForm({ kind: kind }); }), kind));
    });
    body.append(actions, node("p", "plan__source", "המקומות נשמרים רק במכשיר הזה. הם לא נשלחים לשום מקום, וגם לא נכנסים לקובץ הגיבוי."));

    kit.openPanel({
      kind: "places", title: TITLE, body: body, rows: [], focus: true, onClose: closed,
      note: places.length ? "" : "סמנו במפה את הבית, את העבודה וכל מקום אחר, לפי כתובת או בנגיעה במפה."
    });
    endForm();
    var row = body.querySelector(".is-current");
    if (row) {
      row.scrollIntoView({ block: "nearest" });
      row.querySelector(".map-panel__name").focus({ preventScroll: true });
    }
    if (note) kit.say(note);
  }

  /* ---------- הטופס ---------- */

  function field(label, control) {
    var box = node("label", "places__field");
    box.append(node("span", "plan__label", label), control);
    return box;
  }

  function textInput(type, max) {
    var input = node("input");
    input.type = type;
    input.maxLength = max;
    input.autocomplete = "off";
    return input;
  }

  /** place: מקום קיים לעריכה, או רק { kind } למקום חדש */
  function showForm(place) {
    endForm();
    removed = null;
    form = { id: place.id || "", kind: place.kind, named: !!place.id && place.name !== Places.kind(place.kind)[2], point: null, address: "" };
    var mine = form;
    var body = node("form", "places plan");
    body.noValidate = true;

    mine.search = textInput("search", 80);
    mine.search.placeholder = "למשל: יפו 23";
    mine.results = node("ul", "places__results");
    mine.search.addEventListener("input", suggest);
    mine.search.addEventListener("keydown", function (event) {
      if (event.key !== "Enter") return;
      event.preventDefault(); // Enter בוחר את הכתובת הראשונה, ולא שומר טופס חצי ריק
      var first = mine.results.querySelector("button");
      if (first) first.click();
    });
    var spots = node("div", "plan__group");
    spots.append(
      button("btn btn--small", "המיקום שלי", fromHere),
      button("btn btn--small", "מרכז המפה", function () { choose(kit.visibleCenter()); })
    );
    mine.status = node("p", "map-panel__note places__status");
    mine.status.setAttribute("role", "status");

    var kinds = node("div", "places__kinds");
    kinds.setAttribute("role", "group");
    kinds.setAttribute("aria-label", "סוג המקום");
    Places.KINDS.forEach(function (item) {
      var option = withIcon(button("places__kind", item[1], function () { setKind(item[0]); }), item[0]);
      option.dataset.kind = item[0];
      kinds.append(option);
    });
    mine.kinds = kinds;
    mine.name = textInput("text", Places.MAX_TEXT);
    mine.name.placeholder = "למשל: סבתא, הבריכה";
    mine.name.addEventListener("input", function () { form.named = !!mine.name.value.trim(); drawDraft(); });
    mine.name.value = place.name || "";

    var actions = node("div", "map-panel__actions places__save");
    var save = node("button", "btn btn--primary", "שמירה");
    save.type = "submit";
    actions.append(save, button("btn", "ביטול", function () { showList(mine.id); }));
    if (mine.id) actions.append(button("btn places__remove", "מחיקה", function () { remove(place); }));

    var kindBox = node("div", "plan__field");
    kindBox.append(node("p", "plan__label", "סוג"), kinds);
    body.append(field("כתובת", mine.search), mine.results, spots, mine.status, field("שם", mine.name), kindBox, actions);
    body.addEventListener("submit", function (event) { event.preventDefault(); submit(); });

    kit.openPanel({ kind: "places", title: mine.id ? "עריכת " + place.name : "מקום חדש", body: body, rows: [], focus: true, onClose: closed });
    mine.root = body.closest(".map-panel");
    watchKeyboard(true);
    setKind(form.kind);
    if (mine.id) {
      Places.hide(mine.id);
      choose(place, place.address);
    } else {
      tell("כתבו כתובת, או געו במפה במקום הנכון.");
    }
    kit.map.getContainer().classList.add("is-picking");
    loadFinder();
  }

  /* ---------- מקלדת בטלפון ---------- */

  /**
   * המקלדת מכסה בערך חצי מסך, והכתובות המוצעות נדחקו אל מחוץ לחלונית. כל עוד היא פתוחה החלונית
   * תופסת את כל מה שנשאר. באנדרואיד הדף עצמו מתקצר, ובאייפון רק החלק הנראה שלו (visualViewport).
   * נקרא רק כשהגובה משתנה ולא כשהפוקוס זז, כדי שהכתובת לא תברח מתחת לאצבע באמצע נגיעה.
   */
  function fitKeyboard() {
    var view = window.visualViewport;
    var root = form && form.root;
    if (!view || !root) return;
    var typing = view.width <= PHONE_WIDTH && view.height < KEYBOARD_ROOM && view.scale < 1.05 && root.contains(document.activeElement);
    root.classList.toggle("is-typing", typing);
    root.style.top = typing ? Math.round(view.offsetTop) + 6 + "px" : "";
    root.style.bottom = typing ? Math.max(0, Math.round(window.innerHeight - view.offsetTop - view.height)) + "px" : "";
  }

  function watchKeyboard(on) {
    if (!window.visualViewport) return;
    ["resize", "scroll"].forEach(function (type) { window.visualViewport[on ? "addEventListener" : "removeEventListener"](type, fitKeyboard); });
  }

  /** מראה את הנקודה שנבחרה. במגע סוגרים קודם את המקלדת, וממקמים שוב אחרי שהמפה חזרה לגודלה */
  function reveal() {
    var mine = form;
    function show() { if (mine === form && form.point) kit.fit([[form.point.lat, form.point.lng]]); }
    if (!mine.root.classList.contains("is-typing")) {
      show();
      if (mine.root.contains(document.activeElement)) return;
      return mine.search.focus({ preventScroll: true }); // הכפתור של הכתובת כבר לא קיים
    }
    var timer = 0;
    function later() {
      window.clearTimeout(timer);
      timer = window.setTimeout(function () {
        window.removeEventListener("resize", later);
        window.visualViewport.removeEventListener("resize", later);
        fitKeyboard();
        show();
      }, 250);
    }
    window.addEventListener("resize", later);
    window.visualViewport.addEventListener("resize", later);
    mine.root.scrollTop = 0;
    mine.root.querySelector(".map-panel__title").focus({ preventScroll: true });
    window.setTimeout(later, 400); // גם אם הגובה לא השתנה
  }

  function setKind(kind) {
    form.kind = kind;
    form.kinds.querySelectorAll("button").forEach(function (option) { option.setAttribute("aria-pressed", option.dataset.kind === kind ? "true" : "false"); });
    /* הבית והעבודה מקבלים שם מוכן, כל עוד לא כתבו שם אחר. למקום אחר צריך שם משלו. */
    if (!form.named) form.name.value = Places.kind(kind)[2];
    drawDraft();
  }

  function tell(text) { form.status.textContent = text; }

  /** בוחר נקודה. address: התיאור שלה; בלי תיאור מחפשים רחוב קרוב */
  function choose(point, address, more) {
    form.point = { lat: point.lat, lng: point.lng };
    form.address = address || nearText(form.point);
    tell("המקום: " + form.address + ". " + (more || "") + "אפשר לתקן בגרירת הסימן או בנגיעה במפה.");
    drawDraft();
  }

  function nearText(point) {
    var near = Geo.nearest(kit.streets(), point.lat, point.lng, { limit: 1, within: NEAR_M })[0];
    return near ? "ליד " + near.street.name : "נקודה במפה";
  }

  function drawDraft() {
    if (!form || !form.point) return;
    var icon = Places.pin({ kind: form.kind, name: form.name.value.trim() }, true);
    if (form.marker) {
      form.marker.setLatLng(form.point).setIcon(icon);
      return;
    }
    form.marker = window.L.marker(form.point, { icon: icon, draggable: true, autoPan: true, keyboard: false, zIndexOffset: 1000, title: "" }).addTo(kit.map);
    form.marker.on("dragend", function (event) { choose(event.target.getLatLng()); });
  }

  function fromHere() {
    var here = kit.here();
    if (here) return arrive(here);
    if (!navigator.geolocation) return tell("הדפדפן הזה לא מאפשר לאתר מיקום.");
    tell("מאתרים את המיקום שלכם…");
    var mine = form;
    navigator.geolocation.getCurrentPosition(function (position) {
      if (mine === form) arrive({ lat: position.coords.latitude, lng: position.coords.longitude });
    }, function () {
      if (mine === form) tell("לא הצלחנו למצוא את המיקום. אפשר לכתוב כתובת, או לגעת במפה.");
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  }

  function arrive(point) {
    choose(point);
    kit.fit([[point.lat, point.lng]]);
  }

  /* ---------- כתובת ---------- */

  function loadFinder() {
    if (finder) return;
    finder = Address.create(kit.streets(), null); // עד שמספרי הבתים מגיעים, ואם הם לא מגיעים, מחפשים לפי רחוב
    fetch("data/addresses.json").then(function (response) {
      if (!response.ok) throw new Error(String(response.status));
      return response.json();
    }).then(function (addresses) {
      finder = Address.create(kit.streets(), addresses);
      if (form && form.search.value) suggest();
    }).catch(function () {
      if (form) form.offline = true;
      finder = null; // ננסה שוב בפתיחה הבאה של הטופס
    });
  }

  function detail(hit) {
    var note = !hit.number || hit.quality === "exact" ? ""
      : hit.quality === "near" ? "מספר " + hit.number + " לא רשום. הכי קרוב: " + hit.near
      : "מספר " + hit.number + " לא רשום. הסימן יהיה באמצע הרחוב";
    return [hit.street.area, note].filter(Boolean).join(" · ");
  }

  function suggest() {
    var text = form.search.value.trim();
    var hits = (finder || Address.create(kit.streets(), null)).search(text, 4);
    form.results.replaceChildren();
    hits.forEach(function (hit) {
      var title = hit.street.name + (hit.number ? " " + hit.number : "");
      var pick = button("map-panel__name", undefined, function () {
        form.search.value = title;
        form.results.replaceChildren();
        choose(hit, title, hit.quality === "exact" ? "" : hit.quality === "near" ? "הסימן ליד מספר " + hit.near + ", כי " + hit.number + " לא רשום. "
          : hit.number ? "הסימן באמצע הרחוב, כי מספר " + hit.number + " לא רשום. " : "הסימן באמצע הרחוב. ");
        reveal();
      });
      pick.append(node("strong", "", title), node("span", "", detail(hit)));
      var item = node("li");
      item.append(pick);
      form.results.append(item);
    });
    if (text.length > 1) kit.say(hits.length ? (hits.length === 1 ? "נמצאה כתובת אחת." : "נמצאו " + hits.length + " כתובות.") : "הכתובת לא נמצאה.");
    if (text.length > 1 && !hits.length) form.results.append(node("li", "map-panel__note", "לא מצאנו רחוב כזה ביומן. אפשר לגעת במקום הנכון במפה."));
    else if (hits.length && form.offline) form.results.append(node("li", "map-panel__note", "מספרי הבתים לא נטענו, כי אין חיבור לאינטרנט."));
  }

  /* ---------- שמירה ומחיקה ---------- */

  function submit() {
    if (!form.point) {
      tell("עוד לא נבחר מקום. כתבו כתובת ובחרו אותה מהרשימה, או געו במפה.");
      return form.search.focus();
    }
    var name = form.name.value.trim();
    if (!name) {
      tell("חסר שם למקום.");
      return form.name.focus();
    }
    var done = Places.save({ id: form.id, kind: form.kind, name: name, address: form.address, lat: form.point.lat, lng: form.point.lng });
    if (done.status === "ok") return showList(done.place.id, "נשמר: " + done.place.name + ".");
    tell(done.status === "many" ? "אפשר לשמור עד " + Places.MAX + " מקומות." : "השמירה נכשלה. אולי נגמר המקום במכשיר, או שזה חלון פרטי.");
  }

  function remove(place) {
    if (!Places.remove(place.id)) return tell("המחיקה נכשלה. נסו שוב.");
    removed = place;
    showList("", "נמחק: " + place.name + ".");
  }

  function endForm() {
    if (!form) return;
    if (form.marker) form.marker.remove();
    watchKeyboard(false);
    if (form.root) {
      form.root.classList.remove("is-typing");
      form.root.style.top = form.root.style.bottom = "";
    }
    form = null;
    Places.hide("");
    kit.map.getContainer().classList.remove("is-picking");
  }

  function closed() {
    endForm();
    removed = null;
  }

  /* ---------- מה ש-map-tools.js קורא לו ---------- */

  return {
    /** id: מקום שנגעו בו במפה. בלי id הכפתור פותח וסוגר */
    open: function (id) {
      if (!id && kit.isOpen("places")) return kit.close(true);
      if (id && form) return; // עורכים עכשיו מקום אחר
      showList(id);
    },
    picking: function () { return !!form; },
    pick: function (latlng) { if (form) choose(latlng); }
  };
};
