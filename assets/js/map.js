/**
 * שכבת המפה: מציגה את הרחובות שיש להם קואורדינטות ומתעדכנת לפי הביקורים.
 *
 * צורות גיאומטריה (חוזה 023):
 * - `paths` — מערך של פוליליינים [[[lat,lng],...], ...] → מצויר כקו/קווים.
 * - ללא `paths` אבל עם `lat`/`lng` תקינים → נקודה קטנה. אסור להמציא קו מהנקודה.
 * - `path` (יחיד, legacy) מתקבל כפוליליין אחד לתאימות אחורה.
 * - בלי גיאומטריה כלל → הרחוב לא מצויר; הוא נשאר ברשימה.
 *
 * שני מסלולי רינדור:
 * 1) Leaflet מקומי עם אריחי OSM — בחירה פותחת כרטיס וסימון דורש פעולה נפרדת.
 * 2) גיבוי מקומי על <canvas> — כש-window.L לא נטען (חסימה/אין רשת): הטלת מרקטור,
 *    פוליליינים ונקודות עם culling, גרירה, זום בכפתורים, במקלדת ובגלגלת העכבר
 *    (זום סביב נקודת הסמן), בחירה מעבירה לרשימת הרחובות ללא סימון ביקור.
 *    בלי אריחים — המפה לא נעלמת.
 *
 * תלוי ב-window.JLM_GEO (geo.js), ב-window.JLMAPI וב-window.JLMBus (app.js).
 * אסור לפונקציות להיכשל כש-window.L חסר — כל הגישה ל-L מקופלת מאחורי בדיקה.
 */
