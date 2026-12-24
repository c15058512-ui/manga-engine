# MangaReader source engine 0.1

Ten public catalogues share a portable JavaScript reader. Each source is a JSON file that describes requests, selectors and field mappings. Node runs the CLI and health checks with built-in modules only. There is no install step.

## Run locally

From `C:\Users\modes\Documents\MangaReader\engine` with Node 20 or newer, run the following in PowerShell.

```powershell
node --test
node runtime.mjs sources
node runtime.mjs popular en-mangadex
node runtime.mjs latest fr-sushiscan 2
node runtime.mjs search en-weebcentral "Death Note"
node runtime.mjs series fr-lelmanga one-punch-man
node runtime.mjs pages fr-lelmanga "https://www.lelmanga.com/one-punch-man-315"
node runtime.mjs smoke --sources fr-lelmanga,en-weebcentral
node runtime.mjs smoke --out reports/smoke-local.json
```

Tests use synthetic data and fake HTTP. All reader commands and smoke use live requests. Browse and search accept an optional final page number. Quote URLs containing `&`. The source list and smoke print tables. Reader operations print JSON. `smoke` accepts comma-separated or space-separated IDs, defaults to all sources, writes only with `--out` and exits nonzero on any failure. A run uses up to four sources at once.

## Verified sources

The [24 December 2026 report](reports/smoke-2026-12-24.json) records the six checks per site on Node 24.15.0. All ten passed in 18.636 seconds with zero retries. Each row follows a search result to its first listed chapter. Pages count the returned image URLs. Only the first image was fetched for the chapter check.

| Source ID | Sample title | Popular | Latest | Search | Chapters | Pages | First image |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| [en-mangadex](sources/en-mangadex.json) | Yotsuba to! | 20 | 20 | 19 | 142 | 47 | 200 JPEG |
| [en-mangapill](sources/en-mangapill.json) | Fullmetal Alchemist | 10 | 24 | 6 | 113 | 27 | 200 JPEG |
| [en-mangaread](sources/en-mangaread.json) | NARUTO | 12 | 12 | 5 | 700 | 23 | 200 JPEG |
| [en-manhuaplus](sources/en-manhuaplus.json) | True Martial World | 12 | 12 | 4 | 73 | 11 | 200 JPEG |
| [en-weebcentral](sources/en-weebcentral.json) | Death Note | 32 | 32 | 2 | 112 | 56 | 200 PNG |
| [fr-lelmanga](sources/fr-lelmanga.json) | One Punch Man | 20 | 20 | 1 | 108 | 13 | 200 WebP |
| [fr-mangascantrad](sources/fr-mangascantrad.json) | Solo Swordmaster | 10 | 10 | 1 | 29 | 15 | 200 WebP |
| [fr-pantheonscan](sources/fr-pantheonscan.json) | Solo Leveling | 12 | 12 | 1 | 203 | 12 | 200 JPEG |
| [fr-sushiscan](sources/fr-sushiscan.json) | One Piece | 30 | 30 | 7 | 293 | 15 | 200 WebP |
| [fr-webtoon](sources/fr-webtoon.json) | A Wimp’s Tower Strategy Guide | 20 | 20 | 14 | 42 | 140 | 200 JPEG |

MangaDex worked in both languages with an app-identifying User-Agent. This set uses its English feed and French WEBTOON to cover ten distinct sites. Initial probes excluded Mangas Origines, Manhwatop and DragonTea after HTTP 403 challenge responses. MangaSushi returned no chapters in the static page tested. One intermediate run hit a connection failure on Pantheon Scan's popular list. Both the focused rerun and the saved full run passed.

## How it works

[Core](core.mjs) validates the definition and runs operations. [Mapping](mapping.mjs) reads inert HTML through a [small selector parser](html.mjs), API JSON or a delimited JSON value inside a page. [Normalization](normalize.mjs) produces consistent cards, chapters, dates and status values. No source or page script executes. [Node host](node-host.mjs) supplies URL resolution, HTTP, cookies, redirect checks, deadlines and per-source spacing. [Runtime](runtime.mjs) loads definitions, exposes the CLI and runs smoke checks.

