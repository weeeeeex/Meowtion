import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRightIcon, CheckIcon, CodeIcon, FileTextIcon, XIcon } from '@phosphor-icons/react'
import { markdownLanguage } from '@codemirror/lang-markdown'
import { PageGlyph } from './PageGlyph'
import type { Change, Workspace } from './types'
import './Review.css'

const pageName = (file: string) => file.split('/').at(-1)?.replace(/\.md$/i, '') || 'Untitled'

// Use the editor's parser so Markdown inside code stays literal. Both views
// render text only: a snapshot never loads images or activates links.
function readable(source: string) {
  const md = source.replace(/\r\n?/g, '\n').replace(/^\uFEFF?(?:---\n(?=[\w-]+:)[\s\S]*?\n---(?:\n|$))?/, '')
  let cursor = 0
  let text = ''
  markdownLanguage.parser.parse(md).iterate({ enter(node) {
    const { name, from, to } = node
    if (from < cursor) return false
    let start = from, end = to
    let replacement = ''
    if (name === 'Link' && md[from - 1] === '[' && md[to] === ']') {
      const [file, alias] = md.slice(from + 1, to - 1).split('|')
      replacement = alias || pageName(file)
      start--
      end++
    } else if (name === 'LinkMark' && md[from] === ']') {
      end = node.node.parent!.to
    } else if (name === 'HeaderMark' || name === 'QuoteMark') {
      if (md[to] === ' ') end++
    } else if (name === 'ListMark') {
      if (/\d/.test(md[from])) return
      if (node.node.nextSibling?.name === 'Task') end = node.node.nextSibling.from
      else replacement = '•'
    } else if (name === 'TaskMarker') {
      replacement = md[from + 1] === ' ' ? '☐' : '☑'
    } else if (name === 'Escape') {
      replacement = md.slice(from + 1, to)
    } else if (!/^(EmphasisMark|StrikethroughMark|CodeMark|CodeInfo|LinkMark|LinkReference|HTMLTag)$/.test(name)) {
      return
    }
    text += md.slice(cursor, start) + replacement
    cursor = end
    return false
  } })
  return (text + md.slice(cursor)).trim()
}

type Part = { before: string; after: string }

// Match unchanged lines first, then words within each edit. Trim shared ends
// before allocating the LCS table and bound its size for very large rewrites.
function compare(before: string, after: string, lines = true): Part[] {
  if (!before || !after || before === after) return [{ before, after }]
  const pattern = lines ? /[^\n]*\n|[^\n]+/g : /[\p{L}\p{M}\p{N}_]+|[^\S\r\n]+|\r\n|./gsu
  const a = before.match(pattern)!
  const b = after.match(pattern)!
  let first = 0, endA = a.length, endB = b.length
  while (first < endA && a[first] === b[first]) first++
  while (endA > first && endB > first && a[endA - 1] === b[endB - 1]) { endA--; endB-- }

  const parts: Part[] = []
  let oldStart = 0, newStart = 0
  function match(x: number, y: number, count: number) {
    if (x > oldStart || y > newStart) {
      const old = a.slice(oldStart, x).join('')
      const next = b.slice(newStart, y).join('')
      if (lines) parts.push(...compare(old, next, false))
      else parts.push({ before: old, after: next })
    }
    if (count) {
      const same = a.slice(x, x + count).join('')
      parts.push({ before: same, after: same })
    }
    oldStart = x + count
    newStart = y + count
  }

  match(0, 0, first)
  const width = endB - first + 1
  const cells = (endA - first + 1) * width
  if (first < endA && first < endB && cells <= 1_000_000) {
    const lengths = new Uint32Array(cells)
    for (let i = endA - 1; i >= first; i--) {
      for (let j = endB - 1; j >= first; j--) {
        const k = (i - first) * width + j - first
        lengths[k] = a[i] === b[j] ? 1 + lengths[k + width + 1] : Math.max(lengths[k + width], lengths[k + 1])
      }
    }
    let i = first, j = first
    while (i < endA && j < endB) {
      const k = (i - first) * width + j - first
      if (a[i] !== b[j]) {
        if (lengths[k + width] >= lengths[k + 1]) i++
        else j++
        continue
      }
      const start = i
      while (i < endA && j < endB && a[i] === b[j]) { i++; j++ }
      const count = i - start
      match(start, j - count, count)
    }
  }
  match(endA, endB, a.length - endA)
  return parts
}

