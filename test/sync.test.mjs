import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { createBridge } from '../bridge.mjs'
import { createSyncBridge, invokeSyncJson } from '../sync.mjs'
import { resolveDefinition } from '../templates.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const madaraTemplate = JSON.parse(readFileSync(resolve(root, 'templates', 'madara.json'), 'utf8'))

const htmlDef = {
  version: '0.1',
  id: 'demo-html',
  name: 'Demo HTML',
  language: 'en',
  nsfw: false,
  baseUrl: 'https://demo.example',
  imageOrigins: ['https://cdn.demo.example'],
  imageHeaders: { Referer: '{baseUrl}/' },
  card: { title: 'a.title', url: 'a.title@href', cover: 'img@data-src|img@src' },
  operations: {
    popular: { url: '/popular?page={page}', items: '.card' },
    latest: { url: '/latest?page={page}', items: '.card' },
    search: { url: '/search?q={query}&page={page}', items: '.card' },
    series: {
      url: '{url}',
      fields: {
        title: 'h1',
        cover: '.cover img@src',
        description: '.desc',
        status: '.status',
      },
      chapters: {
        items: '.chapter',
        next: 'a.next@href',
        fields: { name: 'a', url: 'a@href', date: '.date' },
      },
    },
    pages: { url: '{url}', items: '.pages img', value: '@src' },
  },
}

const jsonDef = {
  version: '0.1',
  id: 'demo-json',
  name: 'Demo JSON',
  language: 'fr',
  nsfw: false,
  baseUrl: 'https://api.example',
  card: { title: 'title', url: { format: 'https://api.example/series/{id}' }, cover: 'cover' },
  operations: {
    popular: { url: '/list?page={page}', kind: 'json', items: 'data', pageSize: 2 },
    latest: { url: '/list?page={page}', kind: 'json', items: 'data', pageSize: 2 },
    search: { url: '/search?q={query}&page={page}', kind: 'json', items: 'data' },
    series: {
      url: '/series/{id}',
      idUrl: 'https://api.example/series/{id}',
      idPattern: '/series/([a-z0-9-]+)',
      kind: 'json',
      fields: { title: 'title', cover: 'cover', description: 'desc' },
      chapters: {
        url: '/series/{id}/chapters?offset={offset}',
        kind: 'json',
        items: 'items',
        total: 'total',
        pageSize: 1,
        fields: { name: 'name', url: { format: 'https://api.example/ch/{cid}' } },
      },
    },
    pages: { url: '/ch/{id}', idUrl: 'https://api.example/ch/{id}', idPattern: '/ch/([a-z0-9-]+)', kind: 'json', items: 'pages', value: '.' },
  },
}

const embeddedDef = {
  version: '0.1',
  id: 'demo-embed',
  name: 'Demo Embed',
  language: 'fr',
  nsfw: false,
  baseUrl: 'https://embed.example',
  card: { title: 'a', url: 'a@href', cover: 'img@src' },
  operations: {
    popular: { url: '/popular/{page}', items: '.item' },
    latest: { url: '/latest/{page}', items: '.item' },
    search: { url: '/search/{query}/{page}', items: '.item' },
    series: {
      url: '{url}',
      fields: { title: 'h1', cover: '.cover@src' },
      chapters: { items: '.ch', fields: { name: 'a', url: 'a@href' } },
    },
    pages: { url: '{url}', embeddedJson: 'ts_reader.run(', items: 'sources.0.images', value: '.' },
  },
}

const responses = new Map([
  ['https://demo.example/popular?page=1', { status: 200, contentType: 'text/html', body: '<div class="card"><a class="title" href="/m/1">Alpha</a><img data-src="https://cdn.demo.example/1.jpg"></div>' }],
  ['https://demo.example/search?q=one&page=1', { status: 200, contentType: 'text/html', body: '<div class="card"><a class="title" href="/m/1">Alpha</a><img src="/c.jpg"></div>' }],
  ['https://demo.example/m/1', { status: 200, contentType: 'text/html', body: '<h1>Alpha</h1><div class="cover"><img src="https://cdn.demo.example/1.jpg"></div><p class="desc">Story</p><span class="status">Ongoing</span><div class="chapter"><a href="/c/2">Ch 2</a><span class="date">2026-01-02</span></div><a class="next" href="/m/1?p=2">Next</a>' }],
  ['https://demo.example/m/1?p=2', { status: 200, contentType: 'text/html', body: '<div class="chapter"><a href="/c/1">Ch 1</a><span class="date">2026-01-01</span></div>' }],
  ['https://demo.example/c/1', { status: 200, contentType: 'text/html', body: '<div class="pages"><img src="https://cdn.demo.example/p1.jpg"><img src="https://cdn.demo.example/p2.jpg"></div>' }],
  ['https://demo.example/challenge', { status: 403, contentType: 'text/html', body: '<title>Just a moment...</title>' }],
  ['https://demo.example/ratelimit', { status: 429, contentType: 'text/plain', retryAfter: 30, body: 'Slow down' }],
  ['https://api.example/list?page=1', { status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: 's1', title: 'S1', cover: 'https://api.example/s1.jpg' }, { id: 's2', title: 'S2', cover: 'https://api.example/s2.jpg' }] }) }],
  ['https://api.example/series/s1', { status: 200, contentType: 'application/json', body: JSON.stringify({ title: 'S1', cover: 'https://api.example/s1.jpg', desc: 'Resume' }) }],
  ['https://api.example/series/s1/chapters?offset=0', { status: 200, contentType: 'application/json', body: JSON.stringify({ total: 2, items: [{ cid: 'c1', name: 'Ch 1' }] }) }],
  ['https://api.example/series/s1/chapters?offset=1', { status: 200, contentType: 'application/json', body: JSON.stringify({ total: 2, items: [{ cid: 'c2', name: 'Ch 2' }] }) }],
  ['https://embed.example/ch/1', { status: 200, contentType: 'text/html', body: '<script>ts_reader.run({"sources":[{"images":["https://embed.example/p1.webp","https://embed.example/p2.webp"]}]});</script>' }],
])

