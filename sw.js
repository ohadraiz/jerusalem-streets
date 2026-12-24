/**
 * Service Worker — "רחובות ירושלים".
 *
 * מטרתו: לאפליקציה שעובדת גם בלי חיבור (אחרי ביקור אחד), בלי להפיך את האריחים
 * ל"מטמון אישי" — אריחי OSM לא נשמרים כאן מעבר לכותרי השרת, לפי מדיניות השימוש.
 *
 * אסטרטגיה:
 * - קבצי האפליקציה (PRECACHE): תמיד מהמטמון של הגרסה המותקנת, וכולם מאותה גרסה.
 *   גרסה חדשה יורדת ברקע ומחליפה את הקודמת רק אחרי שכל קבציה הגיעו, ולכן עדכון נראה
 *   בכניסה הבאה. בלי זה, ברשת איטית קוד חדש רץ עם קובץ ישן והשמירה נשברה.
 * - שאר הקבצים של האתר ועובדות הרחוב: קודם מהשרת, ומהמטמון אם אין רשת או שהיא איטית.
 * - בטא ו-localhost: תמיד קודם מהשרת, כדי לראות כל שינוי מיד.
 * - מגני אריחים (tile.openstreetmap.org וכו'): לא נגעים בהם בכלל — דפדפן מטמן לפי
 *   כותרי ה-HTTP של השרת, בדיוק כמו שמדיניות OSM מצפה.
 */
"use strict";

/* הסיומת היא טביעת אצבע של קובצי PRECACHE: כל שינוי בהם מחייב שם חדש, אחרת מבקרים
   יישארו עם הגרסה הישנה. tools/verify.js בודק אותה וכותב מה הערך הנכון. */
const CACHE_NAME = "jlm-shell-v9-dad78c64";

/* מעטפת האפליקציה + נתוני הרחובות והגיאומטריה — מטמונים כבר בהתקנה,
   כדי שביקור ראשון יספיק לפתיחה מלאה במצב לא מקוון */
const PRECACHE = [
  "./",
  "./index.html",
  "./app.html",
  "./welcome.html",
  "./constellation.html",
  "./assets/screenshots/rehavia-walk.webp",
  "./manifest.webmanifest",
  "./assets/css/styles.css",
  "./assets/css/landing.css",
  "./assets/css/pwa.css",
  "./assets/css/extras.css",
  "./assets/css/constellation.css",
  "./assets/js/pwa.js",
  "./assets/data.js",
  "./assets/geo.js",
  "./assets/main-streets.js",
  "./assets/js/app.js",
  "./assets/js/street-search.js",
  "./assets/js/journal-progress.js",
  "./assets/js/store.js",
  "./assets/js/street-geo.js",
  "./assets/js/prefs.js",
  "./assets/js/buildings.js",
  "./assets/js/map.js",
  "./assets/js/map-tools.js",
  "./assets/js/journal-extras.js",
  "./assets/js/ui.js",
  "./assets/js/dyk-facts.js",
  "./assets/js/constellation.js",
  "./assets/js/sw-register.js",
  "./assets/vendor/leaflet/leaflet.js",
  "./assets/vendor/leaflet/leaflet.css",
  "./assets/icons/icon-192.png",
  "./assets/icons/icon-512.png",
  /* מאגר "הידעת?" — אינדקס + קבצי העובדות, כדי שהתגליות יעבדו גם במצב לא מקוון */
  "./data/didyouknow/index.json"
];

/* קבצי העובדות עצמם (data/didyouknow/<id>.txt) — נטענים לפי ביקוש ונשמרים במטמון */
const FACT_CACHE = "jlm-facts-v1";
/* מבנים בתלת־ממד: כל אזור שנצפה נשמר, ולכן הוא מוצג אחר כך גם בלי רשת */
const BUILDING_CACHE = "jlm-buildings-v1";
const FACT_BATCH = 20;
const FACT_RETRY_MS = [1000, 3000];

/* כמה מחכים לרשת לפני שמגישים מהמטמון. אחרי בקשה אחת שנתקעה, הבקשות הבאות
   עוברות מיד למטמון לזמן קצר — אחרת כל קובץ בדף היה מחכה מחדש. */
const NETWORK_TIMEOUT_MS = 3000;
const SLOW_NETWORK_MS = 30000;
let slowNetworkUntil = 0;

const SHELL_PATHS = new Set(PRECACHE.map((file) => new URL(file, self.location.href).pathname));
const IS_LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(self.location.hostname);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      // A failed shell download must reject installation: the previous worker
      // and its offline cache remain active until a complete update is ready.
      // "reload" skips the browser's HTTP cache, which may still hold the previous release.
      .then((cache) => cache.addAll(PRECACHE.map((file) => new Request(file, { cache: "reload" }))))
      .then(() => precacheFacts())
      .then(() => self.skipWaiting())
  );
});

/**
 * מטמון קובצי העובדות של "הידעת?" בעת ההתקנה, לפי אינדקס.
 * נקרא באופן דינמי כדי שהרשימה תישאר מעודכנת גם כשמוסיפים רחובות חדשים
 * למאגר — בלי לערוך ידנית את sw.js.
 */
