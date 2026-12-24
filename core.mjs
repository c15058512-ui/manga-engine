// Portable entry point. The host supplies URL resolution and all I/O.
import { document } from './mapping.mjs'
import { card, chapter, clean, details, fail, unique } from './normalize.mjs'

const lists = ['popular', 'latest', 'search']
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const string = value => typeof value === 'string' && value.trim().length > 0
const origin = url => url.match(/^https:\/\/[^/?#]+/)?.[0]
const positive = n => Number.isSafeInteger(n) && n > 0

export function validateDefinition(d) {
  function check(condition, field) {
    if (!condition) fail('definition', 'Invalid source field ' + field)
  }
  check(d?.version === '0.1', 'version')
  check(string(d.id) && /^[a-z][a-z0-9-]*$/.test(d.id), 'id')
  check(string(d.name), 'name')
  check(string(d.language) && /^[a-z]{2}$/.test(d.language), 'language')
  check(typeof d.nsfw === 'boolean', 'nsfw')
  if (d.mihonId !== undefined) check(string(d.mihonId) && /^\d+$/.test(d.mihonId), 'mihonId')
  if (d.contentWarning != null) check(['safe', 'mixed', 'nsfw'].includes(d.contentWarning), 'contentWarning')
  if (d.smoke != null) check(string(d.smoke.query) && (d.smoke.title == null || string(d.smoke.title)), 'smoke')
  check(d.cookies == null || ['omit', 'session'].includes(d.cookies), 'cookies')
  const validOrigin = value => string(value) && /^https:\/\/[a-z0-9.-]+(?::\d+)?$/.test(value)
  check(validOrigin(d.baseUrl), 'baseUrl')
  if (d.origins != null) check(Array.isArray(d.origins) && d.origins.every(validOrigin), 'origins')
  if (d.imageOrigins != null) check(Array.isArray(d.imageOrigins) && d.imageOrigins.every(value =>
    validOrigin(value) || (string(value) && /^https:\/\/\*\.[a-z0-9.-]+\.[a-z]+$/.test(value))), 'imageOrigins')
  for (const headers of [d.headers, d.imageHeaders]) {
    if (headers != null) check(object(headers) && Object.values(headers).every(string), 'headers')
  }
  function rule(r) {
    return string(r) || (Array.isArray(r) && r.length === 1 && !Array.isArray(r[0]) && rule(r[0])) ||
      (object(r) && (string(r.select) || string(r.format)) &&
        (!r.pattern || string(r.pattern)) && (!r.transform || string(r.transform)))
  }
  function fields(map, required, key) {
    check(object(map) && required.every(k => rule(map[k])) && Object.values(map).every(rule), key)
  }
  const ops = d.operations
  for (const key of [...lists, 'series', 'pages', 'chapters']) {
    const plan = key === 'chapters' ? ops?.series?.chapters : ops?.[key]
    check(object(plan) && (string(plan.url) || (key === 'chapters' && plan.url == null)), key)
    check(plan.method == null || plan.method === 'GET' || (key === 'chapters' && plan.method === 'POST' && plan.url), key + '.method')
    check(plan.kind == null || ['json', 'text'].includes(plan.kind), key + '.kind')
    if (plan.embeddedJson != null) check(string(plan.embeddedJson) && plan.kind !== 'json', key + '.embeddedJson')
    if (plan.idUrl != null) check(string(plan.idUrl) && plan.idUrl.includes('{id}'), key + '.idUrl')
    if (plan.total != null) check(key === 'chapters' && !plan.next && plan.url && rule(plan.total), 'chapters.total')
    if (plan.next != null) check(key === 'chapters' && rule(plan.next), 'chapters.next')
    if (plan.pageSize != null || plan.url?.includes('{offset}')) check(positive(plan.pageSize), key + '.pageSize')
    if (plan.filters != null) {
      check(key === 'search' && object(plan.filters), 'filters')
      for (const [k, values] of Object.entries(plan.filters)) {
        check(/^[a-z]\w*$/.test(k) && !['page', 'offset', 'baseUrl', 'language', 'query'].includes(k)
          && plan.url.includes('{' + k + '}') && Array.isArray(values) && values.length && values.every(string), 'filter ' + k)
      }
    }
    for (const name of ['idPattern', 'excludeUrlPattern']) {
      if (plan[name] == null) continue
      check(string(plan[name]), name)
      try { new RegExp(plan[name]) } catch { fail('definition', 'Invalid pattern ' + name) }
    }
    if (key !== 'series') check(string(plan.items), key + '.items')
    if (lists.includes(key)) fields(plan.fields ?? d.card, ['title', 'cover', 'url'], key + '.fields')
    if (key === 'series') fields(plan.fields, ['title', 'cover'], 'series.fields')
    if (key === 'chapters') fields(plan.fields, ['url'], 'chapters.fields')
    if (key === 'pages') check(rule(plan.value), 'pages.value')
  }
  return d
}

function expand(template, args) {
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    if (!Object.hasOwn(args, key) || args[key] == null) fail('input', 'Missing URL parameter ' + key)
    return args[key]
  })
}

