/**
 * תוספות ללשונית ההתקדמות: רחוב היום, ק״מ, לוח פעילות, שכונות שכמעט הושלמו ותמונה לשיתוף.
 *
 * קורא את היומן רק דרך JLMAPI ו-JLMBus ולא כותב אליו. מצייר רק כשהלשונית פתוחה.
 */
(function () {
  "use strict";

  var API = window.JLMAPI;
  var Bus = window.JLMBus;
  var Geo = window.JLMStreetGeo;
  var Prefs = window.JLMPrefs;
  var panel = document.getElementById("panel-progress");
  if (!API || !Bus || !Geo || !Prefs || !panel) return;

  var WEEKS = 18;
  var DAY_MS = 86400000;
  /* יצירה של Intl איטית, והלשונית סגורה בפתיחת האתר — יוצרים רק כשצריך לכתוב מספר או תאריך */
  function lazyFormat(create) {
    var format = null;
    return { format: function (value) { return (format || (format = create())).format(value); } };
  }
  var number = lazyFormat(function () { return new Intl.NumberFormat("he-IL"); });
  var dayFormat = lazyFormat(function () { return new Intl.DateTimeFormat("he-IL", { day: "numeric", month: "long", year: "numeric" }); });
  var monthFormat = lazyFormat(function () { return new Intl.DateTimeFormat("he-IL", { month: "long", year: "numeric" }); });

  function node(tag, className, text) {
    var element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(className, text, onClick) {
    var element = node("button", className, text);
    element.type = "button";
    element.addEventListener("click", onClick);
    return element;
  }

  function say(text) {
    var live = document.getElementById("live");
    if (!live) return;
    live.textContent = "";
    window.setTimeout(function () { live.textContent = text; }, 30);
  }

  function streetsText(count) { return count === 1 ? "רחוב אחד" : number.format(count) + " רחובות"; }

  function iso(date) {
    return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0") + "-" + String(date.getDate()).padStart(2, "0");
  }

  var geometry = null;
  function geo(id) {
    if (!geometry) {
      geometry = Object.create(null);
      ((window.JLM_GEO && window.JLM_GEO.streets) || []).forEach(function (street) {
        geometry[street.id] = { street: street, meters: Geo.length(street) };
      });
    }
    return geometry[id] || null;
  }

  function visitedStreets() {
    return API.getStreets().filter(function (street) { return API.isVisited(street.id); });
  }

  /* ---------- מבנה ---------- */

  var daily = node("section", "extra extra--daily");
  daily.setAttribute("aria-labelledby", "daily-street-title");
  daily.hidden = true;
  panel.prepend(daily);

  var kilometers = node("li", "stat");
  var kilometersValue = node("span", "stat__value", "0");
  kilometersValue.id = "stat-km";
  kilometers.append(kilometersValue, node("span", "stat__label", "אורך הרחובות שביקרתי בהם"));
  var cards = panel.querySelector(".stats__cards");
  if (cards) cards.append(kilometers);

  var nearly = node("section", "extra");
  var ladder = node("section", "extra");
  var activity = node("section", "extra");
  var sharing = node("section", "extra");
  panel.append(nearly, ladder, activity, sharing);

  /* ---------- רחוב היום ---------- */

  var dailyDay = "";
  function renderDaily() {
    var day = iso(new Date());
    var facts = window.JLMFacts;
    if (!facts || dailyDay === day) return;
    dailyDay = day;
    facts.loadIndex().then(function () {
      var options = API.getStreets().filter(function (street) { return facts.has(street.id); })
        .sort(function (a, b) { return a.id < b.id ? -1 : 1; });
      if (!options.length) { dailyDay = ""; return null; }
      /* אותו רחוב לכל אורך היום ולכולם; הקפיצה מפזרת ימים סמוכים בין השכונות */
      var parts = day.split("-").map(Number);
      var index = Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / DAY_MS);
      var street = options[(index * 7919) % options.length];
      return facts.get(street.id).then(function (fact) {
        if (!fact) { dailyDay = ""; return; }
        var title = node("h3", "extra__title", "רחוב היום: " + street.name);
        title.id = "daily-street-title";
        var actions = node("div", "extra__actions");
        actions.append(
          button("btn btn--small", "הצגה במפה", function () {
            document.dispatchEvent(new CustomEvent("jlm-map-navigation"));
            if (window.JLMMap) window.JLMMap.zoomToStreet(street.id, 16);
          }),
          button("btn btn--small", "הסיפור המלא והמקורות", function (event) { facts.open(street.id, event.currentTarget); })
        );
        daily.replaceChildren(title, node("p", "extra__note", street.area || ""), node("p", "extra__fact", fact.fact), actions);
        daily.hidden = false;
      });
    });
  }

  /* ---------- שכונות שכמעט הושלמו ---------- */

  function areaRows() {
    var rows = Object.create(null);
    API.getStreets().forEach(function (street) {
      var area = street.area || "אחר";
      var row = rows[area] || (rows[area] = { area: area, total: 0, left: 0 });
      row.total += 1;
      if (!API.isVisited(street.id)) row.left += 1;
    });
    return Object.keys(rows).map(function (area) { return rows[area]; });
  }

  function areaButton(row, text) {
    var item = node("li");
    var open = button("extra__row", "", function () {
      /* אותה פעולה בדיוק כמו לחיצה על השכונה בפירוט */
      var target = Array.prototype.find.call(document.querySelectorAll("#area-breakdown [data-area]"), function (element) { return element.dataset.area === row.area; });
      if (target) target.click();
    });
    open.append(node("strong", "", row.area), node("span", "", text));
    item.append(open);
    return item;
  }

  function renderNearly(rows) {
    var close = rows.filter(function (row) { return row.left > 0 && row.left < row.total; })
      .sort(function (a, b) { return a.left - b.left || b.total - a.total; }).slice(0, 3);
    nearly.hidden = !close.length;
    if (!close.length) return;
    var list = node("ul", "extra__list");
    close.forEach(function (row) {
      list.append(areaButton(row, (row.left === 1 ? "נשאר רחוב אחד" : "נשארו " + number.format(row.left)) + " מתוך " + number.format(row.total)));
    });
    nearly.replaceChildren(node("h3", "extra__title", "הכי קרובות להשלמה"), list);
  }

  /* ---------- אבני דרך בשכונות ----------
     מחושב מהביקורים בלבד ולא נשמר. שכונה שסומנה כגמורה ידנית נספרת לפי הרחובות שביקרתם בה באמת.
     אין מדרגה של 99%: היא שונה מ-100% רק בשכונה של 100 רחובות ומעלה, ואין כזאת במאגר. */

  var STEPS = [25, 50, 75, 90, 100];
  function streetsFor(row, step) { return Math.ceil(row.total * step / 100); }

  function renderLadder(rows) {
    var started = rows.filter(function (row) { return row.left < row.total; });
    ladder.hidden = !started.length;
    if (!started.length) return;
    var steps = node("ol", "ladder");
    STEPS.forEach(function (step) {
      var count = started.filter(function (row) { return row.total - row.left >= streetsFor(row, step); }).length;
      var item = node("li", count ? "ladder__step is-reached" : "ladder__step");
      item.append(node("strong", "", step + "%"), node("span", "", count === 1 ? "שכונה אחת" : number.format(count) + " שכונות"));
      steps.append(item);
    });
    /* המדרגה הבאה של כל שכונה. ההשלמה עצמה כבר מופיעה ב"הכי קרובות להשלמה". */
    var next = started.map(function (row) {
      var step = STEPS.find(function (value) { return row.total - row.left < streetsFor(row, value); });
      return { row: row, step: step, need: step ? streetsFor(row, step) - (row.total - row.left) : 0 };
    }).filter(function (item) { return item.step && item.step < 100; })
      .sort(function (a, b) { return a.need - b.need || b.step - a.step; }).slice(0, 3);
    var list = node("ul", "extra__list");
    next.forEach(function (item) {
      list.append(areaButton(item.row, "עוד " + streetsText(item.need) + " ל־" + item.step + "%"));
    });
    ladder.replaceChildren(node("h3", "extra__title", "אבני דרך בשכונות"), node("p", "extra__note", "כמה שכונות הגיעו לכל שלב:"), steps);
    if (next.length) ladder.append(node("p", "extra__note", "הצעד הבא:"), list);
  }

  /* ---------- לוח פעילות ---------- */

  function renderActivity(visited) {
    var perDay = Object.create(null);
    var perMonth = Object.create(null);
    visited.forEach(function (street) {
      var date = String((API.getVisit(street.id) || {}).date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
      perDay[date] = (perDay[date] || 0) + 1;
      perMonth[date.slice(0, 7)] = (perMonth[date.slice(0, 7)] || 0) + 1;
    });
    activity.hidden = !Object.keys(perDay).length;
    if (activity.hidden) return;

    var now = new Date();
    var start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay() - (WEEKS - 1) * 7);
    var cell = 16, gap = 3, side = 22;
    var width = WEEKS * (cell + gap) + side;
    var total = 0, days = 0, body = "";
    for (var i = 0; ; i += 1) {
      var date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      if (date > now) break;
      var key = iso(date);
      var count = perDay[key] || 0;
      total += count;
      if (count) days += 1;
      var level = count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 6 ? 3 : 4;
      /* בעברית הזמן זורם מימין לשמאל: השבוע הישן מימין, השבוע הנוכחי משמאל */
      var x = width - side - (Math.floor(i / 7) + 1) * (cell + gap) + gap;
      body += '<rect x="' + x + '" y="' + (i % 7) * (cell + gap) + '" width="' + cell + '" height="' + cell + '" rx="3" class="heat heat--' + level + '" data-day="' + key + '" data-count="' + count + '"/>';
    }
    ["א", "ג", "ה", "ש"].forEach(function (letter, row) {
      var day = [0, 2, 4, 6][row];
      body += '<text x="' + (width - side / 2 + 3) + '" y="' + (day * (cell + gap) + cell / 2 + 4) + '" text-anchor="middle" class="heat__label">' + letter + "</text>";
    });

    var summary = "ב-" + WEEKS + " השבועות האחרונים: " + streetsText(total) + (days === 1 ? " ביום אחד" : " ב-" + number.format(days) + " ימים");
    var chart = node("div", "heatmap");
    chart.innerHTML = '<svg viewBox="0 0 ' + width + " " + (7 * (cell + gap) - gap) + '" role="img" aria-label="' + summary + '">' + body + "</svg>";
    var readout = node("p", "extra__note", summary);
    chart.addEventListener("pointerover", function (event) {
      var target = event.target.closest("[data-day]");
      if (!target) return;
      var parts = target.dataset.day.split("-").map(Number);
      readout.textContent = dayFormat.format(new Date(parts[0], parts[1] - 1, parts[2])) + ": " + (Number(target.dataset.count) ? streetsText(Number(target.dataset.count)) : "בלי ביקורים");
    });
    chart.addEventListener("pointerleave", function () { readout.textContent = summary; });

    var scale = node("p", "heatmap__scale");
    scale.setAttribute("aria-hidden", "true");
    scale.append("פחות ");
    [0, 1, 2, 3, 4].forEach(function (level) { scale.append(node("span", "heat-key heat-key--" + level)); });
    scale.append(" יותר");

    var table = node("details", "extra__table");
    table.append(node("summary", "", "טבלה לפי חודש"));
    var rows = node("ul", "extra__months");
    Object.keys(perMonth).sort().reverse().forEach(function (month) {
      var parts = month.split("-").map(Number);
      rows.append(node("li", "", monthFormat.format(new Date(parts[0], parts[1] - 1, 1)) + ": " + streetsText(perMonth[month])));
    });
    table.append(rows);
    var open = activity.querySelector("details");
    table.open = Boolean(open && open.open);
    activity.replaceChildren(node("h3", "extra__title", "לוח הפעילות"), chart, readout, scale, table);
  }

  /* ---------- תמונה לשיתוף ---------- */

  function drawImage() {
    var canvas = document.createElement("canvas");
    var W = canvas.width = 1080, H = canvas.height = 1350;
    var ctx = canvas.getContext("2d");
    var project = Geo.projector(31.79, 35.215);
    var streets = API.getStreets().map(function (street) { return { visited: API.isVisited(street.id), geo: geo(street.id) }; })
      .filter(function (row) { return row.geo; });
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    streets.forEach(function (row) {
      var p = project(row.geo.street.lat, row.geo.street.lng);
      minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
      minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
    });
    var box = { x: 60, y: 290, w: W - 120, h: 860 };
    var scale = Math.min(box.w / (maxX - minX), box.h / (maxY - minY));
    function screen(point) {
      var p = project(point[0], point[1]);
      return [box.x + box.w / 2 + (p[0] - (minX + maxX) / 2) * scale, box.y + box.h / 2 - (p[1] - (minY + maxY) / 2) * scale];
    }
    ctx.fillStyle = "#10241f";
    ctx.fillRect(0, 0, W, H);
    ctx.lineCap = ctx.lineJoin = "round";
    [false, true].forEach(function (visited) {
      ctx.strokeStyle = visited ? "#ffd27a" : "#41645a";
      ctx.lineWidth = visited ? 5 : 1.3;
      ctx.beginPath();
      streets.forEach(function (row) {
        if (row.visited !== visited) return;
        (row.geo.street.paths || []).forEach(function (line) {
          line.forEach(function (point, i) {
            var p = screen(point);
            if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]);
          });
        });
      });
      ctx.stroke();
    });
    var visitedCount = streets.filter(function (row) { return row.visited; }).length;
    var meters = streets.reduce(function (sum, row) { return sum + (row.visited ? row.geo.meters : 0); }, 0);
    ctx.direction = "rtl";
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 72px Heebo, 'Segoe UI', Arial, sans-serif";
    ctx.fillText("ירושלים ברגל", W / 2, 130);
    ctx.font = "500 44px Heebo, 'Segoe UI', Arial, sans-serif";
    ctx.fillStyle = "#ffd27a";
    ctx.fillText("ביקרתי ב-" + number.format(visitedCount) + " מתוך " + number.format(streets.length) + " רחובות", W / 2, 210);
    ctx.fillStyle = "#d9ebe3";
    ctx.font = "400 34px Heebo, 'Segoe UI', Arial, sans-serif";
    ctx.fillText("אורך הרחובות: " + Geo.metersText(meters), W / 2, 1225);
    ctx.font = "400 24px Heebo, 'Segoe UI', Arial, sans-serif";
    ctx.direction = "ltr";
    ctx.fillText("© OpenStreetMap contributors", W / 2, 1300);
    return canvas;
  }

  function shareImage() {
    drawImage().toBlob(function (blob) {
      if (!blob) return say("יצירת התמונה נכשלה.");
      var name = "jerusalem-streets-" + iso(new Date()) + ".png";
      var file = window.File ? new File([blob], name, { type: "image/png" }) : null;
      if (file && navigator.canShare && navigator.canShare({ files: [file] }) && window.matchMedia("(pointer: coarse)").matches) {
        navigator.share({ files: [file], title: "ירושלים ברגל" }).catch(function () { /* חלון השיתוף נסגר */ });
        return;
      }
      var url = URL.createObjectURL(blob);
      var link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      say("תמונת ההתקדמות נשמרה.");
    }, "image/png");
  }

  sharing.append(
    node("h3", "extra__title", "לשתף את ההתקדמות"),
    node("p", "extra__note", "תמונה של המפה שלכם עם מספר הרחובות. בלי תאריכים, הערות או מיקום."),
    button("btn", "יצירת תמונה", shareImage)
  );

  /* ---------- רענון ---------- */

  var dirty = true;
  function render() {
    if (panel.hidden) { dirty = true; return; }
    dirty = false;
    var visited = visitedStreets();
    kilometersValue.textContent = visited.length
      ? Geo.metersText(visited.reduce(function (sum, street) { var row = geo(street.id); return sum + (row ? row.meters : 0); }, 0)) || "0"
      : "0";
    sharing.hidden = !visited.length;
    renderDaily();
    var rows = areaRows();
    renderNearly(rows);
    renderLadder(rows);
    renderActivity(visited);
  }

  ["visited-change", "visited-replace", "streets-change"].forEach(function (name) { Bus.addEventListener(name, render); });
  new MutationObserver(function () { if (!panel.hidden && dirty) render(); }).observe(panel, { attributes: true, attributeFilter: ["hidden"] });
  render();

  /* אחרי הביקור הראשון מבקשים מהדפדפן לא למחוק את היומן כשנגמר לו המקום. פעם אחת בלבד. */
  Bus.addEventListener("visited-change", function (event) {
    if (!event.detail || !event.detail.visited || Prefs.get("persistAsked", false)) return;
    if (!navigator.storage || !navigator.storage.persist) return;
    Prefs.set("persistAsked", true);
    navigator.storage.persist().catch(function () { /* הדפדפן סירב — הגיבוי נשאר הדרך הבטוחה */ });
  });
})();
