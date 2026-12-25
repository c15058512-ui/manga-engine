// Portable entry point. Pure-JS URL resolution is built in; the host supplies I/O.
import { validateSelector } from './html.mjs'
import { document, hasTransform, splitAlternatives } from './mapping.mjs'
import { card, chapter, details, fail, unique } from './normalize.mjs'
import { isPrivateHost, resolveUrl as defaultResolveUrl, urlOrigin } from './url.mjs'

const lists = ['popular', 'latest', 'search']
const builtInTokens = new Set(['baseUrl', 'language', 'page', 'offset', 'query', 'url', 'id'])
const forbiddenHeaders = new Set(['host', 'cookie', 'authorization', 'proxy-authorization', 'connection', 'content-length', 'transfer-encoding'])
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const string = value => typeof value === 'string' && value.trim().length > 0
export const positive = n => Number.isSafeInteger(n) && n > 0

export function validateHostOrigin(value, allowWildcard = false) {
  if (!string(value)) return false
  if (allowWildcard && /^https:\/\/\*\.[a-z0-9.-]+\.[a-z]+$/.test(value)) {
    const bare = value.slice('https://*.'.length)
    return !isPrivateHost(bare)
  }
  const match = value.match(/^https:\/\/([a-z0-9.-]+)(?::\d+)?$/)
  return Boolean(match && !isPrivateHost(match[1]))
}

function validateTemplateTokens(template, allowedTokens, check, field) {
  for (const [, name] of String(template).matchAll(/\{(\w+)\}/g)) {
    check(allowedTokens.has(name), field + ' token {' + name + '}')
  }
}

function validateRuleSelectors(rule, isJson, check, field) {
  if (typeof rule === 'string') {
    if (isJson) return
    for (const alt of splitAlternatives(rule)) {
      const match = alt.match(/@([\w:-]+)$/)
      const css = (match ? alt.slice(0, match.index) : alt).trim()
      if (css) {
        try { validateSelector(css) } catch { check(false, field + ' selector ' + css) }
      }
    }
    return
  }
  if (Array.isArray(rule)) {
    validateRuleSelectors(rule[0], isJson, check, field)
    return
  }
  if (rule.select) validateRuleSelectors(rule.select, isJson, check, field)
  if (rule.format) {
    for (const [, fieldRule] of rule.format.matchAll(/\{([^{}]+)\}/g)) {
      validateRuleSelectors(fieldRule, isJson, check, field)
    }
  }
}