```js
import { createNodeHost, createSource, loadDefinitions } from './runtime.mjs'

const definitions = await loadDefinitions()
const host = createNodeHost()
const source = createSource(definitions.get('en-mangapill'), host)
const matches = await source.search('Fullmetal Alchemist', 1)
const book = await source.series(matches[0].url)
const chapter = book.chapters[0]
const urls = await source.pages(chapter.url)
const request = source.imageRequest(urls[0], chapter.url)
console.log(book.title, urls.length, request.headers)
```

## Add a source

1. Confirm public catalogue, search, details, chapter and image responses. Choose a stable sample that has a description and available chapters.
2. Copy the closest JSON file. Use MangaRead.org for static HTML, LelManga for embedded JSON, Manga Scantrad for separate chapter requests or MangaDex for an API. Assign a unique ID, appropriate language, content flags, origins, headers and smoke query. Recheck mirror IDs as strings against the [catalogue](https://raw.githubusercontent.com/keiyoushi/extensions/repo/index.json) when applicable.
3. Map the five operations using [SPEC.md](SPEC.md). Inspect the second catalogue page, a second series, chapter order and image headers. Keep transforms small and pure. Add a synthetic regression case in `test/` for any new behavior.
4. Update the inventory assertions in `test/core.test.mjs` when expanding the pilot. Run `node --test`, then `node runtime.mjs smoke --sources your-id` and a full smoke before adopting the change. Keep historical reports separate.

## Embed in the apps

- Bundle `core.mjs`, `mapping.mjs`, `html.mjs`, `normalize.mjs` and the reviewed JSON definitions. Load the ES modules in JavaScriptCore or QuickJS, or bundle them into one script at app build time if the host lacks a module loader. Keep the Node host and CLI out of the app.
- Parse each definition and call `createSource(definition, bridge)`. Implement synchronous `resolveUrl` and promise-based `request` with native URL handling and URLSession or OkHttp. Follow the [host contract](SPEC.md#host-contract) for origin checks, decoding, request headers and timeouts. Run the engine off the UI thread and service the JS promise queue.
- Use the returned URL from a catalogue card for normal navigation. Preserve the package name and decimal Mihon ID when mapping to the app library. Test aliases before merging saved URLs across providers. Store the chapter URL for reopening. Page URLs may expire.
- Send `imageRequest` to the native image loader with the selected source's cookie policy. Handle challenge signals in the app's WebView with a shared user agent and network route. The bundled definitions use anonymous requests and omit cookies by default. Enable session cookies for a reviewed source that needs clearance.
- Recheck each sample on both devices, including the first image, rotation, resume and error handling. The offline bare-realm test verifies that the shared JS can use the two-function bridge. This release has no native bindings or device results.

## Limits

- Results reflect the public site at request time. Mixed catalogues keep their upstream content warning. The engine does not classify individual titles. MangaDex catalogue requests select safe-rated works and the feed excludes external links and empty chapters.
- MangaPill exposes a finite trending list, a locally paged recent list and no author or chapter dates on the sampled series. WEBTOON uses the day's Originals sorted by update and locally pages the returned ranking and search lists. Its reader sees publicly listed episodes.
- Some sites omit authors or status and some mix volumes with chapters. Unknown metadata stays empty, `null` or `unknown`. Pantheon Scan listed chapter 194 first on the sample even though 195–200 also existed. Chapter and page order follow the source.
- The HTML subset does not render JavaScript. New CDN domains and changed markup can require definition updates. Chapter pagination stops with an explicit error beyond 50 documents. The Node cookie jar is in-memory and host-scoped. No login, challenge automation, remote definition updates or APK execution is included.
