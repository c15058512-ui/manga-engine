import { lookup } from 'node:dns/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { isPrivateHost, resolveUrl } from './url.mjs'

const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'
const ACCEPT = {
  text: 'text/html,application/xhtml+xml,*/*;q=0.8',
  json: 'application/json',
  image: 'image/avif,image/webp,image/*,*/*;q=0.8',
}
const MAX_BYTES = 16 * 1024 * 1024
const REDIRECT = new Set([301, 302, 303, 307, 308])
const TRANSIENT = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_CLOSED',
])

function failure(kind, message, cause) {
  return Object.assign(new Error(message, { cause }), { kind })
}

function originAllowed(origin, origins, originPatterns = []) {
  if (origins.includes(origin)) return true
  return originPatterns.some(entry => entry === origin ||
    (entry.startsWith('https://*.') && origin.endsWith(entry.slice('https://*'.length))))
}

function domainMatches(cookieDomain, hostname) {
  const clean = cookieDomain.toLowerCase().replace(/^\./, '')
  if (!clean.includes('.')) return false
  return hostname === clean || hostname.endsWith('.' + clean)
}

// Each jar belongs to one source and exact origin. Parent-domain cookies (e.g., .lelmanga.com)
// are accepted for matching subdomains (e.g., www.lelmanga.com) inside the same source jar.
function storeCookies(jar, url, headers) {
  for (const line of headers.getSetCookie()) {
    if (line.length > 4096) continue
    const [rawPair, ...fields] = line.split(';')
    const pair = rawPair.trim()
    const split = pair.indexOf('=')
    if (split <= 0 || /[\s,]/.test(pair)) continue
    const name = pair.slice(0, split)
    const attrs = Object.create(null)
    for (const field of fields) {
      const trimmed = field.trim()
      if (!trimmed) continue
      const eq = trimmed.indexOf('=')
      if (eq < 0) attrs[trimmed.toLowerCase()] = ''
      else attrs[trimmed.slice(0, eq).trim().toLowerCase()] = trimmed.slice(eq + 1).trim()
    }
    if (attrs.domain && !domainMatches(attrs.domain, url.hostname)) continue
    const path = attrs.path?.startsWith('/') ? attrs.path
      : url.pathname.slice(0, url.pathname.lastIndexOf('/')) || '/'
    const expires = /^-?\d+$/.test(attrs['max-age'])
      ? Date.now() + Number(attrs['max-age']) * 1000 : Date.parse(attrs.expires)
    const key = name + '\n' + path
    jar.delete(key)
    if (expires <= Date.now()) continue
    if (jar.size >= 100) jar.delete(jar.keys().next().value)
    jar.set(key, { pair, path, expires })
  }
}

function cookieHeader(jar, pathname) {
  const active = []
  for (const [key, cookie] of jar) {
    const path = cookie.path
    if (cookie.expires <= Date.now()) jar.delete(key)
    else if (pathname === path || pathname.startsWith(path.endsWith('/') ? path : path + '/')) {
      active.push(cookie)
    }
  }
  return active.sort((a, b) => b.path.length - a.path.length).map(c => c.pair).join('; ')
}

function requestHeaders(input, kind, userAgent) {
  let headers
  try { headers = new Headers(input) } catch { throw failure('input', 'Invalid request headers') }
  for (const key of ['host', 'cookie', 'authorization', 'proxy-authorization', 'connection',
    'content-length', 'transfer-encoding']) {
    if (headers.has(key)) throw failure('input', 'Disallowed request header: ' + key)
  }
  if (!headers.has('User-Agent')) headers.set('User-Agent', userAgent)
  if (!headers.has('Accept')) headers.set('Accept', ACCEPT[kind])
  return headers
}

function parseRetryAfter(headerValue) {
  if (!headerValue) return undefined
  const raw = headerValue.trim()
  if (/^\d+$/.test(raw)) return Number(raw)
  const ms = Date.parse(raw)
  if (Number.isFinite(ms)) return Math.max(0, Math.ceil((ms - Date.now()) / 1000))
  return undefined
}

