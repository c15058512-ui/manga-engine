// Pure data-only template merging for shared source families (Madara, MangaStream, etc.).

const isPlain = v => v !== null && typeof v === 'object' && !Array.isArray(v)

function deepMerge(base, override) {
  const out = {}
  for (const [k, v] of Object.entries(base)) {
    out[k] = isPlain(v) ? deepMerge(v, {}) : Array.isArray(v) ? [...v] : v
  }
  for (const [k, v] of Object.entries(override)) {
    if (v === null && isPlain(out[k])) {
      delete out[k]
    } else if (v === null) {
      delete out[k]
    } else if (isPlain(v) && isPlain(out[k])) {
      out[k] = deepMerge(out[k], v)
    } else {
      out[k] = Array.isArray(v) ? [...v] : v
    }
  }
  return out
}

export function resolveDefinition(definition, templates = {}) {
  if (!isPlain(definition) || definition.extends == null) return definition
  const name = definition.extends
  if (typeof name !== 'string' || !Object.hasOwn(templates, name)) {
    const err = new Error('Unknown template ' + name)
    err.kind = 'definition'
    throw err
  }
  const { extends: _, ...rest } = definition
  const merged = deepMerge(templates[name], rest)
  // Keep explicit nullable fields like smoke.title untouched if overridden with non-null.
  return merged
}