function precacheFacts() {
  return fetch("./data/didyouknow/index.json")
    .then((response) => (response && response.ok ? response.json() : null))
    .then((index) => {
      if (!index || !Array.isArray(index.ids) || !index.ids.length) return null;
      const files = index.ids.map((id) => "./data/didyouknow/" + id + ".txt");
      return caches.open(FACT_CACHE)
        .then((cache) => cacheFacts(cache, files).then((failed) => cacheFacts(cache, failed)));
    })
    .catch(() => null);
}

/**
 * שומר כל קובץ בנפרד, בקבוצות קטנות: כשל באחד לא מבטל את האחרים.
 * מחזיר את הקבצים שנכשלו. קבוצה שלמה שנכשלה היא כנראה ניתוק: מחכים ומנסים אותה שוב,
 * ורק אם הרשת לא חזרה עוצרים, כדי לא לעכב את ההתקנה.
 */
async function cacheFacts(cache, files) {
  const failed = [];
  for (let start = 0; start < files.length; start += FACT_BATCH) {
    const batch = files.slice(start, start + FACT_BATCH);
    let missed = await addEach(cache, batch);
    for (const delay of FACT_RETRY_MS) {
      if (missed.length < batch.length) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
      missed = await addEach(cache, batch);
    }
    failed.push(...missed);
    if (missed.length === batch.length && batch.length === FACT_BATCH) break;
  }
  return failed;
}

/** מוסיף כל קובץ בנפרד ומחזיר את אלה שנכשלו */
async function addEach(cache, files) {
  const missed = [];
  await Promise.all(files.map((file) => cache.add(file).catch(() => missed.push(file))));
  return missed;
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("jlm-shell-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // רק קבצים מאותו מקור — אריחים ו-CDN נשארים לדפדפן
  if (url.origin !== self.location.origin) return;

  const isShell = SHELL_PATHS.has(url.pathname);
  const fresh = IS_LOCAL || isBeta(request);
  if (isShell && !fresh) {
    event.respondWith(
      caches
        .match(request, { cacheName: CACHE_NAME, ignoreSearch: request.mode === "navigate" })
        .then((cached) => cached || fetch(request))
    );
    return;
  }

  const network = fetch(request)
      .then((response) => {
        slowNetworkUntil = 0;
        if (response && response.ok && response.type === "basic") {
          // קובצי הגרסה נשמרים רק בהתקנה, כולם יחד — קובץ בודד מהשרת היה מערבב גרסאות
          if (isShell) return response;
          const copy = response.clone();
          const target = isFactRequest(url) ? FACT_CACHE : isBuildingRequest(url) ? BUILDING_CACHE : CACHE_NAME;
          caches.open(target).then((cache) => cache.put(request, copy)).catch(() => {});
          return response;
        }
        // שגיאת שרת (5xx, כולל 502 מפרוקסי) — מנסים מהמטמון לפני שמחזירים אותה.
        // בניווט מתעלמים משאילתה כדי לשמור על יעד הדף גם ללא רשת.
        if (response && response.status >= 500) {
          return caches.match(request, { ignoreSearch: request.mode === "navigate" }).then((cached) => {
            if (cached) return cached;
            if (request.mode === "navigate") {
              return caches.match("./app.html").then((shell) => shell || response);
            }
            return response;
          });
        }
        return response;
      })
      .catch(() => fromCache(request));

  event.respondWith(fresh ? network : cachedIfSlow(request, network));
  // תשובה שהגיעה באיחור עדיין מעדכנת את המטמון לפעם הבאה
  event.waitUntil(network.catch(() => {}));
});

/** מחזיר את תשובת הרשת, או את העותק השמור אם הרשת לא ענתה בזמן */
function cachedIfSlow(request, network) {
  return new Promise((resolve, reject) => {
    const wait = Date.now() < slowNetworkUntil ? 0 : NETWORK_TIMEOUT_MS;
    const timer = setTimeout(() => {
      slowNetworkUntil = Date.now() + SLOW_NETWORK_MS;
      caches.match(request, { ignoreSearch: request.mode === "navigate" })
        // אין עותק שמור — אין ברירה אלא להמשיך לחכות לרשת
        .then((cached) => { if (cached) resolve(cached); })
        .catch(() => {});
    }, wait);
    network.then(
      (response) => { clearTimeout(timer); resolve(response); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

/** דף הבטא, או קובץ שדף הבטא ביקש */
function isBeta(request) {
  const page = request.mode === "navigate" ? request.url : request.referrer;
  return /\/beta\.html|[?&]beta=1/.test(page || "");
}

/** קובצי העובדות של "הידעת?" — נשמרים במטמון נפרד מהמעטפת */
function isFactRequest(url) {
  return url.pathname.indexOf("/data/didyouknow/") !== -1;
}

function isBuildingRequest(url) {
  return url.pathname.indexOf("/data/buildings/") !== -1;
}

/** מהמטמון — לניווט מחזירים את דף האפליקציה השמור */
function fromCache(request) {
  return caches.match(request, { ignoreSearch: request.mode === "navigate" }).then((cached) => {
    if (cached) return cached;
    if (request.mode === "navigate") return caches.match("./app.html");
    return Response.error();
  });
}
