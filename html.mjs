// Linear-time inert HTML tree scanner and CSS selector subset. No DOM or regex backtracking.
const entities = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', rsquo: '’',
  lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', laquo: '«', raquo: '»',
  bull: '•', copy: '©', middot: '·', times: '×', sol: '/', colon: ':', thinsp: ' ',
  oelig: 'œ', OElig: 'Œ', szlig: 'ß', euro: '€', trade: '™', reg: '®', shy: '\u00ad',
  zwj: '\u200d', zwnj: '\u200c', deg: '°', prime: '′', Prime: '″', plusmn: '±',
  frac12: '½', frac14: '¼', frac34: '¾', hearts: '♥', star: '☆',
}
for (const [i, key] of 'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(' ').entries()) {
  entities[key] = String.fromCharCode(224 + i)
  entities[key[0].toUpperCase() + key.slice(1)] = entities[key].toUpperCase()
}

// HTML5 Windows-1252 C1 numeric character reference table (128–159).
const win1252 = {
  128: '€', 130: '‚', 131: 'ƒ', 132: '„', 133: '…', 134: '†', 135: '‡', 136: 'ˆ',
  137: '‰', 138: 'Š', 139: '‹', 140: 'Œ', 142: 'Ž', 145: '‘', 146: '’', 147: '“',
  148: '”', 149: '•', 150: '–', 151: '—', 152: '˜', 153: '™', 154: 'š', 155: '›',
  156: 'œ', 158: 'ž', 159: 'Ÿ',
}

function decode(s) {
  return s.replace(/&(#x[a-f0-9]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, key) => {
    if (key[0] !== '#') {
      if (Object.hasOwn(entities, key)) return entities[key]
      const lower = key.toLowerCase()
      return Object.hasOwn(entities, lower) ? entities[lower] : whole
    }
    const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1))
    if (Object.hasOwn(win1252, n)) return win1252[n]
    return n && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ''
  })
}

const emptyTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '))
const rawTags = new Set(['script', 'style', 'textarea', 'title', 'noscript'])
const blockTags = /^(?:address|article|aside|blockquote|details|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|main|menu|nav|ol|p|pre|section|table|ul)$/
const textSpaceTags = /^(?:br|p|div|li|hr|td|th|tr|h[1-6])$/

function node(tag, parent) {
  return { tag, parent, attrs: Object.create(null), children: [], index: 0, content: [] }
}