function decodeText(bytes, charset) {
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

async function readResponse(response, url, kind) {
  const type = response.headers.get('content-type') || ''
  const contentType = type.split(';')[0].trim().toLowerCase()
  const image = kind === 'image' && contentType.startsWith('image/')
  const chunks = []
  let bytes = 0
  // Count decompressed bytes, even when Content-Length is absent or misleading.
  for await (const chunk of response.body || []) {
    bytes += chunk.byteLength
    if (bytes > MAX_BYTES) throw failure('http', 'Response exceeds 16 MiB')
    if (!image) chunks.push(chunk)
  }
  const charset = type.match(/;\s*charset\s*=\s*["']?([^\s;"']+)/i)?.[1] || 'utf-8'
  const body = image ? '' : decodeText(Buffer.concat(chunks), charset)
  const retryAfter = parseRetryAfter(response.headers.get('retry-after'))
  return {
    url: url.href, status: response.status, contentType, body, bytes,
    ...(retryAfter !== undefined ? { retryAfter } : {}),
  }
}

async function assertPublicDns(hostname) {
  if (isPrivateHost(hostname)) throw failure('input', 'Unapproved private host: ' + hostname)
  const records = await lookup(hostname, { all: true })
  if (!records.length || records.some(r => isPrivateHost(r.address))) {
    throw failure('input', 'Host resolves to a non-public address')
  }
}

export function createNodeHost({
  userAgent = USER_AGENT, timeoutMs = 20_000, intervalMs = 400, fetchImpl = fetch,
} = {}) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2 ** 31 - 1 ||
      !Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > 2 ** 31 - 1) {
    throw failure('input', 'Invalid timeout or request interval')
  }
  const enforceDns = fetchImpl === fetch
  const nextStart = new Map()
  const jars = new Map()

  async function request({
    sourceId, url, headers, origins, originPatterns = [], cookies = 'omit', kind = 'text', method = 'GET', body, signal: outerSignal,
  }) {
    if (!['GET', 'POST'].includes(method) || body != null) {
      throw failure('input', 'Only GET and POST without a request body are supported')
    }
    if (!sourceId || !Array.isArray(origins) || !Object.hasOwn(ACCEPT, kind) ||
        !['omit', 'session'].includes(cookies)) throw failure('input', 'Invalid host request')
    const baseHeaders = requestHeaders(headers, kind, userAgent)
    let target = new URL(resolveUrl(url))
    const controller = new AbortController()
    const signal = outerSignal ? AbortSignal.any([controller.signal, outerSignal]) : controller.signal
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let retryCode, hop = 0
    try {
      for (;;) {
        if (!originAllowed(target.origin, origins, originPatterns)) {
          throw failure('input', 'Unapproved origin: ' + target.origin)
        }
        if (isPrivateHost(target.hostname)) {
          throw failure(hop === 0 ? 'input' : 'http', 'Non-public destination blocked: ' + target.hostname)
        }
        if (enforceDns) await assertPublicDns(target.hostname)
        // Rate-limit only the initial hop (not redirect hops).
        if (hop === 0 && !retryCode) {
          while (nextStart.get(sourceId) > performance.now()) {
            await sleep(Math.ceil(nextStart.get(sourceId) - performance.now()), undefined, { signal })
          }
          nextStart.set(sourceId, performance.now() + intervalMs)
        }
        const outbound = new Headers(baseHeaders)
        let jar
        if (cookies === 'session') {
          const key = sourceId + '\n' + target.origin
          jar = jars.get(key) || new Map()
          jars.set(key, jar)
          const cookie = cookieHeader(jar, target.pathname)
          if (cookie) outbound.set('Cookie', cookie)
        }
        let response
        try {
          response = await fetchImpl(target.href, {
            method, headers: outbound, redirect: 'manual', signal,
          })
          if (jar) storeCookies(jar, target, response.headers)
          const location = response.headers.get('location')
          if (!REDIRECT.has(response.status) || !location) {
            const responseData = await readResponse(response, target, kind)
            if (retryCode) responseData.retryCode = retryCode
            return responseData
          }
          await response.body?.cancel()
          if (++hop > 5) throw failure('http', 'Too many redirects')
          let next
          try {
            next = new URL(resolveUrl(location, target.href))
          } catch (redirectErr) {
            throw failure('http', 'Invalid redirect location', redirectErr)
          }
          if (method === 'POST' && [301, 302, 303].includes(response.status)) {
            method = 'GET'
            for (const key of ['content-encoding', 'content-language', 'content-location', 'content-type']) {
              baseHeaders.delete(key)
            }
          }
          if (target.origin !== next.origin) {
            for (const name of [...baseHeaders.keys()]) {
              if (!['accept', 'accept-language', 'referer', 'user-agent'].includes(name)) baseHeaders.delete(name)
            }
          }
          target = next
        } catch (error) {
          const code = error.cause?.code ?? error.code
          if (method !== 'GET' || retryCode || error.kind === 'http' || error.kind === 'input' ||
              !TRANSIENT.has(code) || signal.aborted) throw error
          retryCode = code
          continue // The same deadline and redirect budget still apply.
        }
      }
    } catch (error) {
      const reason = error.cause?.code ?? error.code ?? error.message
      const result = controller.signal.aborted ? failure('http', 'Request timed out after ' + timeoutMs + ' ms', error)
        : outerSignal?.aborted ? failure('http', 'Request aborted', error)
          : error.kind ? error : failure('http', 'Request failed for ' + target.origin + ': ' + reason, error)
      if (retryCode) result.retryCode = retryCode
      throw result
    } finally {
      clearTimeout(timer)
    }
  }
  return { resolveUrl, request }
}
