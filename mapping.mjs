import { parseHtml, select, textContent } from './html.mjs'

// A marker identifies a JSON argument, never a program to execute.
function embedded(text, marker) {
  const pos = text.indexOf(marker)
  if (pos < 0) throw Error('Embedded JSON marker missing')
  const start = pos + marker.length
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

function jsonValues(scope, path, root) {
  let values = [path.startsWith('$') ? root : scope]
  for (const part of path.split('.')) {
    if (!part || part === '$') continue
    const test = part.match(/^\[([\w-]+)=([^\]]+)\]$/)
    values = values.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      if (part === '*') return Object.values(item)
      if (test) return Array.isArray(item) ? item.filter(v => v?.[test[1]] === test[2]) : []
      return Object.hasOwn(item, part) ? [item[part]] : []
    })
  }
  return values.flat()
}

function htmlValues(scope, selector) {
  const match = selector.match(/@([\w:-]+)$/)
  const css = match ? selector.slice(0, match.index) : selector
  const nodes = css ? select(scope, css) : [scope]
  return match ? nodes.map(el => el.attrs[match[1]]) : nodes.map(textContent)
}

// Only these reviewed transforms can be referenced by name from data.
const transforms = {
  byline: text => text.replace(/(?:\.{3}|…)?\s*Info Auteur\s*$/i, '').replace(/\s+,/g, ',').trim(),
  plain: text => text.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1'),
}

export function document(body, plan) {
  const json = plan.kind === 'json' || !!plan.embeddedJson
  const root = plan.embeddedJson ? embedded(body, plan.embeddedJson)
    : json ? JSON.parse(body) : parseHtml(body)

  function values(node, rule) {
    if (typeof rule === 'string') {
      for (const path of rule.split('|')) {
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
      const re = new RegExp(rule.pattern, 'i')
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
