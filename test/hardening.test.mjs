import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { createBridge } from '../bridge.mjs'
import { parseHtml, select, textContent } from '../html.mjs'
import { document } from '../mapping.mjs'
import { chapter, chapterDate, details } from '../normalize.mjs'
import { createNodeHost, createSource, loadDefinitions, validateDefinition } from '../runtime.mjs'
import { isPrivateHost, resolveUrl } from '../url.mjs'

const defs = await loadDefinitions()

function fixture(id, ...bodies) {
  const calls = []
  const source = createSource(defs.get(id), {
    async request(request) {
      calls.push(request)
      const next = bodies.shift()
      if (next === undefined) throw Error('Unexpected request ' + request.url)
      return { status: 200, url: request.url, contentType: 'text/html', body: '', ...(typeof next === 'string' ? { body: next } : next) }
    },
  })
  return { source, calls }
}

test('HTML scanner avoids ReDoS and handles unquoted /, =, comments, noscript, entities and spacing', () => {
  const t0 = performance.now()
  parseHtml('<a '.repeat(20000))
  assert.ok(performance.now() - t0 < 500, 'Expected linear-time HTML parsing')

  const root = parseHtml('<a href=/manga/one-piece/><span>One Piece</span></a>' +
    '<a class="q" href=/fr/genre/list?title_no=123&page=2>Link</a>' +
    '<!--><p class="desc">Synopsis<div>Footer</div>' +
    '<tr><th>Auteur<td>Oda</tr>' +
    '<dl><dt>Status<dd>Ongoing</dl>' +
    '<div class="pages"><img data-src="https://a/1.jpg"><noscript><img src="https://a/1.jpg"></noscript></div>' +
    '<p class="fr">C&oelig;ur &#146; &AMP;</p>')

  const [firstA] = select(root, 'a')
  assert.equal(firstA.attrs.href, '/manga/one-piece/')
  assert.equal(textContent(firstA), 'One Piece')

  const [queryA] = select(root, 'a.q')
  assert.equal(queryA.attrs.href, '/fr/genre/list?title_no=123&page=2')

  assert.equal(textContent(select(root, '.desc')[0]), 'Synopsis')
  assert.equal(textContent(select(root, 'tr td')[0]), 'Oda')
  assert.equal(textContent(select(root, 'dt + dd')[0]), 'Ongoing')
  assert.equal(select(root, '.pages img').length, 1)
  assert.equal(textContent(select(root, '.fr')[0]), 'Cœur ’ &')
  assert.equal(textContent(parseHtml('<p>Hello</p>World')), 'Hello World')
  assert.equal(textContent(parseHtml('<tr><td>Author</td><td>Oda</td></tr>')), 'Author Oda')
})

test('mapping supports mixed-case @attr, quoted |, typed JSON filters and balanced markdown links', () => {
  const doc = document('<div title="A | B">Label</div><img data-src="/c.png">', {})
  assert.equal(doc.value('img@data-Src'), '/c.png')
  assert.equal(doc.value('div[title="A | B"]'), 'Label')

  const jdoc = document(JSON.stringify({
    items: [
      { active: true, id: 1, mime: 'image.png', name: 'Match' },
      { active: false, id: 2, mime: 'text/plain', name: 'Skip' },
    ],
  }), { kind: 'json' })
  assert.equal(jdoc.value('items.[active=true].name'), 'Match')
  assert.equal(jdoc.value('items.[id=1].name'), 'Match')
  assert.equal(jdoc.value('items.[mime=image.png].name'), 'Match')

  const md = document(JSON.stringify({ d: 'See [Wiki](https://example.org/Naruto_(manga)) **bold**' }), { kind: 'json' })
  assert.equal(md.value({ select: 'd', transform: 'plain' }), 'See Wiki bold')
})

