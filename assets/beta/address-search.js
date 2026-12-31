/**
 * חיפוש כתובת בתוך המכשיר: "יפו 23" → נקודה במפה.
 *
 * מודול חישוב בלי DOM. הכתובת שמחפשים לא נשלחת לשום שירות: הרחובות הם מאגר היומן, ומספרי הבתים
 * הם data/addresses.json (tools/build-addresses.js). כשהמספר לא רשום שם, התוצאה אומרת זאת ולא מנחשת בשקט.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./street-search.js"));
  else root.JLMAddress = factory(root.JLMStreetSearch);
})(typeof globalThis !== "undefined" ? globalThis : this, function (Search) {
  "use strict";

  var UNIT = 1e5;
  var CLOSE_NUMBERS = 6; // מספר חסר: בית שמספרו רחוק מזה כבר לא אומר איפה הוא
  var STREET_WORD = /^(רחוב|רח) /;
  var KIND_WORD = /^(שדרות|שד|דרך|סמטת|כיכר) /;

  /** מפרק את מה שהוקלד: שם רחוב, ומספר בית אם יש. דירה, כניסה ושם העיר לא משנים את המקום. */
  function parse(text) {
    var clean = String(text || "").replace(/[,;]/g, " ").replace(/\s+/g, " ").trim();
    clean = clean.replace(/(\S) (ירושלים|jerusalem)$/i, "$1");
    var match = /(^|\s)(\d{1,4})(?:\s?([א-ת])(?=\s|$|\/))?(?=\s|$|[\/\-–])/.exec(clean);
    if (!match) return { street: words(clean), number: "" };
    var before = clean.slice(0, match.index).trim();
    var after = clean.slice(match.index + match[0].length).trim();
    return { street: words(before || after), number: Number(match[2]) + (match[3] || "") };
  }

  function words(text) {
    var query = Search.queryText(text);
    return query.replace(STREET_WORD, "") || query;
  }

  /** "12 5 -3 14 ..." → [{ number, lat, lng }] (הפורמט מתואר ב-tools/build-addresses.js) */
  function unpack(text, origin) {
    var parts = String(text || "").split(" ");
    var lat = 0, lng = 0, list = [];
    for (var i = 0; i + 2 < parts.length; i += 3) {
      lat += Number(parts[i + 1]);
      lng += Number(parts[i + 2]);
      list.push({ number: parts[i], lat: origin[0] + lat / UNIT, lng: origin[1] + lng / UNIT });
    }
    return list;
  }

  /** נקודה על הרחוב עצמו, הקרובה לאמצעו. האמצע של רחוב מתעקל יכול ליפול מחוץ לו. */
  function middle(street) {
    var best = null, least = Infinity;
    street.paths.forEach(function (path) {
      path.forEach(function (point) {
        var gap = Math.hypot(point[0] - street.lat, (point[1] - street.lng) * 0.85);
        if (gap < least) { least = gap; best = point; }
      });
    });
    return best ? { lat: best[0], lng: best[1] } : { lat: street.lat, lng: street.lng };
  }

  /** streets: רחובות עם שם, שכונה וקווים. addresses: התוכן של data/addresses.json, או null כשלא נטען. */
  function create(streets, addresses) {
    var index = Search.createIndex(streets);

    /**
     * איפה הבית. exact: המספר רשום; near: רשום מספר קרוב (near הוא המספר הזה);
     * street: אין מספר, או שאין מידע על הבתים, והנקודה היא אמצע הרחוב.
     */
    function locate(street, number) {
      var houses = number && addresses ? unpack(addresses.streets[street.id], addresses.origin) : [];
      var hit = houses.find(function (house) { return house.number === number; });
      if (hit) return { quality: "exact", lat: hit.lat, lng: hit.lng };
      var value = parseInt(number, 10);
      var gap = function (house) {
        var diff = Math.abs(parseInt(house.number, 10) - value);
        return diff + (diff % 2 ? 0.5 : 0); // אותו צד של הרחוב עדיף
      };
      var close = houses.filter(function (house) { return gap(house) <= CLOSE_NUMBERS; })
        .sort(function (a, b) { return gap(a) - gap(b); })[0];
      if (close) return { quality: "near", near: close.number, lat: close.lat, lng: close.lng };
      return Object.assign({ quality: "street" }, middle(street));
    }

    function find(query) {
      var hits = streets.filter(function (street) { return Search.matches(index, street, query); });
      if (hits.length) return Search.sorted(hits, index, query);
      var parts = query.split(" ");
      hits = parts.length < 2 ? [] : streets.filter(function (street) {
        return parts.every(function (part) { return Search.matches(index, street, part); });
      });
      if (hits.length) return Search.sorted(hits, index, query);
      var bare = query.replace(KIND_WORD, "");
      return bare !== query ? find(bare) : Search.suggest(streets, index, query, 4);
    }

    /** התוצאות מהמתאימה ביותר. בין רחובות באותו שם קודם זה שמספר הבית רשום בו. */
    function search(text, limit) {
      var whole = Search.queryText(text);
      var asked = streets.some(function (street) { return index[street.id].name === whole; }) ? { street: whole, number: "" } : parse(text);
      if (asked.street.length < 2) return [];
      var order = Object.create(null);
      return find(asked.street).slice(0, 40).map(function (street, i) {
        var name = index[street.id].name;
        if (!(name in order)) order[name] = i;
        var place = locate(street, asked.number);
        return { street: street, number: asked.number, quality: place.quality, near: place.near || "", lat: place.lat, lng: place.lng,
          sort: order[name] + (asked.number ? { exact: 0, near: 0.3, street: 0.6 }[place.quality] : 0) + i / 1000 };
      }).sort(function (a, b) { return a.sort - b.sort; }).slice(0, limit || 5);
    }

    return { search: search, locate: locate };
  }

  return { parse: parse, unpack: unpack, create: create };
});
