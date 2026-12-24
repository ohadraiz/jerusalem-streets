(function () {
  "use strict";
  var baseStreets = window.JLM_DATA && window.JLM_DATA.streets;
  var canvas = document.getElementById("sky");
  var Search = window.JLMStreetSearch; // חסר כשהדפדפן מחזיק עותק ישן של הדף — המפה מוצגת גם בלעדיו
  if (!Array.isArray(baseStreets) || !canvas || !window.L) return;
  var data = baseStreets; // הרחובות שמצוירים: רחובות הבסיס בלי אלה שנמחקו ביומן
  var searchIndex = null;
  var ctx = canvas.getContext("2d");
  var mask = document.getElementById("light-mask");
  var maskCtx = mask.getContext("2d");
  var map = L.map("base-map", { zoomControl: false, zoomAnimation: false, attributionControl: false });
  var tileStatus = document.getElementById("tile-status");
  if (location.protocol === "http:" || location.protocol === "https:") {
    var tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    });
    tiles.on("tileerror", function () {
      tileStatus.textContent = "לא ניתן לטעון את מפת הרקע כרגע. הרחובות והביקורים עדיין מוצגים.";
      tileStatus.hidden = false;
    });
    tiles.addTo(map);
  } else {
    tileStatus.textContent = "מפת הרקע אינה זמינה כשפותחים קובץ ישירות. פתחו את היומן דרך השרת המקומי כדי להציג אותה.";
    tileStatus.hidden = false;
  }
  map.fitBounds([[31.717288, 35.15758], [31.86143, 35.259815]], { padding: [20, 20], animate: false });
  var reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var STORE_THEME = (window.JLM_BETA ? "jlm-street-journal-beta-v1" : "jlm-street-journal-v1") + "-constellation-theme";
  var dpr = 1, width = 0, height = 0;
  var points = [], paths = [], matches = [], selected = -1, visitedIds = new Set(), queryTimer = 0;
  var litByClick = new Set();
  var lightEverything = false, visitRecords = Object.create(null), newVisits = new Set();
  var seenKey = (window.JLM_BETA ? "jlm-beta" : "jlm") + "-constellation-seen-visits-v1";
  var revealed = data.length;
  var lightStarted = 0, lightFrame = 0, lightDuration = 5000, lastLightFrame = 0;
  var input = document.getElementById("street-input");
  var results = document.getElementById("search-results");
  var areaSelect = document.getElementById("area-filter");
  var popup = document.getElementById("street-popup");
  if (window.JLM_BETA) document.getElementById("journal-link").href = "beta.html";
  var areas = Object.create(null);
  var geoById = Object.create(null);
  ((window.JLM_GEO && window.JLM_GEO.streets) || []).forEach(function (s) { geoById[s.id] = s.paths; });
  function idFor(street) { return typeof street.id === "string" ? street.id : street.name + "\u0000" + street.area; }
  function projectCoordinate(lat, lng) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { x: NaN, y: NaN };
    return map.latLngToContainerPoint([lat, lng]);
  }
  function project() {
    points = data.map(function (s) {
      return projectCoordinate(s.lat, s.lng);
    });
    paths = data.map(function (s) {
      return (geoById[s.id] || []).map(function (path) {
        return path.filter(function (c) { return Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]); })
          .map(function (c) { return projectCoordinate(c[0], c[1]); });
      }).filter(function (path) { return path.length >= 2; });
    });
  }
  function screen(p) { return p; }
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth; height = window.innerHeight;
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    mask.width = canvas.width; mask.height = canvas.height;
    project(); render();
  }
  function matching(i) { return matches.indexOf(i) !== -1; }
  function lightLevel() {
    if (reduced || !lightStarted) return 1;
    var progress = Math.min(1, (performance.now() - lightStarted) / lightDuration);
    return 1 - Math.pow(1 - Math.max(0, progress), 3);
  }
  function animateLight() {
    if (lightFrame || reduced || document.hidden) return;
    function frame() {
      lightFrame = 0;
      if (document.hidden) return;
      if (!lastLightFrame || performance.now() - lastLightFrame >= 65 || lightLevel() >= 1) {
        lastLightFrame = performance.now(); render();
      }
      if (lightLevel() < 1) lightFrame = requestAnimationFrame(frame);
    }
    lightFrame = requestAnimationFrame(frame);
  }
  function render() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, height);
    var light = lightLevel();
    maskCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    maskCtx.globalCompositeOperation = "source-over";
    maskCtx.clearRect(0, 0, width, height);
    maskCtx.fillStyle = lightEverything ? "rgba(3,4,5,.08)" : "rgba(3,4,5,.93)";
    maskCtx.fillRect(0, 0, width, height);
    maskCtx.globalCompositeOperation = "destination-out";
    maskCtx.lineCap = "round"; maskCtx.lineJoin = "round";
    // Keep the illuminated area tied to map distance, rather than to screen pixels.
    var lightScale = Math.pow(2, map.getZoom() - 15);
    maskCtx.lineWidth = 20 * lightScale;
    maskCtx.shadowColor = "rgba(0,0,0,.7)"; maskCtx.shadowBlur = 13 * lightScale;
    data.forEach(function (street, i) {
      var isLit = lightEverything || litByClick.has(idFor(street));
      if (!visitedIds.has(idFor(street)) && !isLit) return;
      maskCtx.strokeStyle = "rgba(0,0,0," + (isLit ? .8 : .8 * light) + ")";
      if (!paths[i].length) {
        if (Number.isFinite(points[i].x) && Number.isFinite(points[i].y)) {
          maskCtx.beginPath();
          maskCtx.arc(points[i].x, points[i].y, 10 * lightScale, 0, Math.PI * 2);
          maskCtx.fillStyle = maskCtx.strokeStyle;
          maskCtx.fill();
        }
        return;
      }
      maskCtx.beginPath();
      paths[i].forEach(function (path) {
        maskCtx.moveTo(path[0].x, path[0].y);
        for (var j = 1; j < path.length; j++) maskCtx.lineTo(path[j].x, path[j].y);
      });
      maskCtx.stroke();
    });
    maskCtx.shadowBlur = 0; maskCtx.globalCompositeOperation = "source-over";
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    // Paint visited roads last so their light is not obscured by the background network.
    [false, true].forEach(function (bright) {
      for (var i = 0; i < data.length; i++) {
        var isVisited = visitedIds.has(idFor(data[i]));
        var gold = isVisited && map.getZoom() >= 15;
        if (gold !== bright) continue;
        ctx.strokeStyle = gold ? "rgba(255,209,102," + (.7 * light) + ")" : "rgba(177,184,193,.6)";
        ctx.lineWidth = gold ? Math.max(0.7, Math.min(2, 2 * lightScale)) : 1.1;
        ctx.shadowColor = "#ffbc42";
        ctx.shadowBlur = gold ? Math.min(newVisits.has(idFor(data[i])) && light < 1 ? 24 : 14, 10 * lightScale) * light : 0;
        if (paths[i].length) {
          ctx.beginPath();
          paths[i].forEach(function (path) {
            var p = screen(path[0]); ctx.moveTo(p.x, p.y);
            for (var j = 1; j < path.length; j++) { p = screen(path[j]); ctx.lineTo(p.x, p.y); }
          });
          ctx.stroke();
          if (gold) {
            ctx.strokeStyle = "rgba(255,245,202," + (.55 * light) + ")";
            ctx.lineWidth = Math.max(.4, Math.min(.8, .8 * lightScale));
            ctx.shadowBlur = Math.min(8, 5 * lightScale) * light;
            ctx.stroke();
          }
        } else if (Number.isFinite(points[i].x) && Number.isFinite(points[i].y)) {
          var p = screen(points[i]);
          ctx.beginPath(); ctx.arc(p.x, p.y, bright ? 2.5 : 1, 0, Math.PI * 2);
          ctx.fillStyle = ctx.strokeStyle; ctx.fill();
        }
      }
    });
    ctx.shadowBlur = 0;
    // Named squares are independent journal entries. Draw their own geometry on top
    // so a neighbouring visited street cannot visually mark an unvisited square.
    if (map.getZoom() >= 15) {
      data.forEach(function (street, i) {
        if (!/^כי?כר(?:\s|$)/.test(street.name) || visitedIds.has(idFor(street)) || !paths[i].length) return;
        ctx.beginPath();
        paths[i].forEach(function (path) {
          ctx.moveTo(path[0].x, path[0].y);
          for (var j = 1; j < path.length; j++) ctx.lineTo(path[j].x, path[j].y);
        });
        ctx.strokeStyle = "rgba(3,4,5,.9)"; ctx.lineWidth = 4; ctx.stroke();
        ctx.strokeStyle = "#c4cbd3";
        ctx.lineWidth = 1.5; ctx.stroke();
      });
    }
    document.getElementById("drawn-count").textContent = Math.min(revealed, data.length).toLocaleString("he-IL");
  }
  function loadVisited() {
    var total = data.length;
    try {
      var loaded = window.JLMStore && window.JLMStore.load();
      if (!loaded || loaded.status === "corrupt" || loaded.status === "unavailable") return;
      visitRecords = loaded.state.visited || Object.create(null);
      // אותה רשימה כמו ביומן: בסיס ועוד רחובות שנוספו, פחות רחובות שנמחקו
      var deleted = new Set(loaded.state.deleted);
      var isActive = function (street) { return !deleted.has(street.id); };
      data = baseStreets.filter(isActive);
      var active = data.concat(loaded.state.custom.filter(isActive));
      total = active.length;
      active.forEach(function (street) {
        if (Object.prototype.hasOwnProperty.call(visitRecords, street.id)) visitedIds.add(street.id);
      });
    } catch (e) {}
    searchIndex = null;
    document.getElementById("visited-count").textContent = visitedIds.size.toLocaleString("he-IL");
    document.getElementById("map-progress").textContent = visitedIds.size.toLocaleString("he-IL") + " מתוך " + total.toLocaleString("he-IL") + " רחובות";
  }
  /** מיקומי הרחובות שמתאימים לחיפוש — אותם כללים ואותו סדר כמו ביומן */
  function findStreets(text, area) {
    if (!Search) return findPlainText(text, area);
    var query = Search.queryText(text);
    if (!searchIndex) searchIndex = Search.createIndex(data);
    var positions = new Map();
    var found = data.filter(function (street, i) {
      if ((area && street.area !== area) || !Search.matches(searchIndex, street, query)) return false;
      positions.set(street, i);
      return true;
    });
    return Search.sorted(found, searchIndex, query, "asc").map(function (street) { return positions.get(street); });
  }
  function findPlainText(text, area) {
    var found = [];
    data.forEach(function (street, i) {
      if ((!area || street.area === area) && (street.name + "\n" + street.area).indexOf(text) !== -1) found.push(i);
    });
    return found;
  }
  function selectStreet(i) {
    if (i < 0 || !data[i]) return;
    selected = i;
    document.getElementById("sel-status").textContent = "נבחר: " + data[i].name + ", " + data[i].area;
    render();
    // The journal remains authoritative for visit editing; never mutate its store here.
    window.location.href = (window.JLM_BETA ? "beta.html?street=" : "app.html?street=") + encodeURIComponent(data[i].id || data[i].name);
  }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, function (c) { return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
  function updateSearch() {
    clearTimeout(queryTimer);
    queryTimer = setTimeout(function () {
      var q = input.value.trim(), area = areaSelect.value;
      matches = findStreets(q, area);
      results.textContent = "";
      matches.slice(0, 40).forEach(function (i) {
        var li = document.createElement("li"), button = document.createElement("button");
        button.type = "button";
        button.innerHTML = "<span>" + escapeHtml(data[i].name) + "</span><span class=\"area\">" + escapeHtml(data[i].area) + "</span>";
        button.addEventListener("click", function () { selectStreet(i); });
        li.appendChild(button); results.appendChild(li);
      });
      document.getElementById("search-count").textContent = (q || area) ? matches.length.toLocaleString("he-IL") + " תוצאות" : "";
      render();
    }, 120);
  }
  function clamp() {
    return;
  }
  loadVisited();
  data.forEach(function (s) { areas[s.area] = (areas[s.area] || 0) + 1; });
  Object.keys(areas).sort(function (a, b) { return a.localeCompare(b, "he"); }).forEach(function (area) {
    var option = document.createElement("option");
    option.value = area; option.textContent = area + " (" + areas[area] + ")";
    areaSelect.appendChild(option);
  });
  Object.keys(areas).sort(function (a, b) { return areas[b] - areas[a]; }).slice(0, 8).forEach(function (area) {
    var button = document.createElement("button"), dot = document.createElement("span");
    button.type = "button"; dot.className = "dot"; dot.style.backgroundColor = "#d4af37";
    button.appendChild(dot); button.appendChild(document.createTextNode(area + " (" + areas[area] + ")"));
    button.addEventListener("click", function () { areaSelect.value = area; updateSearch(); input.focus(); });
    document.getElementById("legend").appendChild(button);
  });
  document.getElementById("street-total").textContent = data.length.toLocaleString("he-IL");
  document.getElementById("light-all").addEventListener("click", function () {
    lightEverything = !lightEverything;
    this.setAttribute("aria-pressed", String(lightEverything));
    this.textContent = lightEverything ? "חזרה לתאורה שלי" : "הצגת כל ירושלים";
    if (lightEverything) {
      map.fitBounds([[31.717288, 35.15758], [31.86143, 35.259815]], { padding: [20, 20], animate: !reduced });
    }
    render();
  });
  document.getElementById("map-zoom-in").addEventListener("click", function () { map.zoomIn(); });
  document.getElementById("map-zoom-out").addEventListener("click", function () { map.zoomOut(); });
  input.addEventListener("input", updateSearch);
  areaSelect.addEventListener("change", updateSearch);
  document.getElementById("street-clear").addEventListener("click", function () { input.value = ""; areaSelect.value = ""; updateSearch(); input.focus(); });
  document.getElementById("random-street").addEventListener("click", function () { selectStreet(Math.floor(Math.random() * data.length)); });
  document.getElementById("zoom-reset").addEventListener("click", function () { map.fitBounds([[31.717288, 35.15758], [31.86143, 35.259815]]); });
  document.querySelectorAll("[data-theme-value]").forEach(function (button) {
    button.addEventListener("click", function () {
      var theme = button.getAttribute("data-theme-value");
      document.documentElement.setAttribute("data-theme", theme);
      document.querySelectorAll("[data-theme-value]").forEach(function (b) { b.setAttribute("aria-pressed", String(b === button)); });
      try { localStorage.setItem(STORE_THEME, theme); } catch (e) {}
    });
  });
  try {
    var savedTheme = localStorage.getItem(STORE_THEME);
    if (["day", "sunset", "night"].indexOf(savedTheme) !== -1) {
      document.documentElement.setAttribute("data-theme", savedTheme);
      document.querySelectorAll("[data-theme-value]").forEach(function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-theme-value") === savedTheme)); });
    }
  } catch (e) {}
  function toggleTemporaryStreet(index, x, y) {
    selected = index;
    var chosenId = idFor(data[index]);
    if (!lightEverything) {
      if (litByClick.has(chosenId)) litByClick.delete(chosenId); else litByClick.add(chosenId);
    }
    var visit = visitRecords[chosenId];
    popup.textContent = data[index].name + " · " + data[index].area +
      (visit ? " · ביקרתם" + (visit.date ? " בתאריך " + visit.date : "") : " · טרם סומן ביומן") +
      (lightEverything ? "" : litByClick.has(chosenId) ? " · תאורה זמנית פועלת" : " · תאורה זמנית כבויה");
    popup.hidden = false;
    popup.style.left = Math.max(8, Math.min(x + 12, width - popup.offsetWidth - 8)) + "px";
    popup.style.top = Math.max(8, Math.min(y + 12, height - popup.offsetHeight - 8)) + "px";
    render();
  }
  var picker = document.getElementById("keyboard-picker");
  var pickerToggle = document.getElementById("keyboard-picker-toggle");
  var pickerInput = document.getElementById("keyboard-street-search");
  var pickerResults = document.getElementById("keyboard-street-results");
  function closeKeyboardPicker() {
    picker.hidden = true;
    pickerToggle.setAttribute("aria-expanded", "false");
    pickerToggle.focus();
  }
  pickerToggle.addEventListener("click", function () {
    picker.hidden = !picker.hidden;
    pickerToggle.setAttribute("aria-expanded", String(!picker.hidden));
    if (!picker.hidden) { renderKeyboardResults(); pickerInput.focus(); }
  });
  document.getElementById("keyboard-picker-close").addEventListener("click", closeKeyboardPicker);
  picker.addEventListener("keydown", function (event) { if (event.key === "Escape") { event.preventDefault(); closeKeyboardPicker(); } });
  function renderKeyboardResults() {
    var query = pickerInput.value.trim();
    pickerResults.textContent = "";
    var found = query ? findStreets(query, "") : [];
    found.slice(0, 40).forEach(function (index) {
      var li = document.createElement("li"), button = document.createElement("button");
      button.type = "button";
      button.textContent = data[index].name + " · " + data[index].area;
      button.addEventListener("click", function () {
        var street = data[index];
        var lat = street.lat, lng = street.lng;
        if ((!Number.isFinite(lat) || !Number.isFinite(lng)) && geoById[street.id]) {
          var coordinates = geoById[street.id].flat().find(function (p) {
            return Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]);
          });
          if (coordinates) { lat = coordinates[0]; lng = coordinates[1]; }
        }
        if (Number.isFinite(lat) && Number.isFinite(lng)) map.setView([lat, lng], Math.max(15, map.getZoom()), { animate: false });
        var point = points[index];
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) point = { x: width / 2, y: height / 2 };
        toggleTemporaryStreet(index, point.x, point.y);
        document.getElementById("keyboard-results-status").textContent = popup.textContent;
      });
      li.appendChild(button); pickerResults.appendChild(li);
    });
    document.getElementById("keyboard-results-status").textContent = query
      ? found.length + " תוצאות" + (found.length > 40 ? ", מוצגות 40 הראשונות; אפשר לדייק את החיפוש" : "")
      : "הקלידו כדי למצוא רחוב. בחירה מאירה זמנית ואינה מסמנת ביקור.";
  }
  pickerInput.addEventListener("input", renderKeyboardResults);
  pickerInput.addEventListener("keydown", function (event) {
    var first = pickerResults.querySelector("button");
    if (!first) return;
    if (event.key === "ArrowDown") { event.preventDefault(); first.focus(); }
    else if (event.key === "Enter") { event.preventDefault(); first.click(); }
  });
  pickerResults.addEventListener("keydown", function (event) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    var buttons = Array.prototype.slice.call(pickerResults.querySelectorAll("button"));
    var index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === "ArrowUp" && index === 0) pickerInput.focus();
    else buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
  });
  map.on("click", function (e) {
    var clickX = e.containerPoint.x, clickY = e.containerPoint.y;
      var best = -1, bestD = 18 * 18;
      points.forEach(function (point, i) {
        if (!paths[i].length) {
          var p = screen(point), dx = p.x - clickX, dy = p.y - clickY, d = dx * dx + dy * dy;
          if (d < bestD) { best = i; bestD = d; }
          return;
        }
        paths[i].forEach(function (path) {
          for (var j = 1; j < path.length; j++) {
            var a = screen(path[j - 1]), b = screen(path[j]);
            var vx = b.x - a.x, vy = b.y - a.y, length = vx * vx + vy * vy;
            var t = length ? Math.max(0, Math.min(1, ((clickX - a.x) * vx + (clickY - a.y) * vy) / length)) : 0;
            var dx = clickX - (a.x + t * vx), dy = clickY - (a.y + t * vy), distance = dx * dx + dy * dy;
            if (distance < bestD) { best = i; bestD = distance; }
          }
        });
      });
      if (best >= 0) {
        toggleTemporaryStreet(best, clickX, clickY);
      } else { selected = -1; popup.hidden = true; render(); }
  });
  map.on("move zoom", function () { popup.hidden = true; project(); render(); });
  window.addEventListener("resize", resize);
  window.addEventListener("storage", function (e) {
    if (e.key === window.JLMStore.KEY) {
      var before = new Set(visitedIds);
      visitedIds.clear(); loadVisited();
      // רחוב שנמחק או הוחזר משנה את המיקומים ברשימה — מחשבים ומחפשים מחדש
      selected = -1; popup.hidden = true;
      project(); updateSearch();
      if (!picker.hidden) renderKeyboardResults();
      newVisits = new Set(Array.from(visitedIds).filter(function (id) { return !before.has(id); }));
      rememberVisits();
      lightStarted = performance.now(); render(); animateLight();
    }
  });
  document.addEventListener("visibilitychange", function () { if (!document.hidden && lightLevel() < 1) animateLight(); });
  function rememberVisits() {
    try { sessionStorage.setItem(seenKey, JSON.stringify(Array.from(visitedIds))); } catch (e) {}
  }
  lightStarted = performance.now();
  try {
    var previouslySeen = JSON.parse(sessionStorage.getItem(seenKey) || "null");
    if (Array.isArray(previouslySeen)) {
      var previousSet = new Set(previouslySeen);
      newVisits = new Set(Array.from(visitedIds).filter(function (id) { return !previousSet.has(id); }));
    }
  } catch (e) {}
  rememberVisits(); resize();
  animateLight();
})();