test('normalize handles French Episode, leading digits, negated status, WEBTOON schedules and dates', () => {
  const link = v => 'https://example.org' + v
  assert.equal(chapter({ name: 'Épisode 12', url: '/12' }, link, 'fr').number, 12)
  assert.equal(chapter({ name: 'Saison 1 Ép. 12', url: '/12' }, link, 'fr').number, 12)
  assert.equal(chapter({ name: '100 Girlfriends - Chapter 5', url: '/5' }, link, 'en').number, 5)
  assert.equal(chapter({ name: 'Chapitre 7', number: 'Chapitre 7', url: '/7' }, link, 'fr').number, 7)

  assert.equal(details({ title: 'T', url: 'https://e/1', cover: 'https://e/c', status: 'Non fini' }, 'https://e/1', v => v, []).status, 'ongoing')
  assert.equal(details({ title: 'T', url: 'https://e/1', cover: 'https://e/c', status: 'TOUS LES DIMANCHES' }, 'https://e/1', v => v, []).status, 'ongoing')
  assert.equal(details({ title: 'T', url: 'https://e/1', cover: 'https://e/c', status: 'En pause' }, 'https://e/1', v => v, []).status, 'hiatus')
  assert.equal(details({ title: 'T', url: 'https://e/1', cover: 'https://e/c', status: 'Annulé' }, 'https://e/1', v => v, []).status, 'cancelled')

  assert.equal(chapterDate('1er janvier 2026'), '2026-01-01')
  assert.equal(chapterDate('2026/12/19'), '2026-12-19')
  assert.equal(chapterDate('19 maybe 2026'), null)
  assert.equal(chapterDate(1766102400), '2025-12-19')
})

test('pure-JS resolveUrl and isPrivateHost enforce HTTPS and block private addresses', () => {
  assert.equal(resolveUrl('../x y?a=1', 'https://Reader.Example:443/path/title'), 'https://reader.example/x%20y?a=1')
  assert.equal(resolveUrl('//cdn.example/p.png', 'https://reader.example/'), 'https://cdn.example/p.png')
  assert.equal(isPrivateHost('127.0.0.1'), true)
  assert.equal(isPrivateHost('localhost'), true)
  assert.equal(isPrivateHost('169.254.169.254'), true)
  assert.equal(isPrivateHost('[::1]'), true)
  assert.equal(isPrivateHost('mangadex.org'), false)

  const base = structuredClone(defs.get('fr-lelmanga'))
  for (const invalid of [
    { ...base, baseUrl: 'https://127.0.0.1:8080' },
    { ...base, headers: { Cookie: 'a=b' } },
    { ...base, operations: { ...base.operations, popular: { ...base.operations.popular, url: '/p?x={unknown}' } } },
    { ...base, card: { ...base.card, title: 'div:bogus-pseudo' } },
    { ...base, card: { ...base.card, title: { select: 'h1', transform: 'missing' } } },
  ]) {
    assert.throws(() => validateDefinition(invalid), { kind: 'definition' })
  }
})

test('node-host accepts parent-domain cf_clearance on www.* hosts, rejects TLD Domain, falls back on unknown charset', async () => {
  const seen = []
  const host = createNodeHost({
    intervalMs: 0,
    fetchImpl: (url, { headers }) => {
      seen.push(headers.get('cookie'))
      if (url.endsWith('/cf')) {
        const res = new Response('ok', { headers: { 'Content-Type': 'text/html; charset=utf8mb4' } })
        res.headers.append('Set-Cookie', 'cf_clearance=ok123 ; Domain=.lelmanga.com; Path=/')
        res.headers.append('Set-Cookie', 'bad=no; Domain=com; Path=/')
        return res
      }
      return new Response('ok')
    },
  })
  const req = { sourceId: 'lel', url: 'https://www.lelmanga.com/cf', origins: ['https://www.lelmanga.com'], cookies: 'session' }
  const first = await host.request(req)
  assert.equal(first.body, 'ok')
  await host.request({ ...req, url: 'https://www.lelmanga.com/next' })
  assert.deepEqual(seen, [null, 'cf_clearance=ok123'])
})

test('imageRequest keeps wildcard origins for CDN redirects and handles omitted chapterUrl', () => {
  const source = createSource(defs.get('en-mangadex'), createNodeHost())
  const req = source.imageRequest('https://node1.mangadex.network/data/hash/1.jpg')
  assert.deepEqual(req.originPatterns, ['https://*.mangadex.network'])
  assert.equal(req.headers.Referer, 'https://mangadex.org/')
  assert.throws(() => source.imageRequest('https://node1.mangadex.network/1.jpg', ''), { kind: 'input' })
})

