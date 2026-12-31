# Repository Architecture

This guide describes the current static application, data ownership, development workflow, and boundaries for future cleanup. It does not authorize a deployment, migration, or deletion.

## Current shape

```text
root                     Stable website routes, hosting metadata, and serve.js
assets/css/              Application and landing-page styles
assets/js/               Application JavaScript and beta helper
assets/                  Generated data and the icons, screenshots, and vendor folders
assets/beta/             Generated isolated beta copies; do not edit by hand
data/didyouknow/         Runtime fact index and per-street fact/citation files
data/buildings/          Generated 3D building tiles (tools/build-buildings.js)
data/research/           Fact research inputs, candidates, reviews, and progress (local only)
tools/                   Validation, data/fact builders, and beta tools
tests/                   Read-only automated tests
.github/workflows/        Automatic checks on GitHub (checks.yml)
docs/                    Guides; agent workflow, research, and historical records are local only
.opencode/               Active build, review, and gabbai agent configuration (local only)
internal/                Internal dashboards and their entry page (local only)
backups/                 Local recovery copies; ignored by Git and never auto-cleaned
```

The application is deliberately static and dependency-light. `package.json` has no runtime dependencies or lockfile; Node is used for local tools and tests. Do not introduce a bundler, framework, database, or new package without a concrete need.

## Routes and runtime

