// Synchronous engine runtime for embedded hosts without a Promise microtask pump
// (e.g., Android QuickJS via quickjs-android, iOS JavaScriptCore).
import { serializeError } from './bridge.mjs'
import { checkResponse, expand, object, positive, string, validateDefinition } from './core.mjs'
import { document } from './mapping.mjs'
import { card, chapter, details, fail, unique } from './normalize.mjs'
import { resolveUrl as defaultResolveUrl, urlOrigin } from './url.mjs'

function wrapSync(fn) {
  return (...args) => {
    try { return fn(...args) }
    catch (e) {
      if (e?.kind) throw e
      fail('parse', e instanceof SyntaxError ? 'Malformed JSON or selector' : e?.message ?? String(e))
    }
  }
}

export function createSyncSource(definition, host = {}) {
  const d = validateDefinition(definition)
  const { baseUrl, operations: ops, id: sourceId, language, cookies = 'omit' } = d
  const origins = [baseUrl, ...(d.origins ?? [])]
  const imageOrigins = [baseUrl, ...(d.imageOrigins ?? [])]
  const resolveUrlFn = typeof host?.resolveUrl === 'function' ? host.resolveUrl : defaultResolveUrl

  function resolve(value, base = baseUrl) {
    const url = resolveUrlFn(value, base)
    if (!origins.includes(urlOrigin(url))) fail('input', 'Unapproved document origin')
    return url
  }
  function image(value, base = baseUrl) {
    if (!string(value)) fail('parse', 'Missing image URL')
    const url = resolveUrlFn(value, base)
    const target = urlOrigin(url)
    const allowed = imageOrigins.some(entry => entry === target ||
      (entry.startsWith('https://*.') && target?.endsWith(entry.slice('https://*'.length))))
    if (!allowed) fail('input', 'Unapproved image origin ' + target)
    return url
  }
  const headers = (map, args) => Object.fromEntries(
    Object.entries(map ?? {}).map(([k, v]) => [k, expand(v, { baseUrl, ...args })])
  )
  function load(plan, args, next) {
    if (typeof host?.requestSync !== 'function') {
      fail('input', 'Host does not implement requestSync')
    }
    const url = resolve(next ?? expand(plan.url, { baseUrl, language, ...args }))
    const method = plan.method ?? 'GET'
    const response = host.requestSync({
      sourceId, url, origins, cookies, headers: headers(d.headers, args),
      kind: plan.kind ?? 'text', method,
    })
    checkResponse(response, { method })
    return { doc: document(response.body, plan), url: resolve(response.url) }
  }
  function listWithMeta(key, page = 1, query, filters = {}) {
    const plan = ops[key]
    if (!positive(page) || !Number.isSafeInteger(page * (plan.pageSize || 1))) fail('input', 'Invalid page')
    if (key === 'search' && !string(query)) fail('input', 'Expected a non-empty search string')
    if (!object(filters)) fail('input', 'Expected a filter object')
    const params = {}
    for (const [k, v] of Object.entries(filters)) {
      if (!Array.isArray(plan.filters?.[k]) || !plan.filters[k].includes(v)) fail('input', 'Unsupported filter ' + k)
      params[k] = encodeURIComponent(v)
    }
    for (const [k, values] of Object.entries(plan.filters ?? {})) params[k] ??= encodeURIComponent(values[0])
    const local = !/\{(?:offset|page)\}/.test(plan.url)
    if (local && page > 1 && !plan.pageSize) return { items: [], hasNextPage: false }
    const offset = (page - 1) * (plan.pageSize ?? 0)
    const { doc, url } = load(plan, { ...params, query: encodeURIComponent(query?.trim() ?? ''), page, offset })
    const rows = doc.items(plan.items).map(el => card(doc.fields(plan.fields ?? d.card, el),
      value => resolve(value, url), value => image(value, url)))
    const result = unique(rows)
    if (local && plan.pageSize) {
      const sliced = result.slice(offset, offset + plan.pageSize)
      return { items: sliced, hasNextPage: offset + plan.pageSize < result.length }
    }
    const hasNextPage = plan.pageSize ? rows.length >= plan.pageSize : result.length > 0 && !local
    return { items: result, hasNextPage }
  }
  function list(key, page = 1, query, filters = {}) {
    return listWithMeta(key, page, query, filters).items
  }
  function identify(value, plan) {
    if (!string(value)) fail('input', 'Expected a URL or ID')
    const bare = plan.idUrl && !/[\\/:?#]/.test(value)
    let url = value
    try {
      if (bare) {
        const id = decodeURIComponent(value.trim())
        if (id === '.' || id === '..') fail('input', 'Invalid source ID')
        url = expand(plan.idUrl, { id: encodeURIComponent(id) })
      }
      url = resolve(url)
      const id = plan.idPattern ? new RegExp(plan.idPattern).exec(url)?.[1] : undefined
      if (plan.idPattern && !id) fail('input', 'URL does not contain a source ID')
      return { url, id: id && encodeURIComponent(decodeURIComponent(id)) }
    } catch (e) {
      if (e instanceof URIError) fail('input', 'Invalid percent encoding in source ID')
      throw e
    }
  }
  function chapterList(plan, args, series) {
    const chapters = [], visited = new Set()
    const exclude = plan.excludeUrlPattern && new RegExp(plan.excludeUrlPattern)
    let next, offset = 0
    for (let page = 1; page <= 50; page++) {
      const { doc, url } = next || plan.url ? load(plan, { ...args, page, offset }, next) : series
      if (visited.has(url)) fail('parse', 'Chapter pagination loop')
      visited.add(url)
      const rows = doc.items(plan.items)
      for (const el of rows) {
        const raw = doc.fields(plan.fields, el)
        if (typeof raw.url === 'string') {
          const trimmed = raw.url.trim()
          if (exclude?.test(trimmed) || /^javascript:/i.test(trimmed)) continue
        }
        const entry = chapter(raw, value => resolve(value, url), language)
        if (!exclude?.test(entry.url)) chapters.push(entry)
      }
      offset += rows.length
      if (plan.total) {
        const rawTotal = doc.value(plan.total)
        const total = typeof rawTotal === 'boolean' || rawTotal == null ? NaN : Number(rawTotal)
        if (!Number.isSafeInteger(total) || total < 0 || (!rows.length && offset < total)) {
          fail('parse', 'Invalid chapter total or incomplete feed')
        }
        if (offset >= total) break
      } else {
        const href = plan.next && doc.value(plan.next)
        if (!href) break
        next = resolve(href, url)
        if (visited.has(next)) fail('parse', 'Chapter pagination loop')
      }
      if (page === 50) fail('parse', 'Chapter pagination exceeded 50 requests')
    }
    return unique(chapters)
  }
  function seriesFull(value) {
    const plan = ops.series
    const args = identify(value, plan)
    const result = load(plan, args)
    const row = result.doc.fields(plan.fields)
    const chapters = chapterList(plan.chapters, args, result)
    const canonicalUrl = plan.kind === 'json' ? args.url : result.url
    return details(row, canonicalUrl, v => image(v, result.url), chapters)
  }
  function seriesDetailsOnly(value) {
    const plan = ops.series
    const args = identify(value, plan)
    const result = load(plan, args)
    const row = result.doc.fields(plan.fields)
    const canonicalUrl = plan.kind === 'json' ? args.url : result.url
    return details(row, canonicalUrl, v => image(v, result.url), [])
  }
  function chaptersOnly(value) {
    const plan = ops.series
    const args = identify(value, plan)
    const result = plan.chapters.url ? null : load(plan, args)
    return chapterList(plan.chapters, args, result)
  }
  function pagesOnly(value) {
    const plan = ops.pages
    const { doc, url } = load(plan, identify(value, plan))
    const result = doc.items(plan.items).map(el => image(doc.value(plan.value, el), url))
    if (!result.length) fail('empty', 'No page images')
    return result
  }
  function imageRequest(imageUrl, chapterUrl) {
    const url = image(imageUrl)
    const exactOrigins = [...new Set([urlOrigin(url), ...imageOrigins.filter(item => !item.includes('*'))])]
    const wildcardOrigins = imageOrigins.filter(item => item.includes('*'))
    let refererUrl
    if (chapterUrl === undefined) {
      refererUrl = baseUrl + '/'
    } else {
      if (!string(chapterUrl)) fail('input', 'Expected a valid chapter URL')
      refererUrl = resolve(chapterUrl)
    }
    const req = {
      sourceId, url, origins: exactOrigins, cookies, kind: 'image', method: 'GET',
      headers: headers(d.imageHeaders, { url: refererUrl }),
    }
    if (wildcardOrigins.length) req.originPatterns = wildcardOrigins
    return req
  }

  const searchFilters = ops.search.filters ? Object.fromEntries(Object.entries(ops.search.filters).map(([k, v]) => [k, [...v]])) : {}

  return {
    id: sourceId, name: d.name, language, nsfw: d.nsfw, baseUrl,
    mihonId: d.mihonId, packageName: d.packageName, contentWarning: d.contentWarning,
    supportsLatest: d.supportsLatest ?? true,
    challenge: d.challenge ?? 'none',
    filters: searchFilters,
    popular: wrapSync(page => list('popular', page)),
    latest: wrapSync(page => list('latest', page)),
    search: wrapSync((query, page, filters) => list('search', page, query, filters)),
    popularPage: wrapSync(page => listWithMeta('popular', page)),
    latestPage: wrapSync(page => listWithMeta('latest', page)),
    searchPage: wrapSync((query, page, filters) => listWithMeta('search', page, query, filters)),
    series: wrapSync(seriesFull),
    seriesDetails: wrapSync(seriesDetailsOnly),
    chapters: wrapSync(chaptersOnly),
    pages: wrapSync(pagesOnly),
    imageRequest,
    probe: wrapSync((url, chapterUrl) => {
      if (typeof host?.requestSync !== 'function') fail('input', 'Host does not implement requestSync')
      const req = imageRequest(url, chapterUrl)
      const response = host.requestSync(req)
      checkResponse(response, { method: 'GET' })
      const { status, contentType, bytes } = response
      if (status !== 200 || !/^image\/[\w.+-]+$/.test(contentType) || !(bytes >= 1024)) {
        fail('image', 'Invalid first image (' + status + ', ' + contentType + ', ' + bytes + ' bytes)', status, {
          url: response.url, method: 'GET', contentType,
        })
      }
      return { status, contentType, bytes }
    }),
  }
}

export function createSyncBridge(definitions, host) {
  const sources = new Map()
  for (const def of definitions) {
    const instance = createSyncSource(def, host)
    sources.set(instance.id, instance)
  }
  return {
    list() {
      return [...sources.values()].map(s => ({
        id: s.id,
        name: s.name,
        language: s.language,
        nsfw: s.nsfw,
        baseUrl: s.baseUrl,
        mihonId: s.mihonId,
        packageName: s.packageName,
        contentWarning: s.contentWarning,
        supportsLatest: s.supportsLatest,
        challenge: s.challenge,
        filters: s.filters,
      }))
    },
    invoke(sourceId, method, args = []) {
      const source = sources.get(sourceId)
      if (!source) {
        return { ok: false, error: { kind: 'input', message: 'Unknown source ' + sourceId } }
      }
      if (typeof source[method] !== 'function') {
        return { ok: false, error: { kind: 'input', message: 'Unknown source method ' + method } }
      }
      try {
        const value = source[method](...(Array.isArray(args) ? args : []))
        return { ok: true, value }
      } catch (error) {
        return { ok: false, error: serializeError(error) }
      }
    },
  }
}

export function invokeSyncJson(bridge, requestJson) {
  try {
    const req = JSON.parse(requestJson)
    if (!req || typeof req !== 'object') {
      return JSON.stringify({ ok: false, error: { kind: 'input', message: 'Invalid request payload' } })
    }
    return JSON.stringify(bridge.invoke(req.sourceId, req.method, req.args ?? []))
  } catch (error) {
    return JSON.stringify({ ok: false, error: serializeError(error) })
  }
}
