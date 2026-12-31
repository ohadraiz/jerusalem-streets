/**
 * מצב ערפל: שכבה כהה מעל המפה, שנפתחת סביב הרחובות שביקרתם בהם.
 *
 * תצוגה בלבד: לא משנה את היומן ולא את האחוזים. השכבה יושבת מעל המפה והמבנים ומתחת לקווי
 * הרחובות, ולכן אפשר ללחוץ על כל רחוב גם כשהוא בערפל. במכשיר איטי מציירים רק כשהמפה נעצרת.
 *
 * חושף: window.JLMFog. map-tools.js מחבר אליו את המפה ומפעיל את הכפתור.
 */
(function () {
  "use strict";

  var EARTH_M = 40075016.686;
  var CLEAR_M = 70; // רוחב הפס הגלוי סביב רחוב
  var CLEAR_PX = 14; // ומבט מרחוק, שבו 70 מטר הם פיקסל או שניים
  var PAD = 0.12; // שוליים מצוירים מעבר למסך, כדי שגרירה קצרה לא תחשוף קצה בלי ערפל
  var SLOW_FRAME_MS = 24;

  var map = null;
  var canvas = null;
  var ctx = null;
  var enabled = false;
  var zooming = false;
  var frame = 0;
  var lastCost = 0;
  var world = null; // מזהה רחוב → הקווים שלו בריבוע העולם והתחום שלהם שם

  function geometry(id) {
    if (!world) {
      world = Object.create(null);
      ((window.JLM_GEO && window.JLM_GEO.streets) || []).forEach(function (street) { world[street.id] = { paths: street.paths || [] }; });
    }
    var street = world[id];
    if (!street || street.lines) return street;
    street.minX = street.minY = Infinity;
    street.maxX = street.maxY = -Infinity;
    street.lines = street.paths.map(function (path) {
      return path.map(function (point) {
        var sin = Math.sin(point[0] * Math.PI / 180);
        var x = point[1] / 360 + 0.5;
        var y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
        street.minX = Math.min(street.minX, x); street.maxX = Math.max(street.maxX, x);
        street.minY = Math.min(street.minY, y); street.maxY = Math.max(street.maxY, y);
        return [x, y];
      });
    });
    return street;
  }

  function schedule() {
    if (frame || !map) return;
    frame = window.requestAnimationFrame(function () {
      frame = 0;
      draw();
    });
  }

  function draw() {
    if (!enabled || zooming) {
      canvas.style.opacity = "0";
      return;
    }
    var started = window.performance.now();
    var size = map.getSize();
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

    var zoom = map.getZoom();
    var scale = 256 * Math.pow(2, zoom);
    var origin = map.project(map.containerPointToLatLng([0, 0]), zoom);
    var left = origin.x - pad;
    var top = origin.y - pad;
    var clear = Math.max(CLEAR_PX, CLEAR_M * scale / (EARTH_M * Math.cos(map.getCenter().lat * Math.PI / 180)));

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = window.getComputedStyle(canvas).color; // הצבע לפי הערכה: extras.css
    ctx.fillRect(0, 0, width, height);

    ctx.beginPath();
    window.JLMAPI.getStreets().forEach(function (item) {
      if (!window.JLMAPI.isVisited(item.id)) return;
      var street = geometry(item.id);
      if (!street || street.maxX * scale - left < -clear || street.minX * scale - left > width + clear ||
          street.maxY * scale - top < -clear || street.minY * scale - top > height + clear) return;
      street.lines.forEach(function (line) {
        line.forEach(function (point, i) {
          var x = point[0] * scale - left, y = point[1] * scale - top;
          if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        });
      });
    });
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.globalCompositeOperation = "destination-out";
    [[2, 0.2], [1.7, 0.25], [1.4, 0.35], [1.15, 0.5], [1, 1]].forEach(function (edge) { // שוליים רכים, ואז הפס הגלוי עצמו
      ctx.lineWidth = clear * edge[0];
      ctx.globalAlpha = edge[1];
      ctx.stroke();
    });

    canvas.style.opacity = "1";
    lastCost = window.performance.now() - started;
  }

  window.JLMFog = {
    attach: function (leafletMap) {
      canvas = document.createElement("canvas");
      ctx = canvas.getContext("2d");
      if (!ctx) return false;
      map = leafletMap;
      var pane = map.createPane("jlm-fog");
      pane.style.zIndex = 360; // מעל המבנים (350), מתחת לרחובות (400)
      pane.style.pointerEvents = "none";
      canvas.className = "map-fog";
      canvas.setAttribute("aria-hidden", "true");
      canvas.style.opacity = "0";
      pane.appendChild(canvas);

      map.on("zoomstart", function () { zooming = true; canvas.style.opacity = "0"; });
      map.on("zoomend", function () { zooming = false; schedule(); });
      map.on("move", function () { if (enabled && lastCost < SLOW_FRAME_MS) schedule(); });
      map.on("moveend resize viewreset", schedule);
      ["visited-change", "visited-replace", "streets-change"].forEach(function (name) { window.JLMBus.addEventListener(name, schedule); });
      new MutationObserver(schedule).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return true;
    },
    setEnabled: function (on) {
      enabled = !!on;
      schedule();
    },
    state: function () { return { enabled: enabled, drawMs: Math.round(lastCost) }; }
  };
})();