- `/` serves `index.html`. Normal visitors go to `welcome.html`; installed standalone PWA launches go to `app.html`. Query strings and fragments are retained.
- `welcome.html` is the public landing page. `app.html` is the interactive journal and remains the installed-app URL.
- `beta.html` is generated from `app.html`, and `beta-welcome.html`, `beta-constellation.html` and `beta-gallery.html` from the pages they are named after; their code copies live under `assets/beta/`, and the journal's storage key is `jlm-street-journal-beta-v1`. The beta pages link to each other with `?beta=1`, which the service worker of every published version recognises.
- `constellation.html` is the glowing map: a read-only view of the journal. `constellation.js` draws all streets on one canvas over darkened OpenStreetMap tiles, from paths prepared once, so moving and zooming only change the scale. The time line lights the visits in the order of their dates; visits without a date are lit from the start. The example for an empty journal is never saved.
- The service worker rejects an update if the application shell cannot be cached completely. The previous worker and shell remain available. Installation waits only for the shell: Chrome cancels an installation that takes over 5 minutes, and the ~1,550 fact files can take longer. After activation, `sw-register.js` asks the worker to save the facts in short runs; progress is kept in the facts cache, so a later visit continues, and a changed `FACTS_EDITION` in `sw.js` downloads them again (`npm run stamp` writes it). Activation removes only old `jlm-shell-*` caches.
- On the public site, every file listed in `PRECACHE` is served from the installed version, never one by one from the server, so a visit cannot mix two releases. A new release downloads in the background and appears on the next visit. The beta pages and localhost always ask the server first.
- `CACHE_NAME` in `sw.js` ends with a fingerprint of the `PRECACHE` files. After changing any of them, run `npm run stamp`, which writes this fingerprint and `FACTS_EDITION`; `npm test` fails until it is done. Without a new name, returning visitors stay on the old version.
- `assets/js/buildings.js` draws the 3D building layer on its own canvas between the map tiles and the street lines, from zoom 16. It reads `data/buildings/<x>_<y>.json` (zoom-15 tiles built from OpenStreetMap by `tools/build-buildings.js`). Only about 2% of the buildings have a height in OpenStreetMap; the rest are estimated, and the map says so whenever buildings are shown. Viewed tiles are kept in the `jlm-buildings-v1` cache.
- `assets/js/map-tools.js` holds the map buttons, location, the entry to walk planning, and street-card extras; `assets/js/journal-extras.js` holds the progress-tab additions. Both reach the journal only through `JLMAPI` and `JLMBus`. The user's location stays in page memory and is never stored, not even as the last map position. A walk can start or end at a saved place: `planner.js` reads them through its kit, and a saved trip keeps only the route, never the name or id of the place.
- `assets/js/fog.js` covers the map with a dark layer that is cut open around visited streets. It is display only, sits between the buildings and the street lines, and is off by default (`fog` in the display preferences). `JLMMapTools.origin()` gives the "nearby" sort its starting point: the user's location while it is shown, otherwise the center of the visible map. It is measured once per choice, so the list does not move while the map is dragged.
- `assets/js/places.js` keeps the places a user marked (home, work and others) under `jlm-street-journal-places-v1` (`jlm-street-journal-beta-places-v1` in beta), per user, and draws their pins. They are apart from the journal and are deliberately left out of the backup file, every export, and `tools/move-address.js`: a home address should not leave the device inside a file that is passed on. `places-panel.js` (the list and the form) and `address-search.js` load on first use from `<template id="places-scripts">`. While the form is open, `JLMMapTools.picking()` is true and a touch on the map chooses the spot instead of opening a street card.
- Address search runs on the device: streets come from the journal's dataset and house numbers from `data/addresses.json` (built by `tools/build-addresses.js` from OpenStreetMap, 21,401 numbers on 1,368 of the 2,408 streets, fetched on first use). A number that is not listed is never guessed silently: the result names the closest listed number, or says that the pin is in the middle of the street.
- Importing a recorded walk (GPX) loads on first use from `<template id="gpx-scripts">`. `gpx.js` is a pure module: it reads the track and returns the part of each street that was walked, counting only points within 25 m that also move in the street's direction. `gpx-import.js` shows the suggestions. Marking goes through the event `jlm-mark-walk` to `app.js`, as one save with one undo. The file is never stored or sent.
- `assets/js/dyk-facts.js` turns a source into a link only when it starts with `https://`; `tools/verify.js` checks this in the fact files too.
- Walk planning loads only when the tool is first opened: the files in `<template id="planner-scripts">` in `app.html`. `routing.js` is a pure module (no DOM): it builds the network from `geo.js` and `elev.js`, finds each street's longest end-to-end line ("spine"), and assembles loops and routes from whole streets. `planner.js` is the panel and the map drawing; `trip-view.js` shows a planned or saved walk and is shared with the gallery.
- `assets/js/album.js` keeps photos and saved walks in IndexedDB `jlm-album-v1` (`jlm-album-beta-v1` in beta), apart from the journal, which it never changes. Photos are redrawn smaller, which also removes the camera's location details. The journal's export does not include them; the album has its own ZIP backup. `photo-viewer.js` shows photos in the street card and the enlarged view. `gallery.html` is the album page, and `gallery.html?beta=1` reads the beta album. Moving the site to another address (`tools/move-address.js`) does not carry the album over.
- `assets/js/user.js` separates several people on one device. It loads before `store.js`, `prefs.js`, `album.js` and `constellation.js`, which ask it for their storage name. The names are in `jlm-users-v1` (`jlm-users-beta-v1` in beta). The journal that existed before names has an empty user id and keeps its keys unchanged, so nothing is ever copied or moved; everyone else's keys and album database end with `:user:<id>`. A page keeps the user it was opened with and reloads when another tab switches. This is separation, not protection: there is no password and no server, and anyone holding the device can switch. `user-panel.js` draws the sign-in box on the landing page and at the top of the settings.
- `assets/js/prefs.js` keeps small display preferences under `jlm-street-journal-prefs-v1` (`jlm-street-journal-beta-prefs-v1` in beta), apart from the journal and its backup file.
- `versions.html` is a manually maintained history page. `internal/` contains local-only dashboards, not application runtime.
- The manifest retains `id` and `scope` `./`, with `start_url` `./app.html`. `sw.js` precaches the application shell and runtime data, handles offline navigation, and keeps facts in a separate cache. Map tiles are network-fetched and are not part of the application cache. Note: `assets/js/map.js` currently defines OpenStreetMap, OpenStreetMap DE, and OpenTopoMap endpoints, while `AGENTS.md` approves OpenStreetMap as the only tile/data source. Resolve that policy mismatch separately; this audit does not change tile behavior.
- `assets/js/store.js` owns browser persistence and backup import/export. Production storage is `jlm-street-journal-v1`; do not change its schema, key, or stable street IDs without explicit approval.
- `store.js` shows a journal whose `schema` is newer than the page knows (an old tab after an update) but never writes over it. Only an import or a reset approved by the user replaces it, after a safety copy.
- Beside the journal, `store.js` keeps `jlm-street-journal-changes-v1` (`jlm-street-journal-beta-changes-v1` in beta): when each visit, custom street, deleted street and manual completion last changed, or was removed. It prepares for syncing two devices; nothing reads it yet and nothing is sent anywhere. Each entry is `[time, fingerprint]`, or `[time]` once removed; time `0` means the item was there before the record began. Every save compares the whole journal with the record, so changes made by an older version are found too. A missing or damaged journal restarts the record instead of marking everything as removed. The journal from before the first record is kept once under `jlm-street-journal-v1:before-changes`. If storage is full, both are dropped so the journal can be saved. Neither is part of the exported backup file.

