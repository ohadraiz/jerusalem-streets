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
 * - עובדות "הידעת?": כ-1,500 קבצים קטנים שיורדים ברקע אחרי ההתקנה, במנות קצרות שהדף
 *   מבקש (sw-register.js). ההתקנה לא מחכה להן: הדפדפן מבטל התקנה שנמשכת יותר מ-5 דקות.
 * - שאר הקבצים של האתר ועובדות הרחוב: קודם מהשרת, ומהמטמון אם אין רשת או שהיא איטית.
 * - בטא ו-localhost: תמיד קודם מהשרת, כדי לראות כל שינוי מיד.
 * - מגני אריחים (tile.openstreetmap.org וכו'): לא נגעים בהם בכלל — דפדפן מטמן לפי
 *   כותרי ה-HTTP של השרת, בדיוק כמו שמדיניות OSM מצפה.
 */
"use strict";

/* הסיומת היא טביעת אצבע של קובצי PRECACHE: כל שינוי בהם מחייב שם חדש, אחרת מבקרים
   יישארו עם הגרסה הישנה. tools/verify.js בודק אותה וכותב מה הערך הנכון. */
const CACHE_NAME = "jlm-shell-v9-4e529016";

/* מעטפת האפליקציה + נתוני הרחובות והגיאומטריה — מטמונים כבר בהתקנה,
   כדי שביקור ראשון יספיק לפתיחה מלאה במצב לא מקוון */
const PRECACHE = [
  "./",
  "./index.html",
  "./app.html",
  "./welcome.html",
  "./constellation.html",
  "./gallery.html",
  "./assets/screenshots/rehavia-walk.webp",
  "./manifest.webmanifest",
  "./assets/css/base.css",
  "./assets/css/styles.css",
  "./assets/css/landing.css",
  "./assets/css/pwa.css",
  "./assets/css/extras.css",
  "./assets/css/users.css",
  "./assets/css/photos.css",
  "./assets/css/gallery.css",
  "./assets/css/constellation.css",
  "./assets/js/pwa.js",
  "./assets/data.js",
  "./assets/geo.js",
  "./assets/elev.js",
  "./assets/main-streets.js",
  "./assets/js/app.js",
  "./assets/js/street-search.js",
  "./assets/js/journal-progress.js",
  "./assets/js/user.js",
  "./assets/js/user-panel.js",
  "./assets/js/store.js",
  "./assets/js/street-geo.js",
  "./assets/js/routing.js",
  "./assets/js/planner.js",
  "./assets/js/trip-view.js",
  "./assets/js/album.js",
  "./assets/js/photo-viewer.js",
  "./assets/js/gallery.js",
  "./assets/js/prefs.js",
  "./assets/js/buildings.js",
  "./assets/js/fog.js",
  "./assets/js/places.js",
  "./assets/js/places-panel.js",
  "./assets/js/address-search.js",
  "./assets/js/gpx.js",
  "./assets/js/gpx-import.js",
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
  /* מאגר "הידעת?" — האינדקס בלבד; קובצי העובדות יורדים ברקע (saveFacts) */
  "./data/didyouknow/index.json"
];

/* קבצי העובדות עצמם (data/didyouknow/<id>.txt) — נשמרים ברקע, וגם כשפותחים אותם */
const FACT_CACHE = "jlm-facts-v1";
/* טביעת אצבע של כל קובצי העובדות: שינוי בהם מוריד אותם מחדש. tools/verify.js בודק וכותב את הערך הנכון. */
const FACTS_EDITION = "46e3ec65";
const FACT_INDEX = "./data/didyouknow/index.json";
/* מה עוד לא ירד במהדורה הזאת, כדי שביקור הבא ימשיך מאותו מקום */
const FACT_PROGRESS = "./data/didyouknow/progress.json";
/* מבנים בתלת־ממד: כל אזור שנצפה נשמר, ולכן הוא מוצג אחר כך גם בלי רשת */
const BUILDING_CACHE = "jlm-buildings-v1";
const FACT_BATCH = 20;
const FACT_RETRY_MS = [1000, 3000];
const FACT_RUN_MS = 45000;
const FACT_TIMEOUT_MS = 20000;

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
      .then(() => self.skipWaiting())
  );
});

/* הדף מבקש מנה, ומבקש שוב כל עוד נשאר מה להוריד. שתי לשוניות מקבלות את אותה מנה. */
let factRun = null;
self.addEventListener("message", (event) => {
  if (!event.data || event.data.type !== "save-facts") return;
  const reply = event.ports && event.ports[0];
  factRun = factRun || saveFacts().catch(() => null).then((left) => { factRun = null; return left; });
  event.waitUntil(factRun.then((left) => { if (reply) reply.postMessage({ left }); }));
});

/**
 * שומר מנה של קובצי "הידעת?" ומחזיר כמה עוד נשארו.
 * כשל בקובץ אחד לא מבטל את האחרים: הוא חוזר לסוף התור. קבוצה שלמה שנכשלה היא כנראה
 * ניתוק: מחכים ומנסים שוב, ואם הרשת לא חזרה ממשיכים בביקור הבא.
 */
async function saveFacts() {
  const listed = await caches.match(FACT_INDEX, { cacheName: CACHE_NAME });
  const index = listed ? await listed.json() : null;
  if (!index || !Array.isArray(index.ids)) return 0;

  const cache = await caches.open(FACT_CACHE);
  const noted = await cache.match(FACT_PROGRESS);
  const progress = noted ? await noted.json() : {};
  let left = progress.edition === FACTS_EDITION ? progress.left : index.ids;

  const until = Date.now() + FACT_RUN_MS;
  // גרסה חדשה שמחכה להתחיל קודמת לעובדות: היא תמשיך את ההורדה בעצמה
  while (left.length && Date.now() < until && !(self.registration && self.registration.waiting)) {
    const batch = left.slice(0, FACT_BATCH);
    let missed = await addEach(cache, batch);
    for (const delay of FACT_RETRY_MS) {
      if (missed.length < batch.length) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
      missed = await addEach(cache, batch);
    }
    if (missed.length === batch.length) break;
    left = left.slice(batch.length).concat(missed);
    await cache.put(FACT_PROGRESS, new Response(JSON.stringify({ edition: FACTS_EDITION, left })));
  }
  return left.length;
}

/** מוריד כל עובדה בנפרד ומחזיר את המזהים שנכשלו. קובץ שנתקע נחשב לכשל. */
async function addEach(cache, ids) {
  const missed = [];
  await Promise.all(ids.map((id) => {
    const options = { cache: "no-cache" };
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) options.signal = AbortSignal.timeout(FACT_TIMEOUT_MS);
    return cache.add(new Request("./data/didyouknow/" + id + ".txt", options)).catch(() => missed.push(id));
  }));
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
  return /\/beta(-[a-z]+)?\.html|[?&]beta=1/.test(page || "");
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
