/**
 * כלי המפה: תלת־ממד, המיקום שלי, סיבוב מוצע, כל העיר, קנה מידה, שם רחוב בריחוף,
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
  var Routing = window.JLMRouting;
  if (!API || !Geo || !Prefs) return;

  var CITY_ZOOM = 12;
  var CLOSE_ZOOM = 17;
  var NEAR_M = 400;
  var WALK_STOPS = 5;
  var WALK_STREET_M = 1500; // רחוב ארוך מזה הוא טיול בפני עצמו
  var AWAY_M = 25000; // רחוק מזה ממרכז העיר — המיקום לא רלוונטי למפה
  var MOVED_M = 25;
  var PRIVATE_M = 500; // מפה שמרכזה קרוב כל כך למיקום המשתמש לא נזכרת, כי היא מגלה אותו

  var ICONS = {
    buildings: '<path d="M12 2.8 20.5 7.4v9.2L12 21.2 3.5 16.6V7.4z"/><path d="M3.5 7.4 12 12l8.5-4.6M12 12v9.2"/>',
    locate: '<circle cx="12" cy="12" r="6.5"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><path d="M12 2v3.5M12 18.5V22M2 12h3.5M18.5 12H22"/>',
    walk: '<circle cx="6" cy="18" r="2.6"/><circle cx="18" cy="6" r="2.6"/><path d="M8.6 18H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h6.4"/>',
    route: '<path d="M12 21s-6.5-5.2-6.5-10.2A6.5 6.5 0 0 1 12 4.3a6.5 6.5 0 0 1 6.5 6.5C18.5 15.8 12 21 12 21z"/><circle cx="12" cy="10.6" r="2.1"/>',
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
      ["walk", "הצעה לסיבוב הליכה", suggestWalk, "w"],
      ["route", "תכנון מסלול", toggleRoute, "p"],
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
    tools.route.setAttribute("aria-pressed", "false");
    el.wrap.appendChild(bar);
  }

  /* r תפוס על ידי "רחוב אקראי" (app.js) ופתיחת הרשימה (ui.js), ולכן המסלול מקבל p */
  var SHORTCUTS = { KeyB: "buildings", KeyG: "locate", KeyW: "walk", KeyC: "city", KeyP: "route" };
  document.addEventListener("keydown", function (event) {
    var target = event.target;
    if (!map || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    if (document.querySelector('.map-review-backdrop, .dyk-modal:not([hidden]), #info-drawer:not([hidden])')) return;
    var tool = tools[SHORTCUTS[event.code]];
    if (!tool) return;
    event.preventDefault();
    tool.click();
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

  /* ---------- חלונית על המפה: רחובות קרובים או סיבוב ---------- */

  function closePanel(restoreFocus) {
    if (!panel) return;
    var old = panel;
    panel = null;
    old.root.remove();
    if (old.onClose) old.onClose();
    if (restoreFocus && old.opener) old.opener.focus();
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

    var list = node(options.ordered ? "ol" : "ul", "map-panel__list");
    options.rows.forEach(function (row) { list.append(streetRow(row)); });
    root.append(list);
    if (options.actions && options.actions.length) {
      var actions = node("div", "map-panel__actions");
      options.actions.forEach(function (action) { actions.append(action); });
      root.append(actions);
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

  /* ---------- סיבוב מוצע ---------- */

  var walkLayers = null;
  var skipped = Object.create(null);

  function clearWalk() {
    if (walkLayers) walkLayers.remove();
    walkLayers = null;
  }

  function suggestWalk() {
    var start = here ? { lat: here.lat, lng: here.lng } : visibleCenter();
    var options = pending(locatedStreets()).filter(function (street) { return Geo.length(street) <= WALK_STREET_M; });
    var fresh = options.filter(function (street) { return !skipped[street.id]; });
    var walk = Geo.walk(fresh, start.lat, start.lng, { count: WALK_STOPS, within: 900 });
    if (walk.stops.length < 2) walk = Geo.walk(fresh, start.lat, start.lng, { count: WALK_STOPS, within: 4000 });
    if (!walk.stops.length) { // כל האפשרויות כבר הוצעו — מתחילים מחדש
      skipped = Object.create(null);
      walk = Geo.walk(options, start.lat, start.lng, { count: WALK_STOPS, within: 4000 });
    }
    if (!walk.stops.length) {
      openPanel({ kind: "message", title: "סיבוב הליכה", note: "לא נשארו באזור הזה רחובות שעוד לא ביקרתם בהם. הזיזו את המפה ונסו שוב.", rows: [], opener: tools.walk, focus: true });
      return;
    }

    clearWalk();
    walkLayers = window.L.layerGroup().addTo(map);
    var points = here ? [[here.lat, here.lng]] : [];
    walk.stops.forEach(function (street, i) {
      (street.paths || []).forEach(function (line) {
        walkLayers.addLayer(window.L.polyline(line, { color: "#fff", weight: 11, opacity: 0.85, interactive: false }));
        walkLayers.addLayer(window.L.polyline(line, { color: "#0b7a5b", weight: 6, opacity: 1, interactive: false }));
        points = points.concat(line);
      });
      points.push([street.lat, street.lng]);
      walkLayers.addLayer(window.L.marker([street.lat, street.lng], {
        interactive: false, keyboard: false,
        icon: window.L.divIcon({ className: "map-stop", html: String(i + 1), iconSize: [28, 28] })
      }));
    });

    var another = node("button", "btn btn--small", "סיבוב אחר");
    another.type = "button";
    another.addEventListener("click", function () {
      walk.stops.forEach(function (street) { skipped[street.id] = true; });
      suggestWalk();
    });
    var directions = node("a", "btn btn--small", "ניווט ב-Google Maps ↗");
    directions.href = directionsUrl(walk.stops);
    directions.target = "_blank";
    directions.rel = "noopener noreferrer";

    openPanel({
      kind: "walk", title: "סיבוב מוצע", ordered: true, opener: tools.walk, onClose: clearWalk, focus: true,
      note: "בערך " + Geo.metersText(walk.meters) + ", כ־" + walk.minutes + " דקות הליכה (הערכה). רק רחובות שעוד לא ביקרתם בהם.",
      rows: walk.stops.map(function (street) { return { street: street, detail: Geo.metersText(Geo.length(street)) }; }),
      actions: [another, directions]
    });
    fitAbovePanel(points);
    say("סיבוב מוצע: " + walk.stops.map(function (street) { return street.name; }).join(", ") + ".");
  }

  /** ממקם את הסיבוב בחלק המפה שהחלונית לא מכסה */
  function fitAbovePanel(points) {
    var rect = el.canvas.getBoundingClientRect();
    var cover = panel.root.getBoundingClientRect();
    var wide = cover.width < rect.width * 0.6;
    var rail = document.getElementById("rail");
    var side = rail && !rail.classList.contains("is-closed") && rect.width > 900 ? rect.right - rail.getBoundingClientRect().left : 0;
    map.fitBounds(points, {
      animate: !calm(), maxZoom: CLOSE_ZOOM,
      paddingTopLeft: [wide ? cover.right - rect.left + 24 : 30, wide ? 130 : tools.walk.getBoundingClientRect().bottom - rect.top + 16],
      paddingBottomRight: [side + 40, wide ? 50 : rect.bottom - cover.top + 20]
    });
  }

  function directionsUrl(streets) {
    var stops = streets.map(function (street) { return street.lat.toFixed(5) + "," + street.lng.toFixed(5); });
    var url = "https://www.google.com/maps/dir/?api=1&travelmode=walking&destination=" + encodeURIComponent(stops[stops.length - 1]);
    if (stops.length > 1) url += "&waypoints=" + encodeURIComponent(stops.slice(0, -1).join("|"));
    return url;
  }

  /* ---------- תכנון מסלול ---------- */

  var routeGraph = null;
  var routeLayers = null;
  var routePick = null; // "start" | "end" | null — באיזו נקודה המפה מחכה
  var routeFrom = null;
  var routeTo = null;
  var routeMode = "short";
  var routeResult = null;
  var routeStreetById = null;

  function ensureRouteGraph() {
    if (routeGraph) return true;
    if (!Routing || !window.JLM_ELEV) return false;
    if (tools.route) tools.route.classList.add("is-busy");
    try {
      routeGraph = Routing.buildGraph(locatedStreets(), window.JLM_ELEV.elev || null);
    } finally {
      if (tools.route) tools.route.classList.remove("is-busy");
    }
    return !!routeGraph;
  }

  function clearRoute() {
    routePick = null;
    window.JLMRoutePicking = false;
    routeFrom = null;
    routeTo = null;
    routeResult = null;
    if (routeLayers) routeLayers.remove();
    routeLayers = null;
    if (tools.route) tools.route.setAttribute("aria-pressed", "false");
  }

  function routeNoteText() {
    if (routePick === "start") return "לחצו על המפה לבחירת נקודת התחלה, או השתמשו בכפתורים למטה.";
    if (routePick === "end") return "נקודת ההתחלה נבחרה. עכשיו לחצו על המפה לבחירת יעד.";
    if (routeResult) {
      var text = "כ־" + Geo.metersText(routeResult.meters) + " · עלייה כ־" + routeResult.gain + " מ׳ · ירידה כ־" + routeResult.loss + " מ׳ · כ־" + routeResult.minutes + " דקות";
      if (routeMode === "gentle") text += " · מסלול עם פחות עליות";
      if (!routeResult.elevKnown) text += " · הגובה חלקי";
      return text + ". הרחובות במסלול:";
    }
    if (routeFrom && routeTo) return "לא נמצא מסלול ברשת הרחובות שלנו בין הנקודות. אפשר לנווט ב־Google Maps, או לבחור נקודות אחרות.";
    return "לחצו על המפה לבחירת נקודת התחלה, או השתמשו בכפתורים למטה.";
  }

  function routeGoogleUrl() {
    if (!routeFrom || !routeTo) return "#";
    var pts = routeResult && routeResult.points.length > 1 ? routeResult.points : [[routeFrom.lat, routeFrom.lng], [routeTo.lat, routeTo.lng]];
    var step = Math.max(1, Math.ceil(pts.length / 22));
    var picked = [];
    for (var i = 0; i < pts.length; i += step) picked.push(pts[i]);
    if (picked[picked.length - 1] !== pts[pts.length - 1]) picked.push(pts[pts.length - 1]);
    function fmt(p) { return p[0].toFixed(5) + "," + p[1].toFixed(5); }
    var url = "https://www.google.com/maps/dir/?api=1&travelmode=walking&origin=" + encodeURIComponent(fmt(picked[0])) +
      "&destination=" + encodeURIComponent(fmt(picked[picked.length - 1]));
    if (picked.length > 2) url += "&waypoints=" + encodeURIComponent(picked.slice(1, -1).map(fmt).join("|"));
    return url;
  }

  function refreshRoutePanel() {
    if (!panel || panel.kind !== "route") return;
    var note = panel.root.querySelector(".map-panel__note");
    if (note) note.textContent = routeNoteText();
    var list = panel.root.querySelector(".map-panel__list");
    if (list) {
      list.replaceChildren();
      if (routeResult && routeStreetById) {
        routeResult.streets.forEach(function (id) {
          var street = routeStreetById[id];
          if (street) list.appendChild(streetRow({ street: street, detail: street.area }));
        });
      }
    }
    var shortBtn = panel.root.querySelector("#map-route-short");
    var gentleBtn = panel.root.querySelector("#map-route-gentle");
    if (shortBtn) shortBtn.setAttribute("aria-pressed", routeMode === "short" ? "true" : "false");
    if (gentleBtn) gentleBtn.setAttribute("aria-pressed", routeMode === "gentle" ? "true" : "false");
    var google = panel.root.querySelector("#map-route-google");
    if (google) {
      var show = !!(routeFrom && routeTo);
      google.hidden = !show;
      google.style.display = show ? "" : "none";
      if (show) google.href = routeGoogleUrl();
    }
  }

  function drawRouteLayers() {
    if (routeLayers) routeLayers.remove();
    routeLayers = window.L.layerGroup().addTo(map);
    function marker(point, label) {
      routeLayers.addLayer(window.L.marker(point, {
        interactive: false, keyboard: false,
        icon: window.L.divIcon({ className: "map-stop", html: label, iconSize: [28, 28] })
      }));
    }
    if (routeFrom) marker([routeFrom.lat, routeFrom.lng], "א");
    if (routeTo) marker([routeTo.lat, routeTo.lng], "ב");
    if (routeResult) {
      routeLayers.addLayer(window.L.polyline(routeResult.points, { color: "#fff", weight: 11, opacity: 0.85, interactive: false }));
      routeLayers.addLayer(window.L.polyline(routeResult.points, { color: "#0b7a5b", weight: 6, opacity: 1, interactive: false }));
    }
  }

  function computeRoute() {
    routeResult = null;
    if (routeFrom && routeTo && ensureRouteGraph()) {
      routeResult = Routing.route(routeGraph, routeFrom, routeTo, routeMode);
      if (routeResult) {
        routeStreetById = Object.create(null);
        API.getStreets().forEach(function (s) { routeStreetById[s.id] = s; });
      }
    }
    drawRouteLayers();
    refreshRoutePanel();
    if (routeResult) {
      fitAbovePanel(routeResult.points);
      say(routeNoteText());
    }
  }

  function setRouteEndpoint(which, point) {
    if (which === "start") {
      routeFrom = point;
      routeResult = null;
      routePick = routeTo ? null : "end";
    } else {
      routeTo = point;
      routeResult = null;
      routePick = routeFrom ? null : "start";
    }
    window.JLMRoutePicking = !!routePick;
    if (routeFrom && routeTo) {
      computeRoute();
    } else {
      drawRouteLayers();
      refreshRoutePanel();
      say(routeNoteText());
    }
  }

  function onRouteClick(event) {
    if (!routePick || !event || !event.latlng) return;
    setRouteEndpoint(routePick, { lat: event.latlng.lat, lng: event.latlng.lng });
  }

  /** אחרי שנבחרו שתי נקודות אין יותר "מצב בחירה" — הכפתור מחזיר אותו כדי לבחור זוג אחר בהקשה על המפה */
  function restartRoutePick() {
    routeFrom = null;
    routeTo = null;
    routeResult = null;
    routePick = "start";
    window.JLMRoutePicking = true;
    drawRouteLayers();
    refreshRoutePanel();
    say("תכנון מסלול: לחצו על המפה לבחירת נקודת התחלה.");
  }

  function routeButton(id, label, handler, pressed) {
    var b = node("button", "btn btn--small", label);
    b.type = "button";
    b.id = id;
    if (pressed !== undefined) b.setAttribute("aria-pressed", pressed ? "true" : "false");
    b.addEventListener("click", handler);
    return b;
  }

  function toggleRoute() {
    if (panel && panel.kind === "route") { closePanel(true); return; }
    if (!ensureRouteGraph()) {
      openPanel({ kind: "message", title: "תכנון מסלול", note: "תכנון מסלול אינו זמין כרגע בדפדפן הזה.", rows: [], opener: tools.route, focus: true });
      return;
    }
    routeFrom = null;
    routeTo = null;
    routeResult = null;
    routePick = "start";
    window.JLMRoutePicking = true;
    tools.route.setAttribute("aria-pressed", "true");
    var google = node("a", "btn btn--small", "ניווט ב-Google Maps ↗");
    google.id = "map-route-google";
    google.hidden = true;
    google.style.display = "none";
    google.target = "_blank";
    google.rel = "noopener noreferrer";
    openPanel({
      kind: "route", title: "תכנון מסלול", rows: [], opener: tools.route, onClose: clearRoute, focus: true,
      note: routeNoteText(),
      actions: [
        routeButton("map-route-short", "הקצר ביותר", function () { routeMode = "short"; computeRoute(); }, true),
        routeButton("map-route-gentle", "פחות עליות", function () { routeMode = "gentle"; computeRoute(); }, false),
        routeButton("map-route-restart", "בחירת נקודות מחדש", restartRoutePick),
        routeButton("map-route-from-here", "התחלה מהמיקום שלי", function () {
          if (!here) { say("הפעילו קודם את כפתור המיקום שלי."); return; }
          setRouteEndpoint("start", { lat: here.lat, lng: here.lng });
        }),
        routeButton("map-route-center-from", "התחלה ממרכז המפה", function () {
          var c = visibleCenter();
          setRouteEndpoint("start", { lat: c.lat, lng: c.lng });
        }),
        routeButton("map-route-center-to", "יעד ממרכז המפה", function () {
          var c = visibleCenter();
          setRouteEndpoint("end", { lat: c.lat, lng: c.lng });
        }),
        google
      ]
    });
    say("תכנון מסלול: לחצו על המפה לבחירת נקודת התחלה.");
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

  window.JLMMapTools = { cardExtras: cardExtras, hover: hover };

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
    if (window.JLMBus) {
      window.JLMBus.addEventListener("visited-change", syncPanelRows);
      window.JLMBus.addEventListener("visited-replace", syncPanelRows);
    }
    map.on("zoomstart dragstart mouseout", function () { if (hoverLabel) hoverLabel.hidden = true; });
    /* הכלים יושבים מעל המפה כולה, גם מעל הכרטיס. בטלפון אין מקום לשניהם (extras.css). */
    map.on("popupopen popupclose", function (event) { el.wrap.classList.toggle("has-card", event.type === "popupopen"); });
    /* הקשה לבחירת נקודות מסלול; map.js מדלג על בחירת רחוב בזמן בחירה (JLMRoutePicking) */
    map.on("click", onRouteClick);
  }

  document.addEventListener("jlm-map-ready", function (event) { start(event.detail && event.detail.map); });
  if (window.JLMMap && typeof window.JLMMap.leaflet === "function") start(window.JLMMap.leaflet());
})();
