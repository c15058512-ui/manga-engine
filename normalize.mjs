export function fail(kind, message, status) {
  throw Object.assign(new Error(message), { kind, status })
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
  const key = clean(value).toLowerCase()
  if (/\bcomplete(?:d)?\b|finished|termin[ée]|achev[ée]|fini/.test(key)) return 'completed'
  if (/hiatus|pause|suspend/.test(key)) return 'hiatus'
  if (/cancel|abandon|annul|dropped/.test(key)) return 'cancelled'
  if (/ongoing|on.going|en cours|nouvel épisode|publishing/.test(key)) return 'ongoing'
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

const months = ['jan', 'feb fev', 'mar', 'apr avr', 'may mai', 'jun juin',
  'jul juil', 'aug aou', 'sep', 'oct', 'nov', 'dec']

function calendarDate(year, month, day) {
  const d = new Date(Date.UTC(+year, +month - 1, +day))
  if (d.getUTCFullYear() !== +year || d.getUTCMonth() !== +month - 1 || d.getUTCDate() !== +day) return null
  return d.toISOString().slice(0, 10)
}

// Keep the site's calendar day. Relative timestamps don't specify a time zone.
export function chapterDate(value) {
  const text = clean(value).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  let match = text.match(/^(\d{4})-(\d\d)-(\d\d)(?:t|\s|$)/)
  if (match) return calendarDate(...match.slice(1))
  match = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/)
  if (match) return calendarDate(match[3], match[2], match[1])
  match = text.match(/^(?:(\d{1,2})\s+)?([a-z]+)\.?(?:\s+(\d{1,2})(?:th|st|nd|rd)?)?,?\s+(\d{4})$/)
  if (!match) return null
  const month = months.findIndex(group => group.split(' ').some(prefix => match[2].startsWith(prefix))) + 1
  return calendarDate(match[4], month, match[1] || match[3])
}

export function chapter(row, link, language) {
  const name = clean(row.name)
  const raw = clean(row.number) || name.match(/(?:\bch(?:apter|apitre|ap)?\.?|\b(?:ep|ép)(?:isode)?\.?|#|^)\s*(\d+(?:[.,]\d+)?)/i)?.[1]
  const number = raw && /^\d+(?:[.,]\d+)?$/.test(raw) && Number.isFinite(Number(raw.replace(',', '.')))
    ? Number(raw.replace(',', '.')) : null
  const prefix = language === 'fr' ? 'Chapitre' : 'Chapter'
  return {
    name: name || (number == null ? prefix : prefix + ' ' + number),
    url: link(required(row.url, 'chapter URL')),
    number,
    date: chapterDate(row.date),
  }
}

export function unique(rows) {
  const seen = new Set()
  return rows.filter(row => {
    if (seen.has(row.url)) return false
    seen.add(row.url)
    return true
  })
}
