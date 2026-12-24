import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadDefinitions, createNodeHost, smoke } from '../runtime.mjs'

const def = (await loadDefinitions()).get('fr-lelmanga')
const book = '<div class="listupd"><div class="bsx"><a title="One Punch Man" href="/manga/example">' +
  '<img src="/cover"></a></div></div>'
const details = '<div class="thumb"><img src="/cover" alt="One Punch Man"></div>' +
  '<p class="entry-content-single">Résumé</p><ul id="chapterlist"><li data-num="3">' +
  '<a href="/chapter"><span class="chapternum">Chapitre 3</span></a></li></ul>'
const chapter = 'ts_reader.run({"sources":[{"images":["/first?token=private","/second"]}]})'
const image = { contentType: 'image/webp', bytes: 19032 }

async function run(overrides) {
  const values = { popular: book, latest: book, search: book, series: details, pages: chapter, image, ...overrides }
  const queue = Object.values(values)
  const calls = []
  const report = await smoke([def], {
    resolveUrl: createNodeHost().resolveUrl,
    async request(request) {
      calls.push(request)
      const reply = queue.shift()
      if (reply instanceof Error) throw reply
      return { status: 200, url: request.url, body: '', ...(typeof reply === 'string' ? { body: reply } : reply) }
    },
  })
  const [row] = report.sources
  return { report, row, calls }
}

test('smoke records counts, titles, retries, timing and first image without raw pages or tokens', async () => {
  const { report, row, calls } = await run({ popular: { body: book, retryCode: 'ECONNRESET' } })
  assert.deepEqual(report.summary, { total: 1, passed: 1, failed: 0 })
  assert.deepEqual(Object.keys(row.steps), ['popular', 'latest', 'search', 'series', 'pages', 'image'])
  assert.deepEqual(row.steps.popular.retries, ['ECONNRESET'])
  assert.ok(Object.values(row.steps).every(s => s.ms >= 0 && s.count && s.ok))
  assert.equal(row.steps.series.title, 'One Punch Man')
  assert.equal(row.steps.pages.count, 2)
  assert.equal(row.steps.image.bytes, image.bytes)
  assert.equal(calls.length, 6)
  assert.equal(calls[5].url, def.baseUrl + '/first?token=private')
  assert.equal(calls[5].headers.Referer, def.baseUrl + '/')
  assert.doesNotMatch(JSON.stringify(report), /private|Résumé|listupd/)
})

test('expected search title must match, even for nonempty results', async () => {
  const { row, calls } = await run({ search: book.replace('One Punch Man', 'Something Else') })
  assert.equal(row.ok, false)
  assert.equal(calls.length, 3)
  assert.equal(row.failures[0].step, 'search')
  assert.equal(row.failures[0].kind, 'empty')
})

test('independent checks continue after challenges or HTTP failure', async () => {
  const { row } = await run({
    popular: { status: 403 }, latest: '<title>Just a moment...</title>', search: { status: 502 },
  })
  assert.equal(row.ok, false)
  assert.deepEqual(row.failures.map(f => f.kind), ['challenge', 'challenge', 'http'])
  assert.equal(row.steps.series, undefined)
})

test('missing description, chapter list or page list prevents a pass', async () => {
  for (const [overrides, kind] of [
    [{ series: details.replace('One Punch Man', 'Unrelated title') }, 'parse'],
    [{ series: details.replace('Résumé', '') }, 'parse'],
    [{ series: details.replace('chapterlist', 'moved') }, 'empty'],
    [{ pages: 'ts_reader.run({"sources":[{"images":[]}]})' }, 'empty'],
  ]) {
    const { row } = await run(overrides)
    assert.equal(row.ok, false)
    assert.equal(row.failures[0].kind, kind)
    assert.equal(row.steps.image, undefined)
  }
})

test('image guard rejects HTML, tiny payloads, partial content and challenge pages', async () => {
  for (const [overrides, kind] of [
    [{ contentType: 'text/html' }, 'image'], [{ bytes: 15 }, 'image'],
    [{ status: 206 }, 'image'], [{ status: 503 }, 'challenge'],
  ]) {
    const { row } = await run({ image: { ...image, ...overrides } })
    assert.equal(row.ok, false)
    assert.equal(row.failures[0].kind, kind)
    assert.equal(row.failures[0].step, 'image')
  }
})

test('CLI resolves its own source directory and rejects invalid selection without network', () => {
  const cmd = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../runtime.mjs', import.meta.url)), ...args],
    { encoding: 'utf8', cwd: fileURLToPath(new URL('./', import.meta.url)) })
  const list = cmd('sources')
  assert.equal(list.status, 0)
  assert.match(list.stdout, /en-mangadex/)
  for (const args of [['smoke', '--sources'], ['smoke', '--sources', 'fr-webtoon,missing'], ['popular', 'fr-webtoon', '0']]) {
    const error = cmd(...args)
    assert.equal(error.status, 1)
    assert.match(error.stderr, /\[input\]/)
  }
})
