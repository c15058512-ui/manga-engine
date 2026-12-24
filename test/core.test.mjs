import test from 'node:test'
import assert from 'node:assert/strict'
import { createNodeHost, createSource, loadDefinitions, validateDefinition } from '../runtime.mjs'
import { chapterDate } from '../normalize.mjs'
import { document } from '../mapping.mjs'

const defs = await loadDefinitions()

// Only the documented bridge crosses into the portable runtime.
function fixture(id, ...bodies) {
  const calls = []
  const source = createSource(defs.get(id), {
    resolveUrl: createNodeHost().resolveUrl,
    async request(request) {
      calls.push(request)
      const next = bodies.shift()
      if (next === undefined) throw Error('Unexpected request ' + request.url)
      return { status: 200, url: request.url, body: '', ...(typeof next === 'string' ? { body: next } : next) }
    },
  })
  return { source, calls }
}

test('ten independent definitions with lossless mirror IDs, five per language', () => {
  const all = [...defs.values()]
  assert.equal(all.length, 10)
  assert.equal(new Set(all.map(d => d.baseUrl)).size, 10)
  assert.equal(new Set(all.map(d => d.mihonId)).size, 10)
  for (const language of ['fr', 'en']) assert.equal(all.filter(d => d.language === language).length, 5)
  for (const d of all) {
    assert.equal(typeof d.mihonId, 'string')
    assert.match(d.packageName, /^eu\.kanade\.tachiyomi\.extension\./)
    assert.ok(d.smoke.query && d.smoke.title)
    assert.equal(d.nsfw, d.contentWarning === 'nsfw')
    assert.deepEqual(validateDefinition(JSON.parse(JSON.stringify(d))), d)
  }
})

test('incomplete definitions and unsafe endpoints fail early', () => {
  const d = defs.get('fr-sushiscan')
  for (const invalid of [{ nsfw: 0 }, { version: '2' }, { language: 'zzzz' }, { origins: ['*'] },
    { baseUrl: 'http://example.test' }, { cookies: 'all' }, { mihonId: Number(d.mihonId) },
    { operations: {} }, { card: { title: '.title' } }, { imageOrigins: ['https://*'] }]) {
    assert.throws(() => validateDefinition({ ...d, ...invalid }), { kind: 'definition' })
  }
  const bad = structuredClone(d)
  bad.operations.pages.method = 'POST'
  assert.throws(() => validateDefinition(bad), { kind: 'definition' })
})

test('HTML fields support decoded text, scope, attribute fallbacks, patterns and ordered arrays', () => {
  const doc = document('<section class="books"><!-- <em>skip</em> --><li id="alpha" data-n="3">' +
    '<span data-key="1 > 0">L&rsquo;&eacute;p&eacute;e &#x26; l&#39;arc</span><em> Action </em>' +
    '<em>Aventure</em><b>Author</b><i>by: A. B.</i><script>bad()</script></li></section>', {})
  const [book] = doc.items('.books > li:first-child#alpha')
  assert.deepEqual(doc.fields({
    id: '@data-no|@data-n', title: 'span[data-key="1 > 0"]', genres: ['em'],
    author: { select: 'b:contains(Author) + i', pattern: '^by: (.*)' },
    last: 'em:nth-child(3)',
  }, book), { id: '3', title: 'L’épée & l\'arc', genres: ['Action', 'Aventure'], author: 'A. B.', last: 'Aventure' })
  assert.doesNotMatch(doc.value(':scope', book), /bad|skip/)
  assert.throws(() => doc.items('li:unsupported'), /selector/)
})