export function validateDefinition(d) {
  function check(condition, field) {
    if (!condition) fail('definition', 'Invalid source field ' + field)
  }
  check(d?.version === '0.1', 'version')
  check(string(d.id) && /^[a-z][a-z0-9-]*$/.test(d.id), 'id')
  check(string(d.name), 'name')
  check(string(d.language) && /^[a-z]{2}$/.test(d.language), 'language')
  check(typeof d.nsfw === 'boolean', 'nsfw')
  if (d.packageName !== undefined) check(string(d.packageName) && /^\w+(?:\.\w+)+$/.test(d.packageName), 'packageName')
  if (d.mihonId !== undefined) check(string(d.mihonId) && /^\d+$/.test(d.mihonId), 'mihonId')
  if (d.contentWarning != null) check(['safe', 'mixed', 'nsfw'].includes(d.contentWarning), 'contentWarning')
  if (d.challenge != null) check(['none', 'cloudflare', 'ddosguard', 'login'].includes(d.challenge), 'challenge')
  if (d.supportsLatest !== undefined) check(typeof d.supportsLatest === 'boolean', 'supportsLatest')
  if (d.smoke != null) check(string(d.smoke.query) && (d.smoke.title == null || string(d.smoke.title)), 'smoke')
  check(d.cookies == null || ['omit', 'session'].includes(d.cookies), 'cookies')
  check(validateHostOrigin(d.baseUrl, false), 'baseUrl')
  if (d.origins != null) check(Array.isArray(d.origins) && d.origins.every(v => validateHostOrigin(v, false)), 'origins')
  if (d.imageOrigins != null) check(Array.isArray(d.imageOrigins) && d.imageOrigins.every(v => validateHostOrigin(v, true)), 'imageOrigins')
  for (const [label, map] of [['headers', d.headers], ['imageHeaders', d.imageHeaders]]) {
    if (map == null) continue
    check(object(map), label)
    for (const [k, v] of Object.entries(map)) {
      check(string(k) && !forbiddenHeaders.has(k.toLowerCase()) && string(v), label + '.' + k)
      const allowed = label === 'imageHeaders' ? new Set(['baseUrl', 'url']) : new Set(['baseUrl'])
      validateTemplateTokens(v, allowed, check, label + '.' + k)
    }
  }
  function rule(r, field, isJson) {
    if (string(r)) {
      validateRuleSelectors(r, isJson, check, field)
      return true
    }
    if (Array.isArray(r) && r.length === 1 && !Array.isArray(r[0])) {
      return rule(r[0], field, isJson)
    }
    if (!object(r)) return false
    const hasSource = r.select !== undefined || r.format !== undefined
    if (!hasSource) return false
    if (r.select !== undefined && !string(r.select)) return false
    if (r.format !== undefined && !string(r.format)) return false
    if (r.pattern !== undefined) {
      if (!string(r.pattern)) return false
      try { new RegExp(r.pattern, 'i') } catch { check(false, field + '.pattern') }
    }
    if (r.transform !== undefined) {
      if (!hasTransform(r.transform)) check(false, field + '.transform')
    }
    validateRuleSelectors(r, isJson, check, field)
    return true
  }
  function fields(map, required, key, isJson) {
    check(object(map), key)
    for (const reqKey of required) check(Object.hasOwn(map, reqKey) && rule(map[reqKey], key + '.' + reqKey, isJson), key + '.' + reqKey)
    for (const [k, v] of Object.entries(map)) check(rule(v, key + '.' + k, isJson), key + '.' + k)
  }
  const ops = d.operations
  for (const key of [...lists, 'series', 'pages', 'chapters']) {
    const plan = key === 'chapters' ? ops?.series?.chapters : ops?.[key]
    check(object(plan) && (string(plan.url) || (key === 'chapters' && plan.url == null)), key)
    check(plan.method == null || plan.method === 'GET' || (key === 'chapters' && plan.method === 'POST' && plan.url), key + '.method')
    check(plan.kind == null || ['json', 'text'].includes(plan.kind), key + '.kind')
    if (plan.embeddedJson != null) check(string(plan.embeddedJson) && plan.kind !== 'json', key + '.embeddedJson')
    if (plan.embeddedSelector != null) {
      check(string(plan.embeddedSelector) && plan.kind !== 'json', key + '.embeddedSelector')
      try { validateSelector(plan.embeddedSelector) } catch { check(false, key + '.embeddedSelector') }
    }
    if (plan.idUrl != null) check(string(plan.idUrl) && plan.idUrl.includes('{id}'), key + '.idUrl')
    const isJson = plan.kind === 'json' || Boolean(plan.embeddedJson) || Boolean(plan.embeddedSelector)
    if (plan.total != null) check(key === 'chapters' && !plan.next && plan.url && rule(plan.total, 'chapters.total', isJson), 'chapters.total')
    if (plan.next != null) check(key === 'chapters' && rule(plan.next, 'chapters.next', isJson), 'chapters.next')
    if (plan.pageSize != null || plan.url?.includes('{offset}')) check(positive(plan.pageSize), key + '.pageSize')
    const allowedTokens = new Set(builtInTokens)
    if (plan.filters != null) {
      check(key === 'search' && object(plan.filters), 'filters')
      for (const [k, values] of Object.entries(plan.filters)) {
        check(/^[a-z]\w*$/.test(k) && !['page', 'offset', 'baseUrl', 'language', 'query'].includes(k)
          && plan.url.includes('{' + k + '}') && Array.isArray(values) && values.length && values.every(string), 'filter ' + k)
        allowedTokens.add(k)
      }
    }
    if (plan.url) validateTemplateTokens(plan.url, allowedTokens, check, key + '.url')
    for (const name of ['idPattern', 'excludeUrlPattern']) {
      if (plan[name] == null) continue
      check(string(plan[name]), name)
      try { new RegExp(plan[name]) } catch { fail('definition', 'Invalid pattern ' + name) }
    }
    if (key !== 'series') {
      check(string(plan.items), key + '.items')
      if (!isJson) {
        try { validateSelector(plan.items) } catch { check(false, key + '.items selector') }
      }
    }
    if (lists.includes(key)) fields(plan.fields ?? d.card, ['title', 'cover', 'url'], key + '.fields', isJson)
    if (key === 'series') fields(plan.fields, ['title', 'cover'], 'series.fields', isJson)
    if (key === 'chapters') fields(plan.fields, ['url'], 'chapters.fields', isJson)
    if (key === 'pages') check(rule(plan.value, 'pages.value', isJson), 'pages.value')
  }
  return d
}

export function expand(template, args) {
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    if (!Object.hasOwn(args, key) || args[key] == null) fail('input', 'Missing URL parameter ' + key)
    return args[key]
  })
}

