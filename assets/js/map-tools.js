/**
 * כלי המפה: תלת־ממד, המיקום שלי, המקומות שלי, תכנון הליכה, כל העיר, קנה מידה, שם רחוב בריחוף,
 * זכירת המקום האחרון, ותוספות לכרטיס הרחוב.
 *
 * נטען אחרי map.js ומתחבר כשהוא מכריז "jlm-map-ready". בלי Leaflet (מפת הגיבוי) הכלים לא מוצגים.
 * המיקום של המשתמש נשאר בזיכרון של הדף בלבד: הוא לא נשמר ולא נשלח לשום מקום.
 */
(function () {
  "use strict";

  var API = window.JLMAPI;
  var Geo = window.JLMStreetGeo;
  var Prefs = window.JLMPrefs;
  var Buildings = window.JLMBuildings;
  var Fog = window.JLMFog;
  var Places = window.JLMPlaces;
  if (!API || !Geo || !Prefs) return;

  var CITY_ZOOM = 12;
  var CLOSE_ZOOM = 17;
  var NEAR_M = 400;
  var AWAY_M = 25000; // רחוק מזה ממרכז העיר — המיקום לא רלוונטי למפה
  var MOVED_M = 25;
  var PRIVATE_M = 500; // מפה שמרכזה קרוב כל כך למיקום המשתמש לא נזכרת, כי היא מגלה אותו

  var ICONS = {
    buildings: '<path d="M12 2.8 20.5 7.4v9.2L12 21.2 3.5 16.6V7.4z"/><path d="M3.5 7.4 12 12l8.5-4.6M12 12v9.2"/>',
    locate: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/>',
    places: '<path d="M12 21.5c4.2-4.8 6.5-8.4 6.5-11.5a6.5 6.5 0 0 0-13 0c0 3.1 2.3 6.7 6.5 11.5z"/><circle cx="12" cy="10" r="2.3"/>',
    walk: '<circle cx="6" cy="18" r="2.6"/><circle cx="18" cy="6" r="2.6"/><path d="M8.6 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.4"/>',
    fog: '<path d="M7 14.5a4 4 0 1 1 .8-7.9 5 5 0 0 1 9.4 1.6 3.2 3.2 0 0 1-.4 6.3zM5 18h9M17 18h2M9 21h8"/>',
    city: '<path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5"/>'
  };

  var map = null;
  var el = { wrap: document.getElementById("map-section"), canvas: document.getElementById("map-canvas"), status: document.getElementById("map-status") };
  var geometry = null;
  var panel = null;
  var tools = {};

  /* ---------- עזרים ---------- */

  function geometryById() {
    if (!geometry) {
      geometry = Object.create(null);
      ((window.JLM_GEO && window.JLM_GEO.streets) || []).forEach(function (street) { geometry[street.id] = street; });
    }
    return geometry;
  }

  /** רחובות הרשימה עם הקווים שלהם. רחוב שהוסף ידנית הוא בלי מיקום ולכן לא נכלל. */
  function locatedStreets() {
    var byId = geometryById();
    return API.getStreets().map(function (street) {
      var geo = byId[street.id];
      return geo && { id: street.id, name: street.name, area: street.area, lat: geo.lat, lng: geo.lng, paths: geo.paths };
    }).filter(function (street) { return street && isFinite(street.lat) && isFinite(street.lng); });
  }

  function pending(streets) {
    return streets.filter(function (street) { return !API.isVisited(street.id); });
  }

  function say(text) {
    if (!el.status) return;
    el.status.textContent = "";
    window.setTimeout(function () { el.status.textContent = text; }, 30);
  }

  function calm() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function showStreet(id) {
    if (window.JLMMap) window.JLMMap.zoomToStreet(id, CLOSE_ZOOM);
  }

  /* ---------- כפתורי המפה ---------- */

  function buildTools() {
    var bar = node("div", "map-tools");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "כלי המפה");
    [
      ["buildings", "מבנים בתלת־ממד", toggleBuildings, "b"],
      ["locate", "המיקום שלי", toggleLocate, "g"],
      ["places", "המקומות שלי", function () { openPlaces(); }, "h"],
      ["walk", "תכנון הליכה", function () { plan(); }, "w"],
      ["fog", "ערפל: רק מה שגיליתם", toggleFog, "f"],
      ["city", "הצגת כל העיר", showCity, "c"]
    ].forEach(function (item) {
      var button = node("button", "map-tools__button");
      button.type = "button";
      button.id = "map-tool-" + item[0];
      button.title = item[1];
      button.setAttribute("aria-label", item[1]);
      button.setAttribute("aria-keyshortcuts", item[3]);
      button.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS[item[0]] + "</svg>";
      button.addEventListener("click", item[2]);
      bar.appendChild(button);
      tools[item[0]] = button;
    });
    tools.locate.setAttribute("aria-pressed", "false");
    el.wrap.appendChild(bar);
  }

  var SHORTCUTS = { KeyB: "buildings", KeyG: "locate", KeyH: "places", KeyW: "walk", KeyF: "fog", KeyC: "city" };
  document.addEventListener("keydown", function (event) {
    var target = event.target;
    if (!map || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    if (document.querySelector('.map-review-backdrop, .dyk-modal:not([hidden]), #info-drawer:not([hidden]), dialog[open]')) return;
    var tool = tools[SHORTCUTS[event.code]];
    if (!tool && event.code !== "KeyP") return;
    event.preventDefault();
    if (tool) tool.click(); else plan("route");
  });

  /* ---------- תלת־ממד ---------- */

  function syncBuildings() {
    var state = Buildings.state();
    tools.buildings.hidden = !state.available;
    tools.buildings.setAttribute("aria-pressed", state.enabled ? "true" : "false");
    /* ההבהרה מוצגת בדיוק כשמבנים מוצגים */
    var note = document.getElementById("map-heights-note");
    if (note) note.hidden = !(state.available && state.enabled && state.close);
  }

  function toggleBuildings() {
    var state = Buildings.state();
    /* ממבט רחוק המבנים זעירים ולא מוצגים. לחיצה מקרבת אליהם במקום לכבות שכבה שממילא לא רואים. */
    if (!state.close) {
      Buildings.setEnabled(true);
      Prefs.set("buildings", true);
      map.flyTo(visibleCenter(), CLOSE_ZOOM, { animate: !calm(), duration: 0.9 });
      say("מתקרבים כדי להציג מבנים בתלת־ממד. הגובה ברוב המבנים משוער.");
      return;
    }
    Buildings.setEnabled(!state.enabled);
    Prefs.set("buildings", !state.enabled);
    say(state.enabled ? "שכבת המבנים כבויה." : "מוצגים מבנים בתלת־ממד. מבנים ליד רחוב שביקרתם בו צבועים בכחול.");
  }

  /* ---------- ערפל ---------- */

  function setFog(on) {
    Fog.setEnabled(on);
    tools.fog.setAttribute("aria-pressed", on ? "true" : "false");
  }

  function toggleFog() {
    var on = !Fog.state().enabled;
    setFog(on);
    Prefs.set("fog", on);
    say(on ? "ערפל מכסה את המפה, חוץ מסביב לרחובות שביקרתם בהם." : "הערפל כבוי.");
  }

  /** מרכז החלק הגלוי של המפה — בלי מה שהרשימה מכסה */
  function visibleCenter() {
    return map.containerPointToLatLng(visiblePoint());
  }

  function visiblePoint() {
    var rect = el.canvas.getBoundingClientRect();
    var rail = document.getElementById("rail");
    var x = rect.width / 2;
    var y = rect.height / 2;
    if (rail && !rail.classList.contains("is-closed")) {
      var cover = rail.getBoundingClientRect();
      if (cover.width > rect.width * 0.8) y = Math.max(80, (cover.top - rect.top) / 2 + 50);
      else x = (cover.left - rect.left) / 2;
    }
    return window.L.point(x, y);
  }

  /* ---------- כל העיר ---------- */

  function showCity() {
    var bounds = window.L.latLngBounds(locatedStreets().map(function (street) { return [street.lat, street.lng]; }));
    if (!bounds.isValid()) return;
    /* המרכז מוזז כך שהעיר תופיע בחלק הגלוי ולא מאחורי הרשימה */
    var shift = map.getSize().divideBy(2).subtract(visiblePoint());
    var center = map.unproject(map.project(bounds.getCenter(), CITY_ZOOM).add(shift), CITY_ZOOM);
    map.flyTo(center, CITY_ZOOM, { animate: !calm(), duration: 0.8 });
    say("מוצגת כל ירושלים.");
  }

  /* ---------- חלונית על המפה: רחובות קרובים או תכנון הליכה ---------- */

  function closePanel(restoreFocus) {
    if (!panel) return;
    var old = panel;
    panel = null;
    old.root.remove();
    if (old.onClose) old.onClose();
    /* כרטיס רחוב יכול להתחלף בזמן שהחלונית פתוחה, ואז הכפתור שפתח אותה כבר לא קיים */
    if (restoreFocus && old.opener) (old.opener.isConnected ? old.opener : tools.walk).focus();
  }

  function openPanel(options) {
    var reuse = panel && panel.kind === options.kind;
    var hadFocus = panel && panel.root.contains(document.activeElement);
    if (!reuse) closePanel(false);
    var root = reuse ? panel.root : node("section", "map-panel");
    root.replaceChildren();
    root.setAttribute("aria-labelledby", "map-panel-title");

    var head = node("div", "map-panel__head");
    var title = node("h3", "map-panel__title", options.title);
    title.id = "map-panel-title";
    title.tabIndex = -1;
    var close = node("button", "map-panel__close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "סגירת " + options.title);
    close.addEventListener("click", function () { closePanel(true); });
    head.append(title, close);
    root.append(head);
    if (options.note) root.append(node("p", "map-panel__note", options.note));

    if (options.body) root.append(options.body);
    if (options.rows && options.rows.length) {
      var list = node("ul", "map-panel__list");
      options.rows.forEach(function (row) { list.append(streetRow(row)); });
      root.append(list);
    }
    if (!reuse) {
      root.addEventListener("keydown", function (event) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        closePanel(true);
      });
      /* ליד הרשימה ולא בתוך המפה: בטלפון החלונית מחליפה את הרשימה, והמפה נשארת גלויה מעליה */
      (document.getElementById("main") || el.wrap).append(root);
    }
    panel = { kind: options.kind, root: root, opener: options.opener, onClose: options.onClose };
    if (hadFocus || options.focus) title.focus({ preventScroll: true });
  }

  function streetRow(row) {
    var item = node("li", "map-panel__row");
    item.dataset.id = row.street.id;
    var name = node("button", "map-panel__name");
    name.type = "button";
    name.append(node("strong", "", row.street.name), node("span", "", [row.street.area, row.detail].filter(Boolean).join(" · ")));
    name.setAttribute("aria-label", "הצגת " + row.street.name + " במפה");
    name.addEventListener("click", function () { showStreet(row.street.id); });
    var mark = node("button", "map-panel__mark");
    mark.type = "button";
    mark.addEventListener("click", function () { API.toggle(row.street.id); });
    item.append(name, mark);
    syncRow(item, row.street.name);
    return item;
  }

  function syncRow(item, name) {
    var mark = item.querySelector(".map-panel__mark");
    var on = API.isVisited(item.dataset.id);
    if (name) mark.dataset.name = name;
    mark.textContent = on ? "ביקרתי ✓" : "סמן ביקור";
    mark.setAttribute("aria-pressed", on ? "true" : "false");
    mark.setAttribute("aria-label", (on ? "ביטול סימון הביקור ב" : "סימון ביקור ב") + mark.dataset.name);
  }

  function syncPanelRows() {
    if (panel) Array.prototype.forEach.call(panel.root.querySelectorAll(".map-panel__row"), function (item) { syncRow(item); });
  }

  /* ---------- המיקום שלי ---------- */

  var watchId = null;
  var here = null; // { lat, lng, accuracy } — בזיכרון בלבד
  var lastHere = null; // נשאר עד סגירת הדף, רק כדי לא לשמור את המקום הזה כ"מקום אחרון במפה"
  var hereLayers = null;
  var listedAt = null;

  function stopLocate(message) {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    here = null;
    listedAt = null;
    if (hereLayers) hereLayers.remove();
    hereLayers = null;
    tools.locate.setAttribute("aria-pressed", "false");
    tools.locate.classList.remove("is-busy");
    if (panel && panel.kind === "near") closePanel(false);
    if (message) say(message);
  }

  function locateError(error) {
    var text = error && error.code === 1
      ? "אין הרשאה למיקום. אפשר לאשר אותה בהגדרות האתר בדפדפן."
      : error && error.code === 3 ? "איתור המיקום נמשך יותר מדי זמן. נסו שוב תחת כיפת השמיים." : "לא הצלחנו למצוא את המיקום כרגע.";
    if (here) return; // כבר יש מיקום; תקלה רגעית לא מוחקת אותו
    stopLocate();
    openPanel({ kind: "message", title: "המיקום שלי", note: text, rows: [], opener: tools.locate, focus: true });
  }

  function toggleLocate() {
    if (watchId !== null) return stopLocate("המיקום הוסר מהמפה.");
    if (!navigator.geolocation) return locateError(null);
    tools.locate.setAttribute("aria-pressed", "true");
    tools.locate.classList.add("is-busy");
    say("מאתרים את המיקום שלכם.");
    watchId = navigator.geolocation.watchPosition(onPosition, locateError, { enableHighAccuracy: true, timeout: 20000, maximumAge: 10000 });
  }

  function onPosition(position) {
    var first = !here;
    here = lastHere = { lat: position.coords.latitude, lng: position.coords.longitude, accuracy: position.coords.accuracy || 0 };
    tools.locate.classList.remove("is-busy");
    var project = Geo.projector(31.78, 35.21);
    var fromCenter = project(here.lat, here.lng);
    if (Math.hypot(fromCenter[0], fromCenter[1]) > AWAY_M) {
      stopLocate();
      openPanel({ kind: "message", title: "המיקום שלי", note: "אתם נמצאים כרגע מחוץ לירושלים, ולכן המיקום לא מוצג במפה.", rows: [], opener: tools.locate, focus: true });
      return;
    }
    var point = [here.lat, here.lng];
    if (!hereLayers) {
      hereLayers = window.L.layerGroup([
        window.L.circle(point, { radius: here.accuracy, weight: 1, color: "#1849c6", opacity: 0.5, fillColor: "#1849c6", fillOpacity: 0.12, interactive: false }),
        window.L.marker(point, { interactive: false, keyboard: false, icon: window.L.divIcon({ className: "map-here", iconSize: [20, 20] }) })
      ]).addTo(map);
    } else {
      hereLayers.eachLayer(function (layer) {
        layer.setLatLng(point);
        if (layer.setRadius) layer.setRadius(here.accuracy);
      });
    }
    if (first) document.dispatchEvent(new CustomEvent("jlm-location")); // מיון "הקרובים אליי" מתחיל מכאן
    if (first) map.flyTo(point, Math.max(CLOSE_ZOOM, map.getZoom()), { animate: !calm(), duration: 0.9 });
    /* הרשימה מתחלפת רק אחרי הליכה של ממש, כדי ששורות לא יקפצו מתחת לאצבע */
    if (first || (panel && panel.kind === "near" && listedAt && Geo.distance({ lat: listedAt.lat, lng: listedAt.lng }, here.lat, here.lng) > MOVED_M)) listNearby(first);
  }

  function listNearby(focus) {
    listedAt = here;
    var rows = Geo.nearest(locatedStreets(), here.lat, here.lng, { limit: 4, within: NEAR_M }).map(function (row) {
      return { street: row.street, detail: row.distance < 15 ? "ממש כאן" : Geo.metersText(row.distance) };
    });
    openPanel({
      kind: "near", title: "הרחובות הקרובים אליכם", rows: rows, opener: tools.locate, focus: focus,
      note: rows.length ? "דיוק המיקום: כ־" + Math.max(1, Math.round(here.accuracy)) + " מ׳" : "אין רחוב מהרשימה עד " + NEAR_M + " מ׳ מכם."
    });
    say(rows.length ? "הרחוב הקרוב ביותר: " + rows[0].street.name + "." : "אין רחוב מהרשימה קרוב אליכם.");
  }

  /* ---------- תכנון הליכה (planner.js) ---------- */

  var planner = null;
  var plannerLoading = null;

  /** כלי שיורד רק בשימוש הראשון בו: הקבצים רשומים ב-<template> ב-app.html */
  function loadScripts(templateId) {
    var list = document.getElementById(templateId);
    return Promise.all(Array.prototype.map.call(list ? list.content.querySelectorAll("script") : [], function (source) {
      return new Promise(function (resolve, reject) {
        var script = document.createElement("script");
        script.src = source.getAttribute("src");
        script.async = false;
        script.onload = resolve;
        script.onerror = reject;
        document.body.append(script);
      });
    }));
  }

  function loadPlanner() {
    if (plannerLoading) return plannerLoading;
    plannerLoading = loadScripts("planner-scripts").then(function () {
      planner = window.JLMPlanner({
        map: map, node: node, say: say, openPanel: function (options) { options.opener = options.opener || tools.walk; openPanel(options); },
        close: closePanel, isOpen: function (kind) { return !!panel && panel.kind === kind; },
        here: function () { return here; }, visibleCenter: visibleCenter, fit: fitAbovePanel,
        street: streetById, isVisited: API.isVisited, streetRow: streetRow, places: function () { return Places ? Places.list() : []; }
      });
    });
    plannerLoading.catch(function () { plannerLoading = null; });
    return plannerLoading;
  }

  var listed = null;
  function streetById(id) {
    if (!listed) {
      listed = new Map(locatedStreets().map(function (street) { return [street.id, street]; }));
      window.setTimeout(function () { listed = null; }, 0); // הרשימה יכולה להשתנות: רחוב שהוסר או שוחזר
    }
    return listed.get(id);
  }

  function withPlanner(work) {
    if (planner) return work();
    tools.walk.classList.add("is-busy");
    loadPlanner().then(work, function () {
      openPanel({ kind: "message", title: "תכנון הליכה", note: "הכלי לא נטען. בדקו את החיבור לאינטרנט ונסו שוב.", rows: [], opener: tools.walk, focus: true });
    }).finally(function () { tools.walk.classList.remove("is-busy"); });
  }

  /* ---------- המקומות שלי (places.js, places-panel.js) ---------- */

  var placesPanel = null;
  var placesLoading = null;

  function openPlaces(id) {
    if (placesPanel) return placesPanel.open(id);
    tools.places.classList.add("is-busy");
    placesLoading = placesLoading || loadScripts("places-scripts").then(function () {
      placesPanel = window.JLMPlacesPanel({
        map: map, node: node, say: say, openPanel: function (options) { options.opener = tools.places; openPanel(options); },
        close: closePanel, isOpen: function (kind) { return !!panel && panel.kind === kind; },
        here: function () { return here; }, visibleCenter: visibleCenter, fit: fitAbovePanel, streets: allStreets,
        walkFrom: function (place) { withPlanner(function () { planner.openFrom(place); }); }
      });
    });
    placesLoading.then(function () { placesPanel.open(id); }, function () {
      placesLoading = null;
      openPanel({ kind: "message", title: "המקומות שלי", note: "הכלי לא נטען. בדקו את החיבור לאינטרנט ונסו שוב.", rows: [], opener: tools.places, focus: true });
    }).finally(function () { tools.places.classList.remove("is-busy"); });
  }

  /** כל הרחובות, גם אלה שהוסרו מהרשימה: אפשר לגור גם בהם */
  function allStreets() {
    var byId = geometryById();
    return ((window.JLM_DATA && window.JLM_DATA.streets) || []).filter(function (street) { return byId[street.id]; })
      .map(function (street) { return Object.assign({}, street, { paths: byId[street.id].paths }); });
  }

  /* ---------- ייבוא מסלול מוקלט (gpx-import.js) ---------- */

  var gpxImport = null;
  function bindGpxImport() {
    var button = document.getElementById("gpx-btn");
    var input = document.getElementById("gpx-input");
    if (!button || !input) return;
    button.hidden = false;
    button.addEventListener("click", function () { input.click(); });
    input.addEventListener("change", function () {
      var file = input.files && input.files[0];
      input.value = "";
      if (!file) return;
      document.dispatchEvent(new CustomEvent("jlm-map-navigation")); // סוגר את ההגדרות, שמכסות את המפה
      gpxImport = gpxImport || loadScripts("gpx-scripts").then(function () {
        return window.JLMGpxImport({
          map: map, node: node, say: say, openPanel: function (options) { options.opener = tools.walk; openPanel(options); }, // הכפתור עצמו בחלונית המידע, שנסגרת
          close: closePanel, fit: fitAbovePanel, streets: locatedStreets, isVisited: API.isVisited,
          today: function () { var now = new Date(); return new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
        });
      });
      gpxImport.then(function (tool) { tool.open(file); }, function () {
        gpxImport = null;
        openPanel({ kind: "message", title: "ייבוא מסלול", note: "הכלי לא נטען. בדקו את החיבור לאינטרנט ונסו שוב.", rows: [], opener: tools.walk, focus: true });
      });
    });
  }

  function plan(kind) { withPlanner(function () { planner.open(kind); }); }

  /** כניסה מהגלריה: app.html?trip=<מזהה> */
  function openSavedTrip() {
    var id = new URLSearchParams(window.location.search).get("trip");
    if (!id || !window.JLMAlbum) return;
    window.JLMAlbum.trip(id).catch(function () { return null; }).then(function (trip) {
      if (trip) return withPlanner(function () { planner.showSaved(trip); });
      openPanel({ kind: "message", title: "תכנון הליכה", note: "המסלול הזה לא נמצא באלבום שבמכשיר הזה.", rows: [], opener: tools.walk, focus: true });
    });
  }

  /** ממקם את הדרך בחלק המפה שהחלונית לא מכסה. pins: יש בקצות הדרך סימנים שבולטים מעליה */
  function fitAbovePanel(points, pins) {
    var rect = el.canvas.getBoundingClientRect();
    var cover = panel.root.getBoundingClientRect();
    var wide = cover.width < rect.width * 0.6;
    var rail = document.getElementById("rail");
    var side = rail && !rail.classList.contains("is-closed") && rect.width > 900 ? rect.right - rail.getBoundingClientRect().left : 0;
    var lift = pins ? 26 : 0;
    var row = tools.walk.parentNode.getBoundingClientRect();
    /* בטלפון קטן כמעט לא נשארת מפה מתחת לכפתורים. אז הדרך עוברת גם מאחוריהם, ורואים את כולה */
    var under = cover.top - row.bottom - 36 - lift >= 80 ? row.bottom : row.top;
    map.fitBounds(points, {
      animate: !calm(), maxZoom: CLOSE_ZOOM,
      paddingTopLeft: [wide ? cover.right - rect.left + 24 : 30, lift + (wide ? 130 : under - rect.top + 16)],
      paddingBottomRight: [side + 40, wide ? 50 : rect.bottom - cover.top + 20]
    });
  }

  function directionsUrl(streets) {
    var stops = streets.map(function (street) { return street.lat.toFixed(5) + "," + street.lng.toFixed(5); });
    var url = "https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=" + encodeURIComponent(stops[stops.length - 1]);
    if (stops.length > 1) url += "&waypoints=" + encodeURIComponent(stops.slice(0, -1).join("|"));
    return url;
  }

  /* ---------- קנה מידה, ריחוף ומקום אחרון ---------- */

  function addScale() {
    var HebrewScale = window.L.Control.Scale.extend({
      _updateMetric: function (maxMeters) {
        var meters = this._getRoundNum(maxMeters);
        this._updateScale(this._mScale, meters < 1000 ? meters + " מ׳" : meters / 1000 + " ק״מ", meters / maxMeters);
      }
    });
    new HebrewScale({ position: "topleft", imperial: false, maxWidth: 90 }).addTo(map);
  }

  var hoverLabel = null;
  function hover(street, point) {
    if (!hoverLabel) {
      hoverLabel = node("div", "map-hover");
      hoverLabel.setAttribute("aria-hidden", "true"); // אותו מידע זמין ברשימה ובכרטיס
      el.wrap.append(hoverLabel);
    }
    hoverLabel.hidden = !street;
    if (!street) return;
    hoverLabel.textContent = street.name + (API.isVisited(street.id) ? " ✓" : "");
    var width = el.canvas.clientWidth;
    hoverLabel.style.transform = "translate(" + Math.round(Math.min(point.x + 14, width - hoverLabel.offsetWidth - 8)) + "px," + Math.round(point.y + 18) + "px)";
  }

  function rememberView() {
    var saved = Prefs.get("view", null);
    var linked = /[?&]street=/.test(window.location.search);
    if (saved && !linked && isFinite(saved.lat) && isFinite(saved.lng) && isFinite(saved.zoom)) {
      map.setView([saved.lat, saved.lng], Math.max(11, Math.min(19, saved.zoom)), { animate: false });
    }
    var timer = 0;
    map.on("moveend", function () {
      window.clearTimeout(timer);
      timer = window.setTimeout(function () {
        var center = map.getCenter();
        if (here || (lastHere && Geo.distance({ lat: lastHere.lat, lng: lastHere.lng }, center.lat, center.lng) < PRIVATE_M)) return;
        Prefs.set("view", { lat: Number(center.lat.toFixed(5)), lng: Number(center.lng.toFixed(5)), zoom: map.getZoom() });
      }, 600);
    });
  }

  /* ---------- תוספות לכרטיס הרחוב ---------- */

  function shareUrl(street) {
    return window.location.origin + window.location.pathname + "?street=" + encodeURIComponent(street.id);
  }

  function share(street, button) {
    var data = { title: street.name + " — ירושלים ברגל", url: shareUrl(street) };
    var label = "שיתוף הרחוב";
    function done(text) {
      button.textContent = text;
      say(text);
      window.setTimeout(function () { button.textContent = label; }, 2500);
    }
    if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
      navigator.share(data).catch(function () { /* המשתמש סגר את חלון השיתוף */ });
      return;
    }
    if (!navigator.clipboard) return done("אי אפשר להעתיק בדפדפן הזה");
    navigator.clipboard.writeText(data.url).then(function () { done("הקישור הועתק"); }, function () { done("ההעתקה נכשלה"); });
  }

  /** הכפתור בכרטיס הרחוב: הליכה שמתחילה בו ועוברת אותו כולו */
  function planButton(street) {
    if (!geometryById()[street.id]) return null;
    var button = node("button", "btn map-popup__plan", "תכנון הליכה מכאן");
    button.type = "button";
    button.setAttribute("aria-label", "תכנון הליכה מכאן: " + street.name);
    button.addEventListener("click", function () {
      withPlanner(function () { planner.open("loop", { id: street.id, name: street.name }, button); });
    });
    return button;
  }

  /** נקרא מ-map.js לכל כרטיס רחוב חדש */
  function cardExtras(street) {
    var geo = geometryById()[street.id];
    if (!geo) return null;
    var full = { id: street.id, lat: geo.lat, lng: geo.lng, paths: geo.paths };
    var box = node("details", "map-popup__extra");
    var length = Geo.metersText(Geo.length(full));
    box.append(node("summary", "", length ? "עוד על הרחוב · " + length : "עוד על הרחוב"));

    var filled = false;
    box.addEventListener("toggle", function () {
      if (!box.open || filled) return;
      filled = true;
      var links = node("div", "map-popup__links");
      var shareButton = node("button", "btn btn--small", "שיתוף הרחוב");
      shareButton.type = "button";
      shareButton.addEventListener("click", function () { share(street, shareButton); });
      var directions = node("a", "btn btn--small", "ניווט ברגל ↗");
      directions.href = directionsUrl([full]);
      directions.target = "_blank";
      directions.rel = "noopener noreferrer";
      directions.setAttribute("aria-label", "ניווט ברגל אל " + street.name + " ב-Google Maps");
      links.append(shareButton, directions);
      box.append(links);

      var others = pending(locatedStreets()).filter(function (other) { return other.id !== street.id; });
      var near = Geo.nearest(others, geo.lat, geo.lng, { limit: 3, within: 700 });
      if (!near.length) return;
      box.append(node("p", "map-popup__near-title", "קרוב לכאן, ועוד לא ביקרתם:"));
      var list = node("ul", "map-popup__near");
      near.forEach(function (row) {
        var item = node("li");
        var button = node("button", "btn btn--small", row.street.name);
        button.type = "button";
        button.addEventListener("click", function () { showStreet(row.street.id); });
        item.append(button);
        list.append(item);
      });
      box.append(list);
    });
    return box;
  }

  /** מאיפה מודדים "קרוב": המיקום שלי אם הוא מוצג עכשיו, ואחרת מרכז המפה */
  function origin() {
    if (here) return { lat: here.lat, lng: here.lng, mine: true };
    var center = map && visibleCenter();
    return center ? { lat: center.lat, lng: center.lng, mine: false } : null;
  }

  window.JLMMapTools = { origin: origin, cardExtras: cardExtras, planButton: planButton, hover: hover, picking: function () { return (!!planner && planner.picking()) || (!!placesPanel && placesPanel.picking()); } };

  /* ---------- חיבור ---------- */

  function start(leafletMap) {
    if (map || !leafletMap || !el.wrap) return;
    map = leafletMap;
    addScale();
    buildTools();
    rememberView();
    if (Buildings && Buildings.attach(map)) {
      var saver = navigator.connection && navigator.connection.saveData;
      Buildings.onChange(syncBuildings);
      Buildings.setEnabled(Prefs.get("buildings", !saver));
    } else {
      tools.buildings.hidden = true;
    }
    if (Fog && window.JLMBus && Fog.attach(map)) setFog(Prefs.get("fog", false));
    else tools.fog.hidden = true;
    if (Places) Places.attach(map, openPlaces);
    else tools.places.hidden = true;
    bindGpxImport();
    if (window.JLMBus) {
      window.JLMBus.addEventListener("visited-change", syncPanelRows);
      window.JLMBus.addEventListener("visited-replace", syncPanelRows);
    }
    map.on("zoomstart dragstart mouseout", function () { if (hoverLabel) hoverLabel.hidden = true; });
    /* הכלים יושבים מעל המפה כולה, גם מעל הכרטיס. בטלפון אין מקום לשניהם (extras.css). */
    map.on("popupopen popupclose", function (event) { el.wrap.classList.toggle("has-card", event.type === "popupopen"); });
    /* נגיעה במפה בוחרת נקודה למסלול או למקום. הבחירה נדחית לרגע, כדי שגם map.js יספיק לראות שהנגיעה שייכת לה ולא יפתח כרטיס */
    map.on("click", function (event) {
      var picker = [planner, placesPanel].find(function (tool) { return tool && tool.picking(); });
      if (picker) window.setTimeout(function () { picker.pick(event.latlng); }, 0);
    });
    openSavedTrip();
  }

  document.addEventListener("jlm-map-ready", function (event) { start(event.detail && event.detail.map); });
  if (window.JLMMap && typeof window.JLMMap.leaflet === "function") start(window.JLMMap.leaflet());
})();