function checkResponse(response) {
  const { status, body } = response
  if ([401, 403, 503].includes(status) ||
      /<title[^>]*>\s*(?:just a moment|ddos-guard|attention required!|checking your browser)|\/cdn-cgi\/challenge-platform\/.*orchestrate|bot challenge not passed/i.test(body.slice(0, 8192))) {
    fail('challenge', 'Host review required (HTTP ' + status + ')', status)
  }
  if (status < 200 || status >= 300) fail('http', 'HTTP ' + status, status)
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

export function createSource(definition, host) {
  const d = validateDefinition(definition)
  const { baseUrl, operations: ops, id: sourceId, language, cookies = 'omit' } = d
  const origins = [baseUrl, ...(d.origins ?? [])]
  const imageOrigins = [baseUrl, ...(d.imageOrigins ?? [])]
  function resolve(value, base = baseUrl) {
    const url = host.resolveUrl(value, base)
    if (!origins.includes(origin(url))) fail('input', 'Unapproved document origin')
    return url
  }
  function image(value, base = baseUrl) {
    if (!string(value)) fail('parse', 'Missing image URL')
    const url = host.resolveUrl(value, base)
    const target = origin(url)
    const allowed = imageOrigins.some(entry => entry === target ||
      (entry.startsWith('https://*.') && target?.endsWith(entry.slice('https://*'.length))))
    if (!allowed) fail('input', 'Unapproved image origin ' + target)
    return url
  }
  const headers = (map, args) => Object.fromEntries(
    Object.entries(map ?? {}).map(([k, v]) => [k, expand(v, { baseUrl, ...args })])
  )
  async function load(plan, args, next) {
    const url = resolve(next ?? expand(plan.url, { baseUrl, language, ...args }))
    const response = await host.request({
      sourceId, url, origins, cookies, headers: headers(d.headers, args),
      kind: plan.kind ?? 'text', method: plan.method ?? 'GET',
    })
    checkResponse(response)
    return { doc: document(response.body, plan), url: resolve(response.url) }
  }
  async function list(key, page = 1, query, filters = {}) {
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
    if (local && page > 1 && !plan.pageSize) return []
    const offset = (page - 1) * (plan.pageSize ?? 0)
    const { doc, url } = await load(plan, { ...params, query: encodeURIComponent(query?.trim() ?? ''), page, offset })
    const rows = doc.items(plan.items).map(el => card(doc.fields(plan.fields ?? d.card, el),
      value => resolve(value, url), value => image(value, url)))
    const result = unique(rows)
    return local && plan.pageSize ? result.slice(offset, offset + plan.pageSize) : result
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

  async function chapterList(plan, args, series) {
    const chapters = [], visited = new Set()
    const exclude = plan.excludeUrlPattern && new RegExp(plan.excludeUrlPattern)
    let next, offset = 0
    // Follow numbered API chunks or site-provided navigation, never an open-ended crawl.
    for (let page = 1; page <= 50; page++) {
      const { doc, url } = next || plan.url ? await load(plan, { ...args, page, offset }, next) : series
      if (visited.has(url)) fail('parse', 'Chapter pagination loop')
      visited.add(url)
      const rows = doc.items(plan.items)
      for (const el of rows) {
        const entry = chapter(doc.fields(plan.fields, el), value => resolve(value, url), language)
        if (!exclude?.test(entry.url)) chapters.push(entry)
      }
      offset += rows.length
      if (plan.total) {
        const total = Number(doc.value(plan.total))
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

  async function series(value) {
    const plan = ops.series
    const args = identify(value, plan)
    const result = await load(plan, args)
    const row = result.doc.fields(plan.fields)
    const chapters = await chapterList(plan.chapters, args, result)
    return details(row, args.url, value => image(value, result.url), chapters)
  }
  async function pages(value) {
    const plan = ops.pages
    const { doc, url } = await load(plan, identify(value, plan))
    const result = doc.items(plan.items).map(el => image(doc.value(plan.value, el), url))
    if (!result.length) fail('empty', 'No page images')
    return result
  }
  function imageRequest(imageUrl, chapterUrl) {
    const url = image(imageUrl)
    const allowed = [...new Set([origin(url), ...imageOrigins.filter(item => !item.includes('*'))])]
    const args = { url: chapterUrl && resolve(chapterUrl) }
    return {
      sourceId, url, origins: allowed, cookies, kind: 'image', method: 'GET',
      headers: headers(d.imageHeaders, args),
    }
  }
  return {
    id: sourceId, name: d.name, language, nsfw: d.nsfw, baseUrl,
    mihonId: d.mihonId, packageName: d.packageName, contentWarning: d.contentWarning,
    popular: wrap(page => list('popular', page)),
    latest: wrap(page => list('latest', page)),
    search: wrap((query, page, filters) => list('search', page, query, filters)),
    series: wrap(series), pages: wrap(pages), imageRequest,
    probe: wrap(async (url, chapterUrl) => {
      const response = await host.request(imageRequest(url, chapterUrl))
      checkResponse(response)
      const { status, contentType, bytes } = response
      if (status !== 200 || !/^image\/[\w.+-]+$/.test(contentType) || !(bytes >= 1024)) {
        fail('image', 'Invalid first image (' + status + ', ' + contentType + ', ' + bytes + ' bytes)', status)
      }
      return { status, contentType, bytes }
    }),
  }
}
