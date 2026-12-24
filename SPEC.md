# Source definitions 0.1

Each UTF-8 JSON file defines one language on one site. A host loads reviewed definitions as data and binds each to `createSource(definition, host)` from `core.mjs`. The same JS modules handle every definition. The language has no scripts, network primitives, executable page code or user-defined loops. Origins, selectors and regular expressions are trusted configuration. Review them before bundling.

## Public API

All five operations return promises. Pages start at 1 and default to 1. Inputs and outputs use plain objects, arrays, numbers, strings and null.

| Call | Result |
| --- | --- |
| `popular(page)` | A list of cards in site ranking order |
| `latest(page)` | Cards from the site's updates feed |
| `search(query, page, filters = {})` | Cards for a nonblank query. Only declared filter keys and values are allowed. |
| `series(urlOrId)` | Details with an ordered `chapters` array |
| `pages(chapterUrl)` | A nonempty array of absolute HTTPS image URLs in reading order, including any repeated images |
| `imageRequest(imageUrl, chapterUrl?)` | Synchronous request descriptor for the native loader. Supply the chapter URL for a chapter-specific Referer. |
| `probe(imageUrl, chapterUrl?)` | Health check returning `{ status, contentType, bytes }` after the first image passes |

A card requires nonempty `title`, `url` and `cover` strings. The last two are absolute URLs. Series results extend a card with the following fields.

| Field | Type and normalization |
| --- | --- |
| `description` | String, empty if absent. Whitespace is collapsed. |
| `status` | `ongoing`, `completed`, `hiatus`, `cancelled` or `unknown` |
| `genres` | Distinct nonempty strings in source order, default `[]` |
| `author` | String or `null` |
| `chapters` | Array of `{ name, url, number, date }` |

Chapter URLs are absolute. The engine takes a numeric value from the declared field or parses a chapter or episode label, including decimals. Missing numbers become `null`. A missing name falls back to a localized chapter label with the number when available. Dates are site calendar days in `YYYY-MM-DD` or `null` for missing, relative, invalid or unrecognized values. Supported inputs include ISO timestamps, day-first numeric dates and French and English month names.

The engine removes duplicate cards and chapters by resolved URL, keeping the first occurrence and source order. It never sorts chapter numbers or page filenames. An empty catalogue page or a series without available chapters is valid in the API. Smoke requires nonempty samples. A selected record missing a required field fails the operation.

## Example definition

This fictional site illustrates the complete shape. The ten files in [sources](sources/) are the live examples.

```json
{
  "version": "0.1",
  "id": "en-example",
  "name": "Example",
  "language": "en",
  "baseUrl": "https://reader.example",
  "nsfw": false,
  "headers": { "Accept-Language": "en" },
  "cookies": "omit",
  "imageOrigins": ["https://cdn.example"],
  "imageHeaders": { "Referer": "{baseUrl}/" },
  "smoke": { "query": "Example", "title": "Example Book" },
  "card": { "title": "h2", "url": "a@href", "cover": "img@data-src|img@src" },
  "operations": {
    "popular": { "url": "/top?page={page}", "items": ".book" },
    "latest": { "url": "/updates?page={page}", "items": ".book" },
    "search": { "url": "/find?q={query}&page={page}", "items": ".book" },
    "series": {
      "url": "{url}",
      "idUrl": "/book/{id}",
      "fields": {
        "title": "h1", "cover": ".cover@src", "description": ".summary",
        "status": ".status", "genres": [".tags a"], "author": ".byline"
      },
      "chapters": {
        "items": "li.chapter",
        "fields": { "name": "a", "url": "a@href", "number": "@data-no", "date": "time@datetime" }
      }
    },
    "pages": { "url": "{url}", "items": "#reader img", "value": "@data-src|@src" }
  }
}
```

### Identity and scope

