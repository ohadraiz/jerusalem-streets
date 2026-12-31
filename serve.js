/**
 * שרת סטטי קטן לפיתוח מקומי — ללא תלויות.
 * הרצה: node serve.js  (ברירת מחדל: http://localhost:8787)
 *
 * השרת מגיש רק את מה שהאתר צריך: קריאה בלבד, בלי קבצים מוסתרים (‎.git), בלי כלים, בדיקות
 * וגיבויים, ובלי קיצורי דרך (symlink) שמובילים אל מחוץ לתיקיית הפרויקט.
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = fs.realpathSync.native(__dirname);
const PRIVATE = new Set(["tools", "tests", "backups", "node_modules"]);
const PORT = Number(process.env.PORT) || 8787;
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".xml": "application/xml; charset=utf-8"
};

/* ---------- שרת ---------- */

/** הקובץ שהכתובת מבקשת, או "" אם אסור להגיש אותו. קובץ שלא קיים זורק ENOENT. */
function allowedFile(urlPath) {
  const parts = urlPath.split(/[\\/]+/).filter(Boolean);
  if (refused(parts)) return "";
  const file = fs.realpathSync.native(path.join(ROOT, ...(parts.length ? parts : ["index.html"])));
  /* שוב, לפי השם האמיתי של הקובץ: הכתובת יכולה להשתמש בשם מקוצר או בקיצור דרך */
  return file.startsWith(ROOT + path.sep) && !refused(path.relative(ROOT, file).split(path.sep)) ? file : "";
}

function refused(parts) {
  return parts.some((part) => part.startsWith(".")) || PRIVATE.has((parts[0] || "").toLowerCase());
}

http
  .createServer((req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }

    let urlPath;
    try {
      urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
    } catch (error) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }).end("Bad request");
      return;
    }

    const notFound = () => res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found");
    let filePath;
    try {
      filePath = allowedFile(urlPath);
    } catch (error) {
      notFound();
      return;
    }
    if (!filePath) {
      res.writeHead(403).end("Forbidden");
      return;
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        notFound();
        return;
      }
      res.writeHead(200, {
        "Content-Type": TYPES[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "Cache-Control": "no-store"
      });
      res.end(data);
    });
  })
  .listen(PORT, "127.0.0.1", () => {
    console.log(`http://localhost:${PORT}`);
  });
