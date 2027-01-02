import type { ReactNode } from 'react'
import type { Page, Workspace } from './types'
import { writePageReferences } from './pageReferences'

export function pageFolder(page: Pick<Page, 'file' | 'title'>) {
  const folders = page.file.split('/').slice(1, -1)
  if (folders.at(-1) === page.title) folders.pop()
  return folders.join(' / ') || 'Pages'
}

type Mention = { start: number; end: number; extra: number; file: string; title: string; page?: Page }

// Offsets use the same UTF-16 units as textarea selections. A reference belongs
// to its exact source occurrence, even when two pages have identical titles.
export function mentionView(source: string, pages: Page[]) {
  const refs: Mention[] = []
  let text = '', from = 0
  for (const match of source.matchAll(/\[\[(pages\/(?:(?!\]\]|\[\[pages\/)[^\r\n])+?\.md)\]\]/g)) {
    const file = match[1]
    const page = pages.find(p => p.file === file)
    const title = page?.title || file.slice(file.lastIndexOf('/') + 1, -3)
    if (!title) continue
    text += source.slice(from, match.index)
    refs.push({ start: text.length, end: text.length + title.length, extra: match[0].length - title.length, file, title, page })
    text += title
    from = match.index + match[0].length
  }
  return { text: text + source.slice(from), refs }
}

export function plainMentions(text: string, pages: Page[]): string {
  return mentionView(text, pages).text
}

export function renderMentions(view: ReturnType<typeof mentionView>, render: (ref: Mention) => ReactNode) {
  if (!view.refs.length) return view.text
  const parts: ReactNode[] = []
  let from = 0
  for (const ref of view.refs) {
    parts.push(view.text.slice(from, ref.start), render(ref))
    from = ref.end
  }
  return [...parts, view.text.slice(from)]
}

export function MentionText({ text, w }: { text: string; w: Workspace }) {
  return renderMentions(mentionView(text, w.pages), ref => {
    const href = ref.file.split('/').map(encodeURIComponent).join('/')
    function open(e: React.MouseEvent<HTMLAnchorElement>) {
      e.preventDefault()
      e.stopPropagation()
      if (ref.page) w.open(ref.page.file, e.ctrlKey || e.metaKey || e.button === 1)
      else w.follow(href) // Historical references can resolve through a move redirect.
    }
    return <a key={ref.start} className="ncc-mention" href={href} title={`${pageFolder(ref)} / ${ref.title}`}
      draggable={!!ref.page} onDragStart={e => { if (ref.page) { writePageReferences(e.dataTransfer, [ref.page]); e.dataTransfer.effectAllowed = 'copyLink' } }}
      onClick={open} onAuxClick={e => { if (e.button === 1) open(e) }}>{ref.title}</a>
  })
}
