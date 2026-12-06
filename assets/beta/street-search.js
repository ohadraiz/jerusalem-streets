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
      index[street.id] = { key: key, name: queryText(name) };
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
  function sorted(streets, index, query, mode) {
    return streets.slice().sort(function (a, b) {
      if (query) {
        var diff = rank(index[a.id].name, query) - rank(index[b.id].name, query);
        if (diff) return diff;
      }
      var order = String(a.name || "").localeCompare(String(b.name || ""), "he");
      return mode === "desc" ? -order : order;
    });
  }
  return { normalize: normalize, queryText: queryText, createIndex: createIndex, matches: matches, sorted: sorted };
});