- Require `version` equal to `"0.1"`, nonempty `name`, two lowercase letters for `language`, boolean `nsfw` and a unique `id` matching `^[a-z][a-z0-9-]*$`. Keep IDs stable across selector changes.
- `baseUrl` is the canonical lowercase HTTPS origin without a trailing slash. Other allowed document origins belong in `origins`. Each document request, redirect, series link and chapter link must stay on an allowed origin.
- Images may use `baseUrl` and `imageOrigins`. Only image origins support a leading wildcard such as `https://*.example.org`. It matches subdomains on a dot boundary. The host receives the exact image origin plus the configured exact image origins and base origin for redirects.
- Optional `packageName` and `mihonId` identify the related mirror entry. Keep the 64-bit ID as a decimal **string**. `contentWarning` is `safe`, `mixed` or `nsfw`. A mixed catalogue has `nsfw: false` and may include mature items. The host applies content preferences.
- `smoke.query` selects a reproducible live search. Optional `smoke.title` pins the expected card and detail title, ignoring case, whitespace and apostrophe variants. Supply both for watched sources.

### Requests and pagination

Each plan has a `url` template, except an inline chapter list. Relative endpoints resolve against `baseUrl`. Relative data links resolve against the final document URL. Templates substitute these values once.

| Token | Meaning |
| --- | --- |
| `{baseUrl}`, `{language}` | Source constants |
| `{page}` | Positive safe integer |
| `{offset}` | Catalogue offset `(page - 1) * pageSize` or raw chapter rows already fetched |
| `{query}` | Trimmed search string encoded with `encodeURIComponent` |
| `{url}` | Validated complete series or chapter URL |
| `{id}` | Encoded single identifier from `idUrl` or `idPattern` |

For a bare series ID, `series.idUrl` builds the public link. An `idPattern` on series or pages captures group 1 from the resolved URL to fill endpoint templates. Percent escapes are decoded once before re-encoding. Chapter requests also receive the series URL and captured ID.

Search may declare e.g. `"filters": { "relevance": ["desc", "asc"] }`. The first value is the default. Use `{relevance}` in the search URL. Names must not shadow built-in tokens. Values are encoded and checked against the declared list.

Catalogue plans select rows with `items` and map each using `fields` or the shared `card`. With no `{page}` or `{offset}`, `pageSize` slices a finite response locally after deduplication. Without a size, page 1 returns the entire list and later pages return `[]`. Offset endpoints require a size.

`series.fields` reads the detail document. `series.chapters` reads the same document unless it has its own endpoint. Only a separate chapter list may use `"method": "POST"`, always with an empty body. For pagination choose one of the following.

- `next` is a rule selecting the next URL, absent on the last page. See [WEBTOON](sources/fr-webtoon.json).
- `total` reads a nonnegative integer from each response. The engine advances by the raw row count until it reaches the total. See [MangaDex](sources/en-mangadex.json).
- Omitting both reads one document. Optional `excludeUrlPattern` skips known non-chapter URLs before deduplication.

A repeated chapter-list URL, no progress below the declared total or a need for more than 50 chapter-list documents fails explicitly. `pages.items` selects page entries and `pages.value` maps each one to a URL.

### Field rules

`kind` defaults to `text` for HTML. Use `json` for an API. For HTML containing a JSON object or array immediately after a literal marker, set `embeddedJson` to that marker, for example `ts_reader.run(`. The parser scans balanced brackets outside strings and applies `JSON.parse`. It never runs the enclosing script.

- A string selects the first nonempty value. Separate fallbacks with `|`. A one-element rule array collects all matches of the first successful alternative.
- HTML uses a CSS subset with tags, `*`, `.class`, `#id`, attribute existence, equality, prefix, suffix and substring tests. Use descendant whitespace, `>`, `+` or comma groups. Supported pseudo-classes are `:scope`, `:first-child`, `:last-child`, `:nth-child(n)` for positive integers and case-sensitive `:contains(text)`. Append `@attribute` to read an attribute. A bare `@href` reads the current row. Otherwise the value is decoded text. This parser handles common entities and numeric references.
- JSON uses dot-separated own keys, numeric array indices, `*` for object values or array elements, and `[key=value]` to filter array objects by string equality. `.` is the current item and `$` starts at the document root. Final arrays flatten one level. Example path `relationships.[type=author].attributes.name`.
- An object can use `format` with field rules in braces, e.g. `{"format":"{$.baseUrl}/data/{$.chapter.hash}/{.}"}`. Substitutions are literal data. If a placeholder is missing, optional `select` supplies a fallback. With no format, `select` supplies the value directly.
- An optional `pattern` extracts capture group 1 with a case-insensitive regular expression. An optional `transform` then names a pure, bundled JS function in [mapping.mjs](mapping.mjs). `plain` removes Markdown link destinations and image markup. `byline` cleans WEBTOON's author label. Adding a transform requires reviewed engine code and tests. No definition contains JS.

