/**
 * חלונית "רחובות מהמסלול": קובץ GPX משעון או מאפליקציית ריצה, והצעה אילו רחובות לסמן לפיו.
 *
 * הקובץ נקרא כאן בדפדפן ולא נשלח ולא נשמר. שום רחוב לא מסומן בלי לחיצה על כפתור הסימון;
 * הסימון עצמו נעשה ב-app.js (האירוע jlm-mark-walk), ולכן אפשר לבטל אותו כמו כל פעולה.
 * החישוב נמצא ב-gpx.js. map-tools.js טוען את שניהם רק בייבוא הראשון.
 */
window.JLMGpxImport = function (kit) {
  "use strict";

  var Gpx = window.JLMGpx;
  var Geo = window.JLMStreetGeo;
  var node = kit.node;
  var MAX_MB = 25;
  var layer = null;

  function clear() {
    if (layer) layer.remove();
    layer = null;
  }

  function message(text) {
    clear();
    kit.openPanel({ kind: "gpx", title: "רחובות מהמסלול", note: text, rows: [], focus: true });
    kit.say(text);
  }

  function trackMeters(lines) {
    return lines.reduce(function (sum, line) { return sum + Geo.length({ paths: [line] }); }, 0);
  }

  function group(title, note, rows, checked) {
    var box = node("fieldset", "walk-import__group");
    box.append(node("legend", "", title + " (" + rows.length + ")"));
    if (note) box.append(node("p", "map-panel__note", note));
    rows.forEach(function (row) {
      var label = node("label", "plan__check walk-import__row");
      var input = node("input");
      input.type = "checkbox";
      input.value = row.street.id;
      input.checked = checked;
      var text = node("span");
      text.append(node("strong", "", row.street.name), node("small", "", [row.street.area, checked ? "" : Math.round(row.part * 100) + "% מהרחוב"].filter(Boolean).join(" · ")));
      label.append(input, text);
      box.append(label);
    });
    return box;
  }

  function show(track) {
    var lines = track.lines.filter(function (line) { return line.length > 1; });
    if (!lines.length) return message("לא מצאנו בקובץ מסלול. צריך קובץ GPX של הליכה מוקלטת.");
    var streets = Gpx.match(kit.streets(), lines);
    if (!streets.length) return message("לא מצאנו רחוב מהרשימה שהמסלול עבר לאורכו.");
    var fresh = streets.filter(function (row) { return !kit.isVisited(row.street.id); });
    var known = streets.length - fresh.length;
    if (!fresh.length) return message("כל הרחובות שהמסלול עבר לאורכם כבר מסומנים ביומן.");
    var whole = fresh.filter(function (row) { return row.part >= Gpx.WHOLE; });
    var part = fresh.filter(function (row) { return row.part < Gpx.WHOLE; });

    var body = node("form", "plan walk-import");
    if (whole.length) body.append(group("עברתם את כל הרחוב, או כמעט", "", whole, true));
    if (part.length) body.append(group("עברתם חלק מהרחוב", "לא מסומנים מראש. סמנו רק מה שנראה לכם.", part, false));

    var today = kit.today();
    var dateField = node("label", "plan__field walk-import__date", "תאריך הביקור");
    var date = node("input");
    date.type = "date";
    date.max = today;
    date.required = true;
    date.value = track.date && track.date <= today ? track.date : today;
    dateField.append(date);
    var actions = node("div", "map-panel__actions");
    var submit = node("button", "btn btn--primary");
    submit.type = "submit";
    actions.append(submit);
    body.append(dateField, actions);
    if (known) body.append(node("p", "map-panel__note", known === 1 ? "רחוב אחד נוסף מהמסלול כבר מסומן ביומן." : "עוד " + known + " רחובות מהמסלול כבר מסומנים ביומן."));

    function chosen() {
      return Array.prototype.map.call(body.querySelectorAll("input[type=checkbox]:checked"), function (input) { return input.value; });
    }
    function sync() {
      var count = chosen().length;
      submit.disabled = !count;
      submit.textContent = !count ? "לא נבחר רחוב" : count === 1 ? "סימון רחוב אחד" : "סימון " + count + " רחובות";
    }
    body.addEventListener("change", sync);
    body.addEventListener("submit", function (event) {
      event.preventDefault();
      var detail = { ids: chosen(), date: date.value };
      kit.close(true);
      document.dispatchEvent(new CustomEvent("jlm-mark-walk", { detail: detail }));
    });
    sync();

    kit.openPanel({
      kind: "gpx", title: "רחובות מהמסלול", rows: [], body: body, focus: true, onClose: clear,
      note: "מסלול של " + Geo.metersText(trackMeters(lines)) + ". הצענו רחובות שהלכתם לאורכם, עד " + Gpx.NEAR_M + " מ׳ מהם. הקובץ נקרא רק במכשיר הזה."
    });
    clear();
    layer = window.L.layerGroup([
      window.L.polyline(lines, { color: "#fff", weight: 8, opacity: 0.85, interactive: false }),
      window.L.polyline(lines, { color: "#9b2f6b", weight: 4, opacity: 1, interactive: false })
    ]).addTo(kit.map);
    kit.fit([].concat.apply([], lines));
    kit.say("נמצאו " + fresh.length + " רחובות לסימון לפי המסלול.");
  }

  function open(file) {
    if (file.size > MAX_MB * 1024 * 1024) return message("הקובץ גדול מ-" + MAX_MB + " מגה־בייט. נסו לייצא הליכה אחת בלבד.");
    file.text().then(function (text) { show(Gpx.parse(text)); }, function () { message("לא הצלחנו לקרוא את הקובץ."); });
  }

  return { open: open };
};
