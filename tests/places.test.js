"use strict";
/* המקומות שלי: האחסון (places.js), חיפוש כתובת (address-search.js) וקובץ מספרי הבתים. הרצה: node tests/places.test.js */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "..");
const Address = require("../assets/js/address-search.js");
const Geo = require("../assets/js/street-geo.js");

/* ---------- פירוק מה שהוקלד ---------- */
for (const [text, street, number] of [
  ["יפו 23", "יפו", "23"], ["רחוב יפו 23, ירושלים", "יפו", "23"], ["23 יפו", "יפו", "23"], ["יפו 23א", "יפו", "23א"], ["יפו 23 א", "יפו", "23א"],
  ["יפו 23 דירה 5", "יפו", "23"], ["יפו 23/4", "יפו", "23"], ["רח' הנביאים", "הנביאים", ""], ["23 Jaffa", "jaffa", "23"], ["יפו 23 אגריפס", "יפו", "23"],
  ["ירושלים", "ירושלים", ""], ["ירושלים של זהב 3 ירושלים", "ירושלים של זהב", "3"], ["", "", ""], ["רחוב", "רחוב", ""]
]) assert.deepEqual(Address.parse(text), { street, number }, text);

/* ---------- חיפוש על נתונים קטנים ---------- */
const line = (lat, lng) => [[[lat, lng], [lat, lng + 0.001], [lat, lng + 0.002]]];
const street = (id, name, area, lat, nameEn) => ({ id, name, area, nameEn, lat, lng: 35.201, paths: line(lat, 35.2) });
const streets = [street("a", "הגפן", "מערב", 31.71), street("b", "הגפן", "מזרח", 31.72), street("c", "גפן הזהב", "מזרח", 31.73), street("d", "הרצל", "מערב", 31.74, "Herzl"), street("e", "גדוד 68", "מערב", 31.75)];
const data = { origin: [31.7, 35.1], streets: { b: "3 2000 10000 5 10 10 5א 1 1 12 0 100", d: "8 4000 10000" } };
assert.deepEqual(Address.unpack(data.streets.b, data.origin).map((h) => [h.number, h.lat.toFixed(5), h.lng.toFixed(5)]),
  [["3", "31.72000", "35.20000"], ["5", "31.72010", "35.20010"], ["5א", "31.72011", "35.20011"], ["12", "31.72011", "35.20111"]]);
const find = Address.create(streets, data);
const brief = (rows) => rows.map((row) => [row.street.id, row.quality, row.near]);
assert.deepEqual(brief(find.search("הגפן 5")), [["b", "exact", ""], ["a", "street", ""]], "the street that has this number comes first");
assert.deepEqual(brief(find.search("הגפן")), [["a", "street", ""], ["b", "street", ""]]);
assert.deepEqual(brief(find.search("הגפן 7")).slice(0, 1), [["b", "near", "5"]], "a missing number says which one is close");
assert.deepEqual(brief(find.search("הגפן 99")).map((row) => row[1]), ["street", "street"], "a far number is not guessed");
assert.equal(find.search("herzl 8")[0].quality, "exact");
assert.equal(find.search("שדרות הרצל 8")[0].street.id, "d", "with or without the kind of street");
assert.equal(find.search("מזרח גפן")[0].street.area, "מזרח", "words in any order");
assert.equal(find.search("הרצלל 8")[0].street.id, "d", "a typing mistake");
assert.deepEqual([find.search("גדוד 68")[0].street.id, find.search("גדוד 68")[0].number], ["e", ""], "a number that is part of the name");
assert.deepEqual([find.search(""), find.search("5"), find.search("לא קיים בכלל")], [[], [], []]);
assert.equal(Address.create(streets, null).search("הרצל 8")[0].quality, "street", "without the house numbers the street is still found");
assert.deepEqual([find.search("הרצל")[0].lat, find.search("הרצל")[0].lng], [31.74, 35.201], "the middle is on the street");