## Host contract

Supply exactly the two functions below. The host is responsible for networking, URL parsing and all platform state. The portable modules require modern ECMAScript including promises, optional chaining, `Object.hasOwn` and `Array.prototype.at`.

```ts
type Host = {
  resolveUrl(value: string, base?: string): string
  request(req: {
    sourceId: string
    method: "GET" | "POST"
    url: string
    origins: string[]
    headers: Record<string, string>
    cookies: "omit" | "session"
    kind: "text" | "json" | "image"
  }): Promise<{
    url: string
    status: number
    contentType: string
    body: string
    bytes: number
    retryCode?: string
  }>
}
```

1. Resolve relative and protocol-relative references synchronously. Return an absolute, normalized, credential-free HTTPS URL or throw an error with `kind: "input"`. Reject blank links and every other scheme.
2. Enforce the supplied exact origin list at every hop. Follow at most five redirects. Convert POST to GET for 301, 302 and 303. Preserve the method for 307 and 308. Strip custom headers across origins except Accept, Accept-Language, Referer and User-Agent.
3. Apply source `headers` to documents and `imageHeaders` separately to images. Both accept `{baseUrl}`. An image Referer may use `{url}` when a chapter URL is supplied. The Node host uses a browser-like UA and kind-specific Accept header by default. Explicit UA overrides support APIs. The host controls cookies and transport headers. Do not put credentials in the JSON.
4. `omit` is the default. `session` allows the Node host to store cookies in memory by source and exact origin, with path and expiry checks and at most 100 cookies of 4096 characters each per jar. It does not share parent-domain cookies across subdomains. A mobile client owns its native cookie store and any WebView handoff.
5. The reference defaults are a 20-second deadline per host call including queuing, redirects and body reads, a minimum 400 ms between starts per source and a 16 MiB decompressed response cap. GET permits one retry for selected transient connection errors within that same deadline. Record the initial code in `retryCode`. No HTTP status or POST triggers a retry.
6. Return the final URL and HTTP status even on HTTP errors. Strip MIME parameters and lowercase `contentType`. Count actual decompressed bytes. Decode both text and JSON to a **string** using the declared charset or UTF-8. For image probes count the bytes and return an empty body on image MIME types. Decode unexpected HTML for challenge detection. Throw a transport error with `kind: "http"` for network, deadline or size failures.
7. For actual reading, give the descriptor from `imageRequest` to the native image loader. Decode, cache and display the bytes natively. Avoid passing binary images through JS. Re-resolve expiring page lists from the chapter URL.

`challenge` signals HTTP 401, 403, 503 or recognized interstitial text. The host can inspect the failing request, present an in-app WebView on the source, synchronize cookies with the same UA and network route and retry once after user clearance. These statuses are signals, so verify the page before showing a sheet. The Node client opens no browser. The remaining error kinds are `definition`, `input`, `http`, `parse`, `empty` and `image`. Errors may carry `status`.

## Health report

`smoke` runs popular, latest and search independently, follows the selected search result, checks nonempty details and chapters, reads the first listed chapter and GETs its first page. The image must be HTTP 200, `image/*` and at least 1,024 bytes. Skipped dependents have no step record. Per-step `count` means cards, chapters, page URLs or verified images. `requests` counts logical host calls, with retry codes recorded separately. Timings are milliseconds. Reports contain sample labels and failures, excluding full bodies, cookies and page URLs.
