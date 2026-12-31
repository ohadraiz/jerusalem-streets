/**
 * עמוד הגלריה: התמונות לפי רחובות, סיבובים, מסלולים וימים.
 * הכתובת אחרי # היא המקום בגלריה: #streets, #loops, #routes, #days, או אלבום אחד: #street=, #trip=, #day=.
 */
(function () {
  "use strict";

  var Album = window.JLMAlbum;
  var Photos = window.JLMPhotos;
  var Trip = window.JLMTripView;
  var JOURNAL = window.JLM_BETA ? "beta.html" : "app.html";
  var TABS = { streets: "רחובות", loops: "סיבובים", routes: "מסלולים", days: "ימים" };
  var el = {};
  ["view", "status", "tabs", "usage", "backup-button", "restore-button", "restore-input", "journal-link"].forEach(function (id) { el[id] = document.getElementById(id); });
  var state = { photos: [], trips: [] };
  var shown = "";

  el["journal-link"].href = JOURNAL;

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(text, onClick, className) {
    var element = node("button", "g-button" + (className ? " " + className : ""), text);
    element.type = "button";
    element.addEventListener("click", onClick);
    return element;
  }

  function link(text, href) {
    var element = node("a", "g-button", text);
    element.href = href;
    return element;
  }

  function say(text) { el.status.textContent = text; }

  /** { kind, id } לפי הכתובת */
  function place() {
    var match = /^#(street|trip|day)=(.+)$/.exec(window.location.hash);
    if (match) {
      try { return { kind: match[1], id: decodeURIComponent(match[2]) }; } catch (error) { /* קישור פגום: מציגים את הרחובות */ }
    }
    var tab = window.location.hash.slice(1);
    return { kind: Object.prototype.hasOwnProperty.call(TABS, tab) ? tab : "streets", id: "" };
  }

  /* ---------- רשימת האלבומים ---------- */

  function groups(key) {
    var map = new Map();
    state.photos.forEach(function (photo) {
      if (!map.has(photo[key])) map.set(photo[key], []);
      map.get(photo[key]).push(photo);
    });
    return map;
  }

  function albumCard(options) {
    var item = node("li");
    var open = node("a", "g-album");
    open.href = options.href;
    var cover = node("span", "g-album__cover");
    options.photos.slice(0, options.shape ? 1 : 3).forEach(function (photo) { cover.append(Photos.thumbImage(photo)); });
    cover.dataset.count = cover.childElementCount;
    if (options.shape) cover.append(options.shape);
    open.append(cover, node("strong", "", options.title), node("span", "g-album__note", options.note));
    item.append(open);
    return item;
  }

  function empty(title, text, action) {
    var box = node("div", "g-empty");
    box.append(node("h2", "", title), node("p", "", text));
    if (action) box.append(action);
    return box;
  }

  function streetName(photo) { return photo.name || "רחוב"; }

  function albums(tab) {
    var list = node("ul", "g-albums");
    if (tab === "streets") {
      Array.from(groups("street")).sort(function (a, b) { return streetName(a[1][0]).localeCompare(streetName(b[1][0]), "he"); }).forEach(function (group) {
        list.append(albumCard({ href: "#street=" + encodeURIComponent(group[0]), title: streetName(group[1][0]), note: Photos.countText(group[1].length), photos: group[1] }));
      });
      if (!list.childElementCount) return empty("עוד אין תמונות", "פותחים ביומן כרטיס של רחוב שכבר ביקרתם בו, ולוחצים על ״הוספת תמונה״. כל תמונה תופיע כאן באלבום של הרחוב ושל היום.", link("ליומן", JOURNAL));
    } else if (tab === "days") {
      Array.from(groups("date")).sort(function (a, b) { return a[0] < b[0] ? 1 : -1; }).forEach(function (group) {
        var streets = new Set(group[1].map(function (photo) { return photo.street; })).size;
        list.append(albumCard({
          href: "#day=" + group[0], title: Photos.dayText(group[0]), photos: group[1],
          note: Photos.countText(group[1].length) + (streets > 1 ? " · " + streets + " רחובות" : " · " + streetName(group[1][0]))
        }));
      });
      if (!list.childElementCount) return empty("עוד אין תמונות", "תמונות שתוסיפו לרחובות יסודרו כאן לפי היום שבו צולמו.", link("ליומן", JOURNAL));
    } else {
      var kind = tab === "loops" ? "loop" : "route";
      state.trips.filter(function (trip) { return trip.kind === kind; }).forEach(function (trip) {
        var photos = tripPhotos(trip.id);
        list.append(albumCard({
          href: "#trip=" + encodeURIComponent(trip.id), title: trip.name, photos: photos, shape: Trip.shape(trip),
          note: [Trip.facts(trip)[0][0], Trip.wholeText(trip), photos.length ? Photos.countText(photos.length) : ""].filter(Boolean).join(" · ")
        }));
      });
      if (!list.childElementCount) {
        return tab === "loops"
          ? empty("עוד לא שמרתם סיבובים", "במפה שביומן לוחצים על ״תכנון הליכה״, בוחרים אורך ומקבלים סיבוב שחוזר להתחלה. ״שמירה לאלבום״ מוסיפה אותו לכאן.", link("למפה", JOURNAL))
          : empty("עוד לא שמרתם מסלולים", "במפה שביומן לוחצים על ״תכנון הליכה״, עוברים ל״מנקודה לנקודה״ ובוחרים התחלה ויעד. ״שמירה לאלבום״ מוסיפה את המסלול לכאן.", link("למפה", JOURNAL));
      }
    }
    return list;
  }

  /* ---------- אלבום אחד ---------- */

  function tripPhotos(id) { return state.photos.filter(function (photo) { return photo.trip === id; }); }

  function grid(photos, caption) {
    var list = node("ul", "g-photos");
    photos.forEach(function (photo, i) {
      var item = node("li");
      var open = node("button", "g-photo");
      open.type = "button";
      open.dataset.photo = photo.id;
      open.setAttribute("aria-label", "הגדלת תמונה " + (i + 1) + ": " + streetName(photo) + ", " + Photos.dayText(photo.date));
      open.append(Photos.thumbImage(photo), node("span", "", caption(photo)));
      open.addEventListener("click", function () {
        Photos.view(photos, i, {
          opener: open, album: place().kind !== "street",
          /* אחרי מחיקה או שינוי הרשימה נבנית מחדש, והתמונה שנפתחה כבר לא שם */
          fallback: function () { return Array.from(document.querySelectorAll(".g-photo")).find(function (other) { return other.dataset.photo === photo.id; }) || document.getElementById("album-title"); }
        });
      });
      item.append(open);
      list.append(item);
    });
    return list;
  }

  function head(tab, title, note) {
    var box = node("div", "g-head");
    var back = node("a", "g-head__back", "כל ה" + TABS[tab]);
    back.href = "#" + tab;
    var heading = node("h2", "", title);
    heading.id = "album-title";
    heading.tabIndex = -1;
    box.append(back, heading);
    if (note) box.append(node("p", "g-head__note", note));
    return box;
  }

  function streetAlbum(id) {
    var photos = state.photos.filter(function (photo) { return photo.street === id; });
    if (!photos.length) return missing("streets");
    var box = node("div");
    var name = streetName(photos[0]);
    var actions = node("div", "g-actions");
    actions.append(Photos.addButton("g-button g-button--main", "הוספת תמונה", function () { return { street: id, name: name }; }, el.status),
      link("הרחוב במפה", JOURNAL + "?street=" + encodeURIComponent(id)));
    box.append(head("streets", name, Photos.countText(photos.length)), actions, grid(photos, function (photo) { return Photos.dayText(photo.date); }));
    return box;
  }

  function dayAlbum(date) {
    var photos = state.photos.filter(function (photo) { return photo.date === date; });
    if (!photos.length) return missing("days");
    var box = node("div");
    box.append(head("days", Photos.dayText(date), Photos.countText(photos.length)), grid(photos, streetName));
    return box;
  }

  function tripAlbum(id) {
    var trip = state.trips.find(function (item) { return item.id === id; });
    if (!trip) return missing("loops");
    var tab = trip.kind === "loop" ? "loops" : "routes";
    var photos = tripPhotos(id);
    var box = node("div");
    var facts = node("dl", "trip-facts");
    Trip.facts(trip).forEach(function (fact) {
      var item = node("div");
      item.append(node("dt", "", fact[1]), node("dd", "", fact[0]));
      facts.append(item);
    });
    var google = link("ניווט ב-Google Maps ↗", Trip.googleUrl(trip));
    google.target = "_blank";
    google.rel = "noopener noreferrer";
    var open = link("פתיחה במפה", JOURNAL + "?trip=" + encodeURIComponent(id));
    open.classList.add("g-button--main");
    var actions = node("div", "g-actions");
    var form = node("div", "g-form");
    form.hidden = true;
    actions.append(open, google, button("שינוי שם", function () { rename(trip, form); }), button("מחיקה", function () { askRemove(trip, form); }));

    var about = node("div", "g-trip");
    about.append(Trip.shape(trip));
    var side = node("div");
    side.append(facts);
    var hills = Trip.profile(trip);
    if (hills) side.append(hills);
    side.append(actions, form);
    about.append(side);
    box.append(head(tab, trip.name, "נשמר ב־" + Photos.dayText(trip.date) + " · " + Trip.wholeText(trip)), about);

    box.append(node("h3", "", "תמונות"));
    box.append(photos.length ? grid(photos, streetName)
      : node("p", "g-hint", "תמונות שתוסיפו לרחובות של ההליכה הזאת אחרי ששמרתם אותה יופיעו כאן. אפשר גם לפתוח תמונה קיימת ולבחור את ההליכה ב״תאריך ומסלול״."));

    box.append(node("h3", "", "הרחובות לפי הסדר"));
    var streets = node("ol", "g-streets");
    trip.streets.forEach(function (row) {
      var item = node("li", row.whole ? "is-whole" : "");
      var name = node("a", "", row.name || "רחוב");
      name.href = JOURNAL + "?street=" + encodeURIComponent(row.id);
      item.append(name, node("span", "", Trip.rowText(row)));
      streets.append(item);
    });
    box.append(streets);
    return box;
  }

  function missing(tab) {
    return empty("האלבום הזה ריק", "ייתכן שהתמונות נמחקו, או שהן שמורות במכשיר אחר.", link("כל ה" + TABS[tab], "#" + tab));
  }

  function rename(trip, form) {
    var label = node("label", "", "שם חדש");
    var input = node("input");
    input.maxLength = 80;
    input.value = trip.name;
    label.append(input);
    function save() {
      Album.renameTrip(trip.id, input.value).then(function () { say("השם נשמר."); focusTitle(); }, function () { say("השם לא נשמר."); });
    }
    input.addEventListener("keydown", function (event) { if (event.key === "Enter") save(); });
    form.replaceChildren(label, button("שמירה", save, "g-button--main"));
    form.hidden = false;
    input.focus();
    input.select();
  }

  function askRemove(trip, form) {
    var no = button("ביטול", function () { form.hidden = true; focusTitle(); });
    form.replaceChildren(node("p", "", "למחוק את ״" + trip.name + "״? התמונות עצמן יישארו באלבומים של הרחובות והימים."), button("כן, למחוק", function () {
      Album.removeTrip(trip.id).then(function () {
        window.location.hash = trip.kind === "loop" ? "#loops" : "#routes";
        say("נמחק.");
      }, function () { say("המחיקה נכשלה."); });
    }, "g-button--danger"), no);
    form.hidden = false;
    no.focus();
  }

  function focusTitle() {
    var title = document.getElementById("album-title");
    if (title) title.focus({ preventScroll: true });
  }

  /* ---------- ציור ---------- */

  function render() {
    var at = place();
    var key = at.kind + "=" + at.id;
    var moved = shown !== "" && shown !== key;
    shown = key;
    var trip = at.kind === "trip" && state.trips.find(function (item) { return item.id === at.id; });
    var tab = { street: "streets", day: "days", trip: trip && trip.kind === "route" ? "routes" : "loops" }[at.kind] || at.kind;
    el.view.replaceChildren(at.kind === "street" ? streetAlbum(at.id) : at.kind === "day" ? dayAlbum(at.id) : at.kind === "trip" ? tripAlbum(at.id) : albums(at.kind));
    el.tabs.querySelectorAll("a").forEach(function (item) {
      if (item.dataset.tab === tab) item.setAttribute("aria-current", at.id ? "true" : "page"); else item.removeAttribute("aria-current");
    });
    var title = document.getElementById("album-title");
    document.title = (title ? title.textContent : TABS[tab]) + " — האלבום שלי — ירושלים ברגל";
    if (moved) {
      say("");
      window.scrollTo(0, 0);
      if (title) focusTitle();
    }
    var bytes = state.photos.reduce(function (sum, photo) { return sum + photo.bytes + photo.thumb.byteLength; }, 0);
    el.usage.textContent = state.photos.length || state.trips.length
      ? Photos.countText(state.photos.length) + (bytes ? " (" + (bytes / 1048576).toFixed(1) + " מגה)" : "") + (state.trips.length ? ", " + (state.trips.length === 1 ? "הליכה שמורה אחת" : state.trips.length + " הליכות שמורות") : "")
      : "";
    el["backup-button"].disabled = !state.photos.length && !state.trips.length;
  }

  function load() {
    return Promise.all([Album.photos(), Album.trips()]).then(function (all) {
      state = { photos: all[0], trips: all[1] };
      render();
    }, function () {
      el.view.replaceChildren(empty("אי אפשר לפתוח את האלבום", "הדפדפן חוסם שמירה במכשיר. זה קורה בדרך כלל בחלון פרטי.", link("חזרה ליומן", JOURNAL)));
    });
  }

  /* ---------- גיבוי ושחזור ---------- */

  function busy(on) { el["backup-button"].disabled = el["restore-button"].disabled = on; }

  el["backup-button"].addEventListener("click", function () {
    busy(true);
    say("מכינים את הגיבוי…");
    Album.backup().then(function (blob) {
      var save = node("a");
      var now = new Date();
      save.href = URL.createObjectURL(blob);
      save.download = "ירושלים ברגל - אלבום " + now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-" + String(now.getDate()).padStart(2, "0") + ".zip";
      save.click();
      window.setTimeout(function () { URL.revokeObjectURL(save.href); }, 60000);
      say("הגיבוי ירד. אפשר גם לפתוח אותו: התמונות מסודרות בתיקיות לפי רחובות.");
    }, function () { say("הכנת הגיבוי נכשלה."); }).finally(function () { busy(false); });
  });

  el["restore-button"].addEventListener("click", function () { el["restore-input"].click(); });
  el["restore-input"].addEventListener("change", function () {
    var file = el["restore-input"].files[0];
    el["restore-input"].value = "";
    if (!file) return;
    busy(true);
    say("משחזרים מהגיבוי…");
    Album.restore(file).then(function (result) {
      var added = [result.photos ? Photos.countText(result.photos) : "", result.trips ? (result.trips === 1 ? "הליכה אחת" : result.trips + " הליכות") : ""].filter(Boolean).join(" ו־");
      say((added ? "נוספו " + added + "." : "הכול כבר נמצא באלבום.") + (result.failed ? " " + result.failed + " תמונות לא נפתחו." : ""));
    }, function (error) {
      say(error && error.message === "bad-backup" ? "זה לא קובץ גיבוי של האלבום." : error && error.name === "QuotaExceededError" ? "אין מספיק מקום במכשיר. חלק מהתמונות אולי נוספו." : "השחזור נכשל.");
    }).finally(function () { busy(false); });
  });

  window.addEventListener("hashchange", function () { if (window.location.hash !== "#main") render(); });
  if (!Album || !Photos) {
    el.view.replaceChildren(empty("הדפדפן הזה ישן מדי", "כדי לראות את האלבום צריך דפדפן מעודכן.", link("חזרה ליומן", JOURNAL)));
    return;
  }
  Album.onChange(load);
  load();
})();
