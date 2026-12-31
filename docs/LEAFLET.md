# Leaflet: version and internal functions in use

Version checked: 1.9.4

Leaflet is kept in `assets/vendor/leaflet/` and is not an npm dependency. The map relies on functions that Leaflet does not document (their names start with `_`), so an upgrade can break the street layer without an error message. `tools/verify.js` compares the version in the file with the line above and fails when they differ.

## Where internal functions are used

| Place | Internal name | What for | Public alternative |
|---|---|---|---|
| `map.js`, `StreetLine` | `_initPath`, `_addPath`, `_removePath` of `L.Canvas` | Adds a street to the shared canvas and removes it | `L.polyline(…).addTo(map)`. It was replaced on purpose: about 2,400 polylines slowed the opening of the map |
| `map.js`, `StreetLine.setStyle` | `_requestRedraw` | Redraws only the area of one street | `layer.setStyle()` of `L.polyline` |
| `map.js`, `StreetLine._updatePath` | `_drawing`, `_bounds`, `_ctx`, `_fillStroke` | Draws the line, and skips streets outside the screen | None for a custom shape |
| `map.js`, methods Leaflet calls | `_reset`, `_update`, `_project`, `_updatePath`, `_pxBounds` | The names `L.Canvas` expects from every layer it draws | None for a custom shape |
| `map.js`, `fallbackAfterLeafletFailure` | `_leaflet_id` on the map element | Lets Leaflet build the map again after a failed start | `map.remove()`, when the map object was created |
| `map-tools.js`, `addScale` | `_updateMetric`, `_getRoundNum`, `_updateScale`, `_mScale` of `L.Control.Scale` | Scale bar with Hebrew units | A scale control of our own |

`buildings.js`, `fog.js`, `planner.js`, `gpx-import.js`, `trip-view.js` and `constellation.js` use only documented functions.

## Upgrading

1. Replace the files in `assets/vendor/leaflet/` and check each name in the table in the new source.
2. Update the version line at the top of this file, then run `npm run stamp` and `npm test`.
3. Run `node tests/ui-smoke.mjs` and `node tests/ui-features.mjs`. The scenario "streets and scale are drawn" checks that street lines reach the canvas, change when a visit is marked, and that the scale shows Hebrew units.
4. Look at the map on a computer and on a phone: zoom, drag, mark a visit, 3D buildings, fog.
