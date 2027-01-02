import type { Page } from './types'

export const pageReferenceMime = 'application/x-meowtion-pages'
export const attachPagesEvent = 'meowtion-attach-pages'

// Resolve links against the copied page, never against the WebView's URL.
// A title fallback is intentionally unique so identically named pages remain distinct.
export function pageForHref(href: string, pages: Page[], source?: string): Page | undefined {
  let value = href.trim().replace(/^\[\[|\]\]$/g, '')
  if (!value || value.startsWith('#')) return
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) {
    try {
      const url = new URL(value)
      if (!['tauri:', 'http:', 'https:'].includes(url.protocol) ||
          !['tauri.localhost', 'localhost', 'meowtion.invalid'].includes(url.hostname)) return
      value = url.pathname
    } catch { return }
  }
  try {
    const path = decodeURIComponent(value.split(/[?#]/)[0])
    const direct = path.replace(/^\/+/, '')
    const exact = pages.find(page => page.file === direct)
    if (exact) return exact
    const base = `https://meowtion.invalid/${source ?? 'pages/Untitled.md'}`
    const resolved = decodeURIComponent(new URL(value, base).pathname).replace(/^\/+/, '')
    const relative = pages.find(page => page.file === resolved)
    if (relative) return relative
    // Older copied links can retain a page's pre-import parent path.
    if (!/\.md$/i.test(path)) return
    const suffix = path.replace(/^(?:\.\.?\/)+/, '')
    const matches = pages.filter(page => page.file.endsWith(`/${suffix}`))
    return matches.length === 1 ? matches[0] : undefined
  } catch { return }
}

export function writePageReferences(data: DataTransfer, pages: Page[]) {
  data.setData(pageReferenceMime, JSON.stringify(pages.map(page => page.file)))
  data.setData('text/plain', pages.map(page => page.title).join('\n'))
  data.setData('text/uri-list', pages.map(page => page.file.split('/').map(encodeURIComponent).join('/')).join('\r\n'))
}

export function referenceTransfer(data: DataTransfer, pages: Page[], source?: string): string | null {
  const token = (page: Page) => `[[${page.file}]]`
  const custom = data.getData(pageReferenceMime)
  if (custom) {
    try {
      const files: unknown = JSON.parse(custom)
      if (Array.isArray(files) && files.length && files.every(file => typeof file === 'string' && pages.some(page => page.file === file))) {
        return [...new Set(files as string[])].map(file => token(pages.find(page => page.file === file)!)).join(' ')
      }
    } catch { /* Fall back to the public clipboard formats. */ }
  }
  const text = data.getData('text/plain').replace(/\r\n?/g, '\n')
  const html = data.getData('text/html')
  if (html && text) {
    const document = new DOMParser().parseFromString(html, 'text/html')
    let result = text, cursor = 0, changed = false
    for (const link of document.querySelectorAll('a[href]')) {
      const page = pageForHref(link.getAttribute('href')!, pages, source)
      const label = link.textContent ?? ''
      const at = label ? result.indexOf(label, cursor) : -1
      if (!page || at < 0) continue
      const reference = token(page)
      result = result.slice(0, at) + reference + result.slice(at + label.length)
      cursor = at + reference.length
      changed = true
    }
    if (changed) return result
  }
  let changed = false
  const markdown = text.replace(/(?<!!)\[([^\]\n]+)\]\(([^\s)]+)\)/g, (match, _label: string, href: string) => {
    const page = pageForHref(href, pages, source)
    if (!page) return match
    changed = true
    return token(page)
  })
  if (changed) return markdown
  if (/\[\[pages\//.test(text) && [...text.matchAll(/\[\[(pages\/[^\]\n]+\.md)\]\]/g)].some(match => pages.some(page => page.file === match[1]))) return text
  const uri = data.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#'))
  const linked = pageForHref(uri || text.trim(), pages, source)
  if (linked) return token(linked)
  const matches = pages.filter(page => page.title === text.trim())
  return matches.length === 1 ? token(matches[0]) : null
}

export function attachPages(files: string[]) {
  window.dispatchEvent(new CustomEvent(attachPagesEvent, { detail: files }))
}