test('chapterList skips javascript:void(0) links before resolving URLs and rejects boolean total', async () => {
  const html = '<div class="post-title"><h1>Book</h1></div><div class="summary_image"><img src="/c"></div>' +
    '<ul class="listing-chapters_wrap"><li class="wp-manga-chapter"><a href="javascript:void(0)">Locked</a></li>' +
    '<li class="wp-manga-chapter"><a href="/ch-1">Chapter 1</a></li></ul>'
  const { source } = fixture('en-mangaread', html)
  const info = await source.series('/manga/book/')
  assert.equal(info.chapters.length, 1)
  assert.equal(info.chapters[0].name, 'Chapter 1')

  const badFeed = fixture('en-mangadex',
    JSON.stringify({ data: { id: 'a'.repeat(36), attributes: { title: { en: 'X' }, description: { en: 'D' } }, relationships: [{ type: 'cover_art', attributes: { fileName: '1.jpg' } }] } }),
    JSON.stringify({ data: [], total: false }),
  )
  await assert.rejects(badFeed.source.series('a'.repeat(36)), { kind: 'parse' })
})

test('all four previously untested sources + en-mangapill parse fixture HTML correctly', async () => {
  const wc = fixture('en-weebcentral',
    '<article class="bg-base-300"><a href="/series/01ABC/death-note"><picture><img src="https://temp.compsci88.com/c.jpg"></picture><div class="text-ellipsis">Death Note</div></a></article>',
    '<div id="chapter-images"><img alt="Page 1" src="https://temp.compsci88.com/1.jpg"></div>',
  )
  assert.equal((await wc.source.popular(1))[0].title, 'Death Note')
  assert.equal((await wc.source.pages('https://weebcentral.com/chapters/01XYZ/?foo=1'))[0], 'https://temp.compsci88.com/1.jpg')
  assert.match(wc.calls[1].url, /\/chapters\/01XYZ\/images\?is_prev=False&reading_style=long_strip$/)

  const mp = fixture('en-mangapill',
    '<h1>FMA</h1><div class="container"><img src="https://cdn.readdetectiveconan.com/c.jpg"></div>' +
    '<p class="text--secondary">Desc</p><label>Status</label><div>Finished</div><div id="chapters"><a href="/chapters/1-1">Ch 1</a></div>',
  )
  const mpInfo = await mp.source.series('https://mangapill.com/manga/123/fma')
  assert.equal(mpInfo.title, 'FMA')
  assert.equal(mpInfo.status, 'completed')

  const mr = fixture('en-mangaread',
    '<div class="page-item-detail"><div class="post-title"><a href="/manga/naruto/">NARUTO</a></div><img data-src="https://www.mangaread.org/c.jpg"></div>',
  )
  assert.equal((await mr.source.popular(1))[0].title, 'NARUTO')

  const ps = fixture('fr-pantheonscan',
    '<div class="post-title"><h1>Solo</h1></div><div class="summary_image"><img src="/c.jpg"></div>' +
    '<div class="manga-excerpt"><div class="entry-content-single">Res</div></div>' +
    '<div class="post-status"><div class="post-content_item">Statut <div class="summary-content">En cours</div></div></div>',
    '<li class="wp-manga-chapter"><a href="/ch/1">Chapitre 1</a></li>',
  )
  const psInfo = await ps.source.series('solo')
  assert.equal(psInfo.status, 'ongoing')
  assert.equal(psInfo.chapters.length, 1)

  const ss = fixture('fr-sushiscan',
    '<h1 class="entry-title">One Piece</h1><div class="thumb"><img src="/c.jpg"></div>' +
    '<table class="infotable"><tr><td>Auteur</td><td>Oda</td></tr><tr><td>Statut</td><td>En cours</td></tr></table>' +
    '<div id="chapterlist"><li><a href="/op-1"><span class="chapternum">Ch 1</span></a></li></div>',
  )
  const ssInfo = await ss.source.series('one-piece')
  assert.equal(ssInfo.author, 'Oda')
  assert.equal(ssInfo.status, 'ongoing')
})

test('IIFE bundle executes in a bare classic-script VM with JSON-envelope bridge errors', async () => {
  const code = await readFile(new URL('../dist/manga-engine.iife.js', import.meta.url), 'utf8')
  const context = vm.createContext({})
  vm.runInContext(code, context)
  assert.equal(vm.runInContext('typeof MangaEngine.createBridge', context), 'function')
  const bridge = context.MangaEngine.createBridge([defs.get('fr-lelmanga')], {
    async request({ url }) {
      return { status: 403, url, contentType: 'text/html', body: '<title>Just a moment...</title>', bytes: 32 }
    },
  })
  const envelope = await bridge.invoke('fr-lelmanga', 'popular', [1])
  assert.equal(envelope.ok, false)
  assert.equal(envelope.error.kind, 'challenge')
  assert.equal(envelope.error.status, 403)
  assert.equal(envelope.error.url, 'https://www.lelmanga.com/manga?page=1&order=popular')
})