const isWs = code => code === 32 || code === 9 || code === 10 || code === 13 || code === 12
const isAsciiAlpha = code => (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
const isTagChar = code => isAsciiAlpha(code) || (code >= 48 && code <= 57) || code === 45 || code === 58 || code === 95

function autoClose(current, nextTag) {
  if (current.tag === 'p' && blockTags.test(nextTag)) return current.parent
  if (current.tag === 'li' && nextTag === 'li') return current.parent
  if (current.tag === 'option' && nextTag === 'option') return current.parent
  if ((current.tag === 'dt' || current.tag === 'dd') && (nextTag === 'dt' || nextTag === 'dd')) return current.parent
  if ((current.tag === 'td' || current.tag === 'th') && (nextTag === 'td' || nextTag === 'th' || nextTag === 'tr')) return current.parent
  if (current.tag === 'tr' && nextTag === 'tr') return current.parent
  return current
}

function findRawClose(html, start, name) {
  const len = html.length
  const needle = '</' + name
  let pos = start
  while (pos < len) {
    const idx = html.indexOf('<', pos)
    if (idx < 0) return null
    if (html.slice(idx, idx + needle.length).toLowerCase() === needle) {
      let end = idx + needle.length
      while (end < len && isWs(html.charCodeAt(end))) end++
      if (end < len && html.charCodeAt(end) === 62) {
        return { start: idx, after: end + 1 }
      }
    }
    pos = idx + 1
  }
  return null
}

// O(N) single-pass scanner; never backtracks on unclosed '<' or malformed quotes.
export function parseHtml(html) {
  const root = node('#root', null)
  let current = root
  const len = html.length
  let i = 0, textStart = 0, count = 0

  const flushText = end => {
    if (end > textStart) current.content.push(decode(html.slice(textStart, end)))
  }

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt < 0) {
      flushText(len)
      break
    }
    if (lt + 1 >= len) {
      flushText(len)
      break
    }
    const nextCode = html.charCodeAt(lt + 1)

    // Comment or declaration (including short comments <!--> and <!--->)
    if (nextCode === 33) {
      flushText(lt)
      if (html.startsWith('<!--', lt)) {
        if (html.charCodeAt(lt + 4) === 62) i = lt + 5
        else if (html.startsWith('<!-->', lt) || html.startsWith('<!--->', lt)) {
          i = html.indexOf('>', lt + 4) + 1
        } else {
          const end = html.indexOf('-->', lt + 4)
          i = end >= 0 ? end + 3 : len
        }
      } else {
        const end = html.indexOf('>', lt + 2)
        i = end >= 0 ? end + 1 : len
      }
      textStart = i
      continue
    }

    // Closing tag </name>
    if (nextCode === 47) {
      if (!isAsciiAlpha(html.charCodeAt(lt + 2))) {
        i = lt + 1
        continue
      }
      let p = lt + 2
      while (p < len && isTagChar(html.charCodeAt(p))) p++
      const name = html.slice(lt + 2, p).toLowerCase()
      while (p < len && isWs(html.charCodeAt(p))) p++
      if (p < len && html.charCodeAt(p) === 62) {
        flushText(lt)
        for (let anc = current; anc.parent; anc = anc.parent) {
          if (anc.tag === name) {
            current = anc.parent
            break
          }
        }
        i = textStart = p + 1
        continue
      }
      // Incomplete closing tag without '>': treat as literal text
      i = lt + 1
      continue
    }

    // Opening tag <name ...>
    if (!isAsciiAlpha(nextCode)) {
      i = lt + 1
      continue
    }
    let p = lt + 1
    while (p < len && isTagChar(html.charCodeAt(p))) p++
    const name = html.slice(lt + 1, p).toLowerCase()
    const attrs = Object.create(null)
    let selfClosing = false
    let closed = false

    while (p < len) {
      while (p < len && isWs(html.charCodeAt(p))) p++
      if (p >= len) break
      const ch = html.charCodeAt(p)
      if (ch === 62) { // '>'
        closed = true
        p++
        break
      }
      if (ch === 47) { // '/'
        if (html.charCodeAt(p + 1) === 62) {
          selfClosing = true
          closed = true
          p += 2
          break
        }
        p++
        continue
      }
      const keyStart = p
      while (p < len) {
        const c = html.charCodeAt(p)
        if (isWs(c) || c === 61 || c === 62 || c === 47 || c === 34 || c === 39) break
        p++
      }
      if (p === keyStart) {
        p++
        continue
      }
      const key = html.slice(keyStart, p).toLowerCase()
      while (p < len && isWs(html.charCodeAt(p))) p++
      let val = ''
      if (p < len && html.charCodeAt(p) === 61) { // '='
        p++
        while (p < len && isWs(html.charCodeAt(p))) p++
        if (p < len && (html.charCodeAt(p) === 34 || html.charCodeAt(p) === 39)) {
          const quote = html.charCodeAt(p++)
          const valStart = p
          const endQuote = html.indexOf(String.fromCharCode(quote), p)
          if (endQuote < 0) {
            val = html.slice(valStart)
            p = len
          } else {
            val = html.slice(valStart, endQuote)
            p = endQuote + 1
          }
        } else {
          // Unquoted attribute value: allows '/' and '=' until whitespace or '>'.
          const valStart = p
          while (p < len) {
            const c = html.charCodeAt(p)
            if (isWs(c) || c === 62) break
            p++
          }
          val = html.slice(valStart, p)
        }
      }
      if (!Object.hasOwn(attrs, key)) attrs[key] = decode(val)
    }

    if (!closed) {
      // No closing '>' exists in the remainder of the document; emit remaining text and stop (O(N)).
      flushText(len)
      break
    }

    flushText(lt)
    if (++count > 150000) throw Error('Too many HTML nodes')
    current = autoClose(current, name)

    if (rawTags.has(name)) {
      const close = findRawClose(html, p, name)
      const raw = html.slice(p, close ? close.start : len)
      i = textStart = close ? close.after : len
      // Skip <noscript> completely so lazy-loaded fallback <img> tags don't duplicate page lists.
      if (name === 'noscript') continue
      const child = node(name, current)
      child.attrs = attrs
      child.index = current.children.push(child)
      current.content.push(child)
      child.content.push(name === 'script' || name === 'style' ? raw : decode(raw))
      continue
    }

    const child = node(name, current)
    child.attrs = attrs
    child.index = current.children.push(child)
    current.content.push(child)
    i = textStart = p
    if (!emptyTags.has(name) && !selfClosing) {
      current = child
    }
  }
  return root
}

