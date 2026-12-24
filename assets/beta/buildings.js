/**
 * שכבת מבנים בתלת־ממד מעל מפת Leaflet.
 *
 * Leaflet שטוח, ולכן הנפח מצויר כאן על canvas: לכל מבנה בסיס וגג, והגג "נוטה" הלאה מנקודת
 * המבט שמתחת למסך — כך רואים את הקירות שפונים אל הצופה. הרחובות נשארים מעל השכבה וניתנים ללחיצה.
 *
 * נתונים: data/buildings/<x>_<y>.json, ריבועי זום 15 שנבנו מ-OpenStreetMap ב-tools/build-buildings.js.
 * מבנה שליד רחוב שסומן ביומן נצבע בכחול. הגובה ברוב המבנים משוער.
 *
 * חושף: window.JLMBuildings — map.js מחבר אליו את המפה, map-tools.js מפעיל את הכפתור.
 */
(function () {
  "use strict";

  var DATA = "data/buildings/";
  var TILE_ZOOM = 15;
  var MIN_ZOOM = 16;
  var EXTENT = 4096;
  var EARTH_M = 40075016.686;
  var CAMERA_HEIGHT = 980; // פיקסלים; נמוך יותר = הטיה חזקה יותר
  var CAMERA_Y = 1.3; // נקודת המבט: מתחת לקצה התחתון של המסך, ביחס לגובהו
  var PAD = 0.12; // שוליים מצוירים מעבר למסך, כדי שגרירה קצרה לא תחשוף קצה ריק
  var RISE_MS = 520;
  var PULSE_MS = 900;
  var SLOW_FRAME_MS = 24; // מכשיר שמצייר לאט יותר מזה מצייר רק כשהמפה נעצרת
  var MAX_TILES = 48;
  var RETRY_MS = 15000;
  var SUN = [-0.95, 0.32];

  var PALETTE = {
    plain: { roof: "#efe4cd", walls: ["#dfcfae", "#cfbb93", "#bfa97e", "#ad966b"], line: "rgba(112, 90, 54, 0.5)" },
    visited: { roof: "#ccd9ff", walls: ["#a3b9f6", "#86a0ee", "#6a87e2", "#5473d0"], line: "rgba(24, 73, 198, 0.6)" }
  };

  var map = null;
  var canvas = null;
  var ctx = null;
  var enabled = false;
  var zooming = false;
  var frame = 0;
  var lastCost = 0;
  var index = null;
  var indexRequest = null;
  var tiles = new Map(); // שם → { status, buildings, bornAt, usedAt }
  var pulses = Object.create(null); // מזהה רחוב → זמן התחלה
  var listeners = [];

  function now() { return window.performance ? window.performance.now() : Date.now(); }

  function calm() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function visited(id) {
    return !!(id && window.JLMAPI && window.JLMAPI.isVisited(id));
  }

  /* ---------- נתונים ---------- */

  function loadIndex() {
    if (index || indexRequest) return indexRequest;
    indexRequest = fetch(DATA + "index.json")
      .then(function (response) { return response.ok ? response.json() : Promise.reject(new Error("index")); })
      .then(function (data) {
        index = Object.create(null);
        (data.tiles || []).forEach(function (name) { index[name] = true; });
        notify();
        schedule();
      })
      .catch(function () { /* אין רשת ואין עותק שמור — ננסה שוב בפתיחה או בתזוזה הבאה */ })
      .then(function () { indexRequest = null; });
    return indexRequest;
  }

  /** מפענח ריבוע: קואורדינטות מוחלטות, מרכז, וגוון לכל קיר לפי הכיוון שלו */
  function decode(data) {
    var streets = data.s || [];
    return (data.b || []).map(function (row) {
      var count = (row.length - 2) / 2;
      var points = new Float32Array(count * 2);
      var shades = new Uint8Array(count);
      var x = 0, y = 0, sumX = 0, sumY = 0, i;
      for (i = 0; i < count; i += 1) {
        x += row[2 + i * 2];
        y += row[3 + i * 2];
        points[i * 2] = x;
        points[i * 2 + 1] = y;
        sumX += x;
        sumY += y;
      }
      var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (i = 0; i < count; i += 1) {
        var j = (i + 1) % count;
        var dx = points[j * 2] - points[i * 2];
        var dy = points[j * 2 + 1] - points[i * 2 + 1];
        var size = Math.hypot(dx, dy) || 1;
        var light = (dy / size) * SUN[0] + (-dx / size) * SUN[1];
        shades[i] = Math.min(3, Math.floor((1 - light) * 2));
        minX = Math.min(minX, points[i * 2]); maxX = Math.max(maxX, points[i * 2]);
        minY = Math.min(minY, points[i * 2 + 1]); maxY = Math.max(maxY, points[i * 2 + 1]);
      }
      return { height: row[0], street: row[1] >= 0 ? streets[row[1]] : null, points: points, shades: shades,
        cx: sumX / count, cy: sumY / count, minX: minX, minY: minY, maxX: maxX, maxY: maxY };
    });
  }

  function loadTile(name) {
    var known = tiles.get(name);
    if (known && (known.status !== "failed" || now() - known.failedAt < RETRY_MS)) return known;
    var tile = { status: "loading", buildings: [], bornAt: 0, usedAt: now() };
    tiles.set(name, tile);
    fetch(DATA + name + ".json")
      .then(function (response) { return response.ok ? response.json() : Promise.reject(new Error("tile")); })
      .then(function (data) {
        tile.buildings = decode(data);
        tile.status = "ready";
        tile.bornAt = now();
        schedule();
      })
      .catch(function () {
        tile.status = "failed";
        tile.failedAt = now();
      });
    return tile;
  }

  /** משאיר בזיכרון רק את הריבועים שהיו בשימוש לאחרונה */
  function trimTiles() {
    if (tiles.size <= MAX_TILES) return;
    Array.from(tiles.entries())
      .sort(function (a, b) { return a[1].usedAt - b[1].usedAt; })
      .slice(0, tiles.size - MAX_TILES)
      .forEach(function (entry) { tiles.delete(entry[0]); });
  }

  /* ---------- ציור ---------- */

  function active() {
    return !!(map && enabled && !zooming && map.getZoom() >= MIN_ZOOM);
  }

  function schedule() {
    if (frame || !map) return;
    frame = window.requestAnimationFrame(function () {
      frame = 0;
      draw();
    });
  }

  function ease(t) { return 1 - Math.pow(1 - t, 3); }

  function draw() {
    if (!active()) {
      canvas.style.opacity = "0";
      return;
    }
    if (!index) { loadIndex(); return; }

    var started = now();
    var size = map.getSize();
    var zoom = map.getZoom();
    var pad = Math.round(Math.max(size.x, size.y) * PAD);
    var width = size.x + pad * 2;
    var height = size.y + pad * 2;
    var ratio = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      canvas.style.width = width + "px";
      canvas.style.height = height + "px";
    }
    window.L.DomUtil.setPosition(canvas, map.containerPointToLayerPoint([-pad, -pad]));
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineJoin = "round";
    ctx.lineWidth = 0.7;

    var origin = map.project(map.containerPointToLatLng([0, 0]), zoom);
    var left = origin.x - pad;
    var top = origin.y - pad;
    var tileSize = 256 * Math.pow(2, zoom - TILE_ZOOM);
    var scale = tileSize / EXTENT;
    var pixelsPerMeter = 256 * Math.pow(2, zoom) / (EARTH_M * Math.cos(map.getCenter().lat * Math.PI / 180));
    var cameraX = pad + size.x / 2;
    var cameraY = pad + size.y * CAMERA_Y;
    var still = calm();
    var moving = false;
    var list = [];

    for (var tx = Math.floor(left / tileSize); tx <= Math.floor((left + width) / tileSize); tx += 1) {
      for (var ty = Math.floor(top / tileSize); ty <= Math.floor((top + height) / tileSize); ty += 1) {
        var name = tx + "_" + ty;
        if (!index[name]) continue;
        var tile = loadTile(name);
        tile.usedAt = started;
        if (tile.status !== "ready") continue;
        var rise = still ? 1 : Math.min(1, (started - tile.bornAt) / RISE_MS);
        if (rise < 1) moving = true;
        var offsetX = tx * tileSize - left;
        var offsetY = ty * tileSize - top;
        for (var i = 0; i < tile.buildings.length; i += 1) {
          var b = tile.buildings[i];
          if (offsetX + b.maxX * scale < 0 || offsetX + b.minX * scale > width ||
              offsetY + b.maxY * scale < 0 || offsetY + b.minY * scale > height + 60) continue;
          var dx = offsetX + b.cx * scale - cameraX;
          var dy = offsetY + b.cy * scale - cameraY;
          list.push({ b: b, x: offsetX, y: offsetY, far: dx * dx + dy * dy, rise: ease(rise) });
        }
      }
    }

    /* מהרחוק לקרוב: מבנה קרוב נוטה אל מעל מה שמאחוריו ומסתיר אותו */
    list.sort(function (a, b) { return b.far - a.far; });
    list.forEach(function (item) {
      var grow = item.rise;
      var began = item.b.street ? pulses[item.b.street] : 0;
      if (began) {
        var t = (started - began) / PULSE_MS;
        if (t >= 1) delete pulses[item.b.street];
        else { grow *= 1 + Math.sin(t * Math.PI) * 0.9; moving = true; }
      }
      drawBuilding(item, scale, pixelsPerMeter * grow, cameraX, cameraY, zoom);
    });

    canvas.style.opacity = "1";
    lastCost = now() - started;
    trimTiles();
    if (moving) schedule();
  }

  function drawBuilding(item, scale, pixelsPerMeter, cameraX, cameraY, zoom) {
    var b = item.b;
    var colors = visited(b.street) ? PALETTE.visited : PALETTE.plain;
    var raised = Math.min(b.height * pixelsPerMeter, CAMERA_HEIGHT * 0.45);
    var k = CAMERA_HEIGHT / (CAMERA_HEIGHT - raised);
    var count = b.shades.length;
    var points = b.points;
    var roof = new Path2D();
    var ax = item.x + points[(count - 1) * 2] * scale;
    var ay = item.y + points[(count - 1) * 2 + 1] * scale;

    for (var i = 0; i < count; i += 1) {
      var bx = item.x + points[i * 2] * scale;
      var by = item.y + points[i * 2 + 1] * scale;
      var roofX = cameraX + (bx - cameraX) * k;
      var roofY = cameraY + (by - cameraY) * k;
      /* הקיר a→b נראה רק אם הוא פונה אל נקודת המבט */
      if ((by - ay) * (cameraX - ax) - (bx - ax) * (cameraY - ay) > 0) {
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.lineTo(roofX, roofY);
        ctx.lineTo(cameraX + (ax - cameraX) * k, cameraY + (ay - cameraY) * k);
        ctx.closePath();
        ctx.fillStyle = colors.walls[b.shades[(i + count - 1) % count]];
        ctx.fill();
      }
      if (i) roof.lineTo(roofX, roofY);
      else roof.moveTo(roofX, roofY);
      ax = bx;
      ay = by;
    }
    roof.closePath();
    ctx.fillStyle = colors.roof;
    ctx.fill(roof);
    if (zoom >= 17) {
      ctx.strokeStyle = colors.line;
      ctx.stroke(roof);
    }
  }

  /* ---------- חיבור למפה ---------- */

  function notify() {
    listeners.forEach(function (listener) { listener(api.state()); });
  }

  var api = window.JLMBuildings = {
    MIN_ZOOM: MIN_ZOOM,

    attach: function (leafletMap) {
      map = leafletMap;
      var pane = map.createPane("jlm-buildings");
      pane.style.zIndex = 350; // מעל האריחים (200), מתחת לרחובות (400)
      pane.style.pointerEvents = "none";
      canvas = document.createElement("canvas");
      canvas.className = "map-buildings";
      canvas.setAttribute("aria-hidden", "true");
      canvas.style.opacity = "0";
      pane.appendChild(canvas);
      ctx = canvas.getContext("2d");
      if (!ctx || !window.Path2D) { map = null; return false; }

      map.on("zoomstart", function () { zooming = true; canvas.style.opacity = "0"; });
      map.on("zoomend", function () { zooming = false; notify(); schedule(); });
      map.on("move", function () { if (lastCost < SLOW_FRAME_MS) schedule(); });
      map.on("moveend resize viewreset", schedule);
      if (window.JLMBus) {
        window.JLMBus.addEventListener("visited-change", function (event) {
          var detail = event.detail || {};
          if (detail.visited && !calm()) pulses[detail.id] = now();
          schedule();
        });
        window.JLMBus.addEventListener("visited-replace", schedule);
      }
      window.addEventListener("online", schedule);
      schedule();
      return true;
    },

    setEnabled: function (on) {
      enabled = !!on;
      if (enabled && map && !calm()) {
        /* הדלקה מחדש: המבנים שכבר בזיכרון צומחים שוב מהקרקע */
        tiles.forEach(function (tile) { if (tile.status === "ready") tile.bornAt = now(); });
      }
      notify();
      if (map) schedule();
    },

    onChange: function (listener) { listeners.push(listener); },

    state: function () {
      return { available: !!map, enabled: enabled, close: !!map && map.getZoom() >= MIN_ZOOM,
        tiles: tiles.size, drawMs: Math.round(lastCost) };
    }
  };
})();
