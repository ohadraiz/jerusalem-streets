/**
 * המפה המוארת: ירושלים בלילה, וכל רחוב שהלכתם בו נדלק.
 *
 * תצוגה בלבד: הדף קורא את היומן (store.js) ולא כותב אליו.
 * הרחובות מצוירים בקנבס אחד מעל מפת הרקע. הקווים מוכנים מראש כ-Path2D ביחידות של זום 15,
 * סביב מרכז העיר, ולכן הזזה וזום הם רק שינוי של קנה המידה.
 * ציר הזמן מדליק את הרחובות לפי תאריך הביקור.
 */
(function () {
  "use strict";

  var L = window.L;
  var Geo = window.JLMStreetGeo;
  var Search = window.JLMStreetSearch;
  var User = window.JLMUser;
  var base = window.JLM_DATA && window.JLM_DATA.streets;
  if (!Array.isArray(base) || !window.JLM_GEO || !window.JLMStore || !Geo || !L) return;

  var JOURNAL = window.JLM_BETA ? "beta.html" : "app.html";
  var CITY = [[31.7215, 35.158], [31.8605, 35.259]];
  var ZOOM = 15;
  var METER = 1 / (40075016.686 * Math.cos(31.78 * Math.PI / 180) / (256 * Math.pow(2, ZOOM))); // מטר ביחידות של הקווים
  var FLASH_MS = 1100;
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  var number = new Intl.NumberFormat("he-IL");
  var monthName = new Intl.DateTimeFormat("he-IL", { month: "long", year: "numeric" });
  var dayName = new Intl.DateTimeFormat("he-IL", { day: "numeric", month: "long", year: "numeric" });

  function byId(id) { return document.getElementById(id); }
  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }
  function streetsText(count) { return count === 1 ? "רחוב אחד" : number.format(count) + " רחובות"; }
  function kilometers(meters) { return meters < 950 ? Math.round(meters) + " מ׳" : number.format(Math.round(meters / 100) / 10) + " ק״מ"; }
  function say(text) { byId("status").textContent = text; }

  /* ---------- הקווים ---------- */

  var center = L.CRS.EPSG3857.latLngToPoint(L.latLng(31.786, 35.208), ZOOM);
  var lines = Object.create(null); // מזהה רחוב → הקווים שלו ביחידות הציור
  var geo = Object.create(null);
  window.JLM_GEO.streets.forEach(function (street) {
    geo[street.id] = street;
    lines[street.id] = street.paths.map(function (path) {
      return path.map(function (point) {
        var at = L.CRS.EPSG3857.latLngToPoint(L.latLng(point[0], point[1]), ZOOM);
        return [at.x - center.x, at.y - center.y];
      });
    });
  });
  function trace(path, id) {
    (lines[id] || []).forEach(function (line) {
      line.forEach(function (point, i) { if (i) path.lineTo(point[0], point[1]); else path.moveTo(point[0], point[1]); });
    });
    return path;
  }

  /* ---------- היומן ---------- */

  var streets = []; // הרחובות שביומן ויש להם קו במפה
  var streetById = Object.create(null);
  var total = 0;
  var records = Object.create(null);
  var visits = []; // { id, day } לפי הסדר שבו נדלקו; day ריק = ביקור בלי תאריך, דולק מההתחלה
  var demo = false;
  var allPath = null;
  var searchIndex = null;

  function readJournal() {
    var loaded = window.JLMStore.load();
    var readable = loaded.status === "ok" || loaded.status === "newer" || loaded.status === "empty";
    var state = loaded.state;
    var deleted = new Set(readable ? state.deleted : []);
    var active = base.concat(readable ? state.custom : []).filter(function (street) { return !deleted.has(street.id); });
    total = active.length;
    records = readable ? state.visited : Object.create(null);
    streets = active.filter(function (street) { return lines[street.id]; });
    streetById = Object.create(null);
    streets.forEach(function (street) { streetById[street.id] = street; });
    visits = active.filter(function (street) { return records[street.id]; }).map(function (street) {
      return { id: street.id, day: records[street.id].date || "" };
    }).sort(function (a, b) { return a.day < b.day ? -1 : a.day > b.day ? 1 : 0; });
    allPath = new Path2D();
    streets.forEach(function (street) { trace(allPath, street.id); });
    searchIndex = null;
  }

  /** דוגמה למי שעוד לא סימן כלום: האור מתפשט ממרכז העיר. לא נשמר בשום מקום. */
  function demoVisits() {
    return streets.map(function (street) {
      return { id: street.id, day: "", far: Geo.distance(geo[street.id], 31.7815, 35.2175) };
    }).sort(function (a, b) { return a.far - b.far; }).filter(function (visit, i) { return i < 420 && (i * 7) % 10 < 7; });
  }

  /* ---------- מה דולק עכשיו ---------- */

  var lit = 0; // כמה מהביקורים דולקים, לפי הסדר
  var litPath = new Path2D();
  var flashes = []; // רחובות שנדלקו הרגע: { path, start }
  var chosen = null; // הרחוב שבכרטיס

  function light(count, flash) {
    count = Math.max(0, Math.min(visits.length, count));
    if (count < lit) {
      litPath = new Path2D();
      lit = 0;
      flashes = [];
      flash = false;
    }
    for (; lit < count; lit++) {
      trace(litPath, visits[lit].id);
      if (flash && !reduced.matches) flashes.push({ path: trace(new Path2D(), visits[lit].id), start: performance.now() });
    }
    schedule();
  }

  function litMeters(count) {
    return visits.slice(0, count).reduce(function (sum, visit) { return sum + (geo[visit.id] ? Geo.length(geo[visit.id]) : 0); }, 0);
  }

  function showNumbers() {
    var count = demo ? 0 : visits.length;
    byId("map-progress").textContent = demo ? "דוגמה, לא הביקורים שלכם"
      : number.format(count) + " מתוך " + number.format(total) + " רחובות" + (count ? " · " + kilometers(litMeters(count)) : "");
  }

  /* ---------- הציור ---------- */

  var map = L.map("base-map", { zoomControl: false, attributionControl: false, zoomAnimation: false, zoomSnap: 0.25, zoomDelta: 1, minZoom: 10, maxZoom: 18 });
  if (/^http/.test(location.protocol)) {
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19 }).addTo(map);
  }
  var pane = map.createPane("jlm-light");
  pane.style.zIndex = 400;
  pane.style.pointerEvents = "none";
  var canvas = node("canvas");
  canvas.setAttribute("aria-hidden", "true");
  pane.append(canvas);
  var ctx = canvas.getContext("2d");
  var frame = 0;

  function schedule() {
    if (!frame) frame = requestAnimationFrame(function () { frame = 0; render(); });
  }

  function render() {
    var size = map.getSize();
    if (!size.x || !size.y) return;
    var ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(size.x * ratio) || canvas.height !== Math.round(size.y * ratio)) {
      canvas.width = Math.round(size.x * ratio);
      canvas.height = Math.round(size.y * ratio);
      canvas.style.width = size.x + "px";
      canvas.style.height = size.y + "px";
    }
    L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([0, 0]));
    var zoom = map.getZoom();
    var scale = Math.pow(2, zoom - ZOOM);
    var corner = map.project(map.containerPointToLatLng([0, 0]), zoom);
    var now = performance.now();
    flashes = flashes.filter(function (flash) { return now - flash.start < FLASH_MS; });
    paint(ctx, { width: size.x, height: size.y, ratio: ratio, scale: scale, left: corner.x - center.x * scale, top: corner.y - center.y * scale, night: true, now: now });
    if (flashes.length) schedule();
  }

  /** view: איפה מציירים ובאיזה קנה מידה. משמש גם למסך וגם לתמונה לשיתוף. */
  function paint(target, view) {
    var scale = view.scale;
    function screen() { target.setTransform(view.ratio, 0, 0, view.ratio, 0, 0); }
    function city() { target.setTransform(view.ratio * scale, 0, 0, view.ratio * scale, -view.left * view.ratio, -view.top * view.ratio); }
    function stroke(path, color, pixels) {
      target.strokeStyle = color;
      target.lineWidth = pixels / scale;
      target.stroke(path);
    }
    target.lineCap = target.lineJoin = "round";
    if (view.night) {
      /* הלילה מכסה את מפת הרקע, ונפתח רק סביב הרחובות שדולקים */
      screen();
      target.globalCompositeOperation = "copy";
      target.fillStyle = "rgba(7,11,22,.9)";
      target.fillRect(0, 0, view.width, view.height);
      target.globalCompositeOperation = "destination-out";
      city();
      [[150, 0.16], [110, 0.22], [74, 0.34], [44, 0.5]].forEach(function (ring) {
        stroke(litPath, "rgba(0,0,0," + ring[1] + ")", ring[0] * METER * scale);
      });
    }
    target.globalCompositeOperation = "source-over";
    city();
    var close = Math.max(0, Math.min(1, (Math.log2(scale) + 3) / 4)); // 0 = כל העיר, 1 = רמת הרחוב
    stroke(allPath, "rgba(134,156,204," + (0.36 + 0.12 * close) + ")", 0.6 + 0.9 * close);

    target.globalCompositeOperation = "lighter";
    var glow = 0.55 + 1.1 * close;
    [[20, "rgba(255,120,28,.05)"], [14, "rgba(255,132,36,.07)"], [9, "rgba(255,146,46,.13)"], [5, "rgba(255,172,74,.3)"]].forEach(function (halo) {
      stroke(litPath, halo[1], halo[0] * glow);
    });
    target.globalCompositeOperation = "source-over";
    stroke(litPath, "#ffb84d", 1.5 + 1.7 * close);
    stroke(litPath, "#fff1cf", 0.6 + 0.7 * close);

    flashes.forEach(function (flash) {
      var left = 1 - (view.now - flash.start) / FLASH_MS;
      target.globalCompositeOperation = "lighter";
      stroke(flash.path, "rgba(255,170,80," + 0.22 * left + ")", 24 * glow * left);
      stroke(flash.path, "rgba(255,250,235," + 0.8 * left + ")", (1.6 + 2 * left) * glow);
    });
    target.globalCompositeOperation = "source-over";
    if (chosen && view.night) {
      var path = trace(new Path2D(), chosen);
      stroke(path, "rgba(7,11,22,.85)", 8 + 3 * close);
      stroke(path, "#8fe3ff", 3 + 2 * close);
    }
  }

  /* ---------- הזזה וזום ---------- */

  function fitCity() {
    var narrow = window.innerWidth < 700;
    var empty = byId("empty"); // כשהיומן ריק, העיר נראית מעל ההזמנה לסמן רחוב ראשון
    map.fitBounds(CITY, {
      animate: false,
      paddingTopLeft: [12, byId("page-title").closest(".top").offsetHeight + 8],
      paddingBottomRight: [12, !empty.hidden ? window.innerHeight - empty.offsetTop + 12 : byId("time").hidden ? 24 : byId("time").offsetHeight + (narrow ? 16 : 28)]
    });
  }
  function moveTo(target, zoom) {
    if (reduced.matches) map.setView(target, zoom, { animate: false });
    else map.flyTo(target, zoom, { duration: 1.1 });
  }

  map.on("move zoom viewreset", render);
  window.addEventListener("resize", function () { map.invalidateSize({ animate: false }); schedule(); });
  byId("map-zoom-in").addEventListener("click", function () { map.zoomIn(); });
  byId("map-zoom-out").addEventListener("click", function () { map.zoomOut(); });
  byId("zoom-reset").addEventListener("click", function () { choose(null); fitCity(); });

  /* ---------- כרטיס רחוב ---------- */

  function choose(id) {
    var card = byId("street-card");
    chosen = id;
    schedule();
    card.hidden = !id;
    if (!id) return card.replaceChildren();
    var street = streetById[id];
    var visit = demo ? null : records[id];
    var close = node("button", "card__close", "×");
    close.type = "button";
    close.setAttribute("aria-label", "סגירת הכרטיס");
    close.addEventListener("click", function () { choose(null); byId("base-map").focus({ preventScroll: true }); });
    var link = node("a", "tool" + (visit ? "" : " tool--main"), visit ? "פתיחה ביומן" : "לסמן ביומן");
    link.href = JOURNAL + "?street=" + encodeURIComponent(id);
    card.replaceChildren(close, node("h2", "", street.name),
      node("p", "", [street.area, kilometers(Geo.length(geo[id]))].filter(Boolean).join(" · ")),
      node("p", visit ? "card__lit" : "", visit ? (visit.date ? "דולק מ־" + dayName.format(new Date(visit.date + "T12:00")) : "דולק") : "עוד לא הלכתם כאן"), link);
  }

  map.on("click", function (event) {
    var near = Geo.nearest(streets.map(function (street) { return geo[street.id]; }), event.latlng.lat, event.latlng.lng, { limit: 1 })[0];
    var pixels = near ? near.distance * METER * Math.pow(2, map.getZoom() - ZOOM) : Infinity;
    choose(pixels <= 22 ? near.street.id : null);
  });

  /* ---------- חיפוש ---------- */

  var panel = byId("search-panel");
  var input = byId("street-input");
  var results = byId("search-results");
  var toggle = byId("search-toggle");

  function openSearch(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    if (open) { choose(null); input.focus(); renderResults(); } else toggle.focus();
  }

  function resultButton(title, note, action) {
    var item = node("li");
    var button = node("button", "search__result");
    button.type = "button";
    button.append(node("strong", "", title), node("span", "", note));
    button.addEventListener("click", function () { openSearch(false); action(); });
    item.append(button);
    return item;
  }

  function renderResults() {
    var text = input.value.trim();
    results.replaceChildren();
    if (!text) { byId("search-count").textContent = ""; return; }
    if (!searchIndex) searchIndex = Search.createIndex(streets);
    var query = Search.queryText(text);
    var found = Search.sorted(streets.filter(function (street) { return Search.matches(searchIndex, street, query); }), searchIndex, query, "asc");
    var shown = new Set(visits.slice(0, lit).map(function (visit) { return visit.id; }));
    var areas = [];
    streets.forEach(function (street) { if (street.area && street.area.indexOf(text) === 0 && areas.indexOf(street.area) === -1) areas.push(street.area); });
    areas.slice(0, 2).forEach(function (area) {
      var inside = streets.filter(function (street) { return street.area === area; });
      var litHere = inside.filter(function (street) { return shown.has(street.id); }).length;
      results.append(resultButton("שכונת " + area, number.format(litHere) + " מתוך " + number.format(inside.length) + " דולקים", function () {
        var bounds = L.latLngBounds([]);
        inside.forEach(function (street) { geo[street.id].paths.forEach(function (path) { path.forEach(function (point) { bounds.extend(point); }); }); });
        moveTo(bounds.getCenter(), Math.min(17, map.getBoundsZoom(bounds, false, L.point(60, 160))));
        say("שכונת " + area + ": " + litHere + " מתוך " + inside.length + " רחובות דולקים.");
      }));
    });
    found.slice(0, 8).forEach(function (street) {
      results.append(resultButton(street.name, street.area + (shown.has(street.id) ? " · דולק" : ""), function () {
        moveTo([street.lat, street.lng], Math.max(16, map.getZoom()));
        choose(street.id);
      }));
    });
    byId("search-count").textContent = !found.length && !areas.length ? "לא נמצא רחוב בשם הזה." : found.length > 8 ? "נמצאו " + number.format(found.length) + ", מוצגים 8 הראשונים." : "";
  }

  toggle.addEventListener("click", function () { openSearch(panel.hidden); });
  input.addEventListener("input", renderResults);
  panel.addEventListener("keydown", function (event) {
    var buttons = Array.prototype.slice.call(results.querySelectorAll("button"));
    var at = buttons.indexOf(document.activeElement);
    if (event.key === "Escape") { event.preventDefault(); openSearch(false); }
    else if (event.key === "Enter" && document.activeElement === input && buttons.length) { event.preventDefault(); buttons[0].click(); }
    else if (event.key === "ArrowDown" && buttons.length) { event.preventDefault(); buttons[Math.min(at + 1, buttons.length - 1)].focus(); }
    else if (event.key === "ArrowUp" && at !== -1) { event.preventDefault(); (at ? buttons[at - 1] : input).focus(); }
  });

  /* ---------- ציר הזמן ---------- */

  var range = byId("time-range");
  var play = byId("play");
  var playing = 0;

  /** הטקסט מעל הציר, וגם מה שקורא מסך אומר על המיקום בו */
  function showTime() {
    var last = visits[lit - 1];
    var when = demo ? "דוגמה" : last && last.day ? monthName.format(new Date(last.day + "T12:00")) : "לפני הכול";
    var text = when + " · " + (lit ? streetsText(lit) : "חושך");
    byId("time-label").textContent = text;
    range.value = String(lit);
    range.setAttribute("aria-valuetext", text);
    range.style.setProperty("--at", visits.length ? lit / visits.length : 0);
  }

  function setPlaying(on) {
    if (!on && playing) cancelAnimationFrame(playing);
    if (!on) playing = 0;
    play.textContent = on ? "עצירה" : lit < visits.length ? "המשך" : "הצגה מההתחלה";
  }

  function start() {
    if (lit >= visits.length) light(0);
    choose(null);
    var from = lit;
    var began = performance.now();
    var length = Math.max(2500, Math.min(14000, 4000 + visits.length * 40) * (visits.length - from) / visits.length);
    function step() {
      var part = Math.min(1, (performance.now() - began) / length);
      var next = from + Math.floor((visits.length - from) * part);
      if (next !== lit) { light(next, true); showTime(); }
      if (part < 1) { playing = requestAnimationFrame(step); return; }
      setPlaying(false);
      say("נדלקו " + streetsText(visits.length) + ".");
    }
    playing = requestAnimationFrame(step);
    setPlaying(true);
    showTime();
  }

  play.addEventListener("click", function () { if (playing) setPlaying(false); else start(); });
  range.addEventListener("input", function () {
    if (playing) setPlaying(false);
    light(Number(range.value), true);
    showTime();
    setPlaying(false);
  });

  /* ---------- תמונה לשיתוף ---------- */

  /** מה שדולק עכשיו על המפה, גם אם ציר הזמן נעצר באמצע */
  function drawImage() {
    var width = 1080, height = 1350;
    var image = node("canvas");
    image.width = width;
    image.height = height;
    var target = image.getContext("2d");
    target.fillStyle = "#070b16";
    target.fillRect(0, 0, width, height);
    var north = L.CRS.EPSG3857.latLngToPoint(L.latLng(CITY[1][0], CITY[0][1]), ZOOM);
    var south = L.CRS.EPSG3857.latLngToPoint(L.latLng(CITY[0][0], CITY[1][1]), ZOOM);
    var scale = Math.min((width - 80) / (south.x - north.x), 960 / (south.y - north.y));
    paint(target, {
      width: width, height: height, ratio: 1, scale: scale, night: false, now: performance.now() + FLASH_MS,
      left: ((north.x + south.x) / 2 - center.x) * scale - width / 2, top: ((north.y + south.y) / 2 - center.y) * scale - 742
    });
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.direction = "rtl";
    target.textAlign = "center";
    target.fillStyle = "#fff1cf";
    target.font = "700 76px 'Segoe UI', Arial, sans-serif";
    target.fillText(User && User.name ? "ירושלים של " + User.name : "ירושלים שלי", width / 2, 128, width - 100);
    target.fillStyle = "#ffb84d";
    target.font = "600 40px 'Segoe UI', Arial, sans-serif";
    target.fillText(streetsText(lit) + " · " + kilometers(litMeters(lit)) + " ברגל", width / 2, 194);
    target.fillStyle = "#a9b4cf";
    target.font = "400 24px 'Segoe UI', Arial, sans-serif";
    target.fillText("ירושלים ברגל", width / 2, height - 62);
    target.direction = "ltr";
    target.fillText("© OpenStreetMap contributors", width / 2, height - 28);
    return image;
  }

  byId("save-image").addEventListener("click", function () {
    if (!lit) { light(visits.length); showTime(); setPlaying(false); }
    drawImage().toBlob(function (blob) {
      if (!blob) return say("יצירת התמונה נכשלה.");
      var name = "jerusalem-lights" + (User ? User.fileTag() : "") + ".png";
      var file = window.File ? new File([blob], name, { type: "image/png" }) : null;
      if (file && navigator.canShare && navigator.canShare({ files: [file] }) && window.matchMedia("(pointer: coarse)").matches) {
        navigator.share({ files: [file], title: "ירושלים ברגל" }).catch(function () { /* חלון השיתוף נסגר */ });
        return;
      }
      var link = node("a");
      link.href = URL.createObjectURL(blob);
      link.download = name;
      link.click();
      setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
      say("התמונה ירדה למכשיר.");
    }, "image/png");
  });

  /* ---------- התחלה ועדכון ---------- */

  function show() {
    setPlaying(false);
    var some = visits.length > 0;
    byId("empty").hidden = some;
    byId("save-image").hidden = !some || demo;
    byId("time").hidden = visits.length < 2;
    range.max = String(visits.length);
    showNumbers();
    showTime();
  }

  byId("demo").addEventListener("click", function () {
    demo = true;
    visits = demoVisits();
    light(0);
    show();
    moveTo([31.7815, 35.2175], window.innerWidth < 700 ? 13.5 : 14.25);
    start();
    play.focus();
  });

  window.addEventListener("storage", function (event) {
    if (event.key !== window.JLMStore.KEY) return;
    var before = new Set(demo ? [] : visits.map(function (visit) { return visit.id; }));
    demo = false;
    readJournal();
    if (chosen && !streetById[chosen]) choose(null);
    light(0);
    light(visits.length);
    if (!reduced.matches) visits.forEach(function (visit) {
      if (!before.has(visit.id)) flashes.push({ path: trace(new Path2D(), visit.id), start: performance.now() });
    });
    show();
    if (chosen) choose(chosen);
  });

  if (User && User.name) byId("page-title").textContent = "ירושלים של " + User.name + ", מוארת";
  byId("journal-link").href = byId("empty-link").href = JOURNAL;
  readJournal();
  light(visits.length);
  show();
  fitCity();
})();