## Loading order

Opening speed depends on these; keep them when adding files or styles.

- `app.html` loads the list's files first. The map's files wait in `<template id="map-scripts">` and start downloading only after the list's files arrived, in the order written there; `jlm-scripts-ready` fires on `document` when the last one ran. When the service worker already controls the page they are preloaded at once.
- `ui.js` fires `jlm-ui-ready`, and `app.js` then draws the list. The closed tabs' content and the search index are built in the first idle moment.
- `assets/css/base.css` holds the colors and basic rules shared by the landing page and the journal. The landing page does not load `styles.css`. After its own load it prefetches the journal's files, unless data saving is on or the connection is 3G or slower.
- `map.js` draws streets with its own light `StreetLine` on Leaflet's canvas instead of one `L.polyline` each. It uses Leaflet's private canvas methods; `LEAFLET.md` lists every private name in use and how to upgrade safely.
- List rows use `content-visibility: auto`: `innerText` is empty for rows off screen, so read `textContent`.

## Data ownership

| Data | Authoritative/current role | Generated or derived role |
|---|---|---|
| Street records and stable IDs | `assets/data.js` is the checked-in runtime snapshot | `tools/build-app-data.js` writes it and `assets/geo.js` from three command-line inputs plus seed/retirement rules. Those source inputs are not currently represented by one documented, reproducible in-repository command; do not assume these large outputs can be regenerated from the tracked research folder alone. |
| Street geometry | `assets/geo.js` is the checked-in runtime geometry; preserve `JLM_GEO`, IDs, and LOD behavior | Produced alongside `assets/data.js` by `tools/build-app-data.js`; input paths are supplied externally. `tools/pack-geo.js` writes it packed (coordinate differences; names and places come from `assets/data.js`, so load that file first). In tools and tests read it with `loadStreets()` from that module. |
| Fact display behavior | `assets/js/dyk-facts.js` is runtime code, not the fact-content database | It fetches the index and street-specific text files. |
| Accepted “Did You Know?” content | `data/didyouknow/<street-id>.txt` carries runtime fact text and citations; `index.json` selects which IDs are displayed | `tools/research-didyouknow.js` creates/reviews candidates and promotes approved material to text files plus an index. Promotion and research can update many files; inspect the exact status/diff and coordinate with active fact research before running it. |
| Research evidence | `data/research/` contains inputs, candidate records, reviews, batches, progress, and logs. These are not browser user data. | Cache files may be reproducible, but candidates, review decisions, and evidence are not automatically disposable. Keep them unless individually assessed and explicitly approved for archival/removal. |
| User journal | Browser `localStorage`, owned by `assets/js/store.js`; export/import JSON is the user's portable backup | Not generated from repository data. Never copy, migrate, or publish user records as part of data or research work. |
| Photos and saved walks | Browser IndexedDB, owned by `assets/js/album.js`; the album's ZIP backup is the user's portable copy | Not generated from repository data. The same privacy rule as the journal applies. |

