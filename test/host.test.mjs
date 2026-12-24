import assert from 'node:assert/strict'
import test from 'node:test'
import { createNodeHost } from '../node-host.mjs'

const origin = 'https://reader.example'
const cdn = 'https://images.example'
const target = { sourceId: 'demo', url: origin + '/catalog', origins: [origin] }
const redirect = location => new Response(null, { status: 302, headers: { location } })
const mock = (fetchImpl, options) => createNodeHost({ intervalMs: 0, fetchImpl, ...options })

test('resolves relative HTTPS links and checks the origin on every hop', async () => {
  const calls = []
  const host = mock(url => {
    calls.push(url)
    return redirect(cdn + '/page')
  })
  assert.equal(host.resolveUrl('../x y?a=1', origin + '/path/title'), origin + '/x%20y?a=1')
  assert.equal(host.resolveUrl('//images.example/x', origin), cdn + '/x')
  for (const value of ['http://reader.example', 'https://u@reader.example', 'data:image/png,123', '']) {
    assert.throws(() => host.resolveUrl(value, origin), { kind: 'input' })
  }
  await assert.rejects(host.request({ ...target, url: origin + '.example.com/' }), { kind: 'input' })
  await assert.rejects(host.request(target), { kind: 'input' })
  for (const key of ['Cookie', 'AUTHORIZATION', 'Host']) {
    await assert.rejects(host.request({ ...target, headers: { [key]: 'no' } }), { kind: 'input' })
  }
  assert.deepEqual(calls, [target.url])
})

test('follows relative redirects, preserves status, and decodes the declared charset', async () => {
  const calls = []
  const host = mock((url, options) => {
    calls.push({ url, ...options })
    if (calls.length === 1) return redirect('./blocked')
    return new Response(Uint8Array.of(0x63, 0x61, 0x66, 0xe9), {
      status: 403, headers: { 'Content-Type': 'Text/HTML; Charset="iso-8859-1"' },
    })
  })
  const result = await host.request({ ...target, headers: { 'X-Reader': 'test' } })
  assert.deepEqual(result, {
    status: 403, url: origin + '/blocked', body: 'café', bytes: 4, contentType: 'text/html',
  })
  for (const { headers, method, redirect } of calls) {
    assert.equal(method, 'GET')
    assert.equal(redirect, 'manual')
    assert.match(headers.get('user-agent'), /Mozilla/)
    assert.equal(headers.get('x-reader'), 'test')
  }
})

test('bodyless POST changes to GET on 301/302/303 and survives 307/308', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const calls = []
    const host = mock((url, { method, headers, body }) => {
      calls.push({ method, body, type: headers.get('content-type') })
      if (calls.length === 1) return new Response(null, { status, headers: { location: '/chapters' } })
      return new Response(null)
    })
    const post = { method: 'POST', body: undefined, type: 'application/x-www-form-urlencoded' }
    await host.request({ ...target, method: 'POST', headers: { 'Content-Type': post.type } })
    const get = { method: 'GET', body: undefined, type: null }
    assert.deepEqual(calls, [post, status >= 307 ? post : get])
  }
})

test('rejects unsupported methods and request bodies before fetching', async () => {
  const host = mock(() => assert.fail('Unexpected fetch'))
  await assert.rejects(host.request({ ...target, method: 'PUT' }), { kind: 'input' })
  await assert.rejects(host.request({ ...target, method: 'POST', body: 'data' }), { kind: 'input' })
})

test('JSON is returned as UTF-8 text with a per-source UA override', async () => {
  const text = '{"title":"読者"}'
  const host = mock((url, { headers }) => {
    assert.equal(headers.get('accept'), 'application/json')
    assert.equal(headers.get('user-agent'), 'Reader/1')
    return new Response(text, { headers: { 'Content-Type': 'application/json' } })
  })
  const result = await host.request({ ...target, kind: 'json', headers: { 'User-Agent': 'Reader/1' } })
  assert.equal(result.body, text)
  assert.equal(result.bytes, Buffer.byteLength(text))
})

