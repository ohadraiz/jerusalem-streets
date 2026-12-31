/**
 * המקומות שלי: בית, עבודה ומקומות נוספים שהמשתמש סימן במפה.
 *
 * כאן האחסון והסימנים על המפה. החלונית (places-panel.js) וחיפוש הכתובת נטענים רק כשפותחים את הכלי.
 * המקומות נשמרים במפתח נפרד מהיומן, לכל משתמש בנפרד, ולא נכנסים לקובץ הגיבוי או לשום ייצוא: כתובת
 * הבית לא אמורה לצאת מהמכשיר יחד עם קובץ שמעבירים למישהו.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(root);
  else root.JLMPlaces = factory(root);
})(typeof globalThis !== "undefined" ? globalThis : this, function (global) {
  "use strict";

  var KEY = (global.JLM_BETA ? "jlm-street-journal-beta" : "jlm-street-journal") + "-places-v1";
  if (global.JLMUser) KEY = global.JLMUser.scope(KEY);
  var MAX = 100;
  var MAX_TEXT = 60;
  var LABEL_ZOOM = 14; // ממבט רחוק השמות מסתירים את המפה, ונשארים רק הסמלים
  var ID_RE = /^p[a-z0-9]{6,24}$/;

  /* [מזהה, שם הסוג, השם המוצע למקום כזה, ציור] */
  var KINDS = [
    ["home", "בית", "הבית", '<path d="M4 11.2 12 4.5l8 6.7M6.2 9.6V19h11.6V9.6M10 19v-5h4v5"/>'],
    ["work", "עבודה", "העבודה", '<path d="M4.5 8.5h15V19h-15zM9 8.5V5.5h6v3M4.5 13h15"/>'],
    ["study", "לימודים", "לימודים", '<path d="M2.8 9.5 12 5l9.2 4.5L12 14zM6.5 11.6V16c1.6 1.5 3.5 2.2 5.5 2.2s3.9-.7 5.5-2.2v-4.4"/>'],
    ["people", "משפחה", "", '<circle cx="9" cy="9" r="3"/><path d="M3.5 19c.4-3.2 2.7-5 5.5-5s5.1 1.8 5.5 5M15.5 6.4a3 3 0 0 1 0 5.2M17 14.3c2 .7 3.3 2.3 3.6 4.7"/>'],
    ["fun", "בילוי", "", '<path d="M5 9.5h11.5V14a4.5 4.5 0 0 1-4.5 4.5H9.5A4.5 4.5 0 0 1 5 14zM16.5 11h1.3a2.2 2.2 0 0 1 0 4.4h-1.5M8.5 4v2.5M12.5 4v2.5"/>'],
    ["other", "אחר", "", '<path d="m12 4 2.5 5.2 5.6.7-4.1 3.9 1.1 5.6L12 16.7l-5.1 2.7L8 13.8 3.9 9.9l5.6-.7z"/>']
  ];

  function kind(id) { return KINDS.find(function (item) { return item[0] === id; }) || KINDS[KINDS.length - 1]; }

  function icon(id, size) {
    return '<svg viewBox="0 0 24 24" width="' + (size || 20) + '" height="' + (size || 20) + '" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + kind(id)[3] + "</svg>";
  }

  /* ---------- אחסון ---------- */

  function text(value) {
    return String(value === undefined || value === null ? "" : value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  }

  /** מקום תקין, או null. גם מה שנקרא מהאחסון עובר כאן */
  function clean(place) {
    if (!place || typeof place !== "object" || typeof place.lat !== "number" || typeof place.lng !== "number") return null;
    if (!(Math.abs(place.lat) <= 90 && Math.abs(place.lng) <= 180) || !text(place.name)) return null;
    return {
      id: ID_RE.test(place.id) ? place.id : "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8).padEnd(6, "0"),
      kind: kind(place.kind)[0], name: text(place.name), address: text(place.address),
      lat: Number(place.lat.toFixed(6)), lng: Number(place.lng.toFixed(6))
    };
  }

  function list() {
    try {
      var saved = JSON.parse(global.localStorage.getItem(KEY) || "{}");
      return (saved && Array.isArray(saved.places) ? saved.places : []).map(clean).filter(Boolean).slice(0, MAX);
    } catch (error) {
      return [];
    }
  }

  function write(places) {
    if (global.JLMUser && !global.JLMUser.exists()) return false; // נמחק בלשונית אחרת
    try {
      global.localStorage.setItem(KEY, JSON.stringify({ schema: 1, places: places }));
    } catch (error) {
      return false;
    }
    draw();
    return true;
  }

  /** מוסיף, או מעדכן מקום עם אותו id. מחזיר { status: "ok" | "invalid" | "many" | "full", place } */
  function save(raw) {
    var place = clean(raw);
    if (!place) return { status: "invalid" };
    var places = list(); // קוראים מחדש, כדי לא לדרוס מקום שנוסף בלשונית אחרת
    var at = places.findIndex(function (item) { return item.id === place.id; });
    if (at === -1 && places.length >= MAX) return { status: "many" };
    if (at === -1) places.push(place); else places[at] = place;
    return { status: write(places) ? "ok" : "full", place: place };
  }

  function remove(id) {
    var places = list();
    var rest = places.filter(function (place) { return place.id !== id; });
    return rest.length < places.length && write(rest);
  }

  /* ---------- סימנים על המפה ---------- */

  var map = null;
  var layer = null;
  var onOpen = null;
  var hiddenId = ""; // המקום שעורכים עכשיו: במקומו מוצג הסימן שגוררים

  function pin(place, draft) {
    var html = '<span class="map-place__pin">' + icon(place.kind) + "</span>";
    var label = global.document.createElement("span");
    label.className = "map-place__name";
    label.textContent = place.name;
    return global.L.divIcon({ className: "map-place" + (draft ? " map-place--draft" : ""), html: html + (place.name ? label.outerHTML : ""), iconSize: [44, 48], iconAnchor: [22, 46] });
  }

  function draw() {
    if (!map) return;
    layer.clearLayers();
    list().forEach(function (place) {
      if (place.id === hiddenId) return;
      var marker = global.L.marker([place.lat, place.lng], { icon: pin(place), alt: place.name, title: "", riseOnHover: true });
      marker.on("click", function () { onOpen(place.id); });
      marker.on("keypress", function (event) { if (event.originalEvent.key === "Enter") onOpen(place.id); });
      marker.on("add", function () { marker.getElement().setAttribute("aria-label", place.name + ", מקום שסימנתם"); });
      layer.addLayer(marker);
    });
  }

  function hide(id) {
    if (hiddenId === id) return;
    hiddenId = id;
    draw();
  }

  function attach(leafletMap, open) {
    map = leafletMap;
    onOpen = open;
    layer = global.L.layerGroup().addTo(map);
    function labels() { map.getContainer().classList.toggle("is-far", map.getZoom() < LABEL_ZOOM); }
    map.on("zoomend", labels);
    labels();
    draw();
    global.addEventListener("storage", function (event) { if (event.key === KEY || event.key === null) draw(); });
  }

  return { KEY: KEY, MAX: MAX, MAX_TEXT: MAX_TEXT, KINDS: KINDS, kind: kind, icon: icon, list: list, save: save, remove: remove, attach: attach, pin: pin, hide: hide };
});