Research flow: source and manual inputs → per-street candidates and reviews → human-approved facts with citations → `data/didyouknow/*.txt` and `index.json` → on-demand browser display and offline cache. Research files and browser visit records have different owners and lifecycles.

## Storage and privacy boundaries

- **Public Git repository:** tracked source, documentation, and runtime files are publicly readable. Internal material is excluded through `.gitignore`. Selective website publishing would not make repository content private.
- **GitHub Pages:** the repository contains no checked-in Pages workflow or deployment manifest (`checks.yml` only runs tests). With the current root-style Pages setup, files in the published source can be addressed by URL; `robots.txt` and `noindex` are discovery controls, not access controls. Confirm the exact source branch/folder in GitHub settings before changing deployment assumptions.
- **Local development:** the working tree includes ignored local files and uncommitted work. `backups/` is excluded by `.gitignore`; preserve all existing recovery copies.
- **Browser storage:** `localStorage` is device/browser-local. It is not in Git, the website, or the Service Worker cache. Exported journal JSON is user data.
- **Offline/PWA storage:** the Service Worker caches application files and fact content, not the user's visit records. Cache names and lifecycle are runtime contracts; preserve them unless a tested PWA migration is approved.
- **Supermemory:** assistant context storage is separate from the repository, GitHub Pages, local backups, and browser storage. Do not treat it as an application data source or user-data backup.

## Development and verification

```sh
npm start
npm test          # everything that needs only Node; also runs on GitHub
npm run stamp     # after changing application files
node tests/ui-smoke.mjs
node tests/ui-features.mjs
node tests/walks-and-album.mjs
node tests/sw-upgrade-browser.test.cjs
node tests/move-browser.test.cjs
node tools/make-beta.js --check
```

`ui-smoke.mjs` and `ui-features.mjs` need Playwright and Chrome; set `JLM_PAGE=beta.html` to run them on the beta. `serve.js` is the local static development server; it listens on this computer only and does not serve hidden files, tools, tests, or backups. `tools/verify.js` checks JavaScript syntax, storage tests, street/geometry invariants, and expected data sizes. The routing regression test covers root routing, PWA identity, beta storage isolation, and offline/503 navigation. Run `node --check <changed-js>` for changed JavaScript files.

The browser upgrade test needs Playwright, Chrome, and Git history containing commit `0dcf7e3`; `PLAYWRIGHT_MODULE`, `CHROME_PATH`, and `JLM_TEST_OLD_REV` can override their locations or old revision. It reads the old cache name from that revision. It uses an isolated browser profile and an ephemeral localhost server.

After an application-source change, beta is generated only with `node tools/make-beta.js`; then require `node tools/make-beta.js --check` and localhost/beta verification. Never edit `beta*.html` or `assets/beta/*` by hand. GitHub runs the check with `--allow-ahead`: during a release the beta is published before the public site, and a beta that is newer than its sources passes. Sources that changed without rebuilding the beta still fail. Do not run fact/data generators during concurrent research or without the exact intended inputs and reviewed output scope.

## Release, deployment, and recovery

The public site is GitHub Pages at the existing project URL. This repository does not declare a GitHub Actions Pages workflow, so the actual Pages source configuration must be confirmed in the repository settings. No deployment, publishing, or hosting change is implied by this guide.

`tools/prepare-publish.js` is a separate static-copy helper documented for manual Netlify Drop. It is not the current Pages configuration and empties its target directory before copying. It refuses any non-empty directory it did not create itself (marker file `.jlm-publish`), except the project's own `publish/`. It copies everything the site uses, including the video, `robots.txt`, and `sitemap.xml`, and leaves the beta out; `tests/prepare-publish.test.js` checks that every linked file is in the copy. Its explicit file list is a useful starting point for evaluating a reproducible minimal deploy artifact, not an approved replacement publishing pipeline.

