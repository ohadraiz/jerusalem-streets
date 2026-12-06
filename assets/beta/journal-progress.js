/* All calculations use the active street catalog, not the number of stored keys. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.JLMJournalProgress = factory();
})(globalThis, function () {
  "use strict";
  function hasVisit(records, id) { return Object.prototype.hasOwnProperty.call(records, id); }
  function newVisit(date) { return { date: date, note: "", rating: 0, mood: "" }; }
  function toggleChange(records, id, date) {
    if (!hasVisit(records, id)) return { previous: null, next: newVisit(date) };
    var rec = records[id];
    return { previous: { date: rec.date, note: rec.note, rating: rec.rating, mood: rec.mood }, next: null };
  }
  function stats(streets, records, area) {
    var result = { visited: 0, total: 0 };
    streets.forEach(function (street) {
      if (area !== undefined && (street.area || "אחר") !== area) return;
      result.total++;
      if (hasVisit(records, street.id)) result.visited++;
    });
    return result;
  }
  function areaIndex(streets, records) {
    var rows = Object.create(null);
    streets.forEach(function (street) {
      var area = street.area || "אחר";
      var row = rows[area] || (rows[area] = { area: area, total: 0, visited: 0, streets: [] });
      row.total++;
      if (hasVisit(records, street.id)) row.visited++;
      row.streets.push(street);
    });
    return rows;
  }
  function percentValue(visited, total) { return total ? visited / total * 100 : 0; }
  return { hasVisit: hasVisit, newVisit: newVisit, toggleChange: toggleChange, stats: stats, areaIndex: areaIndex, percentValue: percentValue };
});
