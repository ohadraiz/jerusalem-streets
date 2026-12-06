"use strict";
const assert = require("node:assert/strict");
const search = require("../assets/js/street-search");
const progress = require("../assets/js/journal-progress");
const streets = [{id:"a",name:"בן־יהודה",area:"מרכז"}, {id:"b",name:"יפו"},
  {id:"c",name:"בן יפונה"}, {id:"custom-a",name:"יפו החדשה"}, {id:"d",name:"בן־יהודה"}];
const index = search.createIndex(streets);
// Ordered IDs captured from the pre-extraction search against this catalog.
for (const [input, expected] of [
  ...["בן יהודה","בן-יהודה","בן־יהודה","בֶּן יְהוּדָה","בןיהודה"].map(q => [q, ["a","d"]]),
  ["יפו", ["b","custom-a","c"]], ["מרכז", ["a"]], ["xyz", []], ["", ["c","a","d","b","custom-a"]]
]) {
  const q = search.queryText(input);
  const found = streets.filter(s => search.matches(index, s, q));
  assert.deepEqual(search.sorted(found, index, q, "asc").map(s => s.id), expected, input);
}
const date = "2026-12-06";
const rec = {date, note:"test", rating:5, mood:"good"};
const state = {visited:{a:rec, deleted:rec}, manualCompletions:{"אחר":{completedAt:date}}};
assert.deepEqual(progress.toggleChange(state.visited,"a",date), {previous:rec,next:null});
assert.notEqual(progress.toggleChange(state.visited,"a",date).previous, rec);
assert.deepEqual(progress.toggleChange(state.visited,"b",date), {previous:null,next:{date,note:"",rating:0,mood:""}});
assert.deepEqual(progress.stats(streets,state.visited), {visited:1,total:5});
assert.deepEqual(progress.stats(streets,state.visited,"אחר"), {visited:0,total:4});
assert.deepEqual(progress.stats(streets,state.visited,"מרכז"), {visited:1,total:1});
assert.deepEqual(progress.areaIndex(streets,state.visited)["מרכז"].streets, [streets[0]]);
assert.equal(progress.percentValue(0,0),0);
assert.equal(progress.percentValue(1,5),20);
console.log("PASS independent Hebrew search, visit transitions and active-catalog progress");
