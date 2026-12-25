import { parseHtml, select, textContent } from './html.mjs'

// A marker identifies a JSON argument, never a program to execute.
// Verify '{' or '[' immediately follows optional whitespace so earlier comments don't poison parsing.
function embedded(text, marker) {
  let from = 0
  while (from < text.length) {
    const pos = text.indexOf(marker, from)
    if (pos < 0) break
    let start = pos + marker.length
    while (start < text.length && /\s/.test(text[start])) start++
    if (text[start] !== '{' && text[start] !== '[') {
      from = pos + 1
      continue
    }
    let depth = 0, quoted = false
    for (let i = start; i < text.length; i++) {
      const ch = text[i]
      if (quoted && ch === '\\') { i++; continue }
      if (ch === '"') quoted = !quoted
      if (quoted) continue
      if (ch === '{' || ch === '[') depth++
      if ((ch === '}' || ch === ']') && --depth === 0) return JSON.parse(text.slice(start, i + 1))
    }
    throw Error('Incomplete embedded JSON')
  }
  throw Error('Embedded JSON marker missing')
}

function splitJsonPath(path) {
  const parts = []
  let current = '', bracket = 0
  for (let i = 0; i < path.length; i++) {
    const ch = path[i]
    if (ch === '[') bracket++
    else if (ch === ']' && bracket > 0) bracket--
    if (ch === '.' && bracket === 0) {
      if (current) parts.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  if (current) parts.push(current)
  return parts
}

function jsonValues(scope, path, root) {
  let values = [path.startsWith('$') ? root : scope]
  for (const part of splitJsonPath(path)) {
    if (!part || part === '$') continue
    const test = part.match(/^\[([\w-]+)=([^\]]+)\]$/)
    values = values.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      if (part === '*') return Object.values(item)
      if (test) {
        if (!Array.isArray(item)) return []
        return item.filter(v => v && typeof v === 'object' && Object.hasOwn(v, test[1]) && String(v[test[1]]) === test[2])
      }
      return Object.hasOwn(item, part) ? [item[part]] : []
    })
  }
  return values.flat()
}

export function splitAlternatives(rule) {
  const out = []
  let cur = '', quote = '', bracket = 0
  for (let i = 0; i < rule.length; i++) {
    const ch = rule[i]
    if (quote) {
      cur += ch
      if (ch === '\\' && i + 1 < rule.length) cur += rule[++i]
      else if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    if (ch === '[') { bracket++; cur += ch; continue }
    if (ch === ']' && bracket > 0) { bracket--; cur += ch; continue }
    if (ch === '|' && bracket === 0) {
      out.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out
}

function htmlValues(scope, selector) {
  const match = selector.match(/@([\w:-]+)$/)
  const css = match ? selector.slice(0, match.index) : selector
  const nodes = css ? select(scope, css) : [scope]
  const attr = match ? match[1].toLowerCase() : null
  return attr ? nodes.map(el => el.attrs[attr]) : nodes.map(textContent)
}

// Only these reviewed transforms can be referenced by name from data.
const transforms = {
  byline: text => text.replace(/(?:\.{3}|…)?\s*Info Auteur\s*$/i, '').replace(/\s+,/g, ',').trim(),
  plain: text => text
    .replace(/!\[[^\]]*\]\((?:[^()]+|\([^()]*\))*\)/g, '')
    .replace(/\[([^\]]+)\]\((?:[^()]+|\([^()]*\))*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1'),
}

export function hasTransform(name) {
  return typeof name === 'string' && Object.hasOwn(transforms, name)
}

const regexCache = new Map()
function cachedRegex(pattern) {
  if (!regexCache.has(pattern)) {
    if (regexCache.size >= 256) regexCache.clear()
    regexCache.set(pattern, new RegExp(pattern, 'i'))
  }
  return regexCache.get(pattern)
}

export function document(body, plan) {
  const json = plan.kind === 'json' || Boolean(plan.embeddedJson) || Boolean(plan.embeddedSelector)
  let root
  if (plan.embeddedSelector) {
    const htmlRoot = parseHtml(body)
    const [scriptEl] = select(htmlRoot, plan.embeddedSelector)
    if (!scriptEl) throw Error('Embedded JSON selector missing')
    root = JSON.parse(scriptEl.content.join(''))
  } else if (plan.embeddedJson) {
    root = embedded(body, plan.embeddedJson)
  } else if (json) {
    root = JSON.parse(body)
  } else {
    root = parseHtml(body)
  }

  function values(node, rule) {
    if (typeof rule === 'string') {
      for (const path of splitAlternatives(rule)) {
        const items = json ? jsonValues(node, path, root) : htmlValues(node, path)
        const found = items.filter(v => v != null && String(v).trim() !== '')
        if (found.length) return found
      }
      return []
    }
    let out
    if (rule.format) {
      let missing = false
      const result = rule.format.replace(/\{([^{}]+)\}/g, (_, field) => {
        const [value] = values(node, field)
        if (value == null) missing = true
        return value ?? ''
      })
      out = missing ? (rule.select ? values(node, rule.select) : []) : [result]
    } else {
      out = values(node, rule.select)
    }
    if (rule.pattern) {
      const re = cachedRegex(rule.pattern)
      out = out.map(v => String(v).match(re)?.[1]).filter(Boolean)
    }
    if (rule.transform) {
      if (!Object.hasOwn(transforms, rule.transform)) throw Error('Unknown transform ' + rule.transform)
      out = out.map(v => transforms[rule.transform](String(v)))
    }
    return out
  }

  return {
    items(path) {
      if (!path) return [root]
      return json ? jsonValues(root, path, root) : select(root, path)
    },
    value(rule, node = root) {
      return Array.isArray(rule) ? values(node, rule[0]) : values(node, rule)[0]
    },
    fields(rules, node = root) {
      return Object.fromEntries(Object.entries(rules).map(([key, rule]) => [key, this.value(rule, node)]))
    },
  }
}
