/**
 * הצגה של סיבוב או מסלול: מילות הסיכום, קו הגובה, צורת הדרך וקישור הניווט.
 * משותף לתכנון ההליכה (planner.js) ולגלריה. המבנה של trip מתואר ב-routing.js וב-album.js.
 */
(function () {
  "use strict";

  var Geo = window.JLMStreetGeo;
  var SVG = "http://www.w3.org/2000/svg";
  var GOOGLE_STOPS = 9; // המספר המרבי שגוגל מקבלת בקישור

  function draw(tag, attributes) {
    var element = document.createElementNS(SVG, tag);
    Object.keys(attributes || {}).forEach(function (name) { element.setAttribute(name, attributes[name]); });
    return element;
  }

  function timeText(minutes) {
    if (minutes < 60) return minutes + " דקות";
    var hours = Math.floor(minutes / 60), rest = minutes % 60;
    return (hours === 1 ? "שעה" : hours === 2 ? "שעתיים" : hours + " שעות") + (rest ? " ו־" + rest + " דקות" : "");
  }

  function hasHeights(trip) { return trip.profile.length > 1 && trip.elevKnown !== false; }

  /** [["1.2 ק״מ", "אורך"], …] */
  function facts(trip) {
    var list = [[Geo.metersText(trip.meters), "אורך"], [timeText(trip.minutes), "זמן משוער"]];
    if (hasHeights(trip)) list.push([trip.gain + " מ׳", "עלייה"], [trip.loss + " מ׳", "ירידה"]);
    return list;
  }

  function rowText(row) {
    if (row.whole) return "הרחוב כולו · " + Geo.metersText(row.length);
    return row.meters >= row.length ? Geo.metersText(row.meters) : "חלק מהרחוב · " + Geo.metersText(row.meters) + " מתוך " + Geo.metersText(row.length);
  }

  function wholeText(trip) {
    var count = trip.streets.filter(function (row) { return row.whole; }).length;
    return count === 0 ? "בלי רחובות שלמים" : count === 1 ? "רחוב אחד שלם" : count + " רחובות שלמים";
  }

  /**
   * קו הגובה לאורך הדרך, מימין לשמאל כמו הקריאה. onMove מקבל את המרחק מההתחלה כשעוברים על הקו, או null.
   */
  function profile(trip, onMove) {
    if (!hasHeights(trip)) return null;
    var W = 300, H = 62, TOP = 6;
    var list = trip.profile, end = list[list.length - 1][0] || 1;
    var heights = list.map(function (point) { return point[1]; });
    var low = Math.min.apply(null, heights), high = Math.max.apply(null, heights);
    var span = Math.max(high - low, 25), base = (high + low) / 2 - span / 2; // הליכה כמעט מישורית לא תיראה כמו הר
    function x(meters) { return W - meters / end * W; }
    function y(height) { return TOP + (1 - (height - base) / span) * (H - TOP * 2); }
    var line = list.map(function (point, i) { return (i ? "L" : "M") + x(point[0]).toFixed(1) + " " + y(point[1]).toFixed(1); }).join("");

    var figure = document.createElement("figure");
    figure.className = "trip-profile";
    var svg = draw("svg", { viewBox: "0 0 " + W + " " + H, preserveAspectRatio: "none", role: "img" });
    svg.setAttribute("aria-label", "קו הגובה לאורך הדרך: בין " + Math.round(low) + " ל־" + Math.round(high) + " מטר מעל פני הים");
    var cursor = draw("line", { y1: 0, y2: H, class: "trip-profile__cursor", "vector-effect": "non-scaling-stroke" });
    cursor.style.visibility = "hidden";
    svg.append(draw("path", { d: line + "L0 " + H + "L" + W + " " + H + "Z", class: "trip-profile__area" }),
      draw("path", { d: line, class: "trip-profile__line", "vector-effect": "non-scaling-stroke" }), cursor);
    var caption = document.createElement("figcaption");
    var range = "גובה: " + Math.round(low) + "–" + Math.round(high) + " מ׳";
    caption.textContent = range;
    figure.append(svg, caption);

    function move(event) {
      var box = svg.getBoundingClientRect();
      var at = Math.max(0, Math.min(1, (box.right - event.clientX) / box.width)) * end;
      var near = list.reduce(function (best, point) { return Math.abs(point[0] - at) < Math.abs(best[0] - at) ? point : best; });
      cursor.setAttribute("x1", x(near[0]));
      cursor.setAttribute("x2", x(near[0]));
      cursor.style.visibility = "";
      caption.textContent = (Geo.metersText(near[0]) || "0 מ׳") + " מההתחלה · גובה " + Math.round(near[1]) + " מ׳";
      if (onMove) onMove(near[0]);
    }
    function leave() {
      cursor.style.visibility = "hidden";
      caption.textContent = range;
      if (onMove) onMove(null);
    }
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerdown", move);
    svg.addEventListener("pointerleave", leave);
    svg.addEventListener("pointercancel", leave);
    return figure;
  }

  var KX = Math.cos(31.78 * Math.PI / 180);

  /** הדרך עצמה כציור קטן, בלי מפה */
  function shape(trip) {
    var xs = trip.points.map(function (point) { return point[1] * KX; }), ys = trip.points.map(function (point) { return -point[0]; });
    var left = Math.min.apply(null, xs), top = Math.min.apply(null, ys);
    var size = Math.max(Math.max.apply(null, xs) - left, Math.max.apply(null, ys) - top) || 1;
    var padX = (100 - (Math.max.apply(null, xs) - left) / size * 100) / 2, padY = (100 - (Math.max.apply(null, ys) - top) / size * 100) / 2;
    function place(i) { return ((xs[i] - left) / size * 100 + padX).toFixed(1) + " " + ((ys[i] - top) / size * 100 + padY).toFixed(1); }
    var svg = draw("svg", { viewBox: "-8 -8 116 116", class: "trip-shape", "aria-hidden": "true" });
    var start = place(0).split(" ");
    svg.append(draw("path", { d: "M" + xs.map(function (value, i) { return place(i); }).join("L") }), draw("circle", { cx: start[0], cy: start[1], r: 5 }));
    return svg;
  }

  function step(a, b) { return Math.hypot((b[1] - a[1]) * KX, b[0] - a[0]) * 111320; }

  /** הנקודה שנמצאת כך וכך מטרים מתחילת הדרך */
  function pointAt(trip, meters) {
    var points = trip.points, left = meters;
    for (var i = 1; i < points.length; i += 1) {
      var size = step(points[i - 1], points[i]);
      if (left <= size) {
        var t = size ? left / size : 0;
        return [points[i - 1][0] + (points[i][0] - points[i - 1][0]) * t, points[i - 1][1] + (points[i][1] - points[i - 1][1]) * t];
      }
      left -= size;
    }
    return points[points.length - 1];
  }

  /** ניווט ב-Google Maps דרך נקודות שמפוזרות במרחקים שווים, כדי שגוגל תוביל כמעט באותה דרך */
  function googleUrl(trip) {
    function text(point) { return point[0].toFixed(5) + "," + point[1].toFixed(5); }
    var stops = [];
    for (var i = 1; i <= GOOGLE_STOPS; i += 1) stops.push(text(pointAt(trip, trip.meters * i / (GOOGLE_STOPS + 1))));
    return "https://www.google.com/maps/dir/?api=1&travelmode=walking&origin=" + encodeURIComponent(text(trip.points[0])) +
      "&destination=" + encodeURIComponent(text(trip.points[trip.points.length - 1])) + "&waypoints=" + encodeURIComponent(stops.join("|"));
  }

  window.JLMTripView = { facts: facts, rowText: rowText, wholeText: wholeText, profile: profile, shape: shape, pointAt: pointAt, googleUrl: googleUrl };
})();
