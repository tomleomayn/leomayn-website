/**
 * Lightweight company website scraper for report personalisation.
 * Extracts title, meta description, and leading paragraph text.
 * Runs server-side in the Next.js API route.
 */

import { readPublicPage, Refused } from './guarded-page'

/** Always https, also when the visitor typed http:// or nothing. */
function normaliseUrl(url: string): string {
  return `https://${url.trim().replace(/^https?:\/\//i, '')}`
}

/*
 * The searches below take time that grows only with the length of the page, also on a page built to be slow: none of them
 * reads the same stretch again for each opened tag. So no pattern here may hold an open-ended part, such as [^>]* or
 * [\s\S]*?, that can start in many places and then find no end.
 */

function find(pattern: RegExp, text: string, from: number): { start: number; end: number } | undefined {
  pattern.lastIndex = from
  const match = pattern.exec(text)
  return match ? { start: match.index, end: pattern.lastIndex } : undefined
}

/**
 * The inside of each tag that starts with `open`: from there to the next ">", or to the page's end if there is none. A
 * tag opened inside another one is part of that one.
 */
function* insideTags(html: string, open: RegExp): Generator<{ from: number; to: number }> {
  let tag = find(open, html, 0)
  while (tag) {
    const close = html.indexOf('>', tag.end)
    yield { from: tag.end, to: close === -1 ? html.length : close }
    if (close === -1) return
    tag = find(open, html, close + 1)
  }
}

function extractTitle(html: string): string {
  for (const { to } of insideTags(html, /<title/gi)) {
    const end = html.indexOf('<', to + 1)
    if (end === -1) return ''
    if (end > to + 1 && /^<\/title>/i.test(html.slice(end, end + 8))) return html.slice(to + 1, end).trim()
  }
  return ''
}

/** A tag with the name before the content comes first, wherever it stands; then one with the content before the name. */
function extractMetaDescription(html: string): string {
  let contentFirst: string | undefined

  for (const { from, to } of insideTags(html, /<meta/gi)) {
    const tag = html.slice(from, to)
    const names = [...tag.matchAll(/name=["']description["']/gi)]
    const firstNameEnd = names.length ? names[0].index + names[0][0].length : Infinity
    const lastNameStart = names.length ? names[names.length - 1].index : -1
    let nameFirst: string | undefined
    let contentFirstHere: string | undefined

    for (const content of tag.matchAll(/content=["']/gi)) {
      const start = from + content.index + content[0].length
      const end = find(/["']/g, html, start)?.start
      if (end === undefined || end === start) continue
      const value = html.slice(start, end)

      if (content.index >= firstNameEnd) nameFirst = value
      if (contentFirst === undefined) {
        // A value may hold a ">"; then the tag goes on behind the value, to the next ">".
        const nameFollows = end < to ? from + lastNameStart > end : hasName(html, end + 1)
        if (nameFollows) contentFirstHere = value
      }
    }

    if (nameFirst !== undefined) return nameFirst.trim()
    contentFirst ??= contentFirstHere
  }
  return contentFirst?.trim() ?? ''
}

function hasName(html: string, from: number): boolean {
  const close = html.indexOf('>', from)
  return /name=["']description["']/i.test(html.slice(from, close === -1 ? html.length : close))
}

/** Takes out everything from each `open` to the next `close`. Without a `close` behind it, an `open` stays. */
function strip(html: string, open: RegExp, close: RegExp): string {
  const kept: string[] = []
  let at = 0
  for (;;) {
    const start = find(open, html, at)
    const end = start && find(close, html, start.end)
    if (!end) break
    kept.push(html.slice(at, start.start))
    at = end.end
  }
  kept.push(html.slice(at))
  return kept.join('')
}

function stripTags(text: string): string {
  // Behind the last ">" no tag can end, so there is nothing to look for.
  const end = text.lastIndexOf('>') + 1
  return text.slice(0, end).replace(/<[^>]+>/g, '') + text.slice(end)
}

function extractLeadingText(html: string): string {
  // Strip script/style tags first
  let cleaned = strip(html, /<script/gi, /<\/script>/gi)
  cleaned = strip(cleaned, /<style/gi, /<\/style>/gi)
  cleaned = strip(cleaned, /<nav/gi, /<\/nav>/gi)
  cleaned = strip(cleaned, /<header/gi, /<\/header>/gi)
  cleaned = strip(cleaned, /<footer/gi, /<\/footer>/gi)

  // Extract <p> tag content
  const paragraphs: string[] = []
  let open = find(/<p/gi, cleaned, 0)
  while (open && paragraphs.length < 6) {
    const start = cleaned.indexOf('>', open.end) + 1
    const close = start > 0 ? find(/<\/p>/gi, cleaned, start) : undefined
    if (!close) break
    const text = stripTags(cleaned.slice(start, close.start)).trim()
    if (text.length > 20) {
      paragraphs.push(text)
    }
    open = find(/<p/gi, cleaned, close.end)
  }

  return paragraphs.join(' ').slice(0, 600)
}

async function fetchPage(url: string): Promise<string | null> {
  try {
    return await readPublicPage(url)
  } catch (error) {
    if (error instanceof Refused) console.warn('Company website not read:', error.message)
    return null
  }
}

export async function scrapeCompanyContext(websiteUrl: string): Promise<string | undefined> {
  try {
    const url = normaliseUrl(websiteUrl)

    // Fetch homepage
    const html = await fetchPage(url)
    if (!html) return undefined

    const title = extractTitle(html)
    const description = extractMetaDescription(html)
    const leadText = extractLeadingText(html)

    // Also try /about if it exists (non-blocking, short timeout)
    let aboutText = ''
    try {
      const aboutUrl = new URL('/about', url).toString()
      const aboutHtml = await fetchPage(aboutUrl)
      if (aboutHtml) {
        aboutText = extractLeadingText(aboutHtml)
      }
    } catch {
      // Ignore — about page is optional
    }

    const parts: string[] = []
    if (title) parts.push(`Company: ${title}`)
    if (description) parts.push(`Description: ${description}`)
    if (leadText) parts.push(`Homepage: ${leadText}`)
    if (aboutText) parts.push(`About: ${aboutText}`)

    if (parts.length === 0) return undefined

    return parts.join('. ')
  } catch {
    return undefined
  }
}
