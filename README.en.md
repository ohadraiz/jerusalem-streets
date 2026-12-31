# Jerusalem Streets — Walking Journal

**Hebrew version: [README.md](README.md)**

A free Hebrew-first, RTL walking journal for Jerusalem: mark streets you have visited, add a date, note and rating, and track progress by neighborhood — with no account or server.

## Use it

**Live site:** [ohadraiz.github.io/jerusalem-streets](https://ohadraiz.github.io/jerusalem-streets/)

- [Landing page](https://ohadraiz.github.io/jerusalem-streets/welcome.html)
- [Journal](https://ohadraiz.github.io/jerusalem-streets/app.html)

You can also open `app.html` directly in a browser. There is no install, build step or external dependency: Leaflet and the application files are vendored locally. The local server is only needed for development and checks:

```bash
npm start          # http://localhost:8787
npm test           # storage-layer tests
npm run verify     # structure and integrity checks
```

## Features

- **2,408 streets across 95 neighborhoods**, with coordinates and geometry.
- Hebrew search, neighborhood/status filters, and list sorting.
- Visit records with date, note, 1–5 rating, and mood.
- An interactive map showing streets and visit state, with links to Google Maps.
- Walk planning: a loop of a chosen length that returns to its start, or a route between two points. Suggestions prefer whole streets and streets you have not visited, and show distance, time, climb, descent, and an elevation line.
- Photo album (`gallery.html`) by street, loop, route, and day, with small photos on each street card. Stored only on the device, with ZIP backup and restore.
- Statistics, neighborhood progress, achievements, and manual neighborhood completion.
- Random street, custom streets, undoable deletion, and paginated lists.
- JSON export/import for backup or moving the journal to another device.
- Light/dark theme, voice feedback, sound/vibration feedback, keyboard shortcuts, and screen-reader support.
- A “Did you know?” fact-card collection about streets and neighborhoods.
- PWA support: after the first visit, the app and data work offline; map background tiles require a network connection.

## Street data

The dataset is in `assets/data.js` and is updated from OpenStreetMap data under the ODbL license. The current dataset is version 3, updated on December 30, 2026, based on a Geofabrik extract from October 20, 2026. Map tiles use OpenStreetMap, OpenStreetMap DE, or OpenTopoMap depending on availability. Point elevations (`assets/elev.js`), sampled on December 30, 2026 from the Copernicus DEM GLO-30 tile N31/E035, are used to compute climbs and descents in route planning.

## Privacy and backups

Visits are stored locally in the browser under `jlm-street-journal-v1`; there is no account or cross-device sync. Use JSON export to back up or transfer the journal. Beta data is isolated under `jlm-street-journal-beta-v1`.

## Beta environment

Changes are checked first in the [beta environment](https://ohadraiz.github.io/jerusalem-streets/beta.html), never directly on the public site. `beta.html` is generated from `app.html` and must not be edited by hand:

```bash
node tools/make-beta.js
node tools/make-beta.js --check
```

## Workflow architecture

- `build` is the primary implementation role and handles research, testing, documentation, and integration directly.
- `review` is an independent, read-only reviewer with a defined scope.
- `gabbai` performs release operations only, after explicit approval for the specific action.
- Domain expertise is loaded on demand as hats from `docs/agents/HATS.md` (kept locally only); hats are not additional agents.

Decision history, task history, and research material are kept locally and are not part of the public repository.

## Project structure

```
welcome.html          landing page and explanation
app.html              the journal
assets/data.js        street dataset
assets/js/app.js         journal, search, filter, and statistics logic
assets/js/map.js         map and tile layers
assets/js/routing.js     loops and routes on the street network
assets/js/planner.js     the walk planning panel
assets/js/album.js       photo and walk storage (IndexedDB) and its backup
gallery.html          the album page
assets/js/store.js       storage, sanitization, backup, and import/export
assets/geo.js         street geometry
assets/elev.js        point elevations for route climbs
assets/js/dyk-facts.js   “Did you know?” cards
sw.js                 service worker and offline support
tests/store.test.js   storage-layer tests
tools/verify.js       project checks
```

## License and sources

Street data and geometry: © OpenStreetMap contributors, ODbL. Leaflet 1.9.4 is vendored locally under the BSD-2-Clause license. Elevations: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.
