/* Pure street geometry: metres, distances, nearby streets and walk ordering. No DOM, no storage. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.JLMStreetGeo = factory();
})(globalThis, function () {
  "use strict";
  var M_PER_DEG = 111320;
  var WALK_KMH = 4.5;
  var DETOUR = 1.3; // הליכה ברחובות ארוכה מקו אווירי
  var TWIN_M = 30; // המרחק המרבי בין שני מסלולים של אותה שדרה

  /** הופך קואורדינטות למטרים סביב נקודת ייחוס (מדויק דיו לגודל של עיר) */
  function projector(lat0, lng0) {
    var kx = Math.cos(lat0 * Math.PI / 180) * M_PER_DEG;
    function project(lat, lng) { return [(lng - lng0) * kx, (lat - lat0) * M_PER_DEG]; }
    project.invert = function (x, y) { return [lat0 + y / M_PER_DEG, lng0 + x / kx]; };
    return project;
  }

  function pointToSegment(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay;
    var len = dx * dx + dy * dy;
    var t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }

  function hasPaths(street) { return !!(street && street.paths && street.paths.length); }

  /**
   * אורך הרחוב במטרים; 0 כשאין לו קו במפה.
   * רחוב עם שני מסלולים מופרדים מצויר ב-OSM כשני קווים מקבילים. קטע שיש לו קו כזה לצידו
   * נספר בחצי, אחרת האורך של שדרה היה יוצא כפול.
   */
  function length(street) {
    if (!hasPaths(street)) return 0;
    var project = projector(street.paths[0][0][0], street.paths[0][0][1]);
    var segments = [];
    street.paths.forEach(function (line, path) {
      for (var i = 1; i < line.length; i += 1) {
        var a = project(line[i - 1][0], line[i - 1][1]);
        var b = project(line[i][0], line[i][1]);
        var size = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (size) segments.push({ path: path, x: a[0], y: a[1], ux: (b[0] - a[0]) / size, uy: (b[1] - a[1]) / size, size: size });
      }
    });
    return segments.reduce(function (sum, one) {
      var midX = one.x + one.ux * one.size / 2;
      var midY = one.y + one.uy * one.size / 2;
      var twin = street.paths.length > 1 && segments.some(function (other) {
        if (other.path === one.path || Math.abs(one.ux * other.ux + one.uy * other.uy) < 0.9) return false;
        var dx = midX - other.x, dy = midY - other.y;
        var along = dx * other.ux + dy * other.uy;
        return along > 0 && along < other.size && Math.abs(dx * other.uy - dy * other.ux) < TWIN_M;
      });
      return sum + one.size / (twin ? 2 : 1);
    }, 0);
  }

  /** מרחק במטרים מנקודה אל הנקודה הקרובה ביותר ברחוב */
  function distance(street, lat, lng) {
    var project = projector(lat, lng);
    if (!hasPaths(street)) {
      if (!isFinite(street.lat) || !isFinite(street.lng)) return Infinity;
      var p = project(street.lat, street.lng);
      return Math.hypot(p[0], p[1]);
    }
    var best = Infinity;
    street.paths.forEach(function (line) {
      var prev = project(line[0][0], line[0][1]);
      best = Math.min(best, Math.hypot(prev[0], prev[1]));
      for (var i = 1; i < line.length; i += 1) {
        var next = project(line[i][0], line[i][1]);
        best = Math.min(best, pointToSegment(0, 0, prev[0], prev[1], next[0], next[1]));
        prev = next;
      }
    });
    return best;
  }

  /** הרחובות הקרובים לנקודה: [{ street, distance }], מהקרוב לרחוק */
  function nearest(streets, lat, lng, options) {
    var limit = (options && options.limit) || 3;
    var within = (options && options.within) || Infinity;
    /* סינון גס לפני החישוב המלא: מרכז רחוק מאוד לא יכול להיות קרוב */
    var project = projector(lat, lng);
    return streets.filter(function (street) {
      if (within === Infinity) return true;
      var p = project(street.lat, street.lng);
      return Math.hypot(p[0], p[1]) < within + 3000;
    }).map(function (street) {
      return { street: street, distance: distance(street, lat, lng) };
    }).filter(function (row) { return row.distance <= within; })
      .sort(function (a, b) { return a.distance - b.distance; })
      .slice(0, limit);
  }

  /**
   * סיבוב הליכה: מתחילים מהנקודה, ובכל פעם ממשיכים לרחוב הקרוב ביותר שנשאר.
   * minutes היא הערכה: אורך הרחובות ועוד המעברים ביניהם בקו אווירי מתוקן.
   */
  function walk(streets, lat, lng, options) {
    var count = (options && options.count) || 5;
    var within = (options && options.within) || 900;
    var pool = nearest(streets, lat, lng, { limit: 60, within: within }).map(function (row) { return row.street; });
    var stops = [];
    var here = [lat, lng];
    var meters = 0;
    while (pool.length && stops.length < count) {
      var next = nearest(pool, here[0], here[1], { limit: 1 })[0];
      pool.splice(pool.indexOf(next.street), 1);
      meters += next.distance * DETOUR + length(next.street);
      stops.push(next.street);
      here = [next.street.lat, next.street.lng];
    }
    return { stops: stops, meters: meters, minutes: Math.round(meters / 1000 / WALK_KMH * 60) };
  }

  /** "340 מ׳" / "1.2 ק״מ" */
  function metersText(meters) {
    if (!(meters > 0)) return "";
    if (meters < 995) return Math.max(10, Math.round(meters / 10) * 10) + " מ׳";
    return (meters / 1000).toFixed(meters < 9950 ? 1 : 0).replace(/\.0$/, "") + " ק״מ";
  }

  return { projector: projector, pointToSegment: pointToSegment, length: length, distance: distance,
    nearest: nearest, walk: walk, metersText: metersText };
});