/* ---------- קובץ מספרי הבתים מול מאגר הרחובות ---------- */
global.window = global;
require("../assets/data.js");
require("../assets/geo.js");
const file = JSON.parse(fs.readFileSync(path.join(root, "data", "addresses.json"), "utf8"));
const geometry = new Map(global.JLM_GEO.streets.map((item) => [item.id, item]));
assert.match(file.source, /OpenStreetMap/);
let houses = 0;
for (const [id, text] of Object.entries(file.streets)) {
  const geo = geometry.get(id);
  assert.ok(geo, "unknown street " + id);
  const list = Address.unpack(text, file.origin);
  assert.equal(list.length * 3, text.split(" ").length, id);
  assert.equal(new Set(list.map((house) => house.number)).size, list.length, "a number appears once in " + id);
  for (const house of list) {
    houses += 1;
    assert.match(house.number, /^[1-9]\d{0,3}[א-ת]?$/);
    assert.ok(Geo.distance(geo, house.lat, house.lng) < 152, id + " " + house.number + " is far from its street");
  }
}
assert.ok(houses > 20000, "only " + houses + " house numbers");
const real = Address.create(global.JLM_DATA.streets.map((item) => Object.assign({}, item, { paths: geometry.get(item.id).paths })), file);
const jaffa = real.search("יפו 97")[0];
assert.deepEqual([jaffa.street.id, jaffa.quality], ["yafo", "exact"]);

/* ---------- אחסון ---------- */
function open(storage, more) {
  const context = { localStorage: storage, console, ...more };
  context.globalThis = context;
  vm.runInNewContext(fs.readFileSync(path.join(root, "assets/js/places.js"), "utf8"), context);
  return context.JLMPlaces;
}
const plain = (value) => JSON.parse(JSON.stringify(value));
function memory(fail) {
  const map = new Map();
  return { map, getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { if (fail && fail()) throw new Error("full"); map.set(k, String(v)); } };
}
const gone = open(memory(), { JLMUser: { scope: (key) => key + ":user:u1", exists: () => false } });
assert.equal(gone.KEY, "jlm-street-journal-places-v1:user:u1", "every user has places of their own");
assert.equal(gone.save({ kind: "home", name: "a", lat: 31, lng: 35 }).status, "full", "nothing is saved for a user that was deleted");
let full = false;
const storage = memory(() => full);
const places = open(storage);
assert.equal(places.KEY, "jlm-street-journal-places-v1");
assert.equal(open(memory(), { JLM_BETA: true }).KEY, "jlm-street-journal-beta-places-v1");
assert.deepEqual(plain(places.list()), []);
const home = places.save({ kind: "home", name: "  הבית\u202e ", address: "יפו 23", lat: 31.78123456, lng: 35.2 });
assert.equal(home.status, "ok");
assert.deepEqual([home.place.name, home.place.lat, home.place.kind], ["הבית", 31.781235, "home"]);
assert.equal(places.save({ kind: "made-up", name: "x", lat: 31, lng: 35 }).place.kind, "other");
assert.equal(places.save(Object.assign({}, home.place, { name: "הבית החדש" })).status, "ok");
assert.deepEqual(plain(places.list()).map((place) => place.name), ["הבית החדש", "x"], "editing keeps the place and its position in the list");
for (const bad of [null, {}, { name: "", lat: 1, lng: 1 }, { name: "a", lat: "31", lng: 35 }, { name: "a", lat: NaN, lng: 35 }, { name: "a", lat: 95, lng: 35 }]) assert.equal(places.save(bad).status, "invalid");
full = true;
const before = storage.map.get(places.KEY);
assert.equal(places.save({ kind: "work", name: "עבודה", lat: 31, lng: 35 }).status, "full");
assert.equal(places.remove(home.place.id), false);
assert.equal(storage.map.get(places.KEY), before, "a failed save changes nothing");
full = false;
assert.equal(places.remove(home.place.id), true);
assert.equal(places.remove(home.place.id), false);
assert.equal(places.save(home.place).place.id, home.place.id, "a removed place can come back as it was");
for (const broken of ["{", "[]", "null", '{"places":7}', '{"places":[null,5,{"name":"a"}]}']) { storage.map.set(places.KEY, broken); assert.deepEqual(plain(places.list()), []); }
storage.map.set(places.KEY, JSON.stringify({ places: Array.from({ length: places.MAX }, (_, i) => ({ id: "p" + String(100000 + i), kind: "other", name: "n" + i, lat: 31, lng: 35 })) }));
assert.equal(places.save({ kind: "other", name: "one more", lat: 31, lng: 35 }).status, "many");

console.log("PASS places: storage, address parsing and search, " + houses + " house numbers near their streets");