Before a release: run project checks, check generated beta consistency, verify the exact change locally/in beta, inspect the complete diff and public files, preserve a rollback reference, then obtain explicit user approval for the specific publication. No commit, push, publication, or deployment is authorized by these instructions.

`backups/` contains local recovery snapshots and is intentionally ignored. Keep the current working version and every retained backup, including the user-designated v1.2.1 stable recovery reference. Repository metadata does not identify a snapshot named v1.2.1, so confirm which local snapshot represents it before restoring. Restore by copying the selected snapshot to a separate working location and validating it; never rewrite published Git history. `versions.html` is the sole product release-history source; `package.json` is a private tooling manifest and carries no product version. Do not infer or declare a release version during maintenance.

## Moving to another address

Prepared, not carried out. The site shares its browser storage with every other site under `ohadraiz.github.io`, so accounts need an address of its own. The chosen target is a free GitHub organization: a repository named `<organization>.github.io` is served at `https://<organization>.github.io/`.

Browsers keep the journal per address, so only a page at the old address can read an existing journal. Two pages hand it over directly between two tabs, without a server and without putting it in a URL:

- `tools/moved/` replaces the site at the old address. Visitors without a journal go straight to the same page at the new address. Visitors with one can move it or download it. Its `sw.js` replaces the installed app, so returning visitors see the page too. It never deletes or edits the journal.
- Only the first journal moves. Before a move, extend `tools/moved/move.js` and `receive.html` to the journals of the other users (`assets/js/user.js`).
- `receive.html` at the new address accepts a journal only from `https://ohadraiz.github.io` and joins it with `JLMStore.adopt`: what is already written there wins, what is missing is added.

`node tools/move-address.js https://<organization>.github.io/` replaces the address in every file that names it, updates the beta and the cache name, and writes the pages for the old address to `publish/old-address/` (ignored by Git). It publishes nothing.

Order of the move. Each publication needs its own explicit approval:

1. Ohad creates the organization and an empty public repository named `<organization>.github.io`.
2. Run the tool with that address, then `tools/verify.js`. Commit, push to the new repository, and turn on Pages there.
3. Check the new address live, including `receive.html`, before touching the old one.
4. Replace the content of the old repository with `publish/old-address/` in a regular commit. Keep that repository: deleting, renaming, transferring it, or giving it a custom domain makes the journals stored there unreachable.
5. Move a journal from the old address on a real phone and a computer.

To go back, restore the site in the old repository with a regular commit. Journals at the old address were never changed, but visits added at the new one stay there.

On iPhone, an app on the home screen may keep its data apart from the browser, so the download and import path matters there. Not tested on a real device.

## Documentation and agent workflow

- Keep concise current guides in `docs/`; keep historical decisions available under `docs/agents/archive/` and its index. Do not load boards, research archives, or histories automatically.
- `AGENTS.md` is the only automatically loaded project instruction file. `opencode.jsonc` points to it and disables unused built-in agents. `docs/agents/HATS.md` is the index for on-demand hats in `docs/agents/hats/`.
- The active OpenCode roles are `build` (implementation/integration), `review` (independent read-only review), and `gabbai` (release operations only after explicit approval). Domain hats live under `docs/agents/hats/`; load only relevant hats on demand.
- `docs/agents/`, research files, `.opencode/`, `opencode.jsonc`, and the internal dashboards are local only since 2026-12-25: they are ignored by Git and are neither in the public repository nor on the website. Never force-add them.

## Recommended boundaries (not a migration plan)

Keep the existing static runtime paths and stable URLs. Continue using `assets/` for browser runtime, `data/` for canonical/runtime facts and research, `tools/` and `tests/` for local workflows, `docs/` for guides/history, `.opencode/` for the three active roles, and ignored local storage for backups. Do not relocate runtime assets, research evidence, dashboards, or historical records until dependencies, routes, reproducibility, and user approval are established.
