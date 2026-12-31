/**
 * האלבום: תמונות של רחובות, וסיבובים ומסלולים שנשמרו.
 *
 * הכול נשמר ב-IndexedDB במכשיר הזה בלבד ולא נשלח לשום מקום. היומן עצמו (store.js) לא משתנה,
 * והתמונות אינן חלק מקובץ הגיבוי שלו: לאלבום יש גיבוי משלו, קובץ ZIP שאפשר גם פשוט לפתוח.
 * כל תמונה מוקטנת לפני השמירה. הציור מחדש גם מוחק ממנה את פרטי הצילום, כולל המיקום.
 *
 * photos: { id, street, name, date, trip, added, width, height, bytes, thumb } · files: { id, data }
 * trips: { id, kind: "loop" | "route", name, date, added, streets, points, profile, meters, gain, loss, minutes, wholeMeters }
 */
(function () {
  "use strict";

  var DB = window.JLM_BETA ? "jlm-album-beta-v1" : "jlm-album-v1";
  if (window.JLMUser) DB = window.JLMUser.scope(DB); // לכל משתמש אלבום משלו
  var STORES = ["photos", "files", "trips"];
  var MAX_SIDE = 1600;
  var THUMB_SIDE = 280; // הצלע הקצרה, כדי שהריבוע בגלריה יהיה חד
  var DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  var TRIP_DAYS = 60;
  var MANIFEST = "album.json";
  var MAX_IMPORT_PHOTO = 25 * 1024 * 1024;

  var listeners = [];
  var channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(DB) : null;
  if (channel) channel.onmessage = notify;

  function notify() { listeners.forEach(function (listener) { listener(); }); }
  function changed() {
    notify();
    if (channel) channel.postMessage("changed");
  }

  function today() {
    var now = new Date();
    return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0");
  }

  function newId() {
    return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function text(value, max) { return typeof value === "string" ? value.trim().slice(0, max) : ""; }

  /* ---------- מסד הנתונים ---------- */

  var opening = null;
  function open() {
    if (opening) return opening;
    opening = new Promise(function (resolve, reject) {
      if (!window.indexedDB) return reject(new Error("no-storage"));
      var request = window.indexedDB.open(DB, 1);
      request.onupgradeneeded = function () {
        STORES.forEach(function (name) { request.result.createObjectStore(name, { keyPath: "id" }); });
      };
      request.onsuccess = function () {
        var db = request.result;
        /* לשונית אחרת עם גרסה חדשה יותר לא צריכה לחכות לזו */
        db.onversionchange = function () { db.close(); opening = null; };
        db.onclose = function () { opening = null; };
        resolve(db);
      };
      request.onerror = function () { reject(request.error || new Error("no-storage")); };
    });
    opening.catch(function () { opening = null; });
    return opening;
  }

  /** מריץ פעולה בטרנזקציה אחת ומחזיר את התוצאה רק אחרי שהכול נשמר */
  function run(stores, mode, work) {
    return open().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(stores, mode);
        var request = work(tx);
        tx.oncomplete = function () { resolve(request ? request.result : undefined); };
        /* שגיאה בפעולה אחת מבטלת את כולן, ורק בביטול ידועה הסיבה (למשל שנגמר המקום) */
        tx.onabort = function () { reject(tx.error || new Error("storage")); };
      });
    });
  }

  function all(store) { return run([store], "readonly", function (tx) { return tx.objectStore(store).getAll(); }); }
  function one(store, id) { return run([store], "readonly", function (tx) { return tx.objectStore(store).get(id); }); }

  /* ---------- קריאת תמונה ---------- */

  /** יום הצילום מתוך פרטי ה-EXIF של JPEG, או "" */
  function takenOn(buffer) {
    var view = new DataView(buffer);
    if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return "";
    try {
      for (var at = 2; at < view.byteLength - 10; at += 2 + view.getUint16(at + 2)) {
        if (view.getUint8(at) !== 0xff) return "";
        if (view.getUint16(at) !== 0xffe1 || view.getUint32(at + 4) !== 0x45786966) continue;
        var base = at + 10, little = view.getUint16(base) === 0x4949;
        var find = function (dir, tag) {
          for (var i = 0, count = view.getUint16(dir, little); i < count; i += 1) {
            if (view.getUint16(dir + 2 + i * 12, little) === tag) return view.getUint32(dir + 2 + i * 12 + 8, little);
          }
          return 0;
        };
        var details = find(base + view.getUint32(base + 4, little), 0x8769);
        var when = details && find(base + details, 0x9003);
        if (!when) return "";
        var raw = "";
        for (var i = 0; i < 10; i += 1) raw += String.fromCharCode(view.getUint8(base + when + i));
        raw = raw.replace(/:/g, "-");
        return DATE_RE.test(raw) && raw > "1990" && raw <= today() ? raw : "";
      }
    } catch (error) { /* פרטים פגומים: התמונה עצמה עדיין טובה */ }
    return "";
  }

  function decode(blob) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var image = new Image();
      image.onload = function () { resolve({ image: image, free: function () { URL.revokeObjectURL(url); } }); };
      image.onerror = function () { URL.revokeObjectURL(url); reject(new Error("bad-image")); };
      image.src = url;
    });
  }

  function draw(source, width, height, scale, quality) {
    var canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    var context = canvas.getContext("2d");
    context.fillStyle = "#fff"; // לתמונה שקופה אין רקע, וב-JPEG הוא היה יוצא שחור
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (!blob) return reject(new Error("bad-image"));
        blob.arrayBuffer().then(function (data) { resolve({ canvas: canvas, data: data }); }, reject);
      }, "image/jpeg", quality);
    });
  }

  function prepare(blob) {
    return decode(blob).then(function (opened) {
      var width = opened.image.naturalWidth, height = opened.image.naturalHeight;
      if (!width || !height) { opened.free(); throw new Error("bad-image"); }
      return draw(opened.image, width, height, Math.min(1, MAX_SIDE / Math.max(width, height)), 0.84).then(function (full) {
        var w = full.canvas.width, h = full.canvas.height;
        return draw(full.canvas, w, h, Math.min(1, THUMB_SIDE / Math.min(w, h)), 0.8).then(function (small) {
          return { width: w, height: h, data: full.data, thumb: small.data };
        });
      }).finally(opened.free);
    });
  }

  /* ---------- תמונות ---------- */

  function put(photo, data) {
    return run(["photos", "files"], "readwrite", function (tx) {
      tx.objectStore("photos").put(photo);
      tx.objectStore("files").put({ id: photo.id, data: data });
    });
  }

  function why(error) {
    if (error && error.name === "QuotaExceededError") return "full";
    return error && error.message === "bad-image" ? "bad-image" : "storage";
  }

  /**
   * about: { street, name, date (יום הביקור, אם אין תאריך בתמונה), trip }.
   * תמונה אחת שנכשלה לא מבטלת את האחרות. מחזיר { saved: [photo], failed: ["full" | "bad-image" | "storage"] }.
   */
  function addPhotos(files, about) {
    var result = { saved: [], failed: [] };
    /* מבקשים מהדפדפן לא למחוק את האחסון כשנגמר המקום. סירוב לא מפריע לשמירה */
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    return trips().then(function (saved) {
      return Array.from(files).reduce(function (before, file) {
        return before.then(function () {
          return Promise.all([prepare(file), file.slice(0, 262144).arrayBuffer()]).then(function (parts) {
            var date = takenOn(parts[1]) || (DATE_RE.test(about.date || "") ? about.date : today());
            var photo = {
              id: newId(), street: about.street, name: text(about.name, 80), date: date,
              trip: about.trip || tripFor(saved, about.street, date), added: Date.now(),
              width: parts[0].width, height: parts[0].height, bytes: parts[0].data.byteLength, thumb: parts[0].thumb
            };
            return put(photo, parts[0].data).then(function () { result.saved.push(photo); });
          }).catch(function (error) { result.failed.push(why(error)); });
        });
      }, Promise.resolve());
    }).then(function () {
      if (result.saved.length) changed();
      return result;
    }, function () {
      return { saved: [], failed: Array.from(files).map(function () { return "storage"; }) };
    });
  }

  /** הסיבוב או המסלול האחרון שנשמר, שעובר ברחוב הזה, ושהתמונה צולמה אחרי שתוכנן */
  function tripFor(saved, street, date) {
    var hit = saved.find(function (trip) {
      var days = (Date.parse(date) - Date.parse(trip.date)) / 86400000;
      return days >= 0 && days <= TRIP_DAYS && trip.streets.some(function (row) { return row.id === street; });
    });
    return hit ? hit.id : null;
  }

  function photos(street) {
    return all("photos").then(function (list) {
      return (street ? list.filter(function (photo) { return photo.street === street; }) : list)
        .sort(function (a, b) { return a.date === b.date ? b.added - a.added : a.date < b.date ? 1 : -1; });
    });
  }

  function file(id) {
    return one("files", id).then(function (row) {
      if (!row) throw new Error("missing");
      return new Blob([row.data], { type: "image/jpeg" });
    });
  }

  function thumb(photo) { return new Blob([photo.thumb], { type: "image/jpeg" }); }

  function edit(store, id, change) {
    return run([store], "readwrite", function (tx) {
      var rows = tx.objectStore(store);
      rows.get(id).onsuccess = function (event) {
        if (event.target.result) rows.put(Object.assign(event.target.result, change));
      };
    }).then(changed);
  }

  function updatePhoto(id, change) {
    var clean = {};
    if (DATE_RE.test(change.date || "")) clean.date = change.date;
    if ("trip" in change) clean.trip = change.trip || null;
    return edit("photos", id, clean);
  }

  function removePhoto(id) {
    return run(["photos", "files"], "readwrite", function (tx) {
      tx.objectStore("photos").delete(id);
      tx.objectStore("files").delete(id);
    }).then(changed);
  }

  /* ---------- סיבובים ומסלולים ---------- */

  function round(value, digits) { return Number(Number(value).toFixed(digits)); }
  function whole(value) { return Math.max(0, Math.round(Number(value)) || 0); }

  /** גם מסלול מקובץ גיבוי עובר כאן, ולכן שום שדה לא נלקח כמו שהוא */
  function cleanTrip(trip) {
    if (!trip || !Array.isArray(trip.points) || !Array.isArray(trip.streets)) return null;
    function pair(point) { return Array.isArray(point) && isFinite(point[0]) && isFinite(point[1]); }
    var points = trip.points.filter(pair).map(function (point) { return [round(point[0], 5), round(point[1], 5)]; });
    if (points.length < 2) return null;
    return {
      id: text(trip.id, 60) || newId(), kind: trip.kind === "route" ? "route" : "loop",
      name: text(trip.name, 80) || "מסלול בלי שם", date: DATE_RE.test(trip.date || "") ? trip.date : today(), added: Number(trip.added) || Date.now(),
      streets: trip.streets.filter(function (row) { return row && typeof row.id === "string"; }).map(function (row) {
        return { id: row.id.slice(0, 120), name: text(row.name, 80), meters: whole(row.meters), length: whole(row.length), whole: row.whole === true, at: pair(row.at) ? [round(row.at[0], 5), round(row.at[1], 5)] : points[0] };
      }),
      points: points,
      profile: (Array.isArray(trip.profile) ? trip.profile : []).filter(pair).map(function (point) { return [Math.round(point[0]), round(point[1], 1)]; }),
      meters: whole(trip.meters), gain: whole(trip.gain), loss: whole(trip.loss), minutes: whole(trip.minutes), wholeMeters: whole(trip.wholeMeters)
    };
  }

  function saveTrip(trip) {
    var clean = cleanTrip(Object.assign({}, trip, { id: newId(), date: today(), added: Date.now() }));
    if (!clean) return Promise.reject(new Error("bad-trip"));
    return run(["trips"], "readwrite", function (tx) { tx.objectStore("trips").put(clean); })
      .then(function () { changed(); return clean; });
  }

  function trips() {
    return all("trips").then(function (list) { return list.sort(function (a, b) { return b.added - a.added; }); });
  }

  /** המסלול נמחק. התמונות שלו נשארות באלבום של הרחוב ושל היום */
  function removeTrip(id) {
    return run(["trips", "photos"], "readwrite", function (tx) {
      tx.objectStore("trips").delete(id);
      tx.objectStore("photos").openCursor().onsuccess = function (event) {
        var cursor = event.target.result;
        if (!cursor) return;
        if (cursor.value.trip === id) cursor.update(Object.assign(cursor.value, { trip: null }));
        cursor.continue();
      };
    }).then(changed);
  }

  /* ---------- גיבוי: ZIP בלי דחיסה (התמונות כבר דחוסות) ---------- */

  var crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (var n = 0; n < 256; n += 1) {
        var c = n;
        for (var k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c;
      }
    }
    var crc = 0xffffffff;
    for (var i = 0; i < bytes.length; i += 1) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  /** שדות המשותפים לכותרת הקובץ ולרשומה שלו בתוכן העניינים */
  function zipHeader(entry, central) {
    var size = central ? 46 : 30;
    var view = new DataView(new ArrayBuffer(size));
    var shift = central ? 2 : 0;
    view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
    if (central) view.setUint16(4, 20, true);
    view.setUint16(4 + shift, 20, true);
    view.setUint16(6 + shift, 0x0800, true); // השמות ב-UTF-8
    view.setUint16(12 + shift, entry.day, true);
    view.setUint32(14 + shift, entry.crc, true);
    view.setUint32(18 + shift, entry.size, true);
    view.setUint32(22 + shift, entry.size, true);
    view.setUint16(26 + shift, entry.name.length, true);
    if (central) view.setUint32(42, entry.at, true);
    return view.buffer;
  }

  function zip(files) {
    var parts = [], entries = [], at = 0;
    return files.reduce(function (before, item) {
      return before.then(item.read).then(function (data) {
        var bytes = new Uint8Array(data), date = (item.date || today()).split("-").map(Number);
        var entry = {
          name: new TextEncoder().encode(item.path), crc: crc32(bytes), size: bytes.length, at: at,
          day: ((date[0] - 1980) << 9) | (date[1] << 5) | date[2]
        };
        /* Blob לכל קובץ: הדפדפן יכול להעביר אותו לדיסק ולא להחזיק את כל האלבום בזיכרון */
        parts.push(new Blob([zipHeader(entry, false), entry.name, bytes]));
        at += 30 + entry.name.length + bytes.length;
        entries.push(entry);
      });
    }, Promise.resolve()).then(function () {
      var start = at;
      entries.forEach(function (entry) {
        parts.push(zipHeader(entry, true), entry.name);
        at += 46 + entry.name.length;
      });
      var end = new DataView(new ArrayBuffer(22));
      end.setUint32(0, 0x06054b50, true);
      end.setUint16(8, entries.length, true);
      end.setUint16(10, entries.length, true);
      end.setUint32(12, at - start, true);
      end.setUint32(16, start, true);
      return new Blob(parts.concat(end.buffer), { type: "application/zip" });
    });
  }

  /** Map של נתיב → { at, size } לפי תוכן העניינים שבסוף הקובץ */
  function unzip(blob) {
    var tail = Math.max(0, blob.size - 65558);
    return blob.slice(tail).arrayBuffer().then(function (buffer) {
      var view = new DataView(buffer), at = buffer.byteLength - 22;
      while (at >= 0 && view.getUint32(at, true) !== 0x06054b50) at -= 1;
      if (at < 0) throw new Error("bad-backup");
      var size = view.getUint32(at + 12, true), start = view.getUint32(at + 16, true);
      return blob.slice(start, start + size).arrayBuffer();
    }).then(function (buffer) {
      var view = new DataView(buffer), files = new Map();
      for (var at = 0; at + 46 <= buffer.byteLength && view.getUint32(at, true) === 0x02014b50;) {
        var name = view.getUint16(at + 28, true), skip = view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
        if (view.getUint16(at + 10, true) !== 0) throw new Error("bad-backup"); // קובץ שנדחס מחדש
        files.set(new TextDecoder().decode(new Uint8Array(buffer, at + 46, name)), { at: view.getUint32(at + 42, true), size: view.getUint32(at + 24, true) });
        at += 46 + name + skip;
      }
      return files;
    });
  }

  function zipRead(blob, entry) {
    return blob.slice(entry.at, entry.at + 30).arrayBuffer().then(function (head) {
      var view = new DataView(head);
      var from = entry.at + 30 + view.getUint16(26, true) + view.getUint16(28, true);
      return blob.slice(from, from + entry.size);
    });
  }

  function safeName(name) { return (name || "רחוב").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "-").replace(/^\.+/, "") || "רחוב"; }

  /** קובץ ZIP עם תיקייה לכל רחוב, ולצידן album.json שמאפשר לשחזר את האלבום */
  function backup() {
    return Promise.all([photos(), trips()]).then(function (saved) {
      var count = Object.create(null);
      var list = saved[0].map(function (photo) {
        var path = "תמונות/" + safeName(photo.name) + "/" + photo.date;
        count[path] = (count[path] || 0) + 1;
        return { id: photo.id, street: photo.street, name: photo.name, date: photo.date, trip: photo.trip, added: photo.added, path: path + "-" + count[path] + ".jpg" };
      });
      var manifest = JSON.stringify({ album: 1, created: today(), photos: list, trips: saved[1] }, null, 1);
      return zip([{ path: MANIFEST, read: function () { return new TextEncoder().encode(manifest).buffer; } }].concat(list.map(function (photo) {
        return { path: photo.path, date: photo.date, read: function () { return one("files", photo.id).then(function (row) { return row ? row.data : new ArrayBuffer(0); }); } };
      })));
    });
  }

  /** מוסיף מקובץ גיבוי את מה שחסר. מה שכבר קיים נשאר כמו שהוא. */
  function restore(blob) {
    var result = { photos: 0, trips: 0, failed: 0 };
    return unzip(blob).catch(function () { throw new Error("bad-backup"); }).then(function (files) {
      if (!files.has(MANIFEST)) throw new Error("bad-backup");
      return Promise.all([zipRead(blob, files.get(MANIFEST)).then(function (part) { return part.text(); }), photos(), trips()]).then(function (parts) {
        var manifest;
        try { manifest = JSON.parse(parts[0]); } catch (error) { throw new Error("bad-backup"); }
        if (!manifest || manifest.album !== 1 || !Array.isArray(manifest.photos)) throw new Error("bad-backup");
        var known = new Set(parts[1].concat(parts[2]).map(function (row) { return row.id; }));
        var newTrips = (Array.isArray(manifest.trips) ? manifest.trips : []).map(cleanTrip).filter(function (trip) { return trip && !known.has(trip.id); });
        var step = newTrips.length ? run(["trips"], "readwrite", function (tx) {
          newTrips.forEach(function (trip) { tx.objectStore("trips").put(trip); });
        }).then(function () { result.trips = newTrips.length; }) : Promise.resolve();
        return manifest.photos.reduce(function (before, row) {
          return before.then(function () {
            var id = text(row && row.id, 60), street = text(row && row.street, 120), entry = row && files.get(row.path);
            if (known.has(id)) return null;
            if (!id || !street || !entry || !entry.size || entry.size > MAX_IMPORT_PHOTO) { result.failed += 1; return null; }
            known.add(id);
            return zipRead(blob, entry).then(function (part) { return prepare(new Blob([part], { type: "image/jpeg" })); }).then(function (ready) {
              return put({
                id: id, street: street, name: text(row.name, 80), date: DATE_RE.test(row.date || "") ? row.date : today(),
                trip: text(row.trip, 60) || null, added: Number(row.added) || Date.now(),
                width: ready.width, height: ready.height, bytes: ready.data.byteLength, thumb: ready.thumb
              }, ready.data);
            }).then(function () { result.photos += 1; }, function (error) {
              if (why(error) === "full") throw error;
              result.failed += 1;
            });
          });
        }, step);
      });
    }).then(function () { changed(); return result; }, function (error) {
      if (result.photos || result.trips) changed();
      throw error;
    });
  }

  window.JLMAlbum = {
    DB: DB,
    addPhotos: addPhotos, photos: photos, file: file, thumb: thumb, updatePhoto: updatePhoto, removePhoto: removePhoto,
    saveTrip: saveTrip, trips: trips, trip: function (id) { return one("trips", id); }, removeTrip: removeTrip,
    renameTrip: function (id, name) { return edit("trips", id, { name: text(name, 80) || "מסלול בלי שם" }); },
    backup: backup, restore: restore,
    onChange: function (listener) { listeners.push(listener); }
  };
})();
