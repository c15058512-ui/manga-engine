export type ErrorKind = 'definition' | 'input' | 'http' | 'rate_limit' | 'challenge' | 'parse' | 'empty' | 'image'

export interface HostRequest {
  sourceId: string
  method: 'GET' | 'POST'
  url: string
  origins: string[]
  originPatterns?: string[]
  headers: Record<string, string>
  cookies: 'omit' | 'session'
  kind: 'text' | 'json' | 'image'
  signal?: AbortSignal
}

export interface HostResponse {
  url: string
  status: number
  contentType: string
  body: string
  bytes: number
  retryCode?: string
  retryAfter?: number
}

export interface Host {
  resolveUrl?: (value: string, base?: string) => string
  request: (req: HostRequest) => Promise<HostResponse>
}

export interface SyncHost {
  resolveUrl?: (value: string, base?: string) => string
  requestSync: (req: HostRequest) => HostResponse
}

export interface Card {
  title: string
  url: string
  cover: string
}

export interface PageResult<T> {
  items: T[]
  hasNextPage: boolean
}

export interface Chapter {
  name: string
  url: string
  number: number | null
  date: string | null
  scanlator?: string
}

export interface SeriesDetails extends Card {
  description: string
  status: 'ongoing' | 'completed' | 'hiatus' | 'cancelled' | 'unknown'
  genres: string[]
  author: string | null
  chapters: Chapter[]
}

export interface EngineError {
  kind: ErrorKind
  message: string
  status?: number
  url?: string
  method?: string
  contentType?: string
  retryAfter?: number
}

export type Envelope<T> = { ok: true; value: T } | { ok: false; error: EngineError }

export interface SourceMeta {
  id: string
  name: string
  language: string
  nsfw: boolean
  baseUrl: string
  mihonId?: string
  packageName?: string
  contentWarning?: 'safe' | 'mixed' | 'nsfw'
  supportsLatest: boolean
  challenge: 'none' | 'cloudflare' | 'ddosguard' | 'login'
  filters: Record<string, string[]>
}

export interface Source extends SourceMeta {
  popular(page?: number, opts?: { signal?: AbortSignal }): Promise<Card[]>
  latest(page?: number, opts?: { signal?: AbortSignal }): Promise<Card[]>
  search(query: string, page?: number, filters?: Record<string, string>, opts?: { signal?: AbortSignal }): Promise<Card[]>
  popularPage(page?: number, opts?: { signal?: AbortSignal }): Promise<PageResult<Card>>
  latestPage(page?: number, opts?: { signal?: AbortSignal }): Promise<PageResult<Card>>
  searchPage(query: string, page?: number, filters?: Record<string, string>, opts?: { signal?: AbortSignal }): Promise<PageResult<Card>>
  series(urlOrId: string, opts?: { signal?: AbortSignal }): Promise<SeriesDetails>
  seriesDetails(urlOrId: string, opts?: { signal?: AbortSignal }): Promise<SeriesDetails>
  chapters(urlOrId: string, opts?: { signal?: AbortSignal }): Promise<Chapter[]>
  pages(chapterUrl: string, opts?: { signal?: AbortSignal }): Promise<string[]>
  imageRequest(imageUrl: string, chapterUrl?: string): HostRequest
  probe(imageUrl: string, chapterUrl?: string): Promise<{ status: number; contentType: string; bytes: number }>
}

export interface SyncSource extends SourceMeta {
  popular(page?: number): Card[]
  latest(page?: number): Card[]
  search(query: string, page?: number, filters?: Record<string, string>): Card[]
  popularPage(page?: number): PageResult<Card>
  latestPage(page?: number): PageResult<Card>
  searchPage(query: string, page?: number, filters?: Record<string, string>): PageResult<Card>
  series(urlOrId: string): SeriesDetails
  seriesDetails(urlOrId: string): SeriesDetails
  chapters(urlOrId: string): Chapter[]
  pages(chapterUrl: string): string[]
  imageRequest(imageUrl: string, chapterUrl?: string): HostRequest
  probe(imageUrl: string, chapterUrl?: string): { status: number; contentType: string; bytes: number }
}

export interface SyncBridge {
  list(): SourceMeta[]
  invoke(sourceId: string, method: string, args?: unknown[]): Envelope<unknown>
}

export declare const bundledTemplates: Record<string, Record<string, unknown>>
export declare function resolveDefinition(definition: Record<string, unknown>, templates?: Record<string, unknown>): Record<string, unknown>
export declare function validateDefinition(definition: Record<string, unknown>): Record<string, unknown>
export declare function createSyncSource(definition: Record<string, unknown>, host: SyncHost): SyncSource
export declare function createSyncBridge(definitions: Record<string, unknown>[], host: SyncHost): SyncBridge
export declare function invokeSyncJson(bridge: SyncBridge, requestJson: string): string
