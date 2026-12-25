/**
 * Service Worker של הכתובת הישנה, אחרי שהאתר עבר.
 *
 * מי שביקר כאן פעם מקבל את האפליקציה מהמטמון שבדפדפן שלו, ולא היה רואה שהאתר עבר.
 * הקובץ הזה מחליף את הקודם: מוחק את עותקי האפליקציה ומציג בכל כניסה את דף המעבר, גם בלי רשת.
 * היומן שמור ב-localStorage, וקובץ כזה לא יכול לגעת בו.
 */
"use strict";

const CACHE_NAME = "jlm-moved-{{EDITION}}";
const FILES = ["./index.html", "./move.css", "./move.js", "./icon-192.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(FILES.map((file) => new Request(file, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      // באותה כתובת יש עוד אתרים, ולכן מוחקים רק מטמונים של האתר הזה
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("jlm-") && key !== CACHE_NAME).map((key) => caches.delete(key))))
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== self.location.origin) return;
  const wanted = request.mode === "navigate" ? "./index.html" : request;
  event.respondWith(caches.match(wanted, { cacheName: CACHE_NAME }).then((saved) => saved || fetch(request)));
});
