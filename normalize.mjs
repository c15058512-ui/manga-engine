export function fail(kind, message, status, extra) {
  const err = new Error(message)
  err.kind = kind
  if (status !== undefined) err.status = status
  if (extra && typeof extra === 'object') {
    for (const key of ['url', 'method', 'contentType', 'retryAfter', 'retryCode']) {
      if (extra[key] !== undefined) err[key] = extra[key]
    }
  }
  throw err
}

export function clean(value) {
  if (value == null) return ''
  if (typeof value !== 'string' && typeof value !== 'number') fail('parse', 'Expected text')
  return String(value).replace(/\s+/g, ' ').trim()
}

function required(value, key) {
  const result = clean(value)
  if (!result) fail('parse', 'Missing ' + key)
  return result
}

export function card(row, link, image) {
  return {
    title: required(row.title, 'title'),
    url: link(required(row.url, 'series URL')),
    cover: image(required(row.cover, 'cover')),
  }
}

function status(value) {
  const key = clean(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  if (!key) return 'unknown'
  if (/\b(?:non|not|un)\s*-?\s*(?:fini|complete|completed|finished|termine)\b/.test(key)) return 'ongoing'
  if (/\b(?:hiatus|pause|suspend\w*)\b/.test(key)) return 'hiatus'
  if (/\b(?:cancel\w*|abandon\w*|annul\w*|dropped)\b/.test(key)) return 'cancelled'
  if (/\b(?:complete|completed|finished|termine|acheve|fini)\b/.test(key)) return 'completed'
  if (/\b(?:ongoing|on.going|en cours|nouvel episode|publishing)\b/.test(key) ||
      /\btous\s+les\s+(?:lundis?|mardis?|mercredis?|jeudis?|vendredis?|samedis?|dimanches?)\b/.test(key)) {
    return 'ongoing'
  }
  return 'unknown'
}

export function details(row, url, image, chapters) {
  return {
    ...card({ ...row, url }, value => value, image),
    description: clean(row.description),
    status: status(row.status),
    genres: [...new Set([row.genres ?? []].flat().map(clean).filter(Boolean))],
    author: clean(row.author) || null,
    chapters,
  }
}

const monthMap = new Map([
  ['jan', 1], ['janv', 1], ['january', 1], ['janvier', 1],
  ['feb', 2], ['fev', 2], ['fevr', 2], ['february', 2], ['fevrier', 2],
  ['mar', 3], ['mars', 3], ['march', 3],
  ['apr', 4], ['avr', 4], ['april', 4], ['avril', 4],
  ['may', 5], ['mai', 5],
  ['jun', 6], ['juin', 6], ['june', 6],
  ['jul', 7], ['juil', 7], ['juill', 7], ['july', 7], ['juillet', 7],
  ['aug', 8], ['aou', 8], ['aout', 8], ['august', 8],
  ['sep', 9], ['sept', 9], ['september', 9], ['septembre', 9],
  ['oct', 10], ['october', 10], ['octobre', 10],
  ['nov', 11], ['november', 11], ['novembre', 11],
  ['dec', 12], ['december', 12], ['decembre', 12],
])

function calendarDate(year, month, day) {
  const y = +year, m = +month, dNum = +day
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(dNum) || m < 1 || m > 12 || dNum < 1 || dNum > 31) {
    return null
  }
  const d = new Date(Date.UTC(y, m - 1, dNum))
  if (d.getUTCFullYear() !== y || d.getUTCMonth() !== m - 1 || d.getUTCDate() !== dNum) return null
  return d.toISOString().slice(0, 10)
}

// Keep the site's calendar day. Relative timestamps don't specify a time zone.
export function chapterDate(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000
    const d = new Date(ms)
    return Number.isFinite(d.getTime()) ? d.toISOString().slice(0, 10) : null
  }
  const text = clean(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  if (!text) return null
  if (/^\d{10}$/.test(text)) return chapterDate(Number(text))
  if (/^\d{13}$/.test(text)) return chapterDate(Number(text))
  let match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:t|\s|$)/)
  if (match) return calendarDate(match[1], match[2], match[3])
  match = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/)
  if (match) return calendarDate(match[3], match[2], match[1])
  match = text.match(/^(?:(\d{1,2})(?:er|e|th|st|nd|rd)?\s+)?([a-z]+)\.?(?:\s+(\d{1,2})(?:er|e|th|st|nd|rd)?)?,?\s+(\d{4})$/)
  if (!match) return null
  const month = monthMap.get(match[2])
  if (!month) return null
  return calendarDate(match[4], month, match[1] || match[3])
}

function parseChapterNumber(raw) {
  if (!raw || !/^\d+(?:[.,]\d+)?$/.test(raw)) return null
  const num = Number(raw.replace(',', '.'))
  return Number.isFinite(num) ? num : null
}

const chapterKeywordRe = /(?:^|[^\p{L}\p{N}])(?:ch(?:apter|apitre|ap)?\.?|(?:ep|ép)(?:isode)?\.?|#)\s*(\d+(?:[.,]\d+)?)/iu

export function chapter(row, link, language) {
  const name = clean(row.name)
  const explicit = parseChapterNumber(clean(row.number))
  const fromName = explicit !== null ? explicit
    : parseChapterNumber(name.match(chapterKeywordRe)?.[1] ?? name.match(/^\s*(\d+(?:[.,]\d+)?)(?:\s|$)/)?.[1])
  const number = fromName
  const prefix = language === 'fr' ? 'Chapitre' : 'Chapter'
  const entry = {
    name: name || (number == null ? prefix : prefix + ' ' + number),
    url: link(required(row.url, 'chapter URL')),
    number,
    date: chapterDate(row.date),
  }
  const scanlator = clean(row.scanlator)
  if (scanlator) entry.scanlator = scanlator
  return entry
}

export function unique(rows) {
  const seen = new Set()
  return rows.filter(row => {
    if (seen.has(row.url)) return false
    seen.add(row.url)
    return true
  })
}
