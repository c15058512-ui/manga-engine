// JSON-envelope bridge so error kinds, HTTP statuses, and challenge metadata survive
// native FFI boundaries (iOS JavaScriptCore, Android QuickJS, WebView IPC).
import { createSource } from './core.mjs'

export function serializeError(error) {
  return {
    kind: error?.kind ?? 'parse',
    message: String(error?.message ?? error),
    ...(error?.status !== undefined ? { status: error.status } : {}),
    ...(error?.url !== undefined ? { url: error.url } : {}),
    ...(error?.method !== undefined ? { method: error.method } : {}),
    ...(error?.contentType !== undefined ? { contentType: error.contentType } : {}),
    ...(error?.retryAfter !== undefined ? { retryAfter: error.retryAfter } : {}),
  }
}

export async function invokeSource(source, method, args = []) {
  try {
    if (!source || typeof source[method] !== 'function') {
      return { ok: false, error: { kind: 'input', message: 'Unknown source method ' + method } }
    }
    const value = await source[method](...(Array.isArray(args) ? args : []))
    return { ok: true, value }
  } catch (error) {
    return { ok: false, error: serializeError(error) }
  }
}

export function createBridge(definitions, host) {
  const sources = new Map()
  for (const def of definitions) {
    const instance = createSource(def, host)
    sources.set(instance.id, instance)
  }
  return {
    list() {
      return [...sources.values()].map(s => ({
        id: s.id,
        name: s.name,
        language: s.language,
        nsfw: s.nsfw,
        baseUrl: s.baseUrl,
        mihonId: s.mihonId,
        packageName: s.packageName,
        contentWarning: s.contentWarning,
        supportsLatest: s.supportsLatest,
        challenge: s.challenge,
        filters: s.filters,
      }))
    },
    invoke(sourceId, method, args = []) {
      const source = sources.get(sourceId)
      if (!source) {
        return Promise.resolve({ ok: false, error: { kind: 'input', message: 'Unknown source ' + sourceId } })
      }
      return invokeSource(source, method, args)
    },
  }
}
