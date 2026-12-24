/* Search policy only; callers own catalog lifetime and UI filters. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.JLMStreetSearch = factory();
})(globalThis, function () {
  "use strict";
  var hyphens = /[-־‐-―]/g;
  function normalize(text) {
    return String(text || "").replace(/[\u0591-\u05C7]/g, "").replace(/["'׳״`]/g, "")
      .replace(/\s+/g, " ").trim().toLowerCase();
  }
  function queryText(text) {
    return normalize(String(text || "").replace(hyphens, " "));
  }
  function createIndex(streets) {
    var index = Object.create(null);
    streets.forEach(function (street) {
      var name = String(street.name || "");
      var joined = name.replace(hyphens, "");
      var key = queryText(name + " " + (street.area || ""));
      if (joined !== name) key += " " + normalize(joined);
      var english = queryText(street.nameEn);
      if (english) key += " " + english;
      index[street.id] = { key: key, name: queryText(name), english: english };
    });
    return index;
  }
  function matches(index, street, query) {
    return !query || (!!index[street.id] && index[street.id].key.includes(query));
  }
  function rank(name, query) {
    if (name === query) return 0;
    if (name.startsWith(query)) return 1;
    if ((" " + name).includes(" " + query)) return 2;
    return 3;
  }
  function bestRank(entry, query) {
    return entry.english ? Math.min(rank(entry.name, query), rank(entry.english, query)) : rank(entry.name, query);
  }
  /* מרחק עריכה עם עצירה מוקדמת: מחזיר limit + 1 כשברור שהמילים רחוקות מדי */
  function editDistance(a, b, limit) {
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    var previous = [];
    for (var j = 0; j <= b.length; j++) previous[j] = j;
    for (var i = 1; i <= a.length; i++) {
      var row = [i];
      var low = i;
      for (j = 1; j <= b.length; j++) {
        row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        low = Math.min(low, row[j]);
      }
      if (low > limit) return limit + 1;
      previous = row;
    }
    return previous[b.length];
  }
  /** "התכוונתם ל...": שמות קרובים לשאילתה שלא נמצאה, מהקרוב לרחוק */
  function suggest(streets, index, query, count) {
    if (query.length < 3) return [];
    var limit = query.length < 6 ? 1 : 2;
    return streets.map(function (street) {
      var entry = index[street.id];
      var names = entry ? [entry.name, entry.english].filter(Boolean) : [];
      var best = limit + 1;
      names.forEach(function (name) {
        best = Math.min(best, editDistance(name, query, limit));
        /* גם מילה אחת מתוך השם, כי רבים מחפשים רק שם משפחה */
        name.split(" ").forEach(function (word) {
          if (word.length > 2) best = Math.min(best, editDistance(word, query, limit) + 0.5);
        });
      });
      return { street: street, score: best };
    }).filter(function (row) { return row.score <= limit; })
      .sort(function (a, b) { return a.score - b.score || a.street.name.localeCompare(b.street.name, "he"); })
      .slice(0, count || 3)
      .map(function (row) { return row.street; });
  }
  function sorted(streets, index, query, mode) {
    return streets.slice().sort(function (a, b) {
      if (query) {
        var diff = bestRank(index[a.id], query) - bestRank(index[b.id], query);
        if (diff) return diff;
      }
      var order = String(a.name || "").localeCompare(String(b.name || ""), "he");
      return mode === "desc" ? -order : order;
    });
  }
  return { normalize: normalize, queryText: queryText, createIndex: createIndex, matches: matches, sorted: sorted, suggest: suggest };
});
