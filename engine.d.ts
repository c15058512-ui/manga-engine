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

export interface Source {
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
