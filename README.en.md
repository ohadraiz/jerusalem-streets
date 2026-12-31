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
npm test           # all automatic checks (same as npm run verify)
npm run stamp      # after changing files: the version fingerprint in sw.js
```

## Features

- **2,408 streets across 95 neighborhoods**, with coordinates and geometry.
- Search in Hebrew and English, also by keyboard only, neighborhood/status filters, and list sorting, including by distance from you or from the map center.
- Visit records with date, note, 1–5 rating, and mood.
- An interactive map showing streets and visit state, with links to Google Maps.
- Walk planning: a loop of a chosen length that returns to its start, or a route between two points. Suggestions prefer whole streets and streets you have not visited, and show distance, time, climb, descent, and an elevation line. A walk can start or end at home, at work or at any other place you saved.
- Import of a recorded track (GPX) from a watch or running app: the site suggests which streets to mark and marks only what you approve. The file is read on the device and is not sent.
- My places: mark your home, work and other places on the map, by address or by touch. The address is looked up on the device and never sent, and places are not part of the backup file.
- Fog mode: the map is covered and opens only around streets you have visited. A 3D building layer when zoomed in.
- Photo album (`gallery.html`) by street, loop, route, and day, with small photos on each street card. Stored only on the device, with ZIP backup and restore.
- Statistics, neighborhood progress and milestones, achievements, and manual neighborhood completion.
- Random street, custom streets, undoable deletion, and paginated lists.
- JSON export/import for backup or moving the journal to another device, an Excel table, and a map file (GeoJSON) of visited streets without notes or ratings.
- Light/dark theme, voice feedback, sound/vibration feedback, keyboard shortcuts, and screen-reader support.
- “Did you know?” cards with sources for 1,553 of the 2,408 streets.
- A glowing map (`constellation.html`): Jerusalem at night, with every visited street lit. A time line shows how the light spread, and there is a search and an image to share.
- Sign-in by name, on the home page and in the settings: every name has its own journal, photos, and preferences on the same device. This separates people; it does not protect the data, and there is no password.
- PWA support: after the first visit, the app and data work offline; map background tiles require a network connection.

## Street data

The dataset is in `assets/data.js` and is updated from OpenStreetMap data under the ODbL license. The current dataset is version 3, updated on December 30, 2026, based on a Geofabrik extract from October 20, 2026. Map tiles use OpenStreetMap, OpenStreetMap DE, or OpenTopoMap depending on availability. Point elevations (`assets/elev.js`), sampled on December 30, 2026 from the Copernicus DEM GLO-30 tile N31/E035, are used to compute climbs and descents in route planning.

## Privacy and backups

Visits are stored locally in the browser under `jlm-street-journal-v1`; there is no server or cross-device sync. Every additional user name has keys of its own, ending with `:user:<id>`. Use JSON export to back up or transfer the journal. Beta data is isolated under `jlm-street-journal-beta-v1`.

## Beta environment

Changes are checked first in the [beta environment](https://ohadraiz.github.io/jerusalem-streets/beta.html), never directly on the public site. `beta.html` is generated from `app.html`, and the `beta-*.html` pages from the other pages. Do not edit them by hand:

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

## Tests

`npm test` needs no installation and runs automatically on GitHub for every pushed change (`.github/workflows/checks.yml`), together with the check that the beta files match the code. The browser tests are run by hand and need Playwright and Chrome:

```bash
node tests/ui-smoke.mjs                    # opening, list, map, accessibility
node tests/ui-features.mjs                 # search, 3D, fog, GPX, exports, journal safety
node tests/walks-and-album.mjs             # walk planning and album
node tests/sw-upgrade-browser.test.cjs     # moving between releases and offline use
node tests/move-browser.test.cjs           # moving a journal to another address
```

## Project structure

```
welcome.html              landing page and explanation
app.html                  the journal
gallery.html              the album page
constellation.html        the glowing map
beta*.html, assets/beta/  the beta copy, generated automatically
versions.html             release history
receive.html              receives a journal from a former address (prepared, not in use)
assets/data.js            street dataset
assets/geo.js             street geometry
assets/elev.js            point elevations for route climbs
assets/main-streets.js    main streets, for emphasis on the map
assets/js/app.js          journal, search, filter, and statistics logic
assets/js/store.js        storage, sanitization, backup, and import/export
assets/js/user.js         separates the users of one device
assets/js/map.js          map and tile layers
assets/js/map-tools.js    map buttons: 3D, location, my places, walk, fog
assets/js/places.js       my places: storage and map pins
assets/js/places-panel.js  the places panel
assets/js/address-search.js  address search on the device
assets/js/buildings.js    3D buildings
assets/js/fog.js          fog mode
assets/js/routing.js      loops and routes on the street network
assets/js/planner.js      the walk planning panel
assets/js/gpx.js          reads a recorded track and matches it to streets
assets/js/gpx-import.js   the track import panel
assets/js/journal-extras.js  additions to the progress tab
assets/js/album.js        photo and walk storage (IndexedDB) and its backup
assets/js/dyk-facts.js    “Did you know?” cards
data/didyouknow/          facts and sources, one file per street
data/buildings/           building data, one file per map square
data/addresses.json       house numbers for address search
sw.js                     service worker and offline support
tests/                    tests
tools/                    build and check tools
docs/                     architecture, data origin, Leaflet use
```

## License and sources

Street data and geometry: © OpenStreetMap contributors, ODbL. Leaflet 1.9.4 is vendored locally under the BSD-2-Clause license. Elevations: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.