test('image redirect keeps Referer, drops private headers and counts actual bytes', async () => {
  const host = mock((url, { headers }) => {
    if (url === target.url) {
      assert.equal(headers.get('x-app'), 'custom')
      return redirect(cdn + '/1')
    }
    assert.equal(headers.get('referer'), target.url)
    assert.equal(headers.get('x-app'), null)
    return new Response(new Uint8Array(512), {
      headers: { 'Content-Type': 'image/webp', 'Content-Length': '9' },
    })
  })
  const result = await host.request({
    ...target, origins: [origin, cdn], kind: 'image', headers: { Referer: target.url, 'X-App': 'custom' },
  })
  assert.deepEqual(result, { status: 200, url: cdn + '/1', body: '', bytes: 512, contentType: 'image/webp' })
})

test('session cookies are isolated by source, origin and path and honor Max-Age', async () => {
  const seen = []
  const host = mock((url, { headers }) => {
    seen.push(headers.get('cookie'))
    if (url === target.url) {
      const response = redirect('/read/1')
      response.headers.append('Set-Cookie', 'user=a=b; Path=/read; HttpOnly')
      response.headers.append('Set-Cookie', 'visit=2; Path=/; Secure')
      response.headers.append('Set-Cookie', 'foreign=no; Domain=example')
      return response
    }
    if (url.endsWith('logout')) return new Response(null, {
      headers: { 'Set-Cookie': 'visit=gone; Path=/; Max-Age=0' },
    })
    return new Response(null)
  })
  const req = { ...target, cookies: 'session' }
  await host.request(req)
  await host.request({ ...req, url: origin + '/reader' })
  await host.request({ ...req, url: origin + '/read', sourceId: 'other' })
  await host.request({ ...req, url: cdn + '/read', origins: [origin, cdn] })
  await host.request({ ...target, url: origin + '/read' })
  await host.request({ ...req, url: origin + '/logout' })
  await host.request({ ...req, url: origin + '/read' })
  assert.deepEqual(seen, [null, 'user=a=b; visit=2', 'visit=2', null, null, null, 'visit=2', 'user=a=b'])
})

test('rejects redirect loops, transport errors and oversized response streams', async () => {
  let calls = 0
  const loop = mock(() => { calls++; return redirect('/loop') })
  await assert.rejects(loop.request(target), { kind: 'http', message: /redirects/ })
  assert.equal(calls, 6)
  const failure = mock(() => { throw new Error('offline') })
  await assert.rejects(failure.request(target), { kind: 'http', message: /offline/ })
  const chunk = new Uint8Array(1024 * 1024)
  const big = mock(() => new Response(new ReadableStream({ pull: c => c.enqueue(chunk) })))
  await assert.rejects(big.request(target), { kind: 'http', message: /16 MiB/ })
})

test('the request timeout includes body reads', async () => {
  const host = mock((url, { signal }) => new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
    },
  })), { timeoutMs: 15 })
  await assert.rejects(host.request(target), { kind: 'http', message: /timed out/ })
})

test('one transient network retry for GET, none for POST or HTTP responses', async () => {
  let calls = 0
  const reset = () => { throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } }) }
  const host = mock(() => ++calls === 2 ? new Response('ok') : reset())
  assert.equal((await host.request(target)).retryCode, 'ECONNRESET')
  assert.equal(calls, 2)
  await assert.rejects(host.request(target), { kind: 'http', retryCode: 'ECONNRESET' })
  assert.equal(calls, 4)
  await assert.rejects(host.request({ ...target, method: 'POST' }), { kind: 'http' })
  assert.equal(calls, 5)
  const challenge = mock(() => { calls++; return new Response('wait', { status: 503 }) })
  assert.equal((await challenge.request(target)).status, 503)
  assert.equal(calls, 6)
})

test('parallel starts are spaced per source while other sources run independently', async () => {
  const starts = []
  const host = mock(url => {
    starts.push({ url, time: performance.now() })
    return new Response(null)
  }, { intervalMs: 40 })
  await Promise.all([
    host.request(target), host.request(target), host.request(target),
    host.request({ ...target, sourceId: 'other', url: origin + '/other' }),
  ])
  assert.equal(starts[1].url, origin + '/other')
  assert.ok(starts[2].time - starts[0].time >= 35)
  assert.ok(starts[3].time - starts[2].time >= 35)
})
