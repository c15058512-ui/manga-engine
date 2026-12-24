// Small, inert HTML tree and selector subset for catalogue pages. No DOM required.
const entities = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', rsquo: '’',
  lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', laquo: '«', raquo: '»',
  bull: '•', copy: '©', middot: '·', times: '×', sol: '/', colon: ':', thinsp: ' ',
}
for (const [i, key] of 'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(' ').entries()) {
  entities[key] = String.fromCharCode(224 + i)
  entities[key[0].toUpperCase() + key.slice(1)] = entities[key].toUpperCase()
}
function decode(s) {
  return s.replace(/&(#x[a-f0-9]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, key) => {
    if (key[0] !== '#') return Object.hasOwn(entities, key) ? entities[key] : whole
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1))
    return n && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '�'
  })
}

const emptyTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '))
const rawTags = new Set(['script', 'style', 'textarea', 'title'])
function node(tag, parent) {
  return { tag, parent, attrs: Object.create(null), children: [], index: 0, content: [] }
}

export function parseHtml(html) {
  const root = node('#root', null)
  let current = root
  const tag = /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<(\/?)([A-Za-z][\w:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g
  let cursor = 0, count = 0, match
  while ((match = tag.exec(html))) {
    if (match.index > cursor) current.content.push(decode(html.slice(cursor, match.index)))
    cursor = tag.lastIndex
    if (!match[2]) continue
    const name = match[2].toLowerCase()
    if (match[1]) {
      for (let p = current; p.parent; p = p.parent) {
        if (p.tag === name) { current = p.parent; break }
      }
      continue
    }
    if (++count > 150000) throw Error('Too many HTML nodes')
    if (current.tag === name && ['li', 'option', 'p', 'tr', 'td'].includes(name)) current = current.parent
    const child = node(name, current)
    const attr = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g
    for (const [, key, quoted, single, value] of match[3].matchAll(attr)) {
      child.attrs[key.toLowerCase()] = decode(quoted ?? single ?? value ?? '')
    }
    child.index = current.children.push(child)
    current.content.push(child)
    if (rawTags.has(name)) {
      const end = new RegExp('</' + name + '\\s*>', 'ig')
      end.lastIndex = cursor
      const closing = end.exec(html)
      const raw = html.slice(cursor, closing?.index ?? html.length)
      child.content.push(name === 'script' || name === 'style' ? raw : decode(raw))
      cursor = tag.lastIndex = closing ? end.lastIndex : html.length
    } else if (!emptyTags.has(name) && !match[3].endsWith('/')) {
      current = child
    }
  }
  if (cursor < html.length) current.content.push(decode(html.slice(cursor)))
  return root
}

export function textContent(element) {
  const stack = [element], out = []
  while (stack.length) {
    const item = stack.pop()
    if (typeof item === 'string') { out.push(item); continue }
    if (item !== element && (item.tag === 'script' || item.tag === 'style')) continue
    if (/^(br|p|div|li|hr)$/.test(item.tag)) out.push(' ')
    for (let i = item.content.length - 1; i >= 0; i--) stack.push(item.content[i])
  }
  return out.join('').replace(/\s+/g, ' ').trim()
}

function attribute(name, op, value) {
  return el => {
    const actual = el.attrs[name]
    if (actual == null) return false
    if (!op) return true
    if (op === '^=') return actual.startsWith(value)
    if (op === '$=') return actual.endsWith(value)
    if (op === '*=') return actual.includes(value)
    return actual === value
  }
}

// Compile trusted, bundled selectors. Match from the final component back to the scope.
function compile(selector) {
  const groups = []
  let steps = [], link = null
  const tokens = /\s*([>,+])\s*|(\s+)|([.#]?[\w-]+|\*)|\[([\w:-]+)(?:([*$^]?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]|:([\w-]+)(?:\(([^)]*)\))?/y
  const bad = () => { throw Error('Unsupported selector: ' + selector) }
  for (let i = 0; i < selector.length;) {
    tokens.lastIndex = i
    const m = tokens.exec(selector)
    if (!m) bad()
    i = tokens.lastIndex
    if (m[1] || m[2]) {
      if (!steps.length || link) bad()
      if (m[1] === ',') { groups.push(steps); steps = [] }
      else link = m[1] || ' '
      continue
    }
    if (link || !steps.length) { steps.push({ link, tests: [] }); link = null }
    const tests = steps.at(-1).tests
    const [,,, token, attr, op, a, b, c, pseudo, arg] = m
    if (attr) tests.push(attribute(attr.toLowerCase(), op, a ?? b ?? c))
    else if (token?.startsWith('.')) tests.push(el => (el.attrs.class || '').split(/\s+/).includes(token.slice(1)))
    else if (token?.startsWith('#')) tests.push(attribute('id', '=', token.slice(1)))
    else if (token) tests.push(el => token === '*' || el.tag === token.toLowerCase())
    else if (pseudo === 'scope') tests.push((el, scope) => el === scope)
    else if (pseudo === 'first-child') tests.push(el => el.index === 1)
    else if (pseudo === 'last-child') tests.push(el => el.index === el.parent?.children.length)
    else if (pseudo === 'nth-child' && /^\d+$/.test(arg)) tests.push(el => el.index === Number(arg))
    else if (pseudo === 'contains' && arg) tests.push(el => textContent(el).includes(arg.replace(/^['"]|['"]$/g, '')))
    else bad()
  }
  if (!steps.length || link) bad()
  groups.push(steps)
  return groups
}

function matches(el, scope, steps, index) {
  if (!el || !steps[index].tests.every(test => test(el, scope))) return false
  if (index === 0) return true
  if (el === scope) return false
  const link = steps[index].link
  if (link === '+') return matches(el.parent.children[el.index - 2], scope, steps, index - 1)
  for (let p = el.parent; p; p = p.parent) {
    if (matches(p, scope, steps, index - 1)) return true
    if (link === '>' || p === scope) break
  }
  return false
}

const cache = new Map()
export function select(scope, selector) {
  selector = selector.trim()
  if (selector === ':scope') return [scope]
  if (!cache.has(selector)) {
    if (cache.size >= 256) cache.clear()
    cache.set(selector, compile(selector))
  }
  const groups = cache.get(selector)
  const stack = [...scope.children].reverse(), result = []
  while (stack.length) {
    const el = stack.pop()
    if (groups.some(group => matches(el, scope, group, group.length - 1))) result.push(el)
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i])
  }
  return result
}