export function checkResponse(response, meta = {}) {
  const { status, body = '', contentType = '' } = response
  const isTextLike = !contentType || /^(?:text\/|application\/xhtml)/.test(contentType)
  const challengeBody = isTextLike &&
    /<title[^>]*>\s*(?:just a moment|ddos-guard|attention required!|checking your browser)|\/cdn-cgi\/challenge-platform\/.*orchestrate|cf[-_]chl|bot challenge not passed/i.test(body.slice(0, 65536))
  const extra = { url: response.url, method: meta.method, contentType, retryAfter: response.retryAfter, retryCode: response.retryCode }
  if ([401, 403, 503].includes(status) || challengeBody) {
    fail('challenge', 'Host review required (HTTP ' + status + ')', status, extra)
  }
  if (status === 429) fail('rate_limit', 'HTTP 429', status, extra)
  if (status < 200 || status >= 300) fail('http', 'HTTP ' + status, status, extra)
}

function wrap(fn) {
  return async (...args) => {
    try { return await fn(...args) }
    catch (e) {
      if (e.kind) throw e
      fail('parse', e instanceof SyntaxError ? 'Malformed JSON or selector' : e.message)
    }
  }
}

export function createSource(definition, host = {}) {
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
  async function load(plan, args, next, signal) {
    const url = resolve(next ?? expand(plan.url, { baseUrl, language, ...args }))
    const method = plan.method ?? 'GET'
    const response = await host.request({
      sourceId, url, origins, cookies, headers: headers(d.headers, args),
      kind: plan.kind ?? 'text', method, ...(signal ? { signal } : {}),
    })
    checkResponse(response, { method })
    return { doc: document(response.body, plan), url: resolve(response.url) }
  }
  async function listWithMeta(key, page = 1, query, filters = {}, opts = {}) {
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
    const { doc, url } = await load(plan, { ...params, query: encodeURIComponent(query?.trim() ?? ''), page, offset }, undefined, opts.signal)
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
  async function list(key, page = 1, query, filters = {}, opts = {}) {
    return (await listWithMeta(key, page, query, filters, opts)).items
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

  async function chapterList(plan, args, series, signal) {
    const chapters = [], visited = new Set()
    const exclude = plan.excludeUrlPattern && new RegExp(plan.excludeUrlPattern)
    let next, offset = 0
    // Follow numbered API chunks or site-provided navigation, never an open-ended crawl.
    for (let page = 1; page <= 50; page++) {
      if (signal?.aborted) fail('http', 'Aborted')
      const { doc, url } = next || plan.url ? await load(plan, { ...args, page, offset }, next, signal) : series
      if (visited.has(url)) fail('parse', 'Chapter pagination loop')
      visited.add(url)
      const rows = doc.items(plan.items)
      for (const el of rows) {
        const raw = doc.fields(plan.fields, el)
        // Skip excluded non-chapter / locked JS links BEFORE URL resolution.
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

  async function seriesDetails(value, opts = {}) {
    const plan = ops.series
    const args = identify(value, plan)
    const result = await load(plan, args, undefined, opts.signal)
    const row = result.doc.fields(plan.fields)
    const canonicalUrl = plan.kind === 'json' ? args.url : result.url
    return { ...details(row, canonicalUrl, v => image(v, result.url), []), _rawResult: result, _args: args }
  }

  async function series(value, opts = {}) {
    const plan = ops.series
    const args = identify(value, plan)
    const result = await load(plan, args, undefined, opts.signal)
    const row = result.doc.fields(plan.fields)
    const chapters = await chapterList(plan.chapters, args, result, opts.signal)
    const canonicalUrl = plan.kind === 'json' ? args.url : result.url
    return details(row, canonicalUrl, v => image(v, result.url), chapters)
  }

  async function chapters(value, opts = {}) {
    const plan = ops.series
    const args = identify(value, plan)
    const result = plan.chapters.url ? null : await load(plan, args, undefined, opts.signal)
    return chapterList(plan.chapters, args, result, opts.signal)
  }

  async function pages(value, opts = {}) {
    const plan = ops.pages
    const { doc, url } = await load(plan, identify(value, plan), undefined, opts.signal)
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
    popular: wrap((page, opts) => list('popular', page, undefined, undefined, opts)),
    latest: wrap((page, opts) => list('latest', page, undefined, undefined, opts)),
    search: wrap((query, page, filters, opts) => list('search', page, query, filters, opts)),
    popularPage: wrap((page, opts) => listWithMeta('popular', page, undefined, undefined, opts)),
    latestPage: wrap((page, opts) => listWithMeta('latest', page, undefined, undefined, opts)),
    searchPage: wrap((query, page, filters, opts) => listWithMeta('search', page, query, filters, opts)),
    series: wrap(series),
    seriesDetails: wrap(async (value, opts) => {
      const { _rawResult, _args, ...publicInfo } = await seriesDetails(value, opts)
      return publicInfo
    }),
    chapters: wrap(chapters),
    pages: wrap(pages),
    imageRequest,
    probe: wrap(async (url, chapterUrl) => {
      const req = imageRequest(url, chapterUrl)
      const response = await host.request(req)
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
