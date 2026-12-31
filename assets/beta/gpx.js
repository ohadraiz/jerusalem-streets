/* Recorded walks: reads a GPX file and finds which streets it followed. No DOM, no storage, no network. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./street-geo.js"));
  else root.JLMGpx = factory(root.JLMStreetGeo);
})(globalThis, function (Geo) {
  "use strict";
  var NEAR_M = 25; // כמה המסלול יכול להתרחק מקו הרחוב
  var WHOLE = 0.9; // מהחלק הזה רחוב נחשב כזה שעברתם את כולו
  var PART = 0.5; // פחות מזה — לא מציעים
  var STEP_M = 10;
  var GAP_M = 150; // הפסקה בהקלטה: לא ממציאים קו ישר בין שתי הנקודות
  var TWIN_M = 30; // המרחק בין שני המסלולים של שדרה
  var SAME_WAY = 0.64; // קוסינוס של כ-50 מעלות: רחוב שרק חוצים אותו לא נספר

  /** { lines: [[[lat, lng], …], …], date: "YYYY-MM-DD" או "" } */
  function parse(text) {
    var lines = [], line = null, date = "";
    var tags = /<(?:[\w-]+:)?(trkseg|rte|trkpt|rtept|time)\b([^>]*)>([^<]*)/gi;
    for (var tag = tags.exec(text); tag; tag = tags.exec(text)) {
      var name = tag[1].toLowerCase();
      if (name === "trkseg" || name === "rte") { line = null; continue; }
      if (name === "time") {
        /* הזמן שבתוך נקודה, ולא זה שבכותרת הקובץ: שם רשום לפעמים מתי הקובץ יוצא */
        if (line && !date) date = localDay(tag[3]);
        continue;
      }
      var lat = coordinate(tag[2], "lat"), lng = coordinate(tag[2], "lon");
      if (lat === null || lng === null || Math.abs(lat) > 90 || Math.abs(lng) > 180) continue;
      if (!line) lines.push(line = []);
      line.push([lat, lng]);
    }
    return { lines: lines, date: date };
  }

  function coordinate(attributes, name) {
    var found = new RegExp("(?:^|\\s)" + name + "\\s*=\\s*[\"']\\s*(-?\\d+(?:\\.\\d+)?)\\s*[\"']", "i").exec(attributes);
    return found ? Number(found[1]) : null;
  }

  /** היום שבו ההליכה התחילה, לפי השעון של המכשיר. GPX רושם שעות ב-UTC. */
  function localDay(text) {
    var time = new Date(text.trim());
    if (isNaN(time)) return "";
    return time.getFullYear() + "-" + String(time.getMonth() + 1).padStart(2, "0") + "-" + String(time.getDate()).padStart(2, "0");
  }

  /** דגימה כל כמה מטרים לאורך קו: [{ x, y, ux, uy }], עם הכיוון בכל מקום */
  function sample(points, step, gap) {
    var out = [];
    for (var i = 1; i < points.length; i += 1) {
      var a = points[i - 1], dx = points[i][0] - a[0], dy = points[i][1] - a[1];
      var size = Math.hypot(dx, dy);
      if (!size || size > gap) continue;
      var count = Math.max(1, Math.round(size / step));
      for (var k = 0; k < count; k += 1) {
        var t = (k + 0.5) / count;
        out.push({ x: a[0] + dx * t, y: a[1] + dy * t, ux: dx / size, uy: dy / size, size: size / count });
      }
    }
    return out;
  }

  /** משאיר נקודה בכל כמה מטרים, כדי שרעש של ה-GPS במקום אחד לא ישנה את כיוון ההליכה */
  function thin(points, step) {
    var last = null;
    return points.filter(function (point, i) {
      if (last && i < points.length - 1 && Math.hypot(point[0] - last[0], point[1] - last[1]) < step) return false;
      last = point;
      return true;
    });
  }

  function cell(x, y) { return Math.floor(x / NEAR_M) + "," + Math.floor(y / NEAR_M); }

  /**
   * הרחובות שהמסלול עבר לאורכם: [{ street, part }], מהמכוסה ביותר. part — איזה חלק מאורך הרחוב, 0 עד 1.
   * קטע נספר אם המסלול עבר עד NEAR_M ממנו ובאותו כיוון בערך (הלוך או חזור).
   */
  function match(streets, lines) {
    var first = lines.length && lines[0][0];
    if (!first) return [];
    var project = Geo.projector(first[0], first[1]);
    var grid = new Map();
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    lines.forEach(function (line) {
      var points = thin(line.map(function (point) { return project(point[0], point[1]); }), STEP_M);
      sample(points, STEP_M / 2, GAP_M).forEach(function (spot) {
        var key = cell(spot.x, spot.y);
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push(spot);
        minX = Math.min(minX, spot.x); maxX = Math.max(maxX, spot.x);
        minY = Math.min(minY, spot.y); maxY = Math.max(maxY, spot.y);
      });
    });

    function walked(spot) {
      for (var gx = -1; gx <= 1; gx += 1) {
        for (var gy = -1; gy <= 1; gy += 1) {
          var near = grid.get(cell(spot.x + gx * NEAR_M, spot.y + gy * NEAR_M));
          if (near && near.some(function (step) { return beside(spot, step, NEAR_M); })) return true;
        }
      }
      return false;
    }

    return streets.map(function (street) {
      var spots = [], reached = false;
      (street.paths || []).forEach(function (line, path) {
        var points = line.map(function (point) { return project(point[0], point[1]); });
        reached = reached || points.some(function (p) { return p[0] > minX - 500 && p[0] < maxX + 500 && p[1] > minY - 500 && p[1] < maxY + 500; });
        sample(points, STEP_M, Infinity).forEach(function (spot) { spot.path = path; spots.push(spot); });
      });
      if (!reached || !spots.length) return { street: street, part: 0 };
      spots.forEach(function (spot) { spot.on = walked(spot); });
      var covered = spots.filter(function (spot) { return spot.on; });
      if (!covered.length) return { street: street, part: 0 };
      /* שדרה מצוירת כשני קווים מקבילים. מי שהלך בצד אחד שלה עבר גם את הצד השני. */
      var both = spots.filter(function (spot) {
        return spot.on || covered.some(function (other) { return other.path !== spot.path && beside(spot, other, TWIN_M); });
      });
      return { street: street, part: total(both) / total(spots) };
    }).filter(function (row) { return row.part >= PART; })
      .sort(function (a, b) { return b.part - a.part; });
  }

  function beside(a, b, within) {
    return Math.hypot(a.x - b.x, a.y - b.y) <= within && Math.abs(a.ux * b.ux + a.uy * b.uy) >= SAME_WAY;
  }

  function total(spots) { return spots.reduce(function (sum, spot) { return sum + spot.size; }, 0); }

  return { parse: parse, match: match, NEAR_M: NEAR_M, WHOLE: WHOLE };
});
