// Pure-JS RFC 3986 / HTTPS-only URL resolver and private-host guard.
// Zero Node or Web API dependencies so iOS JSC and Android QuickJS share identical URL rules.

function inputError(message) {
  throw Object.assign(new Error(message), { kind: 'input' })
}

function removeDotSegments(path) {
  let input = path
  const output = []
  while (input.length) {
    if (input.startsWith('../')) input = input.slice(3)
    else if (input.startsWith('./')) input = input.slice(2)
    else if (input.startsWith('/./')) input = '/' + input.slice(3)
    else if (input === '/.') input = '/'
    else if (input.startsWith('/../')) {
      input = '/' + input.slice(4)
      output.pop()
    } else if (input === '/..') {
      input = '/'
      output.pop()
    } else if (input === '.' || input === '..') {
      input = ''
    } else {
      const next = input.indexOf('/', input.startsWith('/') ? 1 : 0)
      if (next < 0) {
        output.push(input)
        input = ''
      } else {
        output.push(input.slice(0, next))
        input = input.slice(next)
      }
    }
  }
  return output.join('')
}

function encodeUnsafe(text, isQuery) {
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    const code = text.charCodeAt(i)
    if (code <= 0x20 || code >= 0x7f || ch === '<' || ch === '>' || ch === '"' || ch === '`' ||
        (!isQuery && (ch === '{' || ch === '}' || ch === '|'))) {
      out += encodeURIComponent(ch)
    } else {
      out += ch
    }
  }
  return out
}

function parseAbsolute(raw) {
  const match = raw.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(#.*)?$/)
  if (!match) return null
  const scheme = match[1].toLowerCase()
  if (scheme !== 'https') return { badScheme: true }
  const authority = match[2]
  if (!authority || authority.includes('@')) return { badAuth: true }
  let host, port = ''
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']')
    if (end < 0) return null
    host = authority.slice(0, end + 1).toLowerCase()
    const rest = authority.slice(end + 1)
    if (rest && !/^:\d+$/.test(rest)) return null
    port = rest.slice(1)
  } else {
    const colon = authority.lastIndexOf(':')
    if (colon >= 0) {
      host = authority.slice(0, colon).toLowerCase()
      port = authority.slice(colon + 1)
      if (!/^\d+$/.test(port)) return null
    } else {
      host = authority.toLowerCase()
    }
  }
  if (!host) return null
  if (port === '443') port = ''
  const path = removeDotSegments(match[3] || '/')
  return {
    scheme,
    host,
    port,
    path: path.startsWith('/') ? path : '/' + path,
    search: match[4] ?? '',
    hash: match[5] ?? '',
  }
}

function format(parsed) {
  const authority = parsed.host + (parsed.port ? ':' + parsed.port : '')
  const path = encodeUnsafe(parsed.path || '/', false)
  const search = parsed.search ? '?' + encodeUnsafe(parsed.search.slice(1), true) : ''
  const hash = parsed.hash ? '#' + encodeUnsafe(parsed.hash.slice(1), true) : ''
  return parsed.scheme + '://' + authority + path + search + hash
}

export function resolveUrl(value, base) {
  if (typeof value !== 'string') inputError('Expected a credential-free HTTPS URL')
  const trimmed = value.trim()
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) inputError('Expected a credential-free HTTPS URL')
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed) && !/^https:\/\//i.test(trimmed)) {
    inputError('Expected a credential-free HTTPS URL')
  }
  if (/^https:\/\//i.test(trimmed)) {
    const parsed = parseAbsolute(trimmed)
    if (!parsed || parsed.badScheme || parsed.badAuth) inputError('Expected a credential-free HTTPS URL')
    return format(parsed)
  }
  if (trimmed.startsWith('//')) {
    const parsed = parseAbsolute('https:' + trimmed)
    if (!parsed || parsed.badScheme || parsed.badAuth) inputError('Expected a credential-free HTTPS URL')
    return format(parsed)
  }
  if (typeof base !== 'string' || !/^https:\/\//i.test(base.trim())) {
    inputError('Expected a credential-free HTTPS URL')
  }
  const b = parseAbsolute(base.trim())
  if (!b || b.badScheme || b.badAuth) inputError('Expected a credential-free HTTPS URL')

  if (trimmed.startsWith('?')) {
    return format({ ...b, search: trimmed.split('#')[0], hash: trimmed.includes('#') ? '#' + trimmed.split('#').slice(1).join('#') : '' })
  }
  if (trimmed.startsWith('#')) {
    return format({ ...b, hash: trimmed })
  }
  const hashIdx = trimmed.indexOf('#')
  const noHash = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed
  const hash = hashIdx >= 0 ? trimmed.slice(hashIdx) : ''
  const queryIdx = noHash.indexOf('?')
  const relPath = queryIdx >= 0 ? noHash.slice(0, queryIdx) : noHash
  const search = queryIdx >= 0 ? noHash.slice(queryIdx) : ''
  let merged
  if (relPath.startsWith('/')) {
    merged = removeDotSegments(relPath)
  } else {
    const dir = b.path.slice(0, b.path.lastIndexOf('/') + 1)
    merged = removeDotSegments(dir + relPath)
  }
  return format({ ...b, path: merged.startsWith('/') ? merged : '/' + merged, search, hash })
}

export function urlOrigin(url) {
  const match = String(url ?? '').match(/^https:\/\/[^/?#]+/)
  return match ? match[0] : null
}

function ipv4Bytes(host) {
  const parts = host.split('.')
  if (parts.length !== 4 || !parts.every(p => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return null
  return parts.map(Number)
}

export function isPrivateHost(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$|\.$/g, '')
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true
  const v4 = ipv4Bytes(host)
  if (v4) {
    const [a, b] = v4
    return a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
  }
  if (host.includes(':')) {
    if (host === '::' || host === '::1') return true
    if (/^::ffff:/i.test(host)) return true
    if (/^(?:fc|fd|fe[89ab])/i.test(host)) return true
    if (/^2002:|^2001:0*:/i.test(host)) return true
    const first = parseInt(host.split(':')[0] || '0', 16)
    if (!Number.isFinite(first) || first < 0x2000 || first > 0x3fff) return true
  }
  return false
}