export function textContent(element) {
  const stack = [element], out = []
  while (stack.length) {
    const item = stack.pop()
    if (typeof item === 'string') { out.push(item); continue }
    if (item === null) { out.push(' '); continue }
    if (item !== element && (item.tag === 'script' || item.tag === 'style' || item.tag === 'noscript')) continue
    const spaced = item !== element && textSpaceTags.test(item.tag)
    if (spaced) {
      out.push(' ')
      stack.push(null)
    }
    for (let i = item.content.length - 1; i >= 0; i--) stack.push(item.content[i])
  }
  return out.join('').replace(/\s+/g, ' ').trim()
}

function unescapeCss(text) {
  return text.replace(/\\(.)/g, '$1')
}

function attribute(name, op, value, caseInsensitive) {
  return el => {
    const raw = el.attrs[name]
    if (raw == null) return false
    if (!op) return true
    const actual = caseInsensitive ? raw.toLowerCase() : raw
    const target = caseInsensitive ? String(value).toLowerCase() : String(value)
    if (op === '^=') return actual.startsWith(target)
    if (op === '$=') return actual.endsWith(target)
    if (op === '*=') return actual.includes(target)
    return actual === target
  }
}

function compileSimple(selector) {
  const groups = []
  let steps = [], link = null
  const tokens = /\s*([>,+~])\s*|(\s+)|([.#]?(?:\\.|[\w-])+|\*)|\[([\w:-]+)(?:([*$^]?=)(?:"([^"]*)"|'([^']*)'|([^\]]*)))?(?:\s+([iI]))?\s*\]|:([\w-]+)(?:\(([^)]*)\))?/y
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
    const [, , , token, attr, op, a, b, c, flagI, pseudo, arg] = m
    if (attr) tests.push(attribute(attr.toLowerCase(), op, a ?? b ?? c, Boolean(flagI)))
    else if (token?.startsWith('.')) {
      const cls = unescapeCss(token.slice(1))
      tests.push(el => (el.attrs.class || '').split(/\s+/).includes(cls))
    } else if (token?.startsWith('#')) {
      tests.push(attribute('id', '=', unescapeCss(token.slice(1)), false))
    } else if (token) {
      const tag = unescapeCss(token).toLowerCase()
      tests.push(el => tag === '*' || el.tag === tag)
    } else if (pseudo === 'scope') {
      tests.push((el, scope) => el === scope)
    } else if (pseudo === 'first-child') {
      tests.push(el => el.index === 1)
    } else if (pseudo === 'last-child') {
      tests.push(el => el.index === el.parent?.children.length)
    } else if (pseudo === 'nth-child' && /^\d+$/.test(arg)) {
      const n = Number(arg)
      tests.push(el => el.index === n)
    } else if (pseudo === 'nth-of-type' && /^\d+$/.test(arg)) {
      const n = Number(arg)
      tests.push(el => {
        if (!el.parent) return false
        let pos = 0
        for (const sib of el.parent.children) {
          if (sib.tag === el.tag && ++pos === n) return sib === el
        }
        return false
      })
    } else if (pseudo === 'not' && arg) {
      const inner = compileSimple(arg.trim())
      tests.push((el, scope) => !inner.some(group => matches(el, scope, group, group.length - 1)))
    } else if (pseudo === 'contains' && arg) {
      const needle = arg.replace(/^['"]|['"]$/g, '')
      tests.push(el => textContent(el).includes(needle))
    } else bad()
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
  if (link === '+') return matches(el.parent?.children[el.index - 2], scope, steps, index - 1)
  if (link === '~') {
    const siblings = el.parent?.children ?? []
    for (let k = el.index - 2; k >= 0; k--) {
      if (matches(siblings[k], scope, steps, index - 1)) return true
    }
    return false
  }
  for (let p = el.parent; p; p = p.parent) {
    if (matches(p, scope, steps, index - 1)) return true
    if (link === '>' || p === scope) break
  }
  return false
}

const cache = new Map()

function getCompiled(selector) {
  selector = selector.trim()
  if (!selector) throw Error('Unsupported selector: ')
  if (!cache.has(selector)) {
    if (cache.size >= 256) cache.clear()
    cache.set(selector, compileSimple(selector))
  }
  return cache.get(selector)
}

export function validateSelector(selector) {
  getCompiled(selector)
  return true
}

export function select(scope, selector) {
  selector = selector.trim()
  if (selector === ':scope') return [scope]
  const groups = getCompiled(selector)
  const includeScope = selector.includes(':scope')
  const stack = includeScope ? [scope] : [...scope.children].reverse()
  const result = []
  while (stack.length) {
    const el = stack.pop()
    if (groups.some(group => matches(el, scope, group, group.length - 1))) result.push(el)
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i])
  }
  return result
}
