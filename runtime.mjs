import { readFile, readdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSource, validateDefinition } from './core.mjs'
import { createNodeHost } from './node-host.mjs'
import { fail } from './normalize.mjs'

export { createSource, createNodeHost, validateDefinition }

export async function loadDefinitions(directory = new URL('./sources/', import.meta.url)) {
  const sources = new Map()
  for (const file of (await readdir(directory)).filter(f => f.endsWith('.json')).sort()) {
    const path = directory instanceof URL ? new URL(file, directory) : resolve(directory, file)
    const source = validateDefinition(JSON.parse(await readFile(path, 'utf8')))
    if (sources.has(source.id)) fail('definition', 'Duplicate source ' + source.id)
    sources.set(source.id, source)
  }
  if (!sources.size) fail('definition', 'No sources found')
  return sources
}

const elapsed = start => Math.round(performance.now() - start)
const comparable = title => title.toLowerCase().replace(/['’]/g, '').replace(/\s+/g, ' ').trim()

async function check(d, host) {
  let stepStats
  const source = createSource(d, {
    resolveUrl: (value, base) => host.resolveUrl(value, base),
    async request(request) {
      stepStats.requests++
      let result
      try {
        result = await host.request(request)
        return result
      } catch (e) {
        result = e
        throw e
      } finally {
        if (result?.retryCode) stepStats.retries.push(result.retryCode)
      }
    },
  })
  const start = performance.now()
  const row = { id: d.id, language: d.language, query: d.smoke?.query, steps: {}, failures: [] }
  async function step(name, perform, summarize) {
    const t = performance.now()
    const result = stepStats = row.steps[name] = { requests: 0, retries: [] }
    try {
      const value = await perform()
      Object.assign(result, summarize(value))
      if (result.count === 0) fail('empty', 'No results for ' + name)
      result.ok = true
      return value
    } catch (e) {
      result.ok = false
      row.failures.push({ step: name, kind: e.kind ?? 'parse', message: e.message, status: e.status })
    } finally {
      result.ms = elapsed(t)
    }
  }
  const browse = items => ({ count: items.length, title: items[0]?.title })
  await step('popular', () => source.popular(1), browse)
  await step('latest', () => source.latest(1), browse)
  let pick
  await step('search', () => source.search(row.query, 1), items => {
    pick = d.smoke.title
      ? items.find(item => comparable(item.title) === comparable(d.smoke.title)) : items[0]
    if (items.length && !pick) fail('empty', 'Expected title missing from ' + items.length + ' search results')
    return { count: items.length, title: pick?.title }
  })
  if (pick) {
    const series = await step('series', () => source.series(pick.url), data => {
      if (d.smoke.title && comparable(data.title) !== comparable(d.smoke.title)) fail('parse', 'Unexpected series title')
      if (!data.description) fail('parse', 'Missing description')
      return { title: data.title, count: data.chapters.length, chapter: data.chapters[0]?.name }
    })
    if (series) {
      const chapterUrl = series.chapters[0].url
      const pages = await step('pages', () => source.pages(chapterUrl), list => ({ count: list.length }))
      if (pages) await step('image', () => source.probe(pages[0], chapterUrl), info => ({ count: 1, ...info }))
    }
  }
  row.ok = row.failures.length === 0
  row.ms = elapsed(start)
  return row
}

export async function smoke(definitions, host = createNodeHost()) {
  const startedAt = new Date().toISOString()
  const start = performance.now()
  const list = [...definitions]
  if (!list.length) fail('input', 'Select at least one source')
  const sources = []
  // Independent sites can run concurrently. Each site still obeys its own request interval.
  for (let i = 0; i < list.length; i += 4) {
    sources.push(...await Promise.all(list.slice(i, i + 4).map(d => check(d, host))))
  }
  const passed = sources.filter(r => r.ok).length
  return {
    version: '0.1', platform: 'node', node: process.version, startedAt, ms: elapsed(start),
    summary: { total: sources.length, passed, failed: sources.length - passed }, sources,
  }
}

function printSmoke(report) {
  console.table(report.sources.map(({ id, ok, steps: s, ms, failures }) => ({
    source: id, result: ok ? 'PASS' : 'FAIL',
    popular: s.popular.count ?? '-', latest: s.latest.count ?? '-', search: s.search.count ?? '-',
    title: s.series?.title ?? '-', chapters: s.series?.count ?? '-', pages: s.pages?.count ?? '-',
    image: s.image?.status ?? '-', ms, failed: failures.map(f => f.step).join(','),
  })))
  for (const row of report.sources) for (const f of row.failures) {
    console.error(row.id + ' ' + f.step + ' [' + f.kind + '] ' + f.message)
  }
  console.log(report.summary.passed + '/' + report.summary.total + ' passed in ' + report.ms + ' ms')
}

const usage = 'node runtime.mjs sources | popular|latest <id> [page] | search <id> <query> [page] | ' +
  'series <id> <urlOrId> | pages <id> <chapterUrl> | smoke [--sources id,id ...] [--out file.json]'

async function main([command, ...args]) {
  if (!command || command === '--help') return console.log(usage)
  const defs = await loadDefinitions()
  function get(id) {
    if (!defs.has(id)) fail('input', 'Unknown source ' + id)
    return defs.get(id)
  }
  if (command === 'sources' && !args.length) {
    return console.table([...defs.values()].map(({ id, name, language, baseUrl, nsfw }) =>
      ({ id, name, language, baseUrl, nsfw })))
  }
  if (command === 'smoke') {
    let output, ids
    while (args.length) {
      const flag = args.shift()
      if (flag === '--sources' && !ids) {
        ids = []
        while (args.length && !args[0].startsWith('--')) ids.push(...args.shift().split(',').filter(Boolean))
      } else if (flag === '--out' && !output && args[0]?.endsWith('.json')) output = args.shift()
      else fail('input', usage)
    }
    const report = await smoke(ids ? [...new Set(ids)].map(get) : defs.values())
    printSmoke(report)
    if (output) await writeFile(output, JSON.stringify(report, null, 2) + '\n')
    if (report.summary.failed) process.exitCode = 1
    return
  }
  if (!['popular', 'latest', 'search', 'series', 'pages'].includes(command)) fail('input', usage)
  const source = createSource(get(args.shift()), createNodeHost())
  const params = []
  if (['search', 'series', 'pages'].includes(command)) {
    if (!args.length) fail('input', usage)
    params.push(args.shift())
  }
  if (['popular', 'latest', 'search'].includes(command) && args.length) params.push(Number(args.shift()))
  if (args.length) fail('input', usage)
  console.log(JSON.stringify(await source[command](...params), null, 2))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(e => {
    console.error('[' + (e.kind ?? 'error') + '] ' + e.message)
    process.exitCode = 1
  })
}