function mockResponse(req) {
  const hit = responses.get(req.url)
  if (!hit) return { url: req.url, status: 404, contentType: 'text/plain', body: 'not found', bytes: 9 }
  return { url: req.url, ...hit, bytes: hit.body.length }
}

test('sync bridge matches async bridge across HTML, JSON, embeddedJson, and pagination', async () => {
  const syncBridge = createSyncBridge([htmlDef, jsonDef, embeddedDef], { requestSync: mockResponse })
  const asyncBridge = createBridge([htmlDef, jsonDef, embeddedDef], { request: async req => mockResponse(req) })

  assert.deepEqual(syncBridge.list(), asyncBridge.list())

  for (const [id, method, args] of [
    ['demo-html', 'popularPage', [1]],
    ['demo-html', 'search', ['one', 1]],
    ['demo-html', 'series', ['https://demo.example/m/1']],
    ['demo-html', 'pages', ['https://demo.example/c/1']],
    ['demo-json', 'popularPage', [1]],
    ['demo-json', 'series', ['s1']],
    ['demo-embed', 'pages', ['https://embed.example/ch/1']],
  ]) {
    const syncRes = syncBridge.invoke(id, method, args)
    const asyncRes = await asyncBridge.invoke(id, method, args)
    assert.deepEqual(syncRes, asyncRes, `${id}.${method}`)
  }
})

test('sync bridge maps challenge, rate_limit, and unapproved origin errors', () => {
  const bridge = createSyncBridge([htmlDef], {
    requestSync(req) {
      if (req.url.includes('evil')) {
        return { url: 'https://evil.example/steal', status: 200, contentType: 'text/html', body: '', bytes: 0 }
      }
      return mockResponse(req)
    },
  })

  const chal = JSON.parse(invokeSyncJson(bridge, JSON.stringify({ sourceId: 'demo-html', method: 'pages', args: ['https://demo.example/challenge'] })))
  assert.equal(chal.ok, false)
  assert.equal(chal.error.kind, 'challenge')
  assert.equal(chal.error.status, 403)

  const rate = JSON.parse(invokeSyncJson(bridge, JSON.stringify({ sourceId: 'demo-html', method: 'pages', args: ['https://demo.example/ratelimit'] })))
  assert.equal(rate.ok, false)
  assert.equal(rate.error.kind, 'rate_limit')
  assert.equal(rate.error.retryAfter, 30)

  const evil = JSON.parse(invokeSyncJson(bridge, JSON.stringify({ sourceId: 'demo-html', method: 'pages', args: ['https://evil.example/steal'] })))
  assert.equal(evil.ok, false)
  assert.equal(evil.error.kind, 'input')

  const bad = JSON.parse(invokeSyncJson(bridge, '{not json'))
  assert.equal(bad.ok, false)
  assert.equal(bad.error.kind, 'parse')
})

test('bundled IIFE resolves bundledTemplates and executes sync calls in VM sandbox', () => {
  const bundleCode = readFileSync(resolve(root, 'dist', 'manga-engine.iife.js'), 'utf8')
  const ctx = vm.createContext({})
  vm.runInContext(bundleCode, ctx)
  assert.ok(ctx.MangaEngine?.bundledTemplates?.madara)
  assert.ok(ctx.MangaEngine?.bundledTemplates?.mangastream)

  const child = {
    extends: 'madara',
    id: 'fr-vm-demo',
    name: 'VM Demo',
    language: 'fr',
    baseUrl: 'https://vm.example',
  }
  const resolved = ctx.MangaEngine.resolveDefinition(child, ctx.MangaEngine.bundledTemplates)
  const expected = resolveDefinition(child, { madara: madaraTemplate })
  assert.deepEqual(JSON.parse(JSON.stringify(resolved)), expected)

  const bridge = ctx.MangaEngine.createSyncBridge([resolved], {
    requestSync(req) {
      return {
        url: req.url,
        status: 200,
        contentType: 'text/html',
        body: '<div class="page-item-detail"><div class="post-title"><a href="/manga/test/">Test</a></div><img data-src="https://vm.example/cover.jpg"></div>',
        bytes: 128,
      }
    },
  })
  const envelope = JSON.parse(ctx.MangaEngine.invokeSyncJson(bridge, JSON.stringify({
    sourceId: 'fr-vm-demo',
    method: 'popularPage',
    args: [1],
  })))
  assert.equal(envelope.ok, true)
  assert.equal(envelope.value.items.length, 1)
  assert.equal(envelope.value.items[0].title, 'Test')
})
