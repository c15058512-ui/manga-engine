import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

test('portable ES modules work in a bare JS realm with just the two host functions', async () => {
  // The vm module loader needs a flag on Node 20–24. No flag needed on the test runner.
  if (!vm.SourceTextModule) {
    assert.ok(!process.execArgv.includes('--experimental-vm-modules'), 'VM modules unavailable')
    const child = spawnSync(process.execPath, ['--experimental-vm-modules', fileURLToPath(import.meta.url)],
      { encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '' } })
    assert.equal(child.status, 0, child.stderr + child.stdout)
    return
  }
  const context = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } })
  const load = async name => {
    assert.ok(['./core.mjs', './normalize.mjs', './mapping.mjs', './html.mjs', './url.mjs', './templates.mjs'].includes(name))
    const path = new URL('../' + name, import.meta.url)
    return new vm.SourceTextModule(await readFile(path, 'utf8'), { context, identifier: path.href })
  }
  const core = await load('./core.mjs')
  await core.link(load)
  await core.evaluate()
  for (const name of ['process', 'fetch', 'require', 'Buffer', 'URL', 'document', 'setTimeout']) {
    assert.equal(vm.runInContext('typeof ' + name, context), 'undefined')
  }
  const raw = JSON.parse(await readFile(new URL('../sources/fr-lelmanga.json', import.meta.url)))
  const tpl = JSON.parse(await readFile(new URL('../templates/mangastream.json', import.meta.url)))
  const templates = await load('./templates.mjs')
  await templates.link(load)
  await templates.evaluate()
  const d = templates.namespace.resolveDefinition(raw, { mangastream: tpl })
  const bridge = {
    resolveUrl: (url, base) => new URL(url, base).href,
    async request({ url }) {
      return { status: 200, url, body: 'ts_reader.run({"sources":[{"images":["/a","/b"]}]})' }
    },
  }
  const source = core.namespace.createSource(d, bridge)
  const pages = await source.pages('/chapter')
  assert.deepEqual([...pages], [d.baseUrl + '/a', d.baseUrl + '/b'])
})