function Comparison({ change, title, page, revert, error, close, split }: {
  change: Change; title: string; page: ReactNode; revert: ReactNode; error: string; close: () => void; split:boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { before, after } = change
  const preview = useMemo(() => ({ before: readable(before ?? ''), after: readable(after) }), [before, after])
  const sourceOnly = before !== null && before !== after && preview.before === preview.after
  const [source, setSource] = useState(sourceOnly)
  const version = source ? { before: before ?? '', after } : preview
  const parts = useMemo(() => compare(version.before, version.after), [version.before, version.after])

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  useLayoutEffect(() => {
    for (const pane of dialog.current!.querySelectorAll<HTMLElement>('.nr-text')) {
      const first = pane.querySelector<HTMLElement>('ins, del, [data-anchor]')
      pane.scrollTop = first ? first.offsetTop - pane.clientHeight / 3 : 0
    }
  }, [parts, source])

  return createPortal(
    <dialog className="nr-dialog" ref={dialog} aria-label={`Changes to ${title}`}
      onCancel={close} onClick={e => { if (e.target === e.currentTarget) close() }}>
      <div className="nr-panel">
        <div className="nr-toolbar">
          {page}
          <button type="button" aria-pressed={source} onClick={() => setSource(!source)}>
            <CodeIcon size={16} aria-hidden />Source
          </button>
          {revert}
          <button type="button" className="nr-close" title="Close (Esc)" aria-label="Close review" onClick={close}>
            <XIcon size={17} aria-hidden />
          </button>
        </div>
        {error && <div className="nr-error" role="alert">{error}</div>}
        {sourceOnly && !source && <div className="nr-hint">Only the Markdown source changed.</div>}
        <div className={`nr-versions${source ? ' nr-source' : ''}`}>
          {!split ? <div className="nr-version nr-combined">
            <div className="nr-text" role="region" aria-label="Changes" tabIndex={0}>
              {parts.map((part,i)=>part.before===part.after?part.before:<span key={i}>
                {part.before && <del>{part.before}</del>}{part.after && <ins>{part.after}</ins>}
              </span>)}
            </div>
          </div> : (['after', 'before'] as const).map(side => {
            const added = side === 'after'
            const label = added ? 'New version' : 'Previous version'
            const Mark = added ? 'ins' : 'del'
            return <div className={`nr-version nr-${side}`} key={side}>
              <div className="nr-caption">{label}</div>
              <div className="nr-text" role="region" aria-label={label} tabIndex={0}>
                {version[side] ? parts.map((part, i) => {
                  if (part.before === part.after) return part[side]
                  // Keep the opposite pane aligned for a pure insertion or deletion.
                  return part[side] ? <Mark key={i}>{part[side]}</Mark> : <span key={i} data-anchor />
                }) :
                  <span className="nr-empty">{!added && before === null ? 'No previous version' : 'Empty page'}</span>}
              </div>
            </div>
          })}
        </div>
      </div>
    </dialog>, document.body,
  )
}

function Revert({ change, busy, run }: { change: Change; busy: boolean; run: () => void }) {
  const [confirm, setConfirm] = useState(false)
  useEffect(() => {
    if (!confirm) return
    const id = window.setTimeout(() => setConfirm(false), 3500)
    return () => window.clearTimeout(id)
  }, [confirm])

  return <button type="button" className="nr-revert" data-confirm={confirm} aria-live="polite"
    title={change.reverted ? undefined : change.before === null ? 'Remove the new page' : 'Restore the previous version'}
    disabled={busy || change.reverted} onBlur={() => setConfirm(false)}
    onKeyDown={e => { if (e.repeat && e.key === 'Enter') e.preventDefault() }}
    onClick={() => {
      setConfirm(!confirm)
      if (confirm) run()
    }}>
    {busy ? 'Reverting…' : change.reverted ? <><CheckIcon size={13} aria-hidden />Reverted</> : confirm ? 'Confirm?' : 'Revert'}
  </button>
}

function ReviewRow({ w, change }: { w: Workspace; change: Change }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const page = useMemo(() => w.pages.find(p => p.file === change.file), [w.pages, change.file])
  const title = page?.title || pageName(change.file)
  const removed = change.reverted && change.before === null && !page

  function jump(){
    setOpen(false)
    const before=readable(change.before??'')
    const after=readable(change.after)
    const parts=compare(before,after)
    const phrase=parts.find(p=>p.after!==p.before && p.after.trim())?.after.trim().split('\n')[0].slice(0,100)
    w.jumpToEdit(change.file,phrase)
  }

  async function revert() {
    if (change.reverted || busy) return
    setBusy(true)
    setError('')
    try {
      await w.revert(change)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const pageButton = <button className="nr-page" type="button" disabled={removed} title={change.file}
    onClick={jump}>
    <span className="nr-icon" aria-hidden>{page?.icon ? <PageGlyph icon={page.icon} size={16} /> : <FileTextIcon size={16} />}</span>
    <span className="nr-title">{title}</span><ArrowUpRightIcon size={12} aria-hidden />
  </button>
  const revertButton = <Revert change={change} busy={busy} run={revert} />
  return <div className="nr-row" role="group" aria-label={title}>
    {pageButton}
    <div className="nr-label">{change.before ? 'Updated text' : 'Added text'}</div>
    <div className="nr-actions">
      <button type="button" className="nr-show" aria-haspopup="dialog" onClick={() => setOpen(true)}>Show changes</button>
      {revertButton}
    </div>
    {error && !open && <div className="nr-error" role="alert">{error}</div>}
    {open && <Comparison change={change} title={title} page={pageButton} revert={revertButton} split={w.settings.compareVersions}
      error={error} close={() => setOpen(false)} />}
  </div>
}

export default function Review({ w, changes }: { w: Workspace; changes: Change[] }) {
  if (!changes.length) return null
  return <section className="nr-review" aria-label="Updated pages">
    <div className="nr-heading">Updated pages</div>
    {changes.map((change, index) => <ReviewRow key={`${change.file}:${index}`} w={w} change={change} />)}
  </section>
}