test('catalogue normalizes, deduplicates, encodes the query and rejects malformed cards', async () => {
  const html = '<div class="listupd"><div class="bsx"><a href="/manga/example" title=" A &amp; B ">' +
    '<img src="loading.gif" data-src="//i0.wp.com/example.jpg"></a></div></div>'
  const { source, calls } = fixture('fr-lelmanga', html + html, '', html.replace('title=', 'alt='))
  assert.deepEqual(await source.search(' L’été & +? ', 2), [{
    title: 'A & B', url: source.baseUrl + '/manga/example', cover: 'https://i0.wp.com/example.jpg',
  }])
  assert.match(calls[0].url, /\?s=L%E2%80%99%C3%A9t%C3%A9%20%26%20%2B%3F&paged=2$/)
  assert.deepEqual(await source.search('no match'), [])
  await assert.rejects(source.popular(), { kind: 'parse', message: /title/ })
  await assert.rejects(source.search('  '), { kind: 'input' })
  await assert.rejects(source.latest(-1), { kind: 'input' })
  await assert.rejects(source.search('book', 1, { debug: true }), { kind: 'input' })
  assert.equal(calls.length, 3)
})

test('unapproved documents and image lookalikes are rejected before I/O', async () => {
  const { source, calls } = fixture('fr-webtoon')
  for (const value of ['//example.com/manga', 'file:///path', 'data:text/plain,x', 'https://www.webtoons.com@evil.example/']) {
    await assert.rejects(source.series(value), { kind: 'input' })
    await assert.rejects(source.pages(value), { kind: 'input' })
  }
  for (const url of ['https://badpstatic.net/a', 'https://img.pstatic.net.evil.example/a', 'http://img.pstatic.net/']) {
    assert.throws(() => source.imageRequest(url), { kind: 'input' })
  }
  const req = source.imageRequest('https://img.pstatic.net/a')
  assert.equal(req.headers.Referer, source.baseUrl + '/')
  assert.ok(req.origins.includes('https://img.pstatic.net'))
  assert.equal(calls.length, 0)
})

test('empty chapter POST, accented slugs, metadata, deduplication and decimal numbers', async () => {
  const series = '<div class="post-title"><h1>Lame</h1></div><div class="summary_image"><img src="/x"></div>' +
    '<div class="summary__content">Résumé</div><div class="genres-content"><a>Action</a><a>Action</a></div>' +
    '<div class="post-status"><div class="post-content_item">Status <div class="summary-content">En cours</div></div></div>'
  const row = '<li class="wp-manga-chapter"><a href="/read/1">Chapitre 1,5</a><span class="chapter-release-date">19 avril 2026</span></li>'
  for (const value of ['épée', '/manga/%C3%A9p%C3%A9e/?q=1']) {
    const { source, calls } = fixture('fr-mangascantrad', series, row + row)
    const result = await source.series(value)
    assert.equal(calls[1].method, 'POST')
    assert.equal(calls[1].url, source.baseUrl + '/manga/%C3%A9p%C3%A9e/ajax/chapters/')
    assert.equal(result.author, null)
    assert.equal(result.status, 'ongoing')
    assert.deepEqual(result.genres, ['Action'])
    assert.deepEqual(result.chapters, [{
      name: 'Chapitre 1,5', number: 1.5, date: '2026-04-19', url: source.baseUrl + '/read/1',
    }])
  }
})

test('raw script data is parsed as JSON only, in page order with repeats intact', async () => {
  const body = '<script>ts_reader.run({"sources":[{"images":["/z?x=)}","/a","/a"]}]});bad()</script>'
  const { source } = fixture('fr-lelmanga', body, 'ts_reader.run({x:exec()})', '<div>wrong template</div>')
  assert.deepEqual(await source.pages('/read'), ['/z?x=)}', '/a', '/a'].map(path => source.baseUrl + path))
  await assert.rejects(source.pages('/bad'), { kind: 'parse' })
  await assert.rejects(source.pages('/missing'), { kind: 'parse' })
})

test('chapter exclusions remove stray links without dropping extras on other titles', async () => {
  const rows = ['martial-peak/mu-plugins', 'martial-peak/d1_12', 'martial-peak/chapter-7', 'another/d1']
    .map(path => '<li class="wp-manga-chapter"><a href="/manga/' + path + '/">Extra</a></li>')
  const { source } = fixture('en-manhuaplus', '<div class="post-title"><h1>Book</h1></div>' +
    '<div class="summary_image"><img src="/cover"></div><ul class="listing-chapters_wrap">' + rows.join('') + '</ul>')
  const { chapters } = await source.series('martial-peak')
  assert.deepEqual(chapters.map(c => c.url.replace(source.baseUrl, '')), ['/manga/martial-peak/chapter-7/', '/manga/another/d1/'])
})

