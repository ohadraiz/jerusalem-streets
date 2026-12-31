/**
 * תכנון הליכה: סיבוב שחוזר להתחלה או מסלול בין שתי נקודות, עם העדפה לרחובות שלמים ולרחובות חדשים.
 *
 * נטען רק כשפותחים את הכלי (יחד עם הגבהים ו-routing.js), כדי שלא יכביד על הכניסה ליומן.
 * map-tools.js מעביר לו את החלונית ואת הכלים של המפה. החישוב כולו במכשיר, והמיקום לא נשלח ולא נשמר.
 */
window.JLMPlanner = function (kit) {
  "use strict";

  var Routing = window.JLMRouting;
  var View = window.JLMTripView;
  var Album = window.JLMAlbum;
  var Prefs = window.JLMPrefs;
  var Places = window.JLMPlaces;
  var node = kit.node;
  var map = kit.map;

  var LOOP_KM = [2, 3, 5, 8];
  var CITY = { label: "מרכז העיר", lat: 31.7817, lng: 35.2189 };
  var STRETCH = [[1, "בכלל לא"], [1.3, "קצת"], [1.7, "הרבה"]];
  var BUDGET_MS = 900;
  var PIN_M = 60;
  var PLACE_BUTTONS = 4; // השאר מאחורי "עוד מקומות"

  var graph = null;
  var kind = "loop";
  var saved = Prefs.get("plan", null) || {};
  var km = LOOP_KM.indexOf(saved.km) === -1 ? 3 : saved.km;
  var stretch = STRETCH.some(function (item) { return item[0] === saved.stretch; }) ? saved.stretch : 1.3;
  var gentle = saved.gentle === true;
  var ends = { from: null, to: null }; // { lat, lng, label, place }. place: id של מקום מ"המקומות שלי"
  var anchor = null; // { id, name }: רחוב שההליכה מתחילה בו, כשנכנסים מהכרטיס שלו
  var base = null; // ends.from שהוא מקום שמור: נשאר גם כשעוברים בין סיבוב למסלול
  var remark = ""; // מה כדאי לדעת על ההצעה, נוסף על הנתונים שלה
  var picking = null; // "from" | "to": הנגיעה הבאה במפה בוחרת את הנקודה הזאת
  var trip = null;
  var offered = Object.create(null); // רחובות שכבר הוצעו, ל"הצעה אחרת"
  var layers = null;
  var walker = null;
  var ui = null;
  var turn = 0;

  function remember() { Prefs.set("plan", { km: km, stretch: stretch, gentle: gentle }); }

  /* ---------- החלונית ---------- */

  function button(className, text, onClick) {
    var element = node("button", className, text);
    element.type = "button";
    element.addEventListener("click", onClick);
    return element;
  }

  /** קבוצת כפתורים שאחד מהם נבחר */
  function choice(label, options, read, write) {
    var group = node("div", "plan__group");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    var buttons = options.map(function (option) {
      var item = button("btn btn--small", option[1], function () {
        write(option[0]);
        sync();
      });
      group.append(item);
      return [item, option[0]];
    });
    function sync() { buttons.forEach(function (pair) { pair[0].setAttribute("aria-pressed", pair[1] === read() ? "true" : "false"); }); }
    sync();
    return { root: group, sync: sync };
  }

  function field(label, content) {
    var box = node("div", "plan__field");
    box.append(node("p", "plan__label", label), content);
    return box;
  }

  function endField(which, label) {
    var row = node("div", "plan__group");
    var pick = button("btn btn--small", "בחירה במפה", function () {
      picking = picking === which ? null : which;
      refresh();
      if (picking) kit.say("לחצו על המפה כדי לבחור " + (which === "from" ? "התחלה" : "יעד") + ". אפשר גם להזיז את המפה ולבחור את המרכז שלה.");
    });
    var center = button("btn btn--small", "מרכז המפה", function () { setEnd(which, kit.visibleCenter(), "מרכז המפה"); });
    row.append(pick, center);
    if (which === "from") row.append(button("btn btn--small", "המיקום שלי", fromHere));
    row.setAttribute("role", "group"); // אותם כפתורים מופיעים גם בהתחלה וגם ביעד
    row.setAttribute("aria-label", label);
    var spots = placeButtons(which, row);
    var box = field(label, row);
    return { root: box, sync: function () {
      spots.forEach(function (pair) { pair[0].setAttribute("aria-pressed", ends[which] && ends[which].place === pair[1] ? "true" : "false"); });
      pick.setAttribute("aria-pressed", picking === which ? "true" : "false");
      box.firstChild.textContent = label + ": " + (picking === which ? "לחצו על המפה" : ends[which] ? ends[which].label : "עוד לא נבחר");
    } };
  }

  /** כפתור לכל מקום מ"המקומות שלי". הבית והעבודה ראשונים */
  function placeButtons(which, row) {
    var order = ["home", "work"];
    function rank(place) { return (order.indexOf(place.kind) + 1) || order.length + 1; }
    var all = kit.places().sort(function (a, b) { return rank(a) - rank(b); }).map(function (place) {
      var item = button("btn btn--small plan__place", undefined, function () { setEnd(which, place, place.name, place); });
      item.insertAdjacentHTML("afterbegin", Places.icon(place.kind));
      item.append(node("span", "", place.name));
      return [item, place.id];
    });
    var first = all.length > PLACE_BUTTONS + 1 ? PLACE_BUTTONS : all.length;
    all.slice(0, first).forEach(function (pair) { row.append(pair[0]); });
    if (first < all.length) row.append(button("btn btn--small", "עוד " + (all.length - first) + " מקומות", function (event) {
      event.currentTarget.replaceWith.apply(event.currentTarget, all.slice(first).map(function (pair) { return pair[0]; }));
      all[first][0].focus({ preventScroll: true });
    }));
    return all;
  }

  function build() {
    ui = { root: node("div", "plan") };
    ui.kind = choice("סוג ההליכה", [["loop", "סיבוב"], ["route", "מנקודה לנקודה"]], function () { return kind; }, function (value) {
      if (value === kind) return;
      kind = value;
      start();
    });
    ui.kind.root.classList.add("plan__kind");
    ui.settings = node("details", "plan__settings");
    ui.summary = node("summary");
    ui.from = endField("from", "התחלה");
    ui.to = endField("to", "יעד");
    ui.length = choice("אורך הסיבוב", LOOP_KM.map(function (value) { return [value, value + " ק״מ"]; }), function () { return km; }, function (value) { km = value; again(); });
    ui.lengthField = field("אורך הסיבוב", ui.length.root);
    ui.stretch = choice("כמה להאריך בשביל רחובות שלמים", STRETCH, function () { return stretch; }, function (value) { stretch = value; again(); });
    ui.stretchField = field("כמה להאריך בשביל רחובות שלמים?", ui.stretch.root);
    var hills = node("label", "plan__check");
    var box = node("input");
    box.type = "checkbox";
    box.checked = gentle;
    box.addEventListener("change", function () { gentle = box.checked; again(); });
    hills.append(box, node("span", "", "להעדיף פחות עליות"));
    ui.settings.append(ui.summary, ui.lengthField, ui.from.root, ui.to.root, ui.stretchField, hills);
    ui.status = node("p", "map-panel__note plan__status");
    ui.result = node("div", "plan__result");
    ui.root.append(ui.kind.root, ui.settings, ui.status, ui.result);
  }

  /** שינוי של הגדרה: מה שכבר הוצע לא רלוונטי יותר */
  function again() {
    offered = Object.create(null);
    remember();
    compute();
  }

  function refresh() {
    [ui.kind, ui.length, ui.stretch, ui.from, ui.to].forEach(function (part) { part.sync(); });
    ui.lengthField.hidden = kind !== "loop";
    ui.to.root.hidden = ui.stretchField.hidden = kind !== "route";
    ui.summary.textContent = kind === "loop" ? "הגדרות: " + km + " ק״מ" + (ends.from ? ", " + fromText(ends.from.label) : "") : "נקודות והגדרות";
    el().classList.toggle("is-picking", !!picking);
  }

  function el() { return map.getContainer(); }

  /** street: רחוב שמתחילים ממנו (מכרטיס הרחוב), opener: הכפתור שהפוקוס חוזר אליו */
  function open(wanted, street, opener) {
    var shown = kit.isOpen("walk");
    base = null;
    if (street) {
      anchor = street;
      kind = wanted;
      if (!shown) show(opener);
      return start();
    }
    if (shown) {
      if (!wanted || wanted === kind) return kit.close(true);
      kind = wanted;
      anchor = null;
      ui.kind.sync();
      return start();
    }
    anchor = null;
    kind = wanted || "loop";
    show();
    start();
  }

  /** סיבוב ממקום ששמרו, מהכפתור שלו ב"המקומות שלי" */
  function openFrom(place) {
    anchor = null;
    base = endAt(place, place.name, place);
    kind = "loop";
    if (!kit.isOpen("walk")) show();
    start();
  }

  function show(opener) {
    build();
    kit.openPanel({ kind: "walk", title: "תכנון הליכה", body: ui.root, focus: true, onClose: stop, opener: opener });
  }

  function start() {
    offered = Object.create(null);
    trip = null;
    picking = null;
    var here = kit.here();
    var first = anchor && kit.street(anchor.id);
    if (!first) anchor = null;
    ends.from = first ? Object.assign({ label: streetLabel(first.name) }, plain(first)) : base ? base : here ? { lat: here.lat, lng: here.lng, label: "המיקום שלי" } : null;
    ends.to = null;
    if (kind === "loop" && !ends.from) ends.from = Object.assign({ label: "מרכז המפה", auto: true }, plain(kit.visibleCenter()));
    if (kind === "route") picking = ends.from ? "to" : "from";
    ui.settings.open = kind === "route";
    compute();
  }

  function stop() {
    turn += 1;
    picking = null;
    trip = null;
    clear();
    el().classList.remove("is-picking");
    ui = null;
  }

  /** "רחוב יפו", אבל "דרך חברון" ו"כיכר ציון" */
  function streetLabel(name) {
    return /^(רחוב|דרך|כיכר|שדרות|שד'|סמטת|מבוא|מעלות|מעלה|שביל|משעול|מדרגות|טיילת|רחבת|שער|שערי|גשר|נתיב|פארק|גן|גני)[ -]/.test(name) ? name : "רחוב " + name;
  }

  function plain(point) { return { lat: point.lat, lng: point.lng }; }

  function endAt(point, label, place) { return Object.assign({ label: label, place: place ? place.id : "" }, plain(point)); }

  /** "מהבית", אבל "מ־Home" */
  function fromText(label) { return (/^[א-ת]/.test(label) ? "מ" : "מ־") + label; }

  /** place: המקום מ"המקומות שלי", אם הנקודה היא מקום כזה */
  function setEnd(which, point, label, place) {
    var other = which === "from" ? "to" : "from";
    /* אותו מקום בשני הקצוות: מתכוונים להפוך את הכיוון */
    if (kind === "route" && place && ends[other] && ends[other].place === place.id) ends[other] = ends[which];
    ends[which] = endAt(point, label, place);
    if (which === "from" || !ends.from) anchor = null;
    base = ends.from && ends.from.place ? ends.from : null;
    picking = kind === "route" && !ends.from ? "from" : kind === "route" && !ends.to ? "to" : null;
    again();
  }

  function fromHere() {
    var here = kit.here();
    if (here) return setEnd("from", here, "המיקום שלי");
    if (!navigator.geolocation) return tell("הדפדפן הזה לא מאפשר לאתר מיקום. אפשר לבחור התחלה במפה.");
    tell("מאתרים את המיקום שלכם…");
    var mine = turn;
    navigator.geolocation.getCurrentPosition(function (position) {
      if (mine !== turn || !ui) return;
      setEnd("from", { lat: position.coords.latitude, lng: position.coords.longitude }, "המיקום שלי");
    }, function () {
      if (mine === turn && ui) tell("לא הצלחנו למצוא את המיקום. אפשר לבחור התחלה במפה.");
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
  }

  function tell(text) {
    ui.status.textContent = text;
    kit.say(text);
  }

  /** נקרא מהמפה. מחזיר אם הנגיעה שימשה לבחירת נקודה */
  function pick(latlng) {
    if (!picking || !ui) return false;
    setEnd(picking, latlng, "הנקודה שבחרתם");
    return true;
  }

  /* ---------- החישוב ---------- */

  function compute() {
    var mine = turn += 1;
    trip = null;
    ui.result.replaceChildren();
    refresh();
    draw();
    if (!ends.from || (kind === "route" && !ends.to)) {
      ui.settings.open = true;
      return tell(!ends.from ? "איפה מתחילים? לחצו על המפה, או השתמשו באחד הכפתורים." : "ולאן מגיעים? לחצו על היעד במפה" + (kit.places().length ? ", או בחרו מקום ששמרתם." : "."));
    }
    ui.status.textContent = "מחפשים דרך…";
    ui.root.setAttribute("aria-busy", "true");
    window.requestAnimationFrame(function () {
      window.setTimeout(function () {
        if (mine !== turn || !ui) return;
        try { trip = find(); } finally { ui.root.removeAttribute("aria-busy"); }
        finish();
      }, 0);
    });
  }

  function find() {
    if (!graph) graph = Routing.buildGraph(window.JLM_GEO.streets, window.JLM_ELEV && window.JLM_ELEV.elev);
    var options = {
      from: ends.from, gentle: gentle, budget: BUDGET_MS, seen: kit.isVisited,
      avoid: function (id) { return offered[id] || !kit.street(id); }
    };
    remark = "";
    var spine = anchor && Routing.spines(graph).get(anchor.id);
    if (kind === "loop") return spine ? loopThrough(spine, options) : loopFrom(options);
    if (spine) { // מתחילים בקצה הרחוק מהיעד, כדי שהרחוב יהיה בדרך
      var a = plain(graph.nodes[spine.a]), b = plain(graph.nodes[spine.b]);
      options.from = ends.from = Object.assign({ label: ends.from.label }, map.distance(a, ends.to) >= map.distance(b, ends.to) ? a : b);
    }
    var direct = Routing.route(graph, ends.from, ends.to, gentle ? "gentle" : "short");
    if (!direct || stretch === 1) return direct;
    var short = gentle ? Routing.route(graph, ends.from, ends.to, "short") : direct;
    Object.assign(options, { to: ends.to, meters: Math.max(short.meters * stretch, short.meters + 250) });
    var full = (spine && Routing.plan(graph, Object.assign({ first: spine.id }, options))) || Routing.plan(graph, options);
    return full && full.wholeMeters > direct.wholeMeters ? full : direct;
  }

  /** סיבוב שמתחיל ברחוב ועובר אותו כולו. כשהוא לא נכנס באורך שנבחר, מאריכים */
  function loopThrough(spine, options) {
    var label = ends.from.label;
    options.from = plain(graph.nodes[spine.a]);
    ends.from = Object.assign({ label: label }, options.from);
    var longer = LOOP_KM.filter(function (value) { return value >= km; });
    for (var i = 0; i < longer.length; i += 1) {
      var found = Routing.plan(graph, Object.assign({ first: spine.id, meters: longer[i] * 1000 }, options));
      if (!found) continue;
      if (i) remark = " הארכנו ל־" + longer[i] + " ק״מ כדי לעבור את " + label + " מקצה לקצה.";
      km = longer[i];
      refresh();
      return found;
    }
    remark = " " + label + " לא נכנס כולו בסיבוב כזה, לכן רק מתחילים בו.";
    var starts = [kit.street(anchor.id), graph.nodes[spine.b], graph.nodes[spine.a]]; // עדיף מאמצע הרחוב, ולא מקצה מרוחק שלו
    for (var j = 0; j < starts.length; j += 1) {
      var part = Routing.plan(graph, Object.assign({}, options, { from: starts[j], meters: km * 1000 }));
      if (!part) continue;
      ends.from = Object.assign({ label: label }, plain(starts[j]));
      return part;
    }
    return null;
  }

  /** התחלה שלא נבחרה ביד: כשכל העיר על המסך, המרכז הגלוי עלול ליפול מחוץ לה. אז מתחילים ממרכז המפה או מהעיר */
  function loopFrom(options) {
    var starts = [ends.from];
    if (ends.from.auto) starts.push(Object.assign({ label: "מרכז המפה" }, plain(kit.map.getCenter())), CITY);
    for (var i = 0; i < starts.length; i += 1) {
      var found = Routing.plan(graph, Object.assign(options, { from: starts[i], meters: km * 1000 }));
      if (!found) continue;
      ends.from = Object.assign({ label: starts[i].label, place: starts[i].place }, plain(starts[i]));
      refresh();
      return found;
    }
    return null;
  }

  function finish() {
    var tried = Object.keys(offered).length > 0;
    var bare = trip && anchor && !trip.streets.some(function (row) { return row.whole && row.id !== anchor.id; });
    if (tried && (!trip || bare)) { // כל האפשרויות כבר הוצעו, מתחילים מחדש
      offered = Object.create(null);
      trip = find();
    }
    if (!trip) {
      ui.settings.open = true;
      tell(kind === "loop"
        ? "לא נמצא כאן סיבוב באורך הזה. נסו אורך אחר, או התחלה קרובה יותר לרחובות."
        : "לא נמצאה דרך רציפה בין הנקודות ברחובות שביומן. נסו נקודות אחרות.");
      return;
    }
    trip.kind = kind;
    /* ההגדרות נסגרות כדי שיראו את התוצאה. מי שעמד עליהן ממשיך מהכותרת שלהן */
    if (ui.settings.contains(document.activeElement)) ui.summary.focus({ preventScroll: true });
    ui.settings.open = false;
    render();
    draw();
    kit.fit(trip.points, !!(ends.from.place || (kind === "route" && ends.to.place)));
  }

  /* ---------- התוצאה ---------- */

  function rows() {
    return trip.streets.map(function (row) {
      var street = kit.street(row.id);
      return street && { street: { id: street.id, name: street.name }, detail: View.rowText(row), whole: row.whole, at: row.at };
    }).filter(Boolean);
  }

  function render() {
    var list = rows();
    var whole = list.filter(function (row) { return row.whole; }).length;
    var fresh = list.filter(function (row) { return row.whole && !kit.isVisited(row.street.id); }).length;
    var text = View.wholeText(trip) + (!fresh ? "" : fresh === whole ? (whole === 1 ? ", חדש לכם" : ", כולם חדשים לכם") : ", " + (fresh === 1 ? "אחד מהם חדש" : fresh + " מהם חדשים") + " לכם");
    text += "." + remark;
    ui.status.textContent = text;
    kit.say((kind === "loop" ? "סיבוב של " : "מסלול של ") + View.facts(trip).map(function (fact) { return fact[1] + " " + fact[0]; }).join(", ") + ". " + text);

    var facts = node("dl", "trip-facts");
    View.facts(trip).forEach(function (fact) {
      var item = node("div");
      item.append(node("dt", "", fact[1]), node("dd", "", fact[0]));
      facts.append(item);
    });
    var streets = node("ol", "map-panel__list");
    list.forEach(function (row) {
      var item = kit.streetRow(row);
      if (row.whole) item.classList.add("is-whole");
      streets.append(item);
    });
    var actions = node("div", "map-panel__actions");
    if (kind === "loop" || stretch !== 1) actions.append(button("btn btn--small", "הצעה אחרת", function () {
      trip.streets.forEach(function (row) { if (row.whole) offered[row.id] = true; });
      compute();
    }));
    if (Album) actions.append(saveButton());
    var google = node("a", "btn btn--small", "ניווט ב-Google Maps ↗");
    google.href = View.googleUrl(trip);
    google.target = "_blank";
    google.rel = "noopener noreferrer";
    actions.append(google);

    ui.result.replaceChildren(facts);
    var hills = View.profile(trip, follow);
    if (hills) ui.result.append(hills);
    ui.result.append(actions, streets, node("p", "plan__source", "הזמן והגובה הם הערכה. הדרך מחושבת לפי הרחובות שביומן, בלי שבילים ומדרגות. גבהים: Copernicus DEM." + placeNote()));
  }

  /** המקומות עצמם לא יוצאים מהמכשיר, אבל הליכה שמתחילה בבית מגלה בערך איפה הוא */
  function placeNote() {
    var near = [ends.from, kind === "route" ? ends.to : null].filter(function (end) { return end && end.place; }).map(function (end) { return end.label; });
    return near.length ? " שימו לב: הליכה ששומרים באלבום או פותחים ב־Google Maps כוללת נקודה ליד " + near.join(" וליד ") + "." : "";
  }

  function suggestName() {
    var areas = Object.create(null);
    trip.streets.forEach(function (row) {
      var street = kit.street(row.id);
      if (street && street.area) areas[street.area] = (areas[street.area] || 0) + row.meters;
    });
    var area = Object.keys(areas).sort(function (a, b) { return areas[b] - areas[a]; })[0];
    if (kind === "loop") return "סיבוב: " + (area || "ירושלים");
    var list = rows();
    return list.length > 1 ? "מ" + list[0].street.name + " אל " + list[list.length - 1].street.name : "מסלול: " + (area || "ירושלים");
  }

  function saveButton() {
    var box = node("div", "plan__save");
    var opener = button("btn btn--small", "שמירה לאלבום", function () {
      var form = node("form", "plan__form");
      var label = node("label", "", "שם");
      var input = node("input");
      input.type = "text";
      input.maxLength = 80;
      input.value = suggestName();
      label.append(input);
      var save = node("button", "btn btn--small btn--primary", "שמירה");
      save.type = "submit";
      form.append(label, save);
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        save.disabled = true;
        var copy = Object.assign({}, trip, { name: input.value, kind: kind });
        copy.streets = trip.streets.map(function (row) { return Object.assign({ name: (kit.street(row.id) || {}).name }, row); });
        Album.saveTrip(copy).then(function (done) {
          var link = node("a", "btn btn--small", "נשמר. לאלבום ←");
          link.href = window.JLMPhotos.albumUrl("trip", done.id);
          box.replaceChildren(link);
          link.focus({ preventScroll: true });
          kit.say("נשמר באלבום.");
        }, function () {
          save.disabled = false;
          tell("השמירה נכשלה. אולי נגמר המקום במכשיר, או שזה חלון פרטי.");
        });
      });
      box.replaceChildren(form);
      input.focus({ preventScroll: true });
      input.select();
    });
    box.append(opener);
    return box;
  }

  /* ---------- הציור במפה ---------- */

  function clear() {
    if (layers) layers.remove();
    if (walker) walker.remove();
    layers = walker = null;
  }

  function mark(point, html, className) {
    layers.addLayer(window.L.marker(point, {
      interactive: false, keyboard: false,
      icon: window.L.divIcon({ className: "map-stop" + (className ? " " + className : ""), html: html, iconSize: className ? [30, 30] : [24, 24] })
    }));
  }

  function markEnd(end, at, html) {
    if (!end && !at) return;
    var point = at || [end.lat, end.lng];
    /* למקום שמור כבר יש סימן ושם במפה, וסימן נוסף רק מסתיר אותם */
    if (end && end.place && map.distance([end.lat, end.lng], point) < PIN_M) return;
    mark(point, html, "map-stop--end");
  }

  function draw() {
    clear();
    layers = window.L.layerGroup().addTo(map);
    if (trip) {
      layers.addLayer(window.L.polyline(trip.points, { color: "#fff", weight: 11, opacity: 0.85, interactive: false }));
      layers.addLayer(window.L.polyline(trip.points, { color: "#0b7a5b", weight: 6, opacity: 1, interactive: false }));
      rows().forEach(function (row, i) { if (row.whole) mark(row.at, String(i + 1)); });
    }
    markEnd(ends.from, trip && trip.points[0], kind === "loop" ? "●" : "א");
    if (kind === "route") markEnd(ends.to, trip && trip.points[trip.points.length - 1], "ב");
  }

  /** נקודה על המפה שמתאימה למקום שעוברים עליו בקו הגובה */
  function follow(meters) {
    if (walker) walker.remove();
    walker = null;
    if (meters === null || !trip) return;
    walker = window.L.marker(View.pointAt(trip, meters), { interactive: false, keyboard: false, icon: window.L.divIcon({ className: "map-here map-here--walk", iconSize: [18, 18] }) }).addTo(map);
  }

  /** מסלול שנשמר באלבום, כשנכנסים מהגלריה */
  function showSaved(stored) {
    kind = stored.kind;
    anchor = base = null;
    remark = "";
    show();
    trip = stored;
    ends.from = { lat: stored.points[0][0], lng: stored.points[0][1], label: "ההתחלה השמורה" };
    var last = stored.points[stored.points.length - 1];
    ends.to = kind === "route" ? { lat: last[0], lng: last[1], label: "היעד השמור" } : null;
    refresh();
    render();
    ui.status.textContent = stored.name + " · " + ui.status.textContent;
    draw();
    kit.fit(trip.points);
  }

  return { open: open, openFrom: openFrom, pick: pick, picking: function () { return !!picking; }, showSaved: showSaved };
};