(function () {
  "use strict";

  var GEO = window.JLM_GEO || { streets: [] };
  var API = window.JLMAPI || null;

  var CENTER = [31.7683, 35.2137]; // רק כגיבוי אם bbox לא קיים — לא מקור נתונים

  // שרשרת ספקי אריחים (BOARD 050): OSM (רק http/https) → OSM DE → OpenTopoMap → קווים בלי רקע.
  // OSM דורש Referer; לכן file:// מתחיל מ-OSM DE. Esri/CARTO/OSM FR נפסלו בסבב 050.
  var TILE_PROVIDERS = [
    {
      id: "osm",
      name: "OSM",
      url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      maxNativeZoom: 19,
      requiresReferer: true, // תיעוד בלבד — ההכרעה תמיד אמפירית ב-probe
      // z18 ולא z12: אריחי מרכז ירושלים ב-z12 נשמרים במטמון ה-CDN ולכן עוברים גם בלי Referer.
      // הבדיקה עצמה היא HEAD (ר' probeTiles) — HEAD לא מוגש ממטמון ה-CDN, ולכן גם אריח
      // שכבר נשמר כ-GET אמיתי מחזיר את חתימת החסימה (6,987B + no-cache) כשאין Referer.
      // אריח המרכז האמיתי (Referer) נמדד 13,317B — מעל סף 8,000 בפער בטוח.
      probe: { z: 18, x: 156713, y: 106653 },
      attr: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    },
    {
      id: "osm-de",
      name: "OSM DE",
      url: "https://tile.openstreetmap.de/{z}/{x}/{y}.png",
      maxNativeZoom: 18,
      requiresReferer: false,
      probe: { z: 16, x: 39178, y: 26664 }, // 29,463B ללא Referer (נמדד)
      // נוסח סגנון OSM DE לא נמדד (wiki 503) — נוסח שמרני; הייחוג הכללי של OSM מחייב תמיד
      attr: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors | Map style: &copy; <a href="https://github.com/giggls/openstreetmap-carto-de">OpenStreetMap DE</a> (CC-BY-SA 4.0)'
    },
    {
      id: "opentopomap",
      name: "OpenTopoMap",
      url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
      maxNativeZoom: 17,
      subdomains: ["a", "b", "c"],
      requiresReferer: false,
      probe: { z: 16, x: 39178, y: 26664 }, // 35,756B ללא Referer (נמדד)
      attr: 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, SRTM | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)'
    }
  ];
  var PROBE_MIN_BYTES = 8000; // אריחי הבדיקה הייעודיים נמדדו 13–35KB; חסימה/placeholder ≤7.2KB.
                               // בדיקת הגודל משנית: היא מוגנת ע"י דרישת max-age מפורש (ר' probeTiles).
  var PROBE_TIMEOUT_MS = 8000; // probe תלוי לא יחסום את השרשרת לנצח

  var TILE_ERROR_THRESHOLD = 3;
  var LOD_STREET_LIMIT = 1500; // מעל: בזום נמוך (לפני LOD_ZOOM) מוצגים רק מבוקרים
  var LOD_ZOOM = 12;
  var FALLBACK_LOD_SCALE = 32768;
  var FALLBACK_MIN_SPAN = 0.00002; // כ-700 מטר: מפת הגיבוי לא מתקרבת לרחוב קצר יותר מזה
  var MAIN_STREET_ZOOM = 13; // מתחת לזום הזה בחירת רחוב ללחיצה מעדיפה ציר ראשי
  var MAIN_STREET_MIN_METERS = 1000; // מתחת לזה לא נחשב ציר ראשי גם בזום נמוך
  var MAIN_STREET_FULL_METERS = 4000; // מאורך זה והלאה העדיפות המרבית
  var MAIN_STREET_SCORE_BOOST = 0.3; // בין צירים ראשיים: הארוך מקבל עד 30% עדיפות בניקוד המרחק
  var MAIN_TIER_FACTOR = { 1: 0.55, 2: 0.75, 3: 0.9 }; // ניקוד מרחק לפי דירוג OSM (זום נמוך)
  var HIT_TOLERANCE_PX = 22;
  var HIT_TOLERANCE_COARSE_PX = 30;
  var LEAFLET_HIT_WEIGHT = 24;
  var LEAFLET_HIT_WEIGHT_COARSE = 36;
  var LEAFLET_HIT_RADIUS = 15;
  var LEAFLET_HIT_RADIUS_COARSE = 20;

  function coarsePointer() {
    return Boolean(
      window.matchMedia && window.matchMedia("(pointer: coarse)").matches
    );
  }

  function fallbackHitTolerance() {
    return coarsePointer() ? HIT_TOLERANCE_COARSE_PX : HIT_TOLERANCE_PX;
  }

  function leafletHitWeight() {
    return coarsePointer() ? LEAFLET_HIT_WEIGHT_COARSE : LEAFLET_HIT_WEIGHT;
  }

  function leafletHitRadius() {
    return coarsePointer() ? LEAFLET_HIT_RADIUS_COARSE : LEAFLET_HIT_RADIUS;
  }
  var el = {
    canvas: document.getElementById("map-canvas"),
    empty: document.getElementById("map-empty"),
    banner: document.getElementById("map-banner"),
    status: document.getElementById("map-status"),
    loading: document.getElementById("map-loading"),
    toggle: document.getElementById("map-network-toggle"),
    section: document.getElementById("map-section")
  };

  if (!el.canvas) return;

  /* ---------- מצב כללי ---------- */

  var mode = null; // "leaflet" | "fallback"
  var networkOff = false;
  var autoNetworkOff = false;
  var streetsCache = [];

  /* ---------- עזרים ---------- */

  function showBanner(text, kind) {
    bannerKind = kind || "plain";
    el.banner.textContent = text;
    el.banner.hidden = false;
  }

  function hideBanner() {
    bannerKind = "none";
    if (el.banner.hidden) return;
    el.banner.hidden = true;
    el.banner.textContent = "";
  }

  function isVisited(id) {
    return Boolean(API && typeof API.isVisited === "function" && API.isVisited(id));
  }

  /** האם סימון מהמפה אפשרי — אם לא: הודעה, בלי זריקת חריגה */
  function canToggle() {
    return Boolean(API && typeof API.toggle === "function");
  }

  var toggleUnavailableMessage =
    "סימון מהמפה אינו זמין כרגע — סמנו ביקור מהרשימה. ";

  /**
   * מכשיר מגע (אצבע) לעומת עכבר. במגע הקשה על רחוב פותחת כרטיס בלבד,
   * והסימון נעשה בכפתור מפורש בתוכו — הקשה לא מדויקת לא תסמן רחוב שגוי.
   */
  function usesCoarsePointer() {
    try {
      return Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
    } catch (error) {
      return false;
    }
  }

  /** קריאה בטוחה ל-JLMAPI.toggle. מחזיר true אם הסימון התרחש. אף פעם לא זורק. */
  function toggleStreetSafe(id) {
    if (!canToggle()) {
      showBanner(toggleUnavailableMessage);
      return false;
    }
    try {
      API.toggle(id);
      return true;
    } catch (error) {
      showBanner("סימון הביקור מהמפה נכשל: " + (error && error.message ? error.message : error));
      return false;
    }
  }

  function baseById() {
    var out = Object.create(null);
    var streets = API && typeof API.getStreets === "function" ? API.getStreets() : [];
    streets.forEach(function (street) {
      out[street.id] = street;
    });
    return out;
  }

  /* ---------- ולידציה של גיאומטריה ---------- */

  function isLng(lng) {
    return typeof lng === "number" && isFinite(lng) && lng >= -180 && lng <= 180;
  }

  function isLat(lat) {
    return typeof lat === "number" && isFinite(lat) && lat >= -90 && lat <= 90;
  }

  function isLatLng(point) {
    return Array.isArray(point) && isLat(point[0]) && isLng(point[1]);
  }

  function isPolyline(polyline) {
    return Array.isArray(polyline) && polyline.length >= 2 && polyline.every(isLatLng);
  }

  function isQuadArray(value) {
    // `path` legacy = [[lat,lng],...] (האיבר הראשון הוא [lat,lng]).
    // `paths` חדש = [[[lat,lng],...],...] — אפשר להבחין על-פי המבנה.
    if (!Array.isArray(value) || value.length === 0) return false;
    return Array.isArray(value[0]) && Array.isArray(value[0][0]);
  }

  /** קבלת `path`/`paths` בכל צורה מוכרת והחזרת מערך פוליליינים תקינים בלבד */
  function validPolylines(raw) {
    if (!Array.isArray(raw) || raw.length === 0) return [];

    var candidates = isQuadArray(raw) ? raw : [raw]; // legacy `path` → פוליליין אחד
    var out = [];

    for (var i = 0; i < candidates.length; i += 1) {
      var polyline = candidates[i];
      if (isPolyline(polyline)) out.push(polyline);
      else if (polyline && Array.isArray(polyline.pts) && isPolyline(polyline.pts)) {
        out.push(polyline.pts); // אפשרות עתידית: פוליליין כאובייקט
      }
    }

    return out;
  }

  /** מרכז משוקלל (ממוצע) של כל הנקודות בפוליליינים — לרחוב שיש לו קו ואין lat/lng */
  function polylinesCenter(paths) {
    var latSum = 0;
    var lngSum = 0;
    var count = 0;
    paths.forEach(function (polyline) {
      polyline.forEach(function (point) {
        latSum += point[0];
        lngSum += point[1];
        count += 1;
      });
    });
    if (count === 0) return null;
    return [latSum / count, lngSum / count];
  }

  /** רק רחובות עם קואורדינטות אמיתיות; שם ושכונה נלקחים מהרשימה אם חסרים */
  function geoStreets() {
    var base = baseById();
    var hasActiveIndex = Boolean(API && typeof API.getStreets === "function");
    var out = [];

    (GEO.streets || []).forEach(function (street) {
      // העדפה ל-`paths` החדש; `path` (פוליליין יחיד) נתמך לתאימות אחורה
      var paths = validPolylines(street.paths);
      if (paths.length === 0) paths = validPolylines(street.path);

      var lat = isLat(street.lat) ? street.lat : null;
      var lng = isLng(street.lng) ? street.lng : null;

      if ((!lat || !lng) && paths.length) {
        // יש קו ולפחות רכיב מרכז אחד חסר: המרכז נחשב מהגיאומטריה — לא מומצא, מחושב.
        // הרכיבים התקינים מהמקור נשארים.
        var center = polylinesCenter(paths);
        if (center) {
          if (!lat) lat = center[0];
          if (!lng) lng = center[1];
        }
      }

      if (!lat || !lng) return; // בלי קואורדינטות אמת — לא מצויר, נשאר ברשימה

      var known = base[street.id];

      // רחוב שנמחק ידנית יורד גם מהמפה. הבדיקה מול הרשימה הפעילה מונעת
      // מצב שבו geo.js עדיין מכיל גיאומטריה לרחוב שהוסתר מהמשתמש.
      if (hasActiveIndex && !known) return;

      out.push({
        id: String(street.id),
        name: street.name || (known ? known.name : ""),
        area: street.area || (known ? known.area : "אחר"),
        lat: lat,
        lng: lng,
        paths: paths // מערך (יכול להיות ריק) של פוליליינים [ [lat,lng], ... ]
      });
    });

    return out;
  }

  function visitedCount(streets) {
    var count = 0;
    streets.forEach(function (street) {
      if (isVisited(street.id)) count += 1;
    });
    return count;
  }

  /** סיכום קצר ל-#map-status. לא נכתב בכל שינוי ביקור — הרשימה כבר מכריזה על כל סימון. */
  function refreshStatus() {
    el.status.textContent =
      "המפה מציגה " + streetsCache.length + " רחובות, " + visitedCount(streetsCache) + " מהם מבוקרים.";
  }

  /** מסר ריק מדויק: מחיקה מלאה אינה "אין קואורדינטות" ואינה מצביעה על סינון שלא קיים */
  function updateEmptyMessage() {
    if (!el.empty) return;
    var active = 0;
    var api = window.JLMAPI;
    if (api && typeof api.getStreets === "function") {
      try { active = api.getStreets().length; } catch (error) { active = 0; }
    }
    el.empty.textContent = active === 0
      ? "כל הרחובות הוסרו ידנית מהמפה. אפשר לייבא גיבוי מהכפתור \"ייבוא\" שלמעלה כדי להחזיר אותם."
      : "אין עדיין קואורדינטות לרחובות האלה. המפה תופיע כשיהיו נתוני מיקום — הרשימה למטה עובדת גם בלעדיה.";
  }

  /** הגללה/פוקוס לשורת הרחוב ברשימה (מהפופאפ: "מצא ברשימה").
   * קודם JLMAPI.focusStreet (מאפס סינון ומרחיב עימוד); אם חסר — חיפוש בטוח ב-DOM,
   * ואם גם זה נכשל — הודעה ברורה ב-#map-status במקום שקט מטעה. */
  function scrollToStreet(id) {
    var api = window.JLMAPI;
    if (api && typeof api.focusStreet === "function") {
      try {
        if (api.focusStreet(id)) return;
      } catch (error) { /* נופלים לגיבוי ה-DOM מטה */ }
    }

    var row = document.getElementById("street-list");
    if (!row) {
      el.status.textContent = "הרשימה אינה זמינה כרגע — מצאו את הרחוב בחיפוש מעל הרשימה.";
      return;
    }
    var items = row.querySelectorAll("[data-id]");
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].dataset.id === id) {
        items[i].scrollIntoView({ block: "center", behavior: "smooth" });
        var goto = items[i].querySelector('[data-action="goto"]');
        if (goto) goto.focus({ preventScroll: true });
        return;
      }
    }
    // הרחוב לא בין השורות שרנדרו (עדיין מסונן או מחוץ לעימוד) — לא להישאר בשקט
    el.status.textContent = "הרחוב לא בין השורות המוצגות — בדקו את הסינון או השתמשו בחיפוש.";
  }

  /* =========================================================
      שרשרת ספקי אריחים ובדיקת חסימה שקטה (probeTiles)
      חסימת OSM המתוארת ב-026: HTTP 200 עם תמונת "Request blocked"
      (~6,987 בייט, cache-control: no-cache) — `tileerror` לא נורה בדרך כלל.
      כל ספק נבדק ב-HEAD על אריח בדיקה ייעודי; חסימה → מעבר לספק הבא.
      HEAD לא מוגש ממטמון ה-CDN, ולכן לא מסתיר חסימת Referer גם באריח פופולרי.
      כשל רשת/CORS אינו חסימה — לא מחליפים ספק ולא מציגים באנר.
      ========================================================= */

  var tilesBlocked = false; // כל הספקים מוצו: האריחים מוסרים עד "נסה שוב"
  var bannerKind = "none";  // none | plain | tileerror | network | transition | final
  var probeBusy = false;
  var probeSeq = 0;         // מבטל תשובות probe ישנות אחרי אתחול מחדש
  var switchBusy = false;
  var tileChain = null;     // ספקים זמינים לסשן (file:// מסנן את OSM)
  var chainIdx = 0;         // אינדקס הספק הפעיל בתוך tileChain
  var provider = null;      // רשומת הספק הפעיל
  var exhausted = Object.create(null); // מזהי ספקים שנפסלו בסשן
  var chainExhausted = false;

  function isFileProtocol() {
    return Boolean(window.location && window.location.protocol === "file:");
  }

  /** בניית השרשרת לסשן: ב-file:// אין Referer, לכן OSM מדולג */
  function buildTileChain() {
    var chain = [];
    for (var i = 0; i < TILE_PROVIDERS.length; i++) {
      if (TILE_PROVIDERS[i].id === "osm" && isFileProtocol()) continue;
      chain.push(TILE_PROVIDERS[i]);
    }
    return chain;
  }

  function ensureTileChain() {
    if (!tileChain) {
      tileChain = buildTileChain();
      chainIdx = 0;
      exhausted = Object.create(null);
      chainExhausted = false;
    }
    return tileChain;
  }

  /** אתחול מחדש של מצב השרשרת (טעינה ראשונה/ניסיון Leaflet חוזר) */
  function resetTileChainState() {
    chainIdx = 0;
    provider = null;
    exhausted = Object.create(null);
    chainExhausted = false;
    tilesBlocked = false;
    probeBusy = false;
    probeSeq += 1;
    switchBusy = false;
    tileErrors = 0;
    tileBannerShown = false;
  }

  /** כתובת אריח לספק מסוים (עבור ה-probe; Leaflet מחליף {s} לבד בשכבה) */
  function tileUrlFor(p, z, x, y) {
    var url = p.url;
    if (url.indexOf("{s}") !== -1) {
      var subs = p.subdomains && p.subdomains.length ? p.subdomains : ["a"];
      url = url.replace("{s}", subs[0]);
    }
    return url.replace("{z}", z).replace("{x}", x).replace("{y}", y);
  }

  /** אריח בדיקה קבוע לכל ספק — לא לפי התצוגה הנוכחית */
  function tileProbeUrl(p) {
    var q = p.probe;
    return tileUrlFor(p, q.z, q.x, q.y);
  }

  /** באנר חסימה: טקסט + כפתור "נסה שוב". באנר אחד בכל רגע — הקיים נעלם קודם. */
  function showBlockedBanner(message) {
    hideBanner();
    el.banner.textContent = "";

    var text = document.createElement("span");
    text.textContent = message;

    var retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn map-banner__retry";
    retry.textContent = "נסה שוב";
    retry.addEventListener("click", retryTilesProbe);

    el.banner.appendChild(text);
    el.banner.appendChild(retry);
    el.banner.hidden = false;
    bannerKind = "final";
  }

  function finalBlockedMessage() {
    var names = [];
    for (var i = 0; i < tileChain.length; i++) names.push(tileChain[i].name);
    var message =
      "כל ספקי האריחים אינם זמינים כרגע מהדפדפן הזה (" + names.join(", ") + "). " +
      "מוצגים קווי הרחובות בלי רקע — המפה והרשימה ממשיכות לעבוד; \"נסה שוב\" מנסה מחדש מהתחלה.";
    if (isFileProtocol()) {
      message += " המפה נפתחה כקובץ מקומי (file://) — הרשימה והקווים עובדים תמיד; אריחי הרקע דורשים חיבור לאינטרנט.";
    }
    return message;
  }

  /** מצב סופי: מוריד את האריחים (הקווים שלנו נשארים) ומציג באנר עם "נסה שוב" */
  function markTilesBlocked(message) {
    tilesBlocked = true;
    if (map && tiles && map.hasLayer(tiles)) map.removeLayer(tiles);
    showBlockedBanner(message);
  }

  /** החלפת שכבה לספק הבא — remove-then-add כדי שהייחוג יתעדכן ולא יוכפל */
  function switchProvider(index, options) {
    if (switchBusy || probeBusy || !window.L || !map) return;
    var next = tileChain[index];
    if (!next) return;

    switchBusy = true;
    try {
      if (tiles) {
        if (typeof tiles.off === "function") tiles.off("tileerror", onTileError);
        if (map.hasLayer(tiles)) map.removeLayer(tiles);
      }

      var layerOptions = {
        maxZoom: 19,
        maxNativeZoom: next.maxNativeZoom,
        attribution: next.attr
      };
      if (next.subdomains) layerOptions.subdomains = next.subdomains;

      tiles = window.L.tileLayer(next.url, layerOptions);
      tiles.on("tileerror", onTileError);

      provider = next;
      chainIdx = index;
      tileErrors = 0;
      tileBannerShown = false;
      tilesBlocked = false;

      if (!networkOff) tiles.addTo(map);

      if (options && options.reason) {
        var fromName = options.from ? options.from.name : "הקודם";
        showBanner(
          "אריחי המפה מהספק " + fromName + " חסומים מהדפדפן הזה (" + options.reason +
          ") — נבדק ספק חלופי: " + next.name + "…",
          "transition"
        );
      }
    } catch (error) {
      switchBusy = false;
      exhausted[next.id] = true;
      advanceProvider("שגיאה בהחלפת ספק");
      return;
    }

    switchBusy = false;
    probeTiles();
  }

  /** הספק הנוכחי נחשב חסום: מסמנים כמוצה ועוברים לבא בתור; אין → באנר סופי */
  function advanceProvider(reason) {
    if (switchBusy || chainExhausted) return;
    if (provider) exhausted[provider.id] = true;

    var nextIndex = -1;
    for (var i = 0; i < tileChain.length; i++) {
      if (!exhausted[tileChain[i].id]) { nextIndex = i; break; }
    }

    if (nextIndex === -1) {
      chainExhausted = true;
      markTilesBlocked(finalBlockedMessage());
      return;
    }

    switchProvider(nextIndex, { reason: reason, from: provider });
  }

  /** "נסה שוב": לפני מוצה — probe לספק הנוכחי; אחרי מוצה — מחזור מלא מהתחלה */
  function retryTilesProbe() {
    if (probeBusy || switchBusy) return;
    if (mode !== "leaflet" || networkOff || !map) return;

    if (chainExhausted) {
      exhausted = Object.create(null);
      chainExhausted = false;
      chainIdx = 0;
      tilesBlocked = false;
      tileErrors = 0;
      tileBannerShown = false;
      hideBanner();
      switchProvider(0, null);
      return;
    }

    tilesBlocked = false;
    tileErrors = 0;
    tileBannerShown = false;
    hideBanner();
    if (!tiles) {
      switchProvider(chainIdx, null);
      return;
    }
    if (!map.hasLayer(tiles)) tiles.addTo(map);
    probeTiles();
  }

  /** probe אחרי אתחול/החלפה, ושוב אחרי 3 tileerror */
  function probeTiles(method) {
    if (mode !== "leaflet" || !map || networkOff || tilesBlocked || probeBusy || switchBusy) return;
    if (!tiles || !map.hasLayer(tiles)) return;
    if (!provider) return;
    if (typeof window.fetch !== "function") return; // בלי fetch — נשארים במסלול tileerror

    var probeMethod = method || "HEAD";

    var probeUrl;
    try {
      probeUrl = tileProbeUrl(provider);
    } catch (error) {
      return; // אם חישוב האריח נכשל — ממשיכים כרגיל, שום דבר לא נשבר
    }

    var seq = probeSeq + 1;
    probeSeq = seq;
    probeBusy = true;
    var probeProvider = provider;
    var controller = typeof window.AbortController === "function" ? new window.AbortController() : null;
    var timer = null;
    if (controller) {
      timer = window.setTimeout(function () {
        try { controller.abort(); } catch (error) { /* לא קריטי */ }
      }, PROBE_TIMEOUT_MS);
    }
    function finishProbe() {
      if (timer) {
        window.clearTimeout(timer);
        timer = null;
      }
      if (seq === probeSeq) probeBusy = false;
    }

    // HEAD: כותרות בלבד, בלי הורדת תמונה; HEAD גם לא מוגש ממטמון ה-CDN ולכן לא מסתיר חסימה.
    var fetchOptions = { method: probeMethod, mode: "cors" };
    if (controller) fetchOptions.signal = controller.signal;

    window.fetch(probeUrl, fetchOptions).then(function (res) {
      finishProbe();
      if (seq !== probeSeq) return;
      if (tilesBlocked || networkOff || provider !== probeProvider) return;
      if (!res || !res.ok) {
        // שרת שלא תומך ב-HEAD (405/501) — זו אינה חסימה: בודקים עם GET (אותן כותרות)
        if (res && (res.status === 405 || res.status === 501) && probeMethod === "HEAD") {
          probeTiles("GET");
          return;
        }
        advanceProvider("התשובה היא HTTP " + (res && res.status ? res.status : "שגיאה"));
        return;
      }

      var blockedReason = "";
      try {
        var headers = res.headers || null;
        var getHeader = headers && typeof headers.get === "function"
          ? function (name) { return headers.get(name); }
          : null;
        var cc = getHeader ? getHeader("cache-control") || "" : "";
        var ct = getHeader ? getHeader("content-type") || "" : "";
        var clRaw = getHeader ? getHeader("content-length") : null;
        var cl = clRaw === null || clRaw === "" ? null : Number(clRaw);

        if (ct && !/^image\//i.test(ct)) {
          blockedReason = "התשובה אינה תמונה";
        } else if (/no-cache/i.test(cc)) {
          // אות החסימה החזק של OSM: 200 + no-cache (לא לפי גודל בלבד)
          blockedReason = "\"no-cache\"";
        } else if (cl !== null && isFinite(cl) && cl < PROBE_MIN_BYTES && !/max-age/i.test(cc)) {
          // אות משני: תמונת placeholder קטנה. אריח תקין מגיע עם max-age — לא ייפל מזה
          blockedReason = "תמונת שגיאה של " + cl + " בייט";
        }
      } catch (error) { /* כותרות לא זמינות — לא מפילים ספק */ }

      if (blockedReason) {
        advanceProvider(blockedReason);
      } else {
        hideBanner();
      }
    }, function () {
      // כשל רשת/CORS: לא חסימה — אין החלפה ואין סימון exhausted.
      // אם הוצגה הודעת-מעבר, מסירים אותה כדי לא להשאיר "בודק ספק חלופי" תקוע.
      finishProbe();
      if (seq !== probeSeq) return;
      if (bannerKind === "transition") hideBanner();
    });
  }

  function setNetwork(off) {
    networkOff = off;
    el.toggle.setAttribute("aria-pressed", off ? "true" : "false");

    if (mode === "leaflet") {
      if (off) {
        if (tiles && map && map.hasLayer(tiles)) map.removeLayer(tiles);
        showBanner("מצב ללא רשת: מוצגים רק קווי הרחובות, בלי אריחי רקע.", "network");
      } else {
        tileErrors = 0;
        tileBannerShown = false;
        if (chainExhausted) {
          // אין החזרה שקטה: הבאנר הסופי והאריחים הכבויים נשארים עד "נסה שוב"
          markTilesBlocked(finalBlockedMessage());
        } else if (tilesBlocked) {
          showBlockedBanner(finalBlockedMessage());
        } else if (!tiles) {
          switchProvider(chainIdx, null);
        } else {
          if (!map.hasLayer(tiles)) tiles.addTo(map);
          hideBanner();
          probeTiles(); // לוודא שהחסימה מזוהה גם אחרי הדלקה בזמן אמת
        }
      }
      return;
    }

    // מסלול גיבוי: אין אריחים מלכתחילה; המתג רק מודיע, לשמירה על עקביות ממשק
    if (off) {
      showBanner("מצב ללא רשת: מוצג רינדור גיבוי מקומי, בלי אריחי רקע.");
    } else {
      hideBanner();
    }
  }

  /* =========================================================
      מסלול 1: Leaflet
      ========================================================= */

  var map = null;
  var tiles = null;
  var group = null;
  var layerById = Object.create(null);
  var metaById = Object.create(null);
  var openPopupContext = null;
  var tileErrors = 0;
  var tileBannerShown = false;
  var lodAllMode = true;
  var mainPriorityMode = false;
  var retries = 0; // ניסיונות אתחול חוזרים של Leaflet לפני מעבר לגיבוי

  var palette = null;
  var phoneScreen = window.matchMedia && window.matchMedia("(max-width: 620px)");
  var pendingArea = el.section && el.section.dataset.pendingArea;
  var styleFrame = 0;
  function scheduleStreetStyles() {
    palette = null;
    pendingArea = el.section && el.section.dataset.pendingArea;
    if (styleFrame) return;
    styleFrame = window.requestAnimationFrame(function () {
      styleFrame = 0;
      if (mode === "fallback") return requestFallbackDraw();
      Object.keys(layerById).forEach(function (id) { updateLeafletStreet(id, isVisited(id)); });
      if (areaHighlightTimer) paintAreaHighlight(areaHighlightIds, true);
      if (selectedCard) paintHighlight(selectedCard.id, true);
    });
  }
  [phoneScreen, window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)")].forEach(function (query) {
    if (query && query.addEventListener) query.addEventListener("change", scheduleStreetStyles);
    else if (query && query.addListener) query.addListener(scheduleStreetStyles);
  });
  if (window.MutationObserver) {
    var styleObserver = new MutationObserver(scheduleStreetStyles);
    if (el.section) styleObserver.observe(el.section, { attributes: true, attributeFilter: ["data-pending-area"] });
    styleObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }
  function paletteColors() {
    if (!palette) {
      palette = {
        visited: cssColor("--stroke-visited", "#1849c6"),
        pending: cssColor("--stroke-pending", "#a54811")
      };
    }
    return palette;
  }

  function streetStroke(visited, area, cityScale) {
    if (!phoneScreen || !phoneScreen.matches) {
      return visited ? { weight: cityScale ? 3.5 : 5, opacity: 0.9 } : { weight: cityScale ? 1.15 : 2, opacity: cityScale ? 0.38 : 0.55 };
    }
    if (visited) return { weight: 5.5, opacity: 1 };
    if (pendingArea && (pendingArea === "all" || pendingArea === (area || "אחר"))) {
      return cityScale ? { weight: 2, opacity: 0.72 } : { weight: 3, opacity: 0.88 };
    }
    return cityScale ? { weight: 1.05, opacity: 0.4 } : { weight: 1.7, opacity: 0.62 };
  }

  /* המקרא הוא גם מתג: אפשר להסתיר במפה את הרחובות שביקרתם בהם או את אלה שעוד לא */
  var hiddenKinds = { visited: false, pending: false };
  function kindHidden(visited) {
    return visited ? hiddenKinds.visited : hiddenKinds.pending;
  }
  Array.prototype.forEach.call(document.querySelectorAll("[data-legend]"), function (button) {
    button.addEventListener("click", function () {
      var kind = button.dataset.legend;
      hiddenKinds[kind] = !hiddenKinds[kind];
      button.setAttribute("aria-pressed", hiddenKinds[kind] ? "false" : "true");
      scheduleStreetStyles();
      if (el.status) {
        el.status.textContent = (kind === "visited" ? "רחובות שביקרתם בהם " : "רחובות שעוד לא ביקרתם בהם ") +
          (hiddenKinds[kind] ? "מוסתרים במפה." : "מוצגים במפה.");
      }
    });
  });

  function styleFor(visited, hasPaths, area) {
    var colors = paletteColors();
    var style = streetStroke(visited, area, mainPriorityMode);
    style.color = visited ? colors.visited : colors.pending;
    if (!hasPaths) {
      var small = !visited && phoneScreen && phoneScreen.matches && mainPriorityMode;
      style.radius = visited ? 7 : small ? 3 : 5;
      style.weight = small ? 1 : 2;
      style.fillColor = style.color;
      style.fillOpacity = style.opacity;
      if (!phoneScreen || !phoneScreen.matches) style.fillOpacity = visited ? 0.95 : 0.5;
      style.opacity = Math.max(style.opacity, visited ? 1 : 0.7);
    }
    if (kindHidden(visited)) style.opacity = style.fillOpacity = 0;
    return style;
  }

  var activeReviewPanel = null;
  var reviewDoneTimer = null;

  function ratingDescription(value) {
    return ["", "לא בשבילי", "בסדר", "נחמד", "אהבתי", "נהדר"][value] || "";
  }

  function closeReviewPanel() {
    if (!activeReviewPanel) return;
    if (reviewDoneTimer) { window.clearTimeout(reviewDoneTimer); reviewDoneTimer = null; }
    var panel = activeReviewPanel;
    activeReviewPanel = null;
    document.removeEventListener("keydown", panel.onKeydown, true);
    panel.dialog.classList.add("is-closing");
    window.setTimeout(function () {
      if (panel.backdrop.parentNode) panel.backdrop.parentNode.removeChild(panel.backdrop);
      var target = panel.opener && panel.opener.isConnected ? panel.opener : el.canvas;
      if (target && typeof target.focus === "function") target.focus();
    }, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 180);
  }

  function openReviewPanel(street, opener) {
    closeReviewPanel();
    var visit = API && typeof API.getVisit === "function" ? API.getVisit(street.id) : null;
    if (!visit) return;

    var backdrop = document.createElement("div");
    backdrop.className = "map-review-backdrop";
    var dialog = document.createElement("div");
    dialog.className = "map-review-panel";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "map-review-title");
    dialog.dir = "rtl";
    var handle = document.createElement("button");
    handle.type = "button";
    handle.className = "map-review-panel__handle";
    handle.setAttribute("aria-label", "סגירת החלונית בהחלקה או בלחיצה");
    handle.addEventListener("click", closeReviewPanel);
    var startY = 0;
    dialog.addEventListener("pointerdown", function (event) {
      if (!event.target.closest(".map-review-panel__handle")) return;
      startY = event.clientY;
    });
    dialog.addEventListener("pointerup", function (event) {
      if (startY && event.clientY - startY > 48) closeReviewPanel();
      startY = 0;
    });
    var close = document.createElement("button");
    close.type = "button";
    close.className = "map-review-panel__close";
    close.textContent = "×";
    close.setAttribute("aria-label", "סגירת דירוג והערה");
    close.addEventListener("click", closeReviewPanel);
    var title = document.createElement("h2");
    title.id = "map-review-title";
    title.textContent = "הביקור ב" + street.name;
    var subtitle = document.createElement("p");
    subtitle.className = "map-review-panel__hint";
    subtitle.textContent = "אפשר לבחור דירוג ולהוסיף הערה — שניהם אופציונליים.";
    var ratingLabel = document.createElement("p");
    ratingLabel.className = "map-review-panel__label";
    ratingLabel.textContent = "איך היה ברחוב?";
    var stars = document.createElement("div");
    stars.className = "map-review-panel__stars";
    stars.setAttribute("role", "group");
    stars.setAttribute("aria-label", "דירוג הביקור ב" + street.name);
    var ratingStatus = document.createElement("span");
    ratingStatus.className = "map-review-panel__status";
    ratingStatus.setAttribute("aria-live", "polite");
    var currentRating = Number(visit.rating) || 0;
    function syncRating() {
      ratingStatus.textContent = currentRating
        ? currentRating + " מתוך 5 — " + ratingDescription(currentRating)
        : "עדיין לא דירגתם";
      Array.prototype.forEach.call(stars.querySelectorAll("button"), function (star) {
        var on = Number(star.dataset.rating) <= currentRating;
        star.textContent = on ? "★" : "☆";
        star.classList.toggle("is-on", on);
        star.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    [1, 2, 3, 4, 5].forEach(function (value) {
      var star = document.createElement("button");
      star.type = "button";
      star.className = "map-review-panel__star";
      star.dataset.rating = String(value);
      star.setAttribute("aria-label", "דירוג " + value + " מתוך 5");
      star.addEventListener("click", function () {
        currentRating = currentRating === value ? 0 : value;
        var ok = API && typeof API.updateVisit === "function" && API.updateVisit(street.id, "rating", currentRating);
        saved.textContent = ok ? "נשמר אוטומטית" : "לא ניתן לשמור כרגע";
        syncRating();
      });
      stars.appendChild(star);
    });
    var noteLabel = document.createElement("label");
    noteLabel.className = "map-review-panel__note";
    noteLabel.textContent = "מה אתה חושב על הרחוב";
    var note = document.createElement("textarea");
    note.rows = 3;
    note.maxLength = 500;
    note.placeholder = "אפשר לכתוב כאן משהו קצר...";
    note.value = visit.note || "";
    note.setAttribute("aria-label", "הערה על " + street.name);
    note.addEventListener("input", function () {
      var ok = API && typeof API.updateVisit === "function" && API.updateVisit(street.id, "note", note.value);
      saved.textContent = ok ? "נשמר אוטומטית" : "לא ניתן לשמור כרגע";
    });
    noteLabel.appendChild(note);
    var done = document.createElement("button");
    done.type = "button";
    done.className = "btn map-review-panel__done";
    done.textContent = "שמירת דירוג";
    var saved = document.createElement("span");
    saved.className = "map-review-panel__saved";
    saved.setAttribute("aria-live", "polite");
    done.addEventListener("click", function () {
      saved.textContent = "הדירוג נשמר";
      if (reviewDoneTimer) window.clearTimeout(reviewDoneTimer);
      reviewDoneTimer = window.setTimeout(closeReviewPanel, 500);
    });
    var clearRating = document.createElement("button");
    clearRating.type = "button";
    clearRating.className = "map-review-panel__clear";
    clearRating.textContent = "ביטול דירוג";
    clearRating.addEventListener("click", function () {
      currentRating = 0;
      var ok = API && typeof API.updateVisit === "function" && API.updateVisit(street.id, "rating", 0);
      saved.textContent = ok ? "הדירוג בוטל" : "לא ניתן לשמור כרגע";
      syncRating();
    });
    var dateLabel = document.createElement("label");
    dateLabel.className = "map-review-panel__date";
    dateLabel.textContent = "תאריך ביקור";
    var date = document.createElement("input");
    date.type = "date";
    date.value = visit.date || "";
    date.setAttribute("aria-label", "תאריך הביקור ב" + street.name);
    date.addEventListener("change", function () {
      var ok = API && typeof API.updateVisit === "function" && API.updateVisit(street.id, "date", date.value);
      saved.textContent = ok ? "נשמר אוטומטית" : "לא ניתן לשמור כרגע";
    });
    dateLabel.appendChild(date);
    var footer = document.createElement("div");
    footer.className = "map-review-panel__footer";
    stars.appendChild(ratingStatus);
    dialog.appendChild(handle);
    dialog.appendChild(close);
    dialog.appendChild(title);
    dialog.appendChild(subtitle);
    dialog.appendChild(ratingLabel);
    dialog.appendChild(stars);
    dialog.appendChild(clearRating);
    dialog.appendChild(dateLabel);
    dialog.appendChild(noteLabel);
    footer.appendChild(saved);
    footer.appendChild(done);
    dialog.appendChild(footer);
    backdrop.appendChild(dialog);
    backdrop.addEventListener("click", function (event) {
      if (event.target === backdrop) closeReviewPanel();
    });
    document.body.appendChild(backdrop);
    var onKeydown = function (event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeReviewPanel();
      } else if (event.key === "Tab") {
        var focusable = Array.prototype.filter.call(dialog.querySelectorAll('button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'), function (node) { return node.offsetParent !== null; });
        if (!focusable.length) { event.preventDefault(); return; }
        var first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKeydown, true);
    activeReviewPanel = { backdrop: backdrop, dialog: dialog, opener: opener, onKeydown: onKeydown };
    syncRating();
    close.focus();
  }

  /** פופאפ נבנה ב-DOM ישירות (textContent) — אין innerHTML, אין הזרקת משתמשים */
  function popupContent(street) {
    var wrap = document.createElement("div");
    wrap.className = "map-popup";
    wrap.dir = "rtl";

    var title = document.createElement("h3");
    title.className = "map-popup__title";
    title.textContent = street.name;

    var area = document.createElement("span");
    area.className = "map-popup__area";
    area.textContent = street.area ? "שכונה · " + street.area : "";
    area.hidden = !street.area;

    var photos = window.JLMPhotos ? window.JLMPhotos.card(street) : null;

    var state = document.createElement("span");
    state.className = "map-popup__state";
    state.textContent = "";

    wrap.appendChild(title);
    wrap.appendChild(area);
    wrap.appendChild(state);
    if (photos) wrap.appendChild(photos.root);

    if (canToggle()) {
      var toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "btn map-popup__toggle";

      function syncPopupUI() {
        var visited = isVisited(street.id);
        toggle.classList.toggle("is-visited", visited);
        state.className = "map-popup__state" + (visited ? " is-visited" : "");
        state.textContent = visited ? "ביקור מסומן ביומן ✓" : "טרם סומן ביקור";
        toggle.textContent = visited ? "בטל סימון ביקור" : "הייתי ברחוב הזה";
        details.hidden = true;
        if (photos) photos.sync(visited);
        reviewButton.hidden = !visited;
        if (visited && API && typeof API.getVisit === "function") {
          var visit = API.getVisit(street.id) || {};
          var savedRating = Number(visit.rating) || 0;
          var notePreview = String(visit.note || "").trim();
          reviewButton.textContent = savedRating || notePreview
            ? (savedRating ? savedRating + " מתוך 5 — " + ratingDescription(savedRating) : "יש הערה") +
              (notePreview ? " · " + notePreview.slice(0, 28) : "")
            : "דירוג והערה";
          noteInput.value = visit.note || "";
          var rating = savedRating;
          ratingStatus.textContent = rating
            ? rating + " מתוך 5 — " + ratingDescription(rating)
            : "עדיין לא דירגתם";
          stars.forEach(function (star) {
            var on = Number(star.dataset.rating) <= rating;
            star.textContent = on ? "★" : "☆";
            star.classList.toggle("is-on", on);
            star.setAttribute("aria-pressed", on ? "true" : "false");
          });
        }
      }
      wrap.syncStreet = syncPopupUI;

      var reviewButton = document.createElement("button");
      reviewButton.type = "button";
      reviewButton.className = "btn map-popup__review";
      reviewButton.textContent = "דירוג והערה";
      reviewButton.addEventListener("click", function () {
        if (isVisited(street.id)) openReviewPanel(street, reviewButton);
      });

      var details = document.createElement("div");
      details.className = "map-popup__details";
      var detailsTitle = document.createElement("strong");
      detailsTitle.className = "map-popup__details-title";
      detailsTitle.textContent = "פרטי ביקור (אופציונלי)";
      details.appendChild(detailsTitle);
      var noteLabel = document.createElement("label");
      noteLabel.className = "map-popup__note-field";
      noteLabel.textContent = "הערה";
      var noteInput = document.createElement("input");
      noteInput.type = "text";
      noteInput.maxLength = 500;
      noteInput.placeholder = "מה אתה חושב על הרחוב";
      noteInput.setAttribute("aria-label", "הערה על " + street.name);
      noteInput.addEventListener("input", function () {
        if (API && typeof API.updateVisit === "function") API.updateVisit(street.id, "note", noteInput.value);
      });
      noteLabel.appendChild(noteInput);
      details.appendChild(noteLabel);

      var rating = document.createElement("div");
      rating.className = "map-popup__rating";
      rating.setAttribute("role", "group");
      rating.setAttribute("aria-label", "דירוג הביקור ב" + street.name);
      var ratingLabel = document.createElement("span");
      ratingLabel.className = "map-popup__rating-label";
      ratingLabel.textContent = "דירוג";
      rating.appendChild(ratingLabel);
      var stars = [];
      [1, 2, 3, 4, 5].forEach(function (value) {
        var star = document.createElement("button");
        star.type = "button";
        star.className = "map-popup__star";
        star.dataset.rating = String(value);
        star.textContent = "☆";
        star.setAttribute("aria-label", "דירוג " + value + " מתוך 5");
        star.setAttribute("aria-pressed", "false");
        star.addEventListener("click", function () {
          var visit = API && typeof API.getVisit === "function" ? API.getVisit(street.id) : null;
          var next = visit && Number(visit.rating) === value ? 0 : value;
          if (API && typeof API.updateVisit === "function") API.updateVisit(street.id, "rating", next);
          syncPopupUI();
        });
        stars.push(star);
        rating.appendChild(star);
      });
      var ratingStatus = document.createElement("span");
      ratingStatus.className = "map-popup__rating-status";
      ratingStatus.setAttribute("aria-live", "polite");
      rating.appendChild(ratingStatus);
      details.appendChild(rating);
      toggle.addEventListener("click", function () {
        if (!toggleStreetSafe(street.id)) return;
        syncPopupUI();
        if (isVisited(street.id) && state.animate && !prefersReducedMotion()) {
          state.animate([
            { transform: "scale(1.16) rotate(-5deg)" },
            { transform: "scale(.96) rotate(1deg)", offset: .65 },
            { transform: "none" }
          ], { duration: 320, easing: "ease-out" });
        }
      });

      syncPopupUI();
      wrap.appendChild(toggle);
      wrap.appendChild(reviewButton);
      /* נשמר כגיבוי פנימי, אך חוויית העריכה נפתחת בחלונית נפרדת. */
      wrap.appendChild(details);
    } else {
      var note = document.createElement("span");
      note.className = "map-popup__note";
      note.textContent = "סימון מהמפה אינו זמין כרגע — סמנו ביקור מהרשימה.";
      state.textContent = isVisited(street.id) ? "ביקור מסומן ביומן ✓" : "טרם סומן ביקור";
      wrap.appendChild(note);
    }

    var find = document.createElement("button");
    find.type = "button";
    find.className = "btn map-popup__find";
    find.textContent = "מצא ברשימה";
    find.addEventListener("click", function () {
      scrollToStreet(street.id);
    });

    wrap.appendChild(find);

    /* קישור קטן ל"הידעת?" — תמיד ב-DOM אך מוסתר אם לרחוב אין עובדה מאומתת.
       החלון הצף נפתח ע"י JLMFacts (assets/js/dyk-facts.js). */
    if (window.JLMFacts) {
      var dyk = document.createElement("button");
      dyk.type = "button";
      dyk.className = "btn map-popup__dyk";
      dyk.textContent = "הידעת?";
      dyk.setAttribute("aria-label", "תגלית על רחוב " + street.name);
      dyk.setAttribute("aria-haspopup", "dialog");
      dyk.hidden = !window.JLMFacts.has(street.id);
      dyk.addEventListener("click", function () {
        window.JLMFacts.open(street.id, dyk);
      });
      wrap.appendChild(dyk);
    }

    var planWalk = window.JLMMapTools ? window.JLMMapTools.planButton(street) : null;
    if (planWalk) wrap.appendChild(planWalk);

    var extras = window.JLMMapTools ? window.JLMMapTools.cardExtras(street) : null;
    if (extras) wrap.appendChild(extras);

    return wrap;
  }

  /* כרטיס יחיד בפאנל נשאר מותקן גם בזמן שינוי LOD, בלי ליצור מפה נוספת. */
  var selectedCard = null;
  var cardHost = document.getElementById("street-card");
  function findSelectedStreet(id) {
    var streets = API && typeof API.getStreets === "function" ? API.getStreets() : [];
    for (var i = 0; i < streets.length; i++) if (streets[i].id === id) return streets[i];
    return cachedStreetById(id);
  }
  function closeSelectedCard(restore) {
    if (!selectedCard || !cardHost) return;
    var old = selectedCard;
    selectedCard = null;
    if (highlightTimer && highlightTimerId === old.id) { window.clearTimeout(highlightTimer); highlightTimer = null; highlightTimerId = null; }
    paintHighlight(old.id, false);
    cardHost.hidden = true;
    cardHost.replaceChildren();
    if (restore) {
      var destination = old.opener && old.opener.isConnected ? old.opener : el.canvas;
      if (destination && typeof destination.focus === "function") destination.focus();
    }
  }
  /* focusCard=false כשהבחירה מגיעה מהרשימה: המשתמש נמצא ברשימה, ואסור להעביר
     את המיקוד למפה. הכרטיס עדיין נפתח, וה-live region מכריז על הבחירה. */
  function selectStreetCard(street, focusCard) {
    if (!street || !cardHost) return;
    var moveFocus = focusCard !== false;
    var active = document.activeElement;
    var insideCard = cardHost.contains(active);
    var opener = insideCard && selectedCard ? selectedCard.opener : active;
    if (!opener || (!el.canvas.contains(opener) && !(opener.closest && opener.closest(".street")))) opener = el.canvas;
    if (selectedCard && selectedCard.id !== street.id) paintHighlight(selectedCard.id, false);
    var content = popupContent(street);
    content.querySelector('.map-popup__title').id = 'street-card-title';
    var close = document.createElement("button");
    close.type = "button";
    close.className = "street-card__close";
    close.textContent = "×";
    close.setAttribute("aria-label", "סגירת פרטי הרחוב");
    close.title = "סגירה";
    close.addEventListener("click", function () { closeSelectedCard(true); });
    cardHost.replaceChildren(close, content);
    cardHost.hidden = false;
    cardHost.setAttribute("aria-labelledby", "street-card-title");
    cardHost.removeAttribute("aria-label");
    selectedCard = { id: street.id, content: content, opener: opener };
    paintHighlight(street.id, true);
    document.dispatchEvent(new CustomEvent("jlm-reveal-street-list"));
    var panel = cardHost.closest('[role="tabpanel"]');
    if (panel) panel.scrollTop = 0;
    if (moveFocus && (insideCard || (active && active.closest && active.closest('.street')))) close.focus({ preventScroll: true });
    if (el.status) el.status.textContent = "נבחר הרחוב " + street.name + ". פרטי הרחוב מוצגים ברשימה.";
  }
  document.addEventListener("jlm-select-street", function (event) {
    var street = event.detail && findSelectedStreet(event.detail.id);
    if (street) selectStreetCard(street);
  });
  if (cardHost) cardHost.addEventListener("focusin", function () {
    if (selectedCard && selectedCard.content.syncStreet) selectedCard.content.syncStreet();
  });
  if (cardHost) cardHost.addEventListener("keydown", function (event) {
    if (event.key !== "Escape" || document.querySelector('.map-review-backdrop, .dyk-modal:not([hidden])')) return;
    event.preventDefault();
    event.stopPropagation();
    closeSelectedCard(true);
  });

  /* הכרטיס נשאר פתוח בזמן גרירה/זום: Leaflet מזיז אותו יחד עם הרחוב,
     והמשתמש יכול להמשיך בדירוג או בהערה עד לסגירה מפורשת. */

  /** בזום נמוך וברשימות גדולות מוצגים רק מבוקרים — חיסכון ציור משמעותי */
  function shouldShowAll() {
    if (!map) return true;
    if (streetsCache.length <= LOD_STREET_LIMIT) return true;
    return map.getZoom() >= LOD_ZOOM;
  }

  /* ---------- קו רחוב קל ---------- */

  /* L.polyline יוצר אובייקט לכל נקודה ומחשב הכול מחדש בכל זום, ועם אלפי רחובות זה עיכב את
     פתיחת המפה. כאן הנקודות מומרות פעם אחת לריבוע העולם [0,1], ובציור רק מכפילים ומזיזים. */
  var geometryById = Object.create(null);

  /**
   * כל מה שצריך מהקווים של רחוב, במעבר אחד על הנקודות. מחושב פעם אחת — הגיאומטריה לא משתנה.
   * lines — הנקודות בריבוע העולם, minX..maxY — התחום שלהן שם;
   * box — המארז ב-lat/lng (סינון לפני חישוב מרחק), length — האורך במטרים (קירוב equirectangular).
   */
  function streetGeometry(street) {
    var saved = geometryById[street.id];
    if (saved) return saved;

    var lines = [];
    var length = 0;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    var minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    (street.paths || []).forEach(function (line) {
      var points = new Float64Array(line.length * 2);
      for (var i = 0; i < line.length; i += 1) {
        var lat = line[i][0];
        var lng = line[i][1];
        var sin = Math.sin(lat * Math.PI / 180);
        var x = points[i * 2] = lng / 360 + 0.5;
        var y = points[i * 2 + 1] = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
        if (i) {
          var dLat = (lat - line[i - 1][0]) * 111320;
          var dLng = (lng - line[i - 1][1]) * 111320 * Math.sqrt(1 - sin * sin);
          length += Math.sqrt(dLat * dLat + dLng * dLng);
        }
      }
      lines.push(points);
    });
    if (!lines.length) {
      minLat = maxLat = street.lat;
      minLng = maxLng = street.lng;
    }

    return (geometryById[street.id] = {
      lines: lines, minX: minX, minY: minY, maxX: maxX, maxY: maxY, length: length,
      box: { minLat: minLat, maxLat: maxLat, minLng: minLng, maxLng: maxLng }
    });
  }

  /** אורך הרחוב במטרים — מדד לעדיפות "רחוב ראשי" */
  function streetLength(street) { return streetGeometry(street).length; }

  /** מארז תוחם לקליק (lat/lng) */
  function streetBounds(street) { return streetGeometry(street).box; }

  /**
   * קו של רחוב אחד על ה-canvas של Leaflet, יחד עם שאר השכבות של המפה.
   * המתודות שמתחילות בקו תחתון הן אלה ש-L.Canvas (הגרסה המקומית, 1.9) קורא לכל שכבה שלו.
   */
  function StreetLine(street, style) {
    this.options = { stroke: true, lineCap: "round", lineJoin: "round" };
    this._world = streetGeometry(street);
    this._renderer = map.getRenderer({ options: {} });
    this._assign(style);
    this._renderer._initPath(this);
    this._project();
    this._renderer._addPath(this);
  }

  StreetLine.prototype = {
    remove: function () { this._renderer._removePath(this); },
    setStyle: function (style) {
      this._renderer._requestRedraw(this); // האזור לפי העובי הקודם, כדי שקו שנהיה דק לא ישאיר שוליים
      this._assign(style);
      this._renderer._requestRedraw(this);
    },
    _assign: function (style) {
      for (var key in style) this.options[key] = style[key];
    },
    _reset: function () { this._project(); },
    _update: function () { /* הנקודות לא תלויות במיקום המפה */ },
    _project: function () {
      var L = window.L;
      var origin = map.getPixelOrigin();
      var scale = scaleForZoom(map.getZoom());
      var world = this._world;
      var pad = 6; // חצי מהקו העבה ביותר, ועוד קצת
      this._scale = scale;
      this._left = origin.x;
      this._top = origin.y;
      this._pxBounds = new L.Bounds(
        new L.Point(world.minX * scale - origin.x - pad, world.minY * scale - origin.y - pad),
        new L.Point(world.maxX * scale - origin.x + pad, world.maxY * scale - origin.y + pad)
      );
    },
    _updatePath: function () {
      var renderer = this._renderer;
      if (!renderer._drawing || !this.options.opacity || !this._pxBounds.intersects(renderer._bounds)) return;
      var ctx = renderer._ctx;
      var lines = this._world.lines;
      ctx.beginPath();
      for (var i = 0; i < lines.length; i += 1) {
        var points = lines[i];
        var last = points.length - 2;
        var x = points[0] * this._scale - this._left;
        var y = points[1] * this._scale - this._top;
        ctx.moveTo(x, y);
        for (var j = 2; j <= last; j += 2) {
          var nextX = points[j] * this._scale - this._left;
          var nextY = points[j + 1] * this._scale - this._top;
          // נקודה במרחק של פחות מפיקסל לא נראית; הסוף של הקו נשאר תמיד
          if (j < last && Math.abs(nextX - x) < 1 && Math.abs(nextY - y) < 1) continue;
          ctx.lineTo(nextX, nextY);
          x = nextX;
          y = nextY;
        }
      }
      renderer._fillStroke(ctx, this);
    }
  };

  /** מוריד מהמפה את כל הרחובות */
  function clearStreetLayers() {
    group.clearLayers();
    Object.keys(layerById).forEach(function (id) {
      layerById[id].forEach(function (layer) { if (layer instanceof StreetLine) layer.remove(); });
    });
    layerById = Object.create(null);
    metaById = Object.create(null);
  }

  /**
   * בניית שכבות לרחוב אחד והוספתן לקבוצה (מוגן מפני שכפול).
   * לכל קו נוצרות שתי שכבות: קו נראה + "שכבת פגיעה" שקופה ורחבה.
   * שכבת הפגיעה היא היחידה שמקשיבה ללחיצה, כך שאפשר ללחוץ ליד הקו בלי לפגוע בניווט.
   */
  function mountLeafletStreet(street, visited) {
    if (layerById[street.id]) return; // כבר על המפה

    /* הקווים עצמם לא מקבלים אירועים: בחירת הרחוב נעשית ברמת המפה,
       לפי מרחק אמיתי מהקליק ולא לפי סדר שכבות חופפות. */
    var layer;
    if (street.paths.length) {
      layer = new StreetLine(street, styleFor(visited, true, street.area));
    } else {
      layer = window.L.circleMarker([street.lat, street.lng], styleFor(visited, false, street.area));
      layer.options.interactive = false;
      layer.addTo(group);
    }

    layerById[street.id] = [layer];
    metaById[street.id] = { hasPaths: Boolean(street.paths.length), area: street.area };
  }

  /** בזום נמוך רחובות נדחסים לאותו אזור, ולכן בחירת רחוב מעדיפה ציר ראשי */
  function usesMainStreetPriority() {
    return Boolean(map && map.getZoom && map.getZoom() < MAIN_STREET_ZOOM);
  }

  /* דירוג רחובות ראשיים מתוך assets/main-streets.js (OSM, ODbL):
     1 = trunk/primary, 2 = secondary, 3 = tertiary. הקובץ אופציונלי —
     בלעדיו נשאר מדד האורך בלבד. */
  function streetTier(street) {
    var tiers = window.JLM_MAIN_STREETS && window.JLM_MAIN_STREETS.tiers;
    return tiers && tiers[street.id] ? tiers[street.id] : 0;
  }

  /* 1 = ללא העדפה; בין צירים ראשיים בלבד, הארוך מקבל ניקוד מרחק טוב יותר */
  function mainStreetScoreFactor(length) {
    if (length <= MAIN_STREET_MIN_METERS) return 1;
    var range = MAIN_STREET_FULL_METERS - MAIN_STREET_MIN_METERS;
    var weight = Math.min(1, (length - MAIN_STREET_MIN_METERS) / range);
    return 1 - MAIN_STREET_SCORE_BOOST * weight;
  }

  /** מרחק בפיקסלים מהנקודה לרחוב (קו או נקודה), לא כולל רדיוס פגיעה */
  function distanceToStreetPx(street, point) {
    var bestSq = Infinity;

    if (street.paths.length) {
      street.paths.forEach(function (line) {
        if (line.length === 1) {
          var single = map.latLngToContainerPoint(line[0]);
          var sdx = single.x - point.x;
          var sdy = single.y - point.y;
          if (sdx * sdx + sdy * sdy < bestSq) bestSq = sdx * sdx + sdy * sdy;
          return;
        }
        var prev = map.latLngToContainerPoint(line[0]);
        for (var i = 1; i < line.length; i += 1) {
          var curr = map.latLngToContainerPoint(line[i]);
          var distSq = squaredSegmentDistance(point.x, point.y, prev.x, prev.y, curr.x, curr.y);
          if (distSq < bestSq) bestSq = distSq;
          prev = curr;
        }
      });
    } else {
      var center = map.latLngToContainerPoint([street.lat, street.lng]);
      var dx = center.x - point.x;
      var dy = center.y - point.y;
      bestSq = dx * dx + dy * dy;
    }

    return Math.sqrt(bestSq);
  }

  /**
   * הרחוב הקרוב לנקודה, בתוך רדיוס הלחיצה של Leaflet.
   * בזום נמוך: רחוב שדורג ב-OSM (ציר ראשי) גובר על סמטה לא-מדורגת, גם אם
   * הסמטה קרובה יותר — בחירה עירונית מכוונת ולא בחירת פיקסל. בין המדורגים
   * מכריע ניקוד מרחק משוקלל לפי הדירוג; ללא דירוג נשאר מדד האורך.
   * בזום 13 ומעלה: המרחק בלבד; שוויון הולך לסמטה המקומית.
   */
  function streetAtContainerPoint(point) {
    if (!map || !window.L) return null;

    var pathRadius = leafletHitWeight() / 2;
    var pad = Math.max(pathRadius, leafletHitRadius()) + 2;
    var sw = map.containerPointToLatLng([point.x - pad, point.y + pad]);
    var ne = map.containerPointToLatLng([point.x + pad, point.y - pad]);
    var south = Math.min(sw.lat, ne.lat);
    var north = Math.max(sw.lat, ne.lat);
    var west = Math.min(sw.lng, ne.lng);
    var east = Math.max(sw.lng, ne.lng);
    var preferMain = usesMainStreetPriority();

    var best = null;
    var bestDistance = Infinity;
    var bestLength = -1;
    var bestMain = null;
    var bestMainScore = Infinity;
    var bestMainLength = -1;
    var bestTiered = null;
    var bestTieredScore = Infinity;
    var bestTieredRank = 4;
    var bestTieredLength = -1;

    for (var i = 0; i < streetsCache.length; i += 1) {
      var street = streetsCache[i];
      // רק רחוב שמוצג בפועל: בזום נמוך LOD מציג מבוקרים בלבד
      if (!layerById[street.id] || kindHidden(isVisited(street.id))) continue;

      var box = streetBounds(street);
      if (box.maxLat < south || box.minLat > north ||
          box.maxLng < west || box.minLng > east) continue;

      var distance = distanceToStreetPx(street, point);
      var limit = street.paths.length ? pathRadius : leafletHitRadius();
      if (distance > limit) continue;

      var length = streetLength(street);
      var better = distance < bestDistance - 0.05;
      var tied = Math.abs(distance - bestDistance) <= 0.05;
      // שוויון: בזום נמוך מעדיפים את הציר הארוך, בזום רגיל את הסמטה המקומית
      if (better || (tied && (preferMain ? length > bestLength : length < bestLength))) {
        best = street;
        bestDistance = distance;
        bestLength = length;
      }

      if (!preferMain) continue;

      /* רחוב שדורג ב-OSM גובר על סמטה לא-מדורגת, גם אם הסמטה קרובה יותר;
         בין המדורגים מכריע ניקוד מרחק משוקלל לפי הדירוג. */
      var tier = streetTier(street);
      if (tier) {
        var tierScore = distance * (MAIN_TIER_FACTOR[tier] || 1);
        var tierBetter = tierScore < bestTieredScore - 0.05;
        var tierTied = Math.abs(tierScore - bestTieredScore) <= 0.05;
        var tierRanked = tier < bestTieredRank || (tier === bestTieredRank && length > bestTieredLength);
        if (tierBetter || (tierTied && tierRanked)) {
          bestTiered = street;
          bestTieredScore = tierScore;
          bestTieredRank = tier;
          bestTieredLength = length;
        }
        continue;
      }

      if (length >= MAIN_STREET_MIN_METERS) {
        var mainScore = distance * mainStreetScoreFactor(length);
        var mainBetter = mainScore < bestMainScore - 0.05;
        var mainTied = Math.abs(mainScore - bestMainScore) <= 0.05;
        if (mainBetter || (mainTied && length > bestMainLength)) {
          bestMain = street;
          bestMainScore = mainScore;
          bestMainLength = length;
        }
      }
    }

    /* בזום נמוך ציר ראשי שקרוב מספיק לנקודה גובר על סמטה, גם אם הסמטה
       מעט קרובה יותר: זו בחירת "עירונית" ולא בחירת פיקסל מדויקת.
       בזום 13 ומעלה נשמרת הבחירה המדויקת לפי המרחק בלבד. */
    return preferMain ? (bestTiered || bestMain || best) : best;
  }

  /** תוויות בעברית לכפתור הסגירה של Leaflet (ברירת המחדל: "Close popup") */
  function localizePopupChrome(popup, street) {
    var element = popup && typeof popup.getElement === "function" ? popup.getElement() : null;
    if (!element || !element.querySelector) return;

    var close = element.querySelector(".leaflet-popup-close-button");
    if (close) {
      close.setAttribute("aria-label", "סגירת הכרטיס של " + street.name);
      close.setAttribute("title", "סגירה");
    }

    var wrapper = element.querySelector(".leaflet-popup-content-wrapper");
    if (wrapper) wrapper.setAttribute("aria-label", "כרטיס רחוב " + street.name);
  }

  /* מה שהכרטיס צריך להשאיר פנוי: הסרגל והבהרת הגובה למעלה, הזום והכלים משמאל, הרשימה מימין או למטה. */
  function popupPadding() {
    var mapRect = el.canvas.getBoundingClientRect();
    var top = mapTopInset();
    var note = document.getElementById("map-heights-note");
    var noteRect = note && !note.hidden ? note.getBoundingClientRect() : null;
    /* במסך רחב ההבהרה יושבת בתחתית המפה ואינה בדרך */
    if (noteRect && noteRect.bottom - mapRect.top < mapRect.height / 2) top = Math.max(top, noteRect.bottom - mapRect.top);
    var zoom = el.canvas.querySelector(".leaflet-control-zoom");
    var left = zoom ? Math.max(8, zoom.getBoundingClientRect().right - mapRect.left) : 8;
    /* במסך רחב יושבים משמאל גם ההתקדמות, המקרא והבהרת הגובה. כשיש מקום הכרטיס נפתח לצידם. */
    var beside = left;
    document.querySelectorAll(".topbar__progress, .map-legend, #map-heights-note").forEach(function (node) {
      var rect = node.getBoundingClientRect();
      if (!rect.width || rect.left - mapRect.left > 40 || rect.bottom - mapRect.top <= mapTopInset()) return;
      beside = Math.max(beside, rect.right - mapRect.left);
    });
    if (mapRect.width - railMapInset() - beside >= 340) left = beside;
    return {
      top: Math.ceil(top) + 12,
      left: Math.ceil(left) + 10,
      right: Math.ceil(railMapInset()) + 18,
      bottom: Math.ceil(railMapBottomInset()) + 18
    };
  }

  /* הכרטיס מעוגן לרחוב וגדל כלפי מעלה. כשהתוכן שלו גדל, מזיזים את המפה כך
     שהשם וכפתור הסגירה יישארו גלויים; כרטיס גבוה מהמפה נגלל בתוך עצמו. */
  var POPUP_FRAME = 46; // שוליים פנימיים וחץ
  function fitOpenPopup() {
    var root = openPopupContext && openPopupContext.popup.getElement();
    var body = root && root.querySelector(".leaflet-popup-content");
    if (!body || !map) return;
    var pad = popupPadding();
    var room = Math.max(160, map.getSize().y - pad.top - pad.bottom - POPUP_FRAME);
    body.classList.remove("leaflet-popup-scrolled");
    body.style.height = "";
    if (body.offsetHeight > room) {
      body.style.height = room + "px";
      body.classList.add("leaflet-popup-scrolled");
    }
    var top = root.getBoundingClientRect().top - el.canvas.getBoundingClientRect().top;
    if (top < pad.top) map.panBy([0, Math.floor(top - pad.top)], { animate: !prefersReducedMotion() });
  }

  function openStreetPopup(street, latlng) {
    if (!map || !window.L) return;
    var content = popupContent(street);
    /* toggle אינו מבעבע, ולכן האזנה בשלב הלכידה; המדידה אחרי שהפרטים מולאו */
    content.addEventListener("toggle", function () { window.requestAnimationFrame(fitOpenPopup); }, true);
    var pad = popupPadding();
    var popup = window.L.popup({
      maxWidth: 280,
      minWidth: 0,
      maxHeight: Math.max(160, map.getSize().y - pad.top - pad.bottom - POPUP_FRAME),
      autoPanPaddingTopLeft: [pad.left, pad.top],
      autoPanPaddingBottomRight: [pad.right, pad.bottom]
    })
      .setLatLng(latlng)
      .setContent(content)
      .openOn(map);

    localizePopupChrome(popup, street);

    if (el.status) {
      el.status.textContent = "נפתח כרטיס הרחוב " + street.name +
        (street.area ? ", " + street.area : "") + ".";
    }

    openPopupContext = {
      id: street.id,
      latlng: latlng,
      popup: popup,
      content: content
    };
  }

  function onLeafletStreetClick(event) {
    if (mode !== "leaflet" || !map || !event || !event.latlng) return;
    /* בזמן בחירת נקודה למסלול ההקשה שייכת לה, ולא פותחת כרטיס */
    if (window.JLMMapTools && window.JLMMapTools.picking()) return;

    var street = streetAtContainerPoint(map.latLngToContainerPoint(event.latlng));
    if (!street) return;

    /* בחירת רחוב אינה מסמנת ביקור בכוונה: במגע ובעכבר כאחד,
       הסימון נעשה רק בכפתור המפורש בכרטיס. */
    closeSelectedCard(false);
    document.dispatchEvent(new CustomEvent("jlm-map-selection"));
    openStreetPopup(street, event.latlng);
  }

  var fallbackCard = null;
  function closeFallbackStreetCard(restoreFocus) {
    if (!fallbackCard) return;
    var card = fallbackCard;
    fallbackCard = null;
    card.root.remove();
    if (restoreFocus && el.canvas) el.canvas.focus();
  }
  function openFallbackStreetCard(street) {
    closeFallbackStreetCard(false);
    var root = document.createElement('div');
    root.className = 'map-fallback-card';
    root.dir = 'rtl';
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'כרטיס רחוב ' + street.name);
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'map-fallback-card__close';
    close.textContent = '×';
    close.setAttribute('aria-label', 'סגירת הכרטיס של ' + street.name);
    close.addEventListener('click', function () { closeFallbackStreetCard(true); });
    root.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeFallbackStreetCard(true); }
    });
    var content = popupContent(street);
    root.appendChild(close);
    root.appendChild(content);
    el.canvas.appendChild(root);
    fallbackCard = { id: street.id, root: root, content: content };
    if (el.status) el.status.textContent = 'נפתח כרטיס הרחוב ' + street.name + '.';
  }

  function onLeafletPopupClose(event) {
    if (!openPopupContext) return;
    if (!event || !event.popup || event.popup === openPopupContext.popup) {
      openPopupContext = null;
    }
  }

  /* Cursor מרמז על אפשרות לחיצה גם בלי שכבות פגיעה נפרדות. הבדיקה מדודה
     ומדולגת במגע. במכשיר איטי המרווח גדל אוטומטית — הרמז אף פעם לא מאיץ גלילה. */
  function nowMs() {
    return window.performance && typeof window.performance.now === "function"
      ? window.performance.now()
      : Date.now();
  }

  var hoverCheckAt = 0;
  var hoverInterval = 150;

  /* רכיבי ממשק של המפה (כרטיס פתוח, פקדי זום, קרדיט) אינם חלק מלחיצת רחוב:
     מניעת cursor של לחיצה מעליהם. */
  function isMapChrome(event) {
    var target = event && event.originalEvent ? event.originalEvent.target : null;
    if (!target || typeof target.closest !== "function") return false;
    return Boolean(target.closest(".leaflet-popup, .leaflet-control"));
  }

  function onLeafletMouseMove(event) {
    if (!map || !el.canvas || usesCoarsePointer()) return;
    if (isMapChrome(event) || (map.dragging && typeof map.dragging.moving === "function" && map.dragging.moving())) {
      el.canvas.style.cursor = "";
      if (window.JLMMapTools) window.JLMMapTools.hover(null);
      return;
    }
    var now = nowMs();
    if (now - hoverCheckAt < hoverInterval) return;
    hoverCheckAt = now;

    var started = nowMs();
    var street = streetAtContainerPoint(map.latLngToContainerPoint(event.latlng));
    el.canvas.style.cursor = street ? "pointer" : "";
    if (window.JLMMapTools) window.JLMMapTools.hover(street, event.containerPoint);
    // מסך איטי או מפה צפופה: מפחיתים את קצב הבדיקה כדי לא לפגוע בגרירה
    if (nowMs() - started > 12) hoverInterval = 400;
  }

  function onLeafletMouseOut() {
    if (el.canvas) el.canvas.style.cursor = "";
  }

  function drawLeaflet() {
    if (!map || !group || !window.L) return;

    /* שמירת הכרטיס הפתוח חשובה במיוחד במעבר LOD בזמן זום: בלי זה
       Leaflet סוגר את הפופאפ כי שכבות הרחובות נבנות מחדש. */
    var popupToRestore = openPopupContext
      ? { id: openPopupContext.id, latlng: openPopupContext.latlng }
      : null;
    if (map.closePopup) {
      try { map.closePopup(); } catch (e) { /* לא קריטי */ }
    }
    clearStreetLayers();
    lodAllMode = shouldShowAll();
    mainPriorityMode = usesMainStreetPriority();
    // הציור המלא כבר לוקח את הצבעים העדכניים, ולכן עדכון צבעים שממתין מיותר
    if (styleFrame && !areaHighlightTimer) {
      window.cancelAnimationFrame(styleFrame);
      styleFrame = 0;
    }

    // סדר הציור הוא חזותי בלבד: בזום נמוך הצירים הראשיים נשארים למעלה
    // מעל הרשת הצפופה, ובזום רגיל סמטה מקומית נשארת גלויה מעל ציר ארוך.
    var drawOrder = streetsCache.map(function (street) {
      return { street: street, length: streetLength(street) };
    }).sort(function (a, b) {
      return mainPriorityMode ? a.length - b.length : b.length - a.length;
    });

    drawOrder.forEach(function (item) {
      var street = item.street;
      // LOD: בזום נמוך — לדלג על רחובות שלא ביקרנו בהם (חוץ מהכרטיס הפתוח)
      if (!lodAllMode && !isVisited(street.id) && (!popupToRestore || street.id !== popupToRestore.id) && (!selectedCard || street.id !== selectedCard.id)) return;

      mountLeafletStreet(street, isVisited(street.id));
    });
    if (selectedCard) paintHighlight(selectedCard.id, true);

    if (popupToRestore) {
      /* פתיחה מחדש לאחר שהשכבות מוכנות מחזירה את הכרטיס לאותו רחוב,
         כולל הערה ודירוג שכבר נשמרו ב-state. */
      var restored = cachedStreetById(popupToRestore.id);
      if (restored && layerById[restored.id]) {
        openStreetPopup(restored, popupToRestore.latlng);
      }
    }
  }

  /** רחוב מ-streetsCache לפי מזהה (מעט קריאות — סיבוב ליניארי מקובל) */
  function cachedStreetById(id) {
    for (var i = 0; i < streetsCache.length; i += 1) {
      if (streetsCache[i].id === id) return streetsCache[i];
    }
    return null;
  }

  /* ---------- מיקוד רחוב מהרשימה או מהחיפוש ---------- */

  var highlightTimer = null;
  var highlightTimerId = null;

  /** מרכז הרחוב: הקואורדינטה השמורה, ואם חסרה — ממוצע הנקודות בקווים */
  function streetCenter(street) {
    if (isFinite(street.lat) && isFinite(street.lng)) return [street.lat, street.lng];

    var sumLat = 0;
    var sumLng = 0;
    var count = 0;
    (street.paths || []).forEach(function (line) {
      line.forEach(function (point) {
        if (isFinite(point[0]) && isFinite(point[1])) {
          sumLat += point[0];
          sumLng += point[1];
          count += 1;
        }
      });
    });
    if (!count) return null;
    return [sumLat / count, sumLng / count];
  }

  function paintHighlight(id, active) {
    var layers = layerById[id];
    if (!layers) return;
    var meta = metaById[id] || { hasPaths: true };
    layers.forEach(function (layer) {
      if (!layer.setStyle) return;
      layer.setStyle(active ? { weight: 9, opacity: 1 } : styleFor(isVisited(id), meta.hasPaths, meta.area));
    });
  }

  function prefersReducedMotion() {
    return Boolean(
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  /* Give the map's right-side rail room without recreating or resizing Leaflet. */
  /** On a phone the rail is a bottom sheet, not a side drawer: it hides map height, not width. */
  function railIsBottomSheet() {
    return !!(el.canvas && phoneScreen && phoneScreen.matches);
  }
  function railMapInset() {
    var rail = document.getElementById('rail');
    if (!rail || rail.classList.contains('is-closed') || !el.canvas) return 0;
    if (railIsBottomSheet()) return 0;
    /* The rail's width may still be animating when map navigation begins. */
    if (rail.dataset.sheet === 'collapsed' && window.matchMedia && window.matchMedia('(max-width: 900px)').matches) return 84;
    var railRect = rail.getBoundingClientRect();
    var mapRect = el.canvas.getBoundingClientRect();
    if (railRect.right <= mapRect.left || railRect.left >= mapRect.right || railRect.bottom <= mapRect.top || railRect.top >= mapRect.bottom) return 0;
    return Math.min(mapRect.width * 0.65, Math.max(0, mapRect.right - railRect.left));
  }
  /* How much of the map height the open bottom sheet hides. */
  function railMapBottomInset() {
    var rail = document.getElementById('rail');
    if (!rail || rail.classList.contains('is-closed') || !el.canvas || !railIsBottomSheet()) return 0;
    var railRect = rail.getBoundingClientRect();
    var mapRect = el.canvas.getBoundingClientRect();
    if (railRect.top >= mapRect.bottom || railRect.bottom <= mapRect.top) return 0;
    return Math.min(mapRect.height * 0.75, Math.max(0, mapRect.bottom - Math.max(railRect.top, mapRect.top)));
  }
  /* כמה מגובה המפה מסתיר סרגל הכלים הצף בראש המסך. */
  function mapTopInset() {
    if (!el.canvas) return 0;
    var toolbar = document.querySelector('.topbar');
    if (!toolbar) return 0;
    var mapRect = el.canvas.getBoundingClientRect();
    return Math.max(0, Math.min(mapRect.height, toolbar.getBoundingClientRect().bottom - mapRect.top));
  }

  var areaHighlightTimer = null;
  var areaHighlightIds = [];

  /** הדגשת שכונה עדינה: קווי השכונה ל-weight 7/opacity 1, והחזרה אחרי ~3 שניות */
  function paintAreaHighlight(ids, active) {
    ids.forEach(function (id) {
      var layers = layerById[id];
      if (!layers) return;
      var meta = metaById[id];
      if (!meta) return;
      layers.forEach(function (layer) {
        if (!layer.setStyle) return;
        layer.setStyle(active ? { weight: 7, opacity: 1 } : styleFor(isVisited(id), meta.hasPaths, meta.area));
      });
    });
  }

  /** השתקת הדגשת שכונה פעילה (מעבר לרחוב/לשכונה אחרת צריך לנצח) */
  function cancelAreaHighlight() {
    if (areaHighlightTimer) {
      window.clearTimeout(areaHighlightTimer);
      areaHighlightTimer = null;
    }
    if (areaHighlightIds.length) {
      paintAreaHighlight(areaHighlightIds, false);
      areaHighlightIds = [];
    }
  }

  /**
   * מפת השכונה: מרכז התצוגה על גיאומטריית כל הרחובות שבשכונה.
   * maxZoom: 16 — שכונה גדולה לא מתקרבת מדי, שכונה קטנה לא מגיעה לזום 17.
   * מחזיר false אם אין רחובות לשכונה או שהמפה עדיין לא זמינה.
   */
  function zoomToArea(area) {
    if (mode === "fallback") {
      var fallbackArea = F.proj.filter(function (street) { return (street.area || "אחר") === (area || "אחר"); });
      var fallbackBounds = bboxOfAll(fallbackArea);
      if (!fallbackBounds) return false;
      fitFallbackView(fallbackBounds, 16);
      F.view.x += railMapInset() / (2 * F.view.scale);
      F.view.y += railMapBottomInset() / (2 * F.view.scale);
      clampView();
      requestFallbackDraw();
      return true;
    }
    if (mode !== "leaflet" || !map) return false;

    var target = typeof area === "string" && area ? area : "אחר";
    var ids = [];
    var points = [];

    streetsCache.forEach(function (street) {
      if ((street.area || "אחר") !== target) return;
      ids.push(street.id);
      (street.paths || []).forEach(function (polyline) {
        polyline.forEach(function (point) {
          if (isFinite(point[0]) && isFinite(point[1])) points.push([point[0], point[1]]);
        });
      });
      var center = streetCenter(street);
      if (center) points.push(center);
    });

    if (ids.length === 0 || points.length === 0) return false;

    var bounds = window.L.latLngBounds(points);
    if (!bounds || typeof bounds.isValid !== "function" || !bounds.isValid()) return false;

    var reduce = prefersReducedMotion();
    map.fitBounds(bounds.pad(0.08), {
      maxZoom: 16, animate: !reduce,
      paddingTopLeft: [24, 90], paddingBottomRight: [Math.round(railMapInset()) + 24, Math.round(railMapBottomInset()) + 24]
    });

    cancelAreaHighlight();
    areaHighlightIds = ids;
    areaHighlightTimer = window.setTimeout(function () {
      paintAreaHighlight(ids, true);
      areaHighlightTimer = window.setTimeout(function () {
        paintAreaHighlight(ids, false);
        if (areaHighlightTimer) {
          window.clearTimeout(areaHighlightTimer);
          areaHighlightTimer = null;
        }
      }, 3000);
    }, reduce ? 0 : 700);

    return true;
  }

  /**
   * מקפיץ את המפה לרחוב ומדגיש אותו לכמה שניות במסלול Leaflet.
   * options.openCard — פותח גם את כרטיס הרחוב ברשימה, בדיוק כמו לחיצה על הרחוב במפה,
   * כך שבחירה מהרשימה לא משאירה את המשתמש בלי פרטי הרחוב.
   */
  function zoomToStreet(id, zoom, options) {
    var openCard = !!(options && options.openCard);
    if (mode === "fallback") {
      var fallbackStreet = F.proj.filter(function (street) { return street.id === id; })[0];
      if (!fallbackStreet) return false;
      fitFallbackView(fallbackStreet.bbox, 17);
      F.view.x += railMapInset() / (2 * F.view.scale);
      /* מרכזים את הרחוב בחלק המפה שרואים: מתחת לסרגל העליון ומעל המגירה התחתונה. */
      F.view.y += (railMapBottomInset() - mapTopInset()) / (2 * F.view.scale);
      clampView();
      requestFallbackDraw();
      if (openCard) selectStreetCard(findSelectedStreet(id), false);
      return true;
    }
    if (mode !== "leaflet" || !map) return false;

    var street = cachedStreetById(id);
    if (!street) return false;

    var center = streetCenter(street);
    if (!center) return false;

    if (!layerById[id]) mountLeafletStreet(street, isVisited(id));

    var targetZoom = Math.max(2, Math.min(19, Number(zoom) || 16));
    var reduce = prefersReducedMotion();

    var projectedCenter = map.project(center, targetZoom);
    var visibleCenter = map.unproject(projectedCenter.add([railMapInset() / 2, (railMapBottomInset() - mapTopInset()) / 2]), targetZoom);
    map.flyTo(visibleCenter, targetZoom, { animate: !reduce, duration: 0.75 });
    if (openCard) selectStreetCard(street, false);

    // ניווט לרחוב גובר על הדגשת שכונה שטרם הוחזרה
    cancelAreaHighlight();

    if (highlightTimer) window.clearTimeout(highlightTimer);
    if (highlightTimerId && highlightTimerId !== id) paintHighlight(highlightTimerId, !!(selectedCard && selectedCard.id === highlightTimerId));
    highlightTimerId = id;
    highlightTimer = window.setTimeout(function () {
      paintHighlight(id, true);
      highlightTimer = window.setTimeout(function () {
        paintHighlight(id, !!(selectedCard && selectedCard.id === id));
        highlightTimer = null;
        highlightTimerId = null;
      }, 2600);
    }, reduce ? 0 : 700);

    return true;
  }

  function updateLeafletStreet(id, visited) {
    var layers = layerById[id];
    var meta = metaById[id];

    if (!layers || !meta) {
      // LOD: בזום נמוך השכבות לא נבנו; רחוב שסומן כעת צריך לעלות על המפה מיד,
      // בלי drawLeaflet() מלא — רק הרחוב שהשתנה.
      if (visited) {
        var street = cachedStreetById(id);
        if (street) mountLeafletStreet(street, true);
      }
      return;
    }

    var style = styleFor(visited, meta.hasPaths, meta.area);
    layers.forEach(function (layer) {
      layer.setStyle(style);
      if (typeof layer.setRadius === "function") layer.setRadius(style.radius);
    });
  }

  function onLeafletZoomEnd() {
    var showAll = shouldShowAll();
    // גם כש-LOD לא השתנה, חציית סף "רחוב ראשי" דורשת סדר ציור אחר
    if (showAll !== lodAllMode || usesMainStreetPriority() !== mainPriorityMode) drawLeaflet();
  }

  function onTileError() {
    if (networkOff || tilesBlocked || switchBusy) return;
    tileErrors += 1;
    if (tileErrors >= TILE_ERROR_THRESHOLD && !tileBannerShown) {
      tileBannerShown = true;
      showBanner("אריחי המפה לא נטענו לאחרונה — מוצגים רק קווי הרחובות שלנו, על רקע ריק.", "tileerror");
      // אולי זו דווקא החסימה השקטה (HTTP 200 עם תמונת שגיאה) — probe מרכב ומשדרג
      probeTiles();
    }
  }

  function placeMapCredits() {
    var sourceLinks = document.getElementById("map-source-links");
    if (!phoneScreen || !sourceLinks || !map.attributionControl) return;
    var credits = map.attributionControl.getContainer();
    var mapCorner = credits.parentNode;

    // Move the live control so Leaflet keeps the links in sync with the active tile layer.
    function place() {
      var parent = phoneScreen.matches ? sourceLinks : mapCorner;
      if (credits.parentNode !== parent) parent.appendChild(credits);
    }
    place();
    phoneScreen.addListener(place);
    map.once("unload", function () { phoneScreen.removeListener(place); });
  }

  /** מתאים את המפה למידות המכל. אם הן לא השתנו אין מה לעשות: ציור מלא נוסף רק מעכב את הפתיחה. */
  function fitMapSize() {
    if (!map) return;
    var before = map.getSize();
    map.invalidateSize({ animate: false });
    if (!map.getSize().equals(before)) map.panBy([0, 0], { animate: false });
  }

  function initLeaflet() {
    ensureTileChain();
    resetTileChainState();

    map = window.L.map(el.canvas, {
      zoomControl: false,
      preferCanvas: true,
      scrollWheelZoom: true, // גלגלת מעל המפה מקרבת; Leaflet עושה preventDefault — העמוד לא נגלל
      // Leaflet 1.9: ה-tap המדומה הישן גורם התנגשויות לחיצה במובייל מודרני — אירועי מגע אמתיים בלבד;
      // גרירה ו-pinch-zoom (touchZoom, ברירת מחדל) נשארים כרגיל.
      tap: false,
      worldCopyJump: true
    });
    window.L.control.zoom({
      zoomInTitle: "התקרבות",
      zoomOutTitle: "התרחקות"
    }).addTo(map);

    // מובייל: המיכל מוקדש למחוות המפה — touch-action מונע לדפדפן לגלול העמוד בזמן
    // גרירה בתוך המפה (Leaflet מטופל בעצמו את ה-events); גלילת העמוד מחוץ למפה לא מושפעת.
    if (el.canvas.style && typeof el.canvas.style.setProperty === "function") {
      try { el.canvas.style.setProperty("touch-action", "none"); } catch (e) { /* לא קריטי */ }
    }

    // השכבה הראשונה נבחרת לפי השרשרת (file:// מדלג על OSM) ונבדקת ב-probe
    map.on("layeradd layerremove", function (event) {
      if (!(event.layer instanceof window.L.TileLayer)) return;
      el.canvas.classList.toggle("has-base-tiles", event.type === "layeradd");
      scheduleStreetStyles();
    });
    switchProvider(chainIdx, null);

    group = window.L.layerGroup().addTo(map);

    // תחום התצוגה: נקודות המרכז + כל נקודות הקווים — כולל הגיאומטריה האמתית
    var south = Infinity, west = Infinity, north = -Infinity, east = -Infinity;
    streetsCache.forEach(function (street) {
      var box = streetBounds(street);
      south = Math.min(south, box.minLat, street.lat);
      north = Math.max(north, box.maxLat, street.lat);
      west = Math.min(west, box.minLng, street.lng);
      east = Math.max(east, box.maxLng, street.lng);
    });

    var bounds = window.L.latLngBounds([south, west], [north, east]);

    if (bounds && bounds.isValid()) {
      // תצוגת פתיחה עירונית: כל ירושלים בזום 12
      map.setView(bounds.getCenter(), 12, { animate: false });
    } else {
      map.setView(CENTER, 12, { animate: false });
    }

    drawLeaflet();
    map.on("click", onLeafletStreetClick);
    map.on("popupclose", onLeafletPopupClose);
    map.on("mousemove", onLeafletMouseMove);
    map.on("mouseout", onLeafletMouseOut);
    map.on("zoomend", onLeafletZoomEnd);

    // ה-canvas נוצר לפני שהמכל קיבל מידות סופיות. invalidateSize לבדו לא מרענן
    // את שכבת ה-canvas; panBy(0,0) מאלץ רינדור מלא אחרי שהמידות התייצבו.
    window.setTimeout(fitMapSize, 0);

    // שינוי גודל מאוחר (פריסה/מובייל): ליישר את הקנבס בלי לאבד את המיקום
    if (window.ResizeObserver && el.canvas) {
      var resizeFrame = 0;
      var resizeObserver = new window.ResizeObserver(function () {
        if (!map || resizeFrame) return;
        // פריסת מובייל יכולה לשנות גובה כמה פעמים ברצף (סרגל כתובת/מקלדת).
        // מאחדים את הרענונים לפריים אחד כדי לא להרעיד את המפה בזמן גלילה.
        resizeFrame = window.requestAnimationFrame(function () {
          resizeFrame = 0;
          fitMapSize();
        });
      });
      resizeObserver.observe(el.canvas);
    }
    placeMapCredits();
    document.dispatchEvent(new CustomEvent("jlm-map-ready", { detail: { map: map } }));

    // ה-probe הראשון כבר הופעל ב-switchProvider (לפני setView — הוא קבוע על z12)
  }

  /* =========================================================
      מסלול 2: גיבוי מקומי על canvas (בלי Leaflet, בלי אריחים)
      ========================================================= */

  var F = {
    canvas: null,
    ctx: null,
    w: 0,
    h: 0,
    dpr: 1,
    view: { x: 0.5, y: 0.5, scale: 1024 }, // מרכז במרקטור נורמלי + פיקסלים ליחידת עולם
    proj: [],   // לכל רחוב: { id, name, area, hasPaths, lines:[{pts,bbox}], center:[x,y], bbox }
    minScale: 256,
    maxScale: scaleForZoom(18), // כמו הזום המרבי של ספקי האריחים — מספיק כדי להבחין בין סמטאות
    raf: 0,
    drag: null
  };

  /** פיקסלים ליחידת עולם ברמת זום של Leaflet */
  function scaleForZoom(zoom) {
    return 256 * Math.pow(2, zoom);
  }

  // הטלת Web Mercator נורמלית לריבוע [0,1]×[0,1]
  function mercX(lng) {
    return (lng + 180) / 360;
  }

  function mercY(lat) {
    var rad = (lat * Math.PI) / 180;
    var clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
    if (clamped !== lat) rad = (clamped * Math.PI) / 180;
    return (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2;
  }

  function cssColor(prop, fallback) {
    var value = "";
    if (window.getComputedStyle) {
      value = window.getComputedStyle(el.canvas).getPropertyValue(prop).trim();
    }
    return value || fallback;
  }

  function fallbackColors() {
    return {
      bg: cssColor("--stone-100", "#f5f5f4"),
      visited: paletteColors().visited,
      pending: paletteColors().pending,
      ink: cssColor("--ink", "#1c1917"),
      border: cssColor("--stone-300", "#d6d3d1")
    };
  }

  function mergeBbox(target, source) {
    if (source.minX < target.minX) target.minX = source.minX;
    if (source.minY < target.minY) target.minY = source.minY;
    if (source.maxX > target.maxX) target.maxX = source.maxX;
    if (source.maxY > target.maxY) target.maxY = source.maxY;
    return target;
  }

  function buildFallbackStreets() {
    var first = F.proj.length === 0; // רענון של רחובות קיימים לא מזיז את המפה מהמקום שבו המשתמש נמצא
    F.proj = streetsCache.map(function (street) {
      var center = [mercX(street.lng), mercY(street.lat)];
      var lines = street.paths.map(function (polyline) {
        var pts = polyline.map(function (p) {
          return [mercX(p[1]), mercY(p[0])]; // path הוא [lat,lng]
        });
        return { pts: pts, bbox: bboxOf(pts) };
      });

      var bbox = { minX: center[0], minY: center[1], maxX: center[0], maxY: center[1] };
      lines.forEach(function (line) {
        mergeBbox(bbox, line.bbox);
      });

      return {
        id: street.id,
        name: street.name,
        area: street.area,
        hasPaths: lines.length > 0,
        lines: lines,
        center: center,
        bbox: bbox,
        length: streetLength(street),
        tier: streetTier(street)
      };
    });

    var acc = first && bboxOfAll(F.proj);
    if (acc) fitFallbackView(acc);
  }

  function bboxOf(pts) {
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    pts.forEach(function (p) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    });
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  function bboxOfAll(streets) {
    if (streets.length === 0) return null;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    streets.forEach(function (street) {
      if (street.bbox.minX < minX) minX = street.bbox.minX;
      if (street.bbox.maxX > maxX) maxX = street.bbox.maxX;
      if (street.bbox.minY < minY) minY = street.bbox.minY;
      if (street.bbox.maxY > maxY) maxY = street.bbox.maxY;
    });
    return { minX: minX, minY: minY, maxX: maxX, maxY: maxY };
  }

  function fitFallbackView(bbox, maxZoom) {
    var dx = Math.max(bbox.maxX - bbox.minX, FALLBACK_MIN_SPAN);
    var dy = Math.max(bbox.maxY - bbox.minY, FALLBACK_MIN_SPAN);
    var margin = 1.25;
    var scale = Math.min(F.w / (dx * margin), F.h / (dy * margin));
    if (maxZoom) scale = Math.min(scale, scaleForZoom(maxZoom));
    F.view.x = (bbox.minX + bbox.maxX) / 2;
    F.view.y = (bbox.minY + bbox.maxY) / 2;
    setFallbackScale(scale);
  }

  function clampView() {
    if (F.view.x < 0) F.view.x = 0;
    if (F.view.x > 1) F.view.x = 1;
    if (F.view.y < 0) F.view.y = 0;
    if (F.view.y > 1) F.view.y = 1;
  }

  function setFallbackScale(scale) {
    F.view.scale = Math.max(F.minScale, Math.min(F.maxScale, scale));
  }

  /** זום סביב נקודה על המסך: נקודת העולם מתחת לסמן נשארת קבועה */
  function zoomAtFallback(px, py, factor) {
    var wx = F.view.x + (px - F.w / 2) / F.view.scale;
    var wy = F.view.y + (py - F.h / 2) / F.view.scale;
    setFallbackScale(F.view.scale * factor);
    F.view.x = wx - (px - F.w / 2) / F.view.scale;
    F.view.y = wy - (py - F.h / 2) / F.view.scale;
    clampView();
  }

  function worldToScreen(p) {
    return [
      (p[0] - F.view.x) * F.view.scale + F.w / 2,
      (p[1] - F.view.y) * F.view.scale + F.h / 2
    ];
  }

  function fallbackVisible(bbox) {
    var pad = 40 / F.view.scale; // שוליים בפיקסלים — לעובי הקו, לסימן ה-✓ ולמרחק הלחיצה
    var halfW = F.w / 2 / F.view.scale + pad;
    var halfH = F.h / 2 / F.view.scale + pad;
    return (
      bbox.maxX >= F.view.x - halfW &&
      bbox.minX <= F.view.x + halfW &&
      bbox.maxY >= F.view.y - halfH &&
      bbox.minY <= F.view.y + halfH
    );
  }

  function requestFallbackDraw() {
    if (F.raf) return;
    F.raf = window.requestAnimationFrame(function () {
      F.raf = 0;
      drawFallback();
    });
  }

  function drawFallback() {
    var ctx = F.ctx;
    if (!ctx) return;
    var colors = fallbackColors();
    var streets = F.proj;
    var any = false;

    // LOD: בזום התחלתי מרוחק וברשימות גדולות — רק מבוקרים (מחושב פעם אחת לכל ציור)
    var showAll = streets.length <= LOD_STREET_LIMIT || F.view.scale >= FALLBACK_LOD_SCALE;
    var cityScale = F.view.scale < FALLBACK_LOD_SCALE * 2;

    ctx.clearRect(0, 0, F.w, F.h);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, F.w, F.h);

    // קו מסגרת עדין סביב "העולם" כדי שיהיה ברור שאין אריחים — רק ריבוע ההטלה
    var tl = worldToScreen([0, 0]);
    var br = worldToScreen([1, 1]);
    ctx.strokeStyle = colors.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(tl[0], tl[1], br[0] - tl[0], br[1] - tl[1]);

    streets.forEach(function (street) {
      var visited = isVisited(street.id);
      if (!showAll && !visited) return;
      if (kindHidden(visited) || !fallbackVisible(street.bbox)) return;
      any = true;
      var stroke = streetStroke(visited, street.area, cityScale);

      if (street.hasPaths) {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        street.lines.forEach(function (line) {
          ctx.beginPath();
          var first = worldToScreen(line.pts[0]);
          ctx.moveTo(first[0], first[1]);
          for (var i = 1; i < line.pts.length; i += 1) {
            var p = worldToScreen(line.pts[i]);
            ctx.lineTo(p[0], p[1]);
          }
          // לא על צבע לבד: מבוקר = קו עבה; לא מבוקר = קו דק שקוף
          ctx.strokeStyle = visited ? colors.visited : colors.pending;
          ctx.lineWidth = stroke.weight;
          ctx.globalAlpha = stroke.opacity;
          ctx.stroke();
          ctx.globalAlpha = 1;
        });
        // אינדיקטור ✓ בקצה הקו האחרון — לא תלוי בצבע
        if (visited) {
          var lastLine = street.lines[street.lines.length - 1];
          var end = worldToScreen(lastLine.pts[lastLine.pts.length - 1]);
          drawCheck(ctx, end[0], end[1], colors.visited, 9);
        }
      } else {
        var pt = worldToScreen(street.center);
        var radius = visited ? 9 : 6;
        ctx.beginPath();
        ctx.arc(pt[0], pt[1], radius, 0, Math.PI * 2);
        ctx.fillStyle = visited ? colors.visited : colors.pending;
        ctx.globalAlpha = phoneScreen && phoneScreen.matches ? stroke.opacity : visited ? 0.95 : 0.5;
        ctx.fill();
        ctx.globalAlpha = 1;
        // מבוקר: תו ✓ בתוך העיגול; לא מבוקר: נקודה מסומנת
        if (visited) {
          drawCheck(ctx, pt[0], pt[1], colors.bg, 7);
        } else {
          ctx.beginPath();
          ctx.arc(pt[0], pt[1], 2, 0, Math.PI * 2);
          ctx.fillStyle = colors.ink;
          ctx.fill();
        }
      }
    });

    if (!any) {
      // כל הרחובות מחוץ למסך — אינדיקציה שהשכבה קיימת ועובדת
      ctx.fillStyle = colors.ink;
      ctx.globalAlpha = 0.35;
      ctx.font = "12px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("המפה מציגה קווי רחובות בלי אריחים — גררו או התקרבו", F.w / 2, 20);
      ctx.globalAlpha = 1;
      ctx.textAlign = "start";
    }
  }

  /** תו ✓ כציור על הקנבס — אינדיקטור שלא תלוי בצבע בלבד */
  function drawCheck(ctx, x, y, color, size) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.font = "bold " + size + "px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("✓", x, y);
    ctx.restore();
    ctx.textAlign = "start";
  }

  function resizeFallback() {
    if (!F.canvas) return;
    F.dpr = window.devicePixelRatio || 1;
    var rect = el.canvas.getBoundingClientRect();
    F.w = Math.max(rect.width, 1);
    F.h = Math.max(el.canvas.clientHeight, 1);
    F.canvas.width = Math.round(F.w * F.dpr);
    F.canvas.height = Math.round(F.h * F.dpr);
    F.canvas.style.width = F.w + "px";
    F.canvas.style.height = F.h + "px";
    if (F.ctx) F.ctx.setTransform(F.dpr, 0, 0, F.dpr, 0, 0);
    requestFallbackDraw();
  }

  function squaredSegmentDistance(px, py, ax, ay, bx, by) {
    var dx = bx - ax;
    var dy = by - ay;
    var lengthSq = dx * dx + dy * dy;
    var t = lengthSq === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / lengthSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    var cx = ax + t * dx;
    var cy = ay + t * dy;
    var ex = px - cx;
    var ey = py - cy;
    return ex * ex + ey * ey;
  }

  function squaredDistanceToStreet(street, px, py) {
    var best = Infinity;

    if (street.hasPaths) {
      street.lines.forEach(function (line) {
        for (var i = 0; i + 1 < line.pts.length; i += 1) {
          var a = worldToScreen(line.pts[i]);
          var b = worldToScreen(line.pts[i + 1]);
          var d = squaredSegmentDistance(px, py, a[0], a[1], b[0], b[1]);
          if (d < best) best = d;
        }
      });
    } else {
      var c = worldToScreen(street.center);
      var dx = c[0] - px;
      var dy = c[1] - py;
      best = dx * dx + dy * dy;
    }

    return best;
  }

  function fallbackHitTest(px, py) {
    var best = null;
    var bestDistance = Infinity;
    var bestLength = -1;
    var bestMain = null;
    var bestMainScore = Infinity;
    var bestMainLength = -1;
    var bestTiered = null;
    var bestTieredScore = Infinity;
    var bestTieredRank = 4;
    var bestTieredLength = -1;
    var tolerance = fallbackHitTolerance();
    // כמו ב-Leaflet: רק בזום עירוני ציר ראשי גובר על סמטה; מקרוב — המרחק בלבד
    var preferMain = F.view.scale < scaleForZoom(MAIN_STREET_ZOOM);

    F.proj.forEach(function (street) {
      if (kindHidden(isVisited(street.id)) || !fallbackVisible(street.bbox)) return;
      var distance = Math.sqrt(squaredDistanceToStreet(street, px, py));
      if (distance > tolerance) return;

      var better = distance < bestDistance - 0.05;
      var tied = Math.abs(distance - bestDistance) <= 0.05;
      if (better || (tied && (preferMain ? street.length > bestLength : street.length < bestLength))) {
        best = street;
        bestDistance = distance;
        bestLength = street.length;
      }

      if (!preferMain) return;

      // בזום עירוני ציר מדורג ב-OSM גובר על סמטה
      if (street.tier) {
        var tierScore = distance * (MAIN_TIER_FACTOR[street.tier] || 1);
        var tierBetter = tierScore < bestTieredScore - 0.05;
        var tierTied = Math.abs(tierScore - bestTieredScore) <= 0.05;
        var tierRanked = street.tier < bestTieredRank ||
          (street.tier === bestTieredRank && street.length > bestTieredLength);
        if (tierBetter || (tierTied && tierRanked)) {
          bestTiered = street;
          bestTieredScore = tierScore;
          bestTieredRank = street.tier;
          bestTieredLength = street.length;
        }
        return;
      }

      if (street.length >= MAIN_STREET_MIN_METERS) {
        var mainScore = distance * mainStreetScoreFactor(street.length);
        var mainBetter = mainScore < bestMainScore - 0.05;
        var mainTied = Math.abs(mainScore - bestMainScore) <= 0.05;
        if (mainBetter || (mainTied && street.length > bestMainLength)) {
          bestMain = street;
          bestMainScore = mainScore;
          bestMainLength = street.length;
        }
      }
    });

    return bestTiered || bestMain || best;
  }

  function initFallback() {
    el.canvas.classList.remove("has-base-tiles");
    palette = null;
    var cv = document.createElement("canvas");
    cv.className = "map-fallback__canvas";
    cv.setAttribute("tabindex", "0");
    cv.setAttribute("aria-label", "מפת רחובות מקומית. החצים מזיזים את המפה, פלוס ומינוס משנים זום. לחיצה על רחוב פותחת את הכרטיס שלו.");
    cv.style.position = "absolute";
    cv.style.inset = "0";
    cv.style.touchAction = "none";
    el.canvas.appendChild(cv);

    var controls = document.createElement("div");
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", "בקרי זום של המפה");
    var zoomIn = fallbackButton("התקרבות", "+");
    var zoomOut = fallbackButton("התרחקות", "−");
    var fit = fallbackButton("התאמת התצוגה לכל הרחובות", "התאם");
    controls.appendChild(zoomIn);
    controls.appendChild(zoomOut);
    controls.appendChild(fit);
    el.canvas.appendChild(controls);

    F.canvas = cv;
    F.ctx = cv.getContext("2d");

    // קודם מידות — כדי ש-fitFallbackView יחשב זום עם רוחב/גובה אמתיים, ולא עם F.w=F.h=0
    resizeFallback();
    buildFallbackStreets();
    requestFallbackDraw(); // אתחול הסדר: ציור ראשון אחרי שהפרויקציות קיימות

    // בקרי זום / התאמה
    zoomIn.addEventListener("click", function () {
      setFallbackScale(F.view.scale * 1.4);
      clampView();
      requestFallbackDraw();
    });
    zoomOut.addEventListener("click", function () {
      setFallbackScale(F.view.scale / 1.4);
      clampView();
      requestFallbackDraw();
    });
    fit.addEventListener("click", function () {
      var bbox = bboxOfAll(F.proj);
      if (bbox) fitFallbackView(bbox);
      requestFallbackDraw();
    });

    // גרירה (עכבר/מגע) — פאן במרחב ההטלה
    cv.addEventListener("pointerdown", function (event) {
      F.drag = { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false };
      if (cv.setPointerCapture) {
        try { cv.setPointerCapture(event.pointerId); } catch (e) { /* לא קריטי */ }
      }
    });
    cv.addEventListener("pointermove", function (event) {
      if (!F.drag) return;
      var dx = event.clientX - F.drag.x;
      var dy = event.clientY - F.drag.y;
      if (dx === 0 && dy === 0) return;
      if (Math.abs(event.clientX - F.drag.startX) > 8 || Math.abs(event.clientY - F.drag.startY) > 8) F.drag.moved = true;
      F.drag.x = event.clientX;
      F.drag.y = event.clientY;
      F.view.x -= dx / F.view.scale;
      F.view.y -= dy / F.view.scale;
      clampView();
      requestFallbackDraw();
    });
    cv.addEventListener("pointerup", function (event) {
      var dragged = !F.drag || F.drag.moved || Math.abs(event.clientX - F.drag.startX) > 8 || Math.abs(event.clientY - F.drag.startY) > 8;
      F.drag = null;
      if (dragged) return;

      var rect = cv.getBoundingClientRect();
      var hit = fallbackHitTest(event.clientX - rect.left, event.clientY - rect.top);
      if (!hit) return;

      // גם במצב גיבוי בחירת רחוב אינה רושמת ביקור.
      closeSelectedCard(false);
      document.dispatchEvent(new CustomEvent("jlm-map-selection"));
      openFallbackStreetCard(hit);
    });
    cv.addEventListener("pointercancel", function () {
      F.drag = null;
    });

    // גלגלת העכבר: זום סביב נקודת הסמן — האותה קפיצה (×1.4) כמו הכפתורים.
    // מוצמד ל-#map-canvas עצמו (לא רק לקנבס הפנימי) — כדי שגלגלת מעל כל שטח המפה תזוז.
    // passive:false כדי ש-preventDefault יעבוד והעמוד לא יגלול; גלגלת מחוץ למפה לא נוגעים בה.
    el.canvas.addEventListener("wheel", function (event) {
      event.preventDefault();

      var deltaY = event.deltaY || 0;
      if (event.deltaMode === 1) deltaY *= 16; // שורות → פיקסלים (Firefox)
      else if (event.deltaMode === 2) deltaY *= F.h; // עמודים → פיקסלים
      deltaY = Math.max(-400, Math.min(400, deltaY)); // הגבלת קפיצה בגלגלת חדה

      var factor = Math.pow(1.4, -deltaY / 100); // למעלה (deltaY<0) = קירוב, אותה קפיצה כמו הכפתורים
      var rect = el.canvas.getBoundingClientRect();
      zoomAtFallback(event.clientX - rect.left, event.clientY - rect.top, factor);
      requestFallbackDraw();
    }, { passive: false });

    // מקלדת: החצים = פאן, +/- = זום (תואם ל-aria-label של המיכל)
    cv.addEventListener("keydown", function (event) {
      var step = 50;
      var dx = 0;
      var dy = 0;
      if (event.key === "ArrowUp") dy = -step;
      else if (event.key === "ArrowDown") dy = step;
      else if (event.key === "ArrowLeft") dx = -step;
      else if (event.key === "ArrowRight") dx = step;
      else if (event.key === "+" || event.key === "=") {
        setFallbackScale(F.view.scale * 1.4);
        event.preventDefault();
        requestFallbackDraw();
        return;
      } else if (event.key === "-" || event.key === "_") {
        setFallbackScale(F.view.scale / 1.4);
        event.preventDefault();
        requestFallbackDraw();
        return;
      } else {
        return;
      }
      event.preventDefault();
      // חץ מזיז את התצוגה לכיוון שלו (בגרירה זה הפוך: המפה זזה עם האצבע)
      F.view.x += dx / F.view.scale;
      F.view.y += dy / F.view.scale;
      clampView();
      requestFallbackDraw();
    });

    window.addEventListener("resize", resizeFallback);
    if (typeof window.ResizeObserver === "function") {
      new window.ResizeObserver(resizeFallback).observe(el.canvas);
    }
  }

  function fallbackButton(ariaLabel, text) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "btn map-fallback__btn";
    button.setAttribute("aria-label", ariaLabel);
    button.textContent = text;
    // כפתורים קטנים מעל הקנבס — מרוכזים לפינה הפנימית של מיכל LTR
    button.style.display = "inline-flex";
    button.style.alignItems = "center";
    button.style.justifyContent = "center";
    button.style.minWidth = "2.2rem";
    button.style.padding = "0.2rem 0.45rem";
    button.style.fontSize = "0.85rem";
    return button;
  }

  /* =========================================================
      קישור ל-JLMBus ולמתג הרשת
      ========================================================= */

  function handleVisitedChange(event) {
    var detail = event.detail || {};
    var visited = Boolean(detail.visited);
    // עדכון ממוקד במופע אחד — בלי בנייה מחדש ובלי הכרזה (הרשימה כבר מכריזה)
    if (mode === "leaflet") {
      updateLeafletStreet(detail.id, visited);
      if (visited && !prefersReducedMotion()) animateVisitedStreet(detail.id);
    } else if (mode === "fallback") {
      requestFallbackDraw();
    }
    if (selectedCard && selectedCard.id === detail.id) {
      if (selectedCard.content.syncStreet) selectedCard.content.syncStreet();
      paintHighlight(detail.id, true);
    }
    if (openPopupContext && openPopupContext.id === detail.id && openPopupContext.content.syncStreet) openPopupContext.content.syncStreet();
    if (fallbackCard && fallbackCard.id === detail.id && fallbackCard.content.syncStreet) fallbackCard.content.syncStreet();
  }

  function animateVisitedStreet(id) {
    var layers = layerById[id];
    var meta = metaById[id];
    if (!layers || !meta) return;
    var started = performance.now();
    function frame(now) {
      if (mode !== "leaflet" || layerById[id] !== layers || !isVisited(id)) return;
      var progress = Math.min(1, (now - started) / 650);
      var base = styleFor(true, meta.hasPaths, meta.area);
      base.weight += Math.sin(progress * Math.PI) * 3;
      layers.forEach(function (layer) { layer.setStyle(base); });
      if (progress < 1) window.requestAnimationFrame(frame);
      else if (selectedCard && selectedCard.id === id) paintHighlight(id, true);
    }
    window.requestAnimationFrame(frame);
  }

  function handleVisitedReplace() {
    // ייבוא/איפוס/מחיקה משנים את כל המצב — בנייה מחדש של הגיאומטריה ושל השכבות
    streetsCache = geoStreets();
    if (fallbackCard) {
      var fallbackExists = API && typeof API.getStreets === 'function' && API.getStreets().some(function (street) { return street.id === fallbackCard.id; });
      if (!fallbackExists) closeFallbackStreetCard(fallbackCard.root.contains(document.activeElement));
      else if (fallbackCard.content.syncStreet) fallbackCard.content.syncStreet();
    }
    if (selectedCard) {
      var stillExists = API && typeof API.getStreets === "function" && API.getStreets().some(function (street) { return street.id === selectedCard.id; });
      if (!stillExists) closeSelectedCard(cardHost && cardHost.contains(document.activeElement));
      else if (selectedCard.content.syncStreet) selectedCard.content.syncStreet();
    }

    if (streetsCache.length === 0) {
      if (mode === "leaflet" && group) {
        if (map && map.closePopup) {
          try { map.closePopup(); } catch (error) { /* לא קריטי */ }
        }
        clearStreetLayers();
      } else if (mode === "fallback") {
        F.proj = [];
        requestFallbackDraw();
      }
      updateEmptyMessage();
      el.empty.hidden = false;
      refreshStatus();
      return;
    }

    el.empty.hidden = true;
    if (mode === "leaflet") {
      drawLeaflet();
      refreshStatus();
    } else if (mode === "fallback") {
      buildFallbackStreets();
      requestFallbackDraw();
      refreshStatus();
    } else {
      // הטעינה הראשונה הייתה ריקה (אין רחובות), ולכן המפה מעולם לא אותחלה.
      // ייבוא/הוספה החזירו רחובות — מאתחלים עכשיו במקום להשאיר מפה מתה.
      init();
    }
  }

  if (window.JLMBus) {
    window.JLMBus.addEventListener("visited-change", handleVisitedChange);
    window.JLMBus.addEventListener("visited-replace", handleVisitedReplace);
    window.JLMBus.addEventListener("streets-change", handleVisitedReplace);
  }

  el.toggle.addEventListener("click", function () {
    setNetwork(!networkOff);
  });

  function syncConnectionNotice() {
    if (!navigator.onLine) {
      autoNetworkOff = true;
      setNetwork(true);
      showBanner("אין חיבור לרשת. המפה ממשיכה להציג את קווי הרחובות שנשמרו.", "network");
    } else if (autoNetworkOff) {
      autoNetworkOff = false;
      setNetwork(false);
      showBanner("החיבור חזר. מנסים לטעון את שכבת המפה מחדש.", "plain");
    }
  }
  window.addEventListener("offline", syncConnectionNotice);
  window.addEventListener("online", syncConnectionNotice);

  /* ---------- אתחול ---------- */

  function init() {
    if (mode !== null) return;
    if (el.loading) el.loading.hidden = true;
    streetsCache = geoStreets();

    if (streetsCache.length === 0) {
      updateEmptyMessage();
      el.empty.hidden = false;
      refreshStatus();
      return;
    }

    el.empty.hidden = true;

    if (window.L && typeof window.L.map === "function") {
      mode = "leaflet";
      try {
        initLeaflet();
      } catch (error) {
        mode = null;
        fallbackAfterLeafletFailure(error);
        return;
      }
      refreshStatus();
      return;
    }

    mode = "fallback";
    try {
      initFallback();
    } catch (error) {
      mode = null;
      // כשל גיבוי עצמו: אין לנו לאן לנסות פחות — מבקשים מהמשתמש לא להיתקע
      el.empty.hidden = false;
      el.empty.textContent =
        "לא ניתן להפעיל את המפה כרגע (ספריית המפה לא נטענה וגם הרינדור המקומי נכשל). " +
        "הרשימה למטה ממשיכה לעבד כרגיל, עם כל הסימונים והנתונים שלכם.";
      return;
    }
    showBanner(
      "ספריית המפה לא נטענה (אין חיבור ל-CDN או שהוא נחסם). מוצג רינדור מקומי בלי אריחי רקע."
    );
    refreshStatus();
  }

  /**
   * כש-Leaflet קיים אבל האתחול נפל (למשל קונטיינר קטן מדי בזמן טעינה) —
   * מנסים פעם אחת נוספת, ואם לא — עוברים למסלול הגיבוי.
   */
  function fallbackAfterLeafletFailure(error) {
    if (map && typeof map.remove === "function") {
      try { map.remove(); } catch (e) { /* המיכל משוחרר מיד אחר כך */ }
      map = null;
      tiles = null;
      group = null;
    }
    /* Leaflet מסרב לבנות מפה במיכל שמסומן כתפוס — גם אם המפה הקודמת לא הושלמה */
    delete el.canvas._leaflet_id;
    if (retries < 2) {
      retries += 1;
      window.setTimeout(function () {
        if (mode !== null) return; // המפה כבר אותחלה בינתיים (למשל אחרי ייבוא)
        mode = "leaflet";
        try {
          initLeaflet();
        } catch (e) {
          retries = 2; // לא לעלות רקורסיה אינסופית
          fallbackAfterLeafletFailure(e);
          return;
        }
        refreshStatus();
      }, 300);
      return;
    }
    mode = "fallback";
    try {
      initFallback();
      showBanner("מפת Leaflet לא הופעלה (" + (error && error.message ? error.message : "שגיאה") + "). מוצג רינדור מקומי בלי אריחים.");
      refreshStatus();
    } catch (e2) {
      mode = null;
      el.empty.hidden = false;
      el.empty.textContent =
        "לא ניתן להפעיל את המפה כרגע. הרשימה למטה ממשיכה לעבוד כרגיל.";
    }
  }

  /* ===== מופע JLMMap שנחשף לדפדפן / לסביבת בדיקות ===== */

  window.JLMMap = {
    refresh: function () {
      if (mode === "leaflet") {
        streetsCache = geoStreets();
        drawLeaflet();
        refreshStatus();
      } else if (mode === "fallback") {
        streetsCache = geoStreets();
        buildFallbackStreets();
        requestFallbackDraw();
        refreshStatus();
      }
    },
    setNetwork: setNetwork,
    zoomToStreet: zoomToStreet,
    zoomToArea: zoomToArea,
    isReady: function () {
      return mode !== null;
    },
    /** מופע Leaflet לשכבות נוספות (map-tools.js, buildings.js); null במפת הגיבוי */
    leaflet: function () {
      return mode === "leaflet" ? map : null;
    },
    // חשיפה לקורא בלבד (בדיקות/אבחון) — לא משנה התנהגות
    tileProviderState: function () {
      return {
        provider: provider ? provider.id : null,
        chain: tileChain ? tileChain.map(function (p) { return p.id; }) : [],
        exhausted: Object.keys(exhausted),
        chainExhausted: chainExhausted,
        blocked: tilesBlocked,
        banner: bannerKind,
        networkOff: networkOff
      };
    }
  };

  function scheduleInit() {
    var mobile = window.matchMedia && window.matchMedia("(max-width: 620px)").matches;
    if (!mobile || !window.IntersectionObserver || !el.section) {
      init();
      return;
    }
    // המפה כבר על המסך (כמעט תמיד) — לא מחכים שהדפדפן יודיע על זה
    var place = el.section.getBoundingClientRect();
    if (place.height && place.top < window.innerHeight + 180 && place.bottom > -180) {
      init();
      return;
    }
    var observer = new window.IntersectionObserver(function (entries) {
      if (!entries.some(function (entry) { return entry.isIntersecting; })) return;
      observer.disconnect();
      init();
    }, { rootMargin: "180px 0px" });
    observer.observe(el.section);
  }

  scheduleInit();
})();
