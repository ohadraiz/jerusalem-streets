/**
 * בונה את assets/elev.js: גובה (מטרים) לכל נקודה בגיאומטריית הרחובות.
 *
 * שימוש:
 *   node tools/build-elevation.js <dem.tif> [dem נוסף...]
 *
 * הקלט: קובץ/קבצי GeoTIFF של מודל גובה פתוח, למשל Copernicus DEM GLO-30
 * (אריח N31_00_E035_00 לקובץ ה-DEM מאחת הכתובות:
 *  https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N31_00_E035_00_DEM/Copernicus_DSM_COG_10_N31_00_E035_00_DEM.tif
 *  הדגימה היא bilinear על פיקסלי DSM באורך ~30 מ' — גובה פני השטח/מבנים,
 *  לא גובה קרקע מדויק. מעוגל לעשירית מטר. המבנה ב-assets/elev.js מקביל
 *  בדיוק ל-paths ב-assets/geo.js (אותם קווים, אותן נקודות, באותו סדר),
 *  כך שצרכן עתידי (תכנון מסלולים) קורא את הגבהים לפי אותו אינדקס.
 *
 * דרישת פיתוח בלבד (האתר עצמו נשאר ללא תלויות ריצה):
 *   npm install --no-save geotiff
 *
 * ייחוס חובה בפלט ובכל תצוגה עתידית של הגבהים:
 *   © Copernicus Data Space Ecosystem (נתון פתוח וחינמי, Copernicus DEM GLO-30)
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { loadStreets } = require("./pack-geo.js");

const root = path.resolve(__dirname, "..");
const tifPaths = process.argv.slice(2);

if (tifPaths.length === 0) {
  console.error("usage: node tools/build-elevation.js <dem.tif> [more.tif ...]");
  process.exit(1);
}

async function loadTiles() {
  let GeoTIFF;
  try {
    GeoTIFF = await import("geotiff");
  } catch {
    console.error("חסרה חבילת הפיתוח geotiff — התקנה: npm install --no-save geotiff");
    process.exit(1);
  }
  const tiles = [];
  for (const tifPath of tifPaths) {
    const buf = fs.readFileSync(path.resolve(tifPath));
    const tiff = await GeoTIFF.fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    const image = await tiff.getImage();
    const raster = await image.readRasters();
    tiles.push({
      file: path.basename(tifPath),
      origin: image.getOrigin(),
      resolution: image.getResolution(),
      width: image.getWidth(),
      height: image.getHeight(),
      data: raster[0]
    });
    const t = tiles[tiles.length - 1];
    console.log("אריח:", t.file, t.width + "x" + t.height, "origin", t.origin, "res", t.resolution);
  }
  return tiles;
}

function sampleBilinear(tiles, lat, lng) {
  for (const t of tiles) {
    const fx = (lng - t.origin[0]) / t.resolution[0] - 0.5;
    const fy = (lat - t.origin[1]) / t.resolution[1] - 0.5;
    if (fx < 0 || fy < 0 || fx > t.width - 1 || fy > t.height - 1) continue;
    const x0 = Math.floor(fx), y0 = Math.floor(fy);
    const x1 = Math.min(x0 + 1, t.width - 1), y1 = Math.min(y0 + 1, t.height - 1);
    const tx = fx - x0, ty = fy - y0;
    const v00 = t.data[y0 * t.width + x0], v10 = t.data[y0 * t.width + x1];
    const v01 = t.data[y1 * t.width + x0], v11 = t.data[y1 * t.width + x1];
    const v = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
    if (!Number.isFinite(v) || v < -500 || v > 9000) throw new Error("ערך גובה חשוד " + v + " ב-" + lat + "," + lng);
    return Math.round(v * 10) / 10;
  }
  throw new Error("נקודה מחוץ לכל אריח DEM: " + lat + "," + lng);
}

(async () => {
  const tiles = await loadTiles();
  const { JLM_DATA: data, JLM_GEO: geo } = loadStreets();
  const geoById = new Map(geo.streets.map((s) => [s.id, s]));

  const elev = {};
  let points = 0, min = Infinity, max = -Infinity;
  const lines = [];
  for (const street of data.streets) {
    const g = geoById.get(street.id);
    if (!g) throw new Error("אין גיאומטריה לרחוב " + street.id);
    const sampled = (g.paths || []).map((line) =>
      line.map(([lat, lng]) => {
        const e = sampleBilinear(tiles, lat, lng);
        points += 1;
        if (e < min) min = e;
        if (e > max) max = e;
        return e;
      })
    );
    elev[street.id] = sampled;
    lines.push(JSON.stringify(street.id) + ":" + JSON.stringify(sampled));
  }

  const meta = {
    source: "Copernicus DEM GLO-30 (DSM, ~30m pixels), bilinear sampling of geo.js points",
    license: "© Copernicus Data Space Ecosystem — free and open data",
    tiles: tiles.map((t) => t.file),
    sampledAt: new Date().toISOString().slice(0, 10)
  };
  const header =
    "/**\n" +
    " * גובה במטרים לכל נקודה ב-assets/geo.js, באותו מבנה lines→points ובאותו סדר.\n" +
    " * מקור: " + meta.source + ".\n" +
    " * אריחים: " + meta.tiles.join(", ") + ".\n" +
    " * ייחוס: " + meta.license + ". נדגם: " + meta.sampledAt + ".\n" +
    " * הערה: DSM הוא גובה פני השטח (כולל מבנים) ברזולוציית ~30 מ' — מתאים להפרשי\n" +
    " * גובה יחסיים של מסלול, לא למדידת גובה מדויקת של נקודה. נוצר ב-tools/build-elevation.js.\n" +
    " */\n";
  const body =
    "window.JLM_ELEV = {" +
    JSON.stringify(meta).slice(1, -1) +
    ',"elev":{\n' +
    lines.join(",\n") +
    "\n}};\n";

  fs.writeFileSync(path.join(root, "assets/elev.js"), header + body, "utf8");
  const kb = Math.round(fs.statSync(path.join(root, "assets/elev.js")).size / 1024);
  console.log("רחובות:", data.streets.length, "נקודות:", points, "גובה מינימום/מקסימום:", min, max, "גודל:", kb + "KB");
})();