test('JSON paths, templates, search filter, offset, follow-up feed and signed CDN URLs', async () => {
  const id = 'a'.repeat(36), chapter = 'b'.repeat(36)
  const book = { id, attributes: {
    title: { 'ja-ro': 'Book' }, description: { en: 'See [Book](https://example.test)' },
    status: 'complete', tags: [{ attributes: { name: { en: 'Comedy' } } }],
  }, relationships: [{ type: 'author', attributes: { name: 'Writer' } }, { type: 'cover_art', attributes: { fileName: '1.jpg' } }] }
  const row = { id: chapter, attributes: { chapter: '1', title: '', publishAt: '2026-01-03T08:13:00Z' } }
  const { source, calls } = fixture('en-mangadex', ...[
    { data: [book] }, { data: book }, { data: [row], total: 2 },
    { data: [{ id: 'c'.repeat(36), attributes: { title: 'Afterword', chapter: null } }], total: 2 },
    { baseUrl: 'https://cdn.mangadex.network/key', chapter: { hash: 'abc', data: ['2.jpg', '1.jpg'] } },
  ].map(data => JSON.stringify(data)))
  const [card] = await source.search('book', 3, { relevance: 'asc' })
  assert.equal(card.title, 'Book')
  assert.match(card.cover, /1.jpg.256.jpg$/)
  assert.match(calls[0].url, /offset=40.*relevance\]=asc$/)
  assert.match(calls[0].headers['User-Agent'], /^MangaReader/)
  const info = await source.series(id)
  assert.equal(info.url, card.url)
  assert.equal(info.author, 'Writer')
  assert.equal(info.description, 'See Book')
  assert.equal(info.status, 'completed')
  assert.deepEqual(info.genres, ['Comedy'])
  assert.match(calls[3].url, /offset=1&translatedLanguage\[\]=en/)
  assert.deepEqual(info.chapters.map(c => c.name), ['Chapter 1', 'Afterword'])
  assert.deepEqual(await source.pages(info.chapters[0].url), ['2.jpg', '1.jpg'].map(file => 'https://cdn.mangadex.network/key/data/abc/' + file))
  await assert.rejects(source.search('x', 1, { relevance: 'invalid' }), { kind: 'input' })
})

test('HTML navigation follows the next link once and detects loops', async () => {
  const block = '<h1 class="subj">Book</h1><meta property="og:image" content="/cover">' +
    '<li class="_episodeItem" data-episode-no="1"><a href="/read"><span class="subj">Intro</span></a></li>'
  const nav = '<div class="paginate"><a aria-current="true">1</a><a href="/two">2</a></div>'
  const { source, calls } = fixture('fr-webtoon', block + nav, block.replace('/read', '/older'))
  assert.equal((await source.series('123')).chapters.length, 2)
  assert.equal(calls[1].url, source.baseUrl + '/two')
  const loop = fixture('fr-webtoon', block + nav, block + nav, block + nav)
  await assert.rejects(loop.source.series('123'), { kind: 'parse', message: /loop/ })
})

test('pagination of finite lists and exhausted pages', async () => {
  const row = i => '<a class="_ranking_title_a" href="/' + i + '"><img src="/c"><span class="title">Book ' + i + '</span></a>'
  const { source } = fixture('fr-webtoon', Array.from({ length: 22 }, (_, i) => row(i)).join(''))
  assert.deepEqual((await source.popular(2)).map(c => c.title), ['Book 20', 'Book 21'])
  assert.deepEqual(await fixture('en-mangapill').source.popular(2), [])
})

test('calendar normalization is independent of host locale', () => {
  for (const s of ['19 déc. 2026', 'décembre 19, 2026', 'December 19th, 2026', '19.12.2026', '2026-12-19T23:59:00-11:00']) {
    assert.equal(chapterDate(s), '2026-12-19')
  }
  for (const s of ['31/02/2026', 'yesterday', '', null]) assert.equal(chapterDate(s), null)
})
