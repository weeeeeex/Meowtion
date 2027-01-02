import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CaretDown, CaretUp, MagnifyingGlass, X } from '@phosphor-icons/react'
import type { Workspace } from './types'
import './Find.css'

type Target = {
  pane: HTMLElement
  chat: boolean
  revision: number
  origin: HTMLElement | null
  restore?: () => void
  seed?: { text: string; node: Node; offset: number }
}

const dialogs = 'dialog[open], [role=dialog][aria-modal=true]'
const popups = '[role=menu], [role=listbox], .nc-popup, .editor-icons, .shell-menu, [popover]:popover-open'
const limit = 1024

// WebView2 can restore focus without restoring a typing position. Keep the
// direction and endpoints when returning from either Find or Search.
export function rememberSelection() {
  const origin = document.activeElement
  if (origin instanceof HTMLTextAreaElement) {
    const { selectionStart, selectionEnd, selectionDirection, value } = origin
    return () => {
      if (document.activeElement === origin && origin.value === value) {
        origin.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
      }
    }
  }
  const selection = window.getSelection()
  if (!origin?.matches('[contenteditable=true]') || !selection?.rangeCount) return
  const range = selection.getRangeAt(0).cloneRange()
  const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset
  return () => {
    if (document.activeElement !== origin || !origin.contains(range.commonAncestorContainer)) return
    const { startContainer, startOffset, endContainer, endOffset } = range
    if (backward) selection.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset)
    else selection.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset)
  }
}

function selectedText(pane: HTMLElement) {
  const field = document.activeElement
  if (field instanceof HTMLTextAreaElement && pane.contains(field)) {
    const { selectionStart: offset, selectionEnd: end } = field
    return { text: field.value.slice(offset, end), node: field, offset }
  }
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!pane.contains(range.commonAncestorContainer)) return
  return { text: range.toString(), node: range.startContainer, offset: range.startOffset }
}

// Inline formatting, links and streamed words may split a single match into
// several text nodes. Only merge neighbours in the same paragraph or cell.
function findRanges(root: Element, pattern: RegExp, hits: Range[]) {
  const nodes: Text[] = []
  let text = ''
  function flush() {
    if (!text) return
    let at = 0, base = 0
    for (const match of text.matchAll(pattern)) {
      const start = match.index, end = start + match[0].length
      while (base + nodes[at].length <= start) base += nodes[at++].length
      const range = document.createRange()
      range.setStart(nodes[at], start - base)
      while (base + nodes[at].length < end) base += nodes[at++].length
      range.setEnd(nodes[at], end - base)
      hits.push(range)
    }
    text = ''
    nodes.length = 0
  }
  function visit(node: Node) {
    if (node instanceof Text && node.length) {
      nodes.push(node)
      text += node.data
    } else if (node instanceof Element) {
      if (node.matches('button, input, select, textarea, svg, script, style, [hidden], [aria-hidden=true], [role=status], .nr-review, .nc-message-tools')) {
        flush()
        return
      }
      const boundary = node.matches('br, div, article, p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, th, td')
      if (boundary) flush()
      node.childNodes.forEach(visit)
      if (boundary) flush()
    }
  }
  visit(root)
  flush()
}

// Textarea contents live in a closed UA shadow tree. A transparent, clipped
// copy in the shell lets CSS paint the hits without ever moving the caret.
function mirrorField(field: HTMLTextAreaElement, copy: HTMLElement) {
  const viewport = copy.parentElement!
  const page = field.closest('.editor-scroll')
  function align() {
    const bounds = field.getBoundingClientRect()
    const clip = viewport.getBoundingClientRect()
    copy.style.left = `${bounds.left - clip.left}px`
    copy.style.top = `${bounds.top - clip.top}px`
    copy.scrollTop = field.scrollTop
    copy.scrollLeft = field.scrollLeft
  }
  function measure() {
    const style = getComputedStyle(field)
    for (const key of ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'padding',
      'white-space', 'tab-size', 'overflow-wrap', 'word-break', 'letter-spacing', 'word-spacing', 'text-align', 'direction']) {
      copy.style.setProperty(key, style.getPropertyValue(key))
    }
    copy.style.width = `${field.clientWidth}px`
    copy.style.height = `${field.clientHeight}px`
    align()
  }
  const size = new ResizeObserver(measure)
  size.observe(field)
  size.observe(viewport) // A centred page can move while the title stays the same width.
  page?.addEventListener('scroll', align)
  field.addEventListener('scroll', align)
  measure()
  return {
    align,
    update() {
      const value = field.value
      if (copy.textContent !== value) copy.textContent = value
      align()
    },
    dispose() {
      size.disconnect()
      page?.removeEventListener('scroll', align)
      field.removeEventListener('scroll', align)
    },
  }
}

function reveal(range: Range, scroll: HTMLElement, bar: HTMLElement) {
  const hit = range.getBoundingClientRect()
  const viewport = scroll.getBoundingClientRect()
  const top = Math.max(viewport.top, bar.getBoundingClientRect().bottom) + 10
  const bottom = viewport.bottom - 10
  const inner = range.startContainer.parentElement?.closest<HTMLElement>('.tableWrapper, .nc-table, pre')
  if (inner && inner.scrollWidth > inner.clientWidth) {
    const box = inner.getBoundingClientRect()
    if (hit.left < box.left || hit.right > box.right) inner.scrollLeft += hit.left - box.left - 12
  }
  if (hit.top < top || hit.bottom > bottom) {
    scroll.scrollTop += hit.top - top - Math.max(0, (bottom - top - hit.height) / 2)
  }
}

function useMatches(target: Target | null, query: string) {
  const bar = useRef<HTMLDivElement>(null)
  const copy = useRef<HTMLDivElement>(null)
  const step = useRef<(delta: number) => void>(() => {})
  const [count, setCount] = useState({ current: 0, total: 0 })

  useLayoutEffect(() => {
    const scroll = target?.pane.querySelector<HTMLElement>(target.chat ? '.nc-scroll' : '.editor-scroll, .editor-source textarea')
    if (!target || !query || !scroll) {
      setCount(previous => previous.total ? { current: 0, total: 0 } : previous)
      return
    }
    const { pane, chat, seed } = target
    const field = pane.querySelector<HTMLTextAreaElement>('textarea.editor-title, .editor-source textarea')
    const mirror = field && copy.current ? mirrorField(field, copy.current) : null
    const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
    // Older WebViews can still count and navigate matches without painting.
    const matches = CSS.highlights && new Highlight()
    const current = CSS.highlights && new Highlight()
    if (current && matches) {
      current.priority = 2
      CSS.highlights.set('nf-find-match', matches)
      CSS.highlights.set('nf-find-current', current)
    }
    let hits: Range[] = []
    let index = 0, frame = 0
    let revealedAt: number | undefined

    const showHit = () => {
      reveal(hits[index], scroll, bar.current!)
      mirror?.align()
      revealedAt = scroll.scrollTop
    }

    const select = (next: number, show: boolean) => {
      const total = hits.length
      if (current?.size) matches?.add(hits[index])
      index = total ? (next + total) % total : 0
      current?.clear()
      if (total) {
        matches?.delete(hits[index])
        current?.add(hits[index])
        if (show) showHit()
      }
      const position = total ? index + 1 : 0
      setCount(previous => previous.current === position && previous.total === total ? previous : { current: position, total })
    }
    const refresh = (initial: boolean) => {
      frame = 0
      const previous = hits[index]
      current?.clear()
      matches?.clear()
      hits = []
      if (mirror && copy.current) {
        mirror.update()
        findRanges(copy.current, pattern, hits)
      }
      const title = scroll.querySelector('h1.editor-title')
      if (title) findRanges(title, pattern, hits)
      const body = scroll.querySelector(chat ? '.nc-log' : '.bn-editor')
      if (body) findRanges(body, pattern, hits)
      for (const hit of hits) matches?.add(hit)
      let anchor: { node: Node; offset: number } | undefined
      if (initial && seed?.text === query) anchor = seed
      else if (previous && !previous.collapsed) anchor = { node: previous.startContainer, offset: previous.startOffset }
      if (anchor) {
        const node = anchor.node === field ? copy.current?.firstChild : anchor.node
        const offset = anchor.offset
        const same = hits.findIndex(hit => hit.startContainer === node && hit.startOffset === offset)
        if (same >= 0) index = same
      }
      // Re-index typing and streamed answers without pulling the view away
      // from the user's caret or fighting chat's scroll-follow behaviour.
      select(Math.max(0, Math.min(index, hits.length - 1)), initial)
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(() => refresh(false))
    }
    step.current = delta => select(index + delta, true)
    refresh(true)
    // Rewrapping a long page or chat can push the current hit offscreen.
    // Respect manual scrolling and let the editor keep control while typing.
    const resize = new ResizeObserver(() => {
      if (revealedAt === undefined || !hits[index] || !bar.current ||
          (!bar.current.contains(document.activeElement) && !document.activeElement?.matches('.shell-split'))) return
      const expected = Math.min(revealedAt, scroll.scrollHeight - scroll.clientHeight)
      if (Math.abs(scroll.scrollTop - expected) < 1) showHit()
    })
    resize.observe(scroll)
    const changes = new MutationObserver(schedule)
    changes.observe(scroll, { childList: true, characterData: true, subtree: true })
    field?.addEventListener('input', schedule)
    field?.addEventListener('blur', schedule)
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      changes.disconnect()
      field?.removeEventListener('input', schedule)
      field?.removeEventListener('blur', schedule)
      mirror?.dispose()
      CSS.highlights?.delete('nf-find-match')
      CSS.highlights?.delete('nf-find-current')
      step.current = () => {}
    }
  }, [target, query])
  return { bar, copy, count, step }
}

export default function Find({ w }: { w: Workspace }) {
  const [target, setTarget] = useState<Target | null>(null)
  const [query, setQuery] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const lastPane = useRef<'page' | 'chat'>('page')
  const { bar, copy, count, step } = useMatches(target, query)

  function close() {
    if (bar.current?.contains(document.activeElement) && target?.origin?.isConnected && !target.origin.closest('[inert]')) {
      target.origin.focus({ preventScroll: true })
      target.restore?.()
    }
    setTarget(null)
  }

  const open = useEffectEvent((event: KeyboardEvent) => {
    if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.isComposing || event.defaultPrevented ||
        (event.code !== 'KeyF' && event.key.toLowerCase() !== 'f')) return
    // Suppress the WebView flyout even when a dialog owns the keyboard.
    event.preventDefault()
    if (event.repeat || w.searchOpen || document.querySelector(dialogs)) return
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (bar.current?.contains(origin)) {
      field.current?.focus()
      field.current?.select()
      return
    }
    if (origin?.closest(popups) || (origin?.matches('input, select, textarea') &&
        !origin.matches('.editor-title, .editor-source textarea, .nc-composer textarea'))) return
    const page = document.querySelector<HTMLElement>('.shell-main')!
    const conversation = document.querySelector<HTMLElement>('.shell-chat')!
    const chat = w.ai && (w.fullChat || page.inert || lastPane.current === 'chat')
    const pane = chat ? conversation : page
    if (pane.closest('[inert]') || (!chat && !w.doc)) return
    event.stopPropagation()
    const selection = selectedText(pane)
    const seed = selection?.text && selection.text.length <= limit && !/[\r\n]/.test(selection.text) ? selection : undefined
    if (seed) setQuery(seed.text)
    const ownsFocus = !!origin && pane.contains(origin)
    setTarget({ pane, chat, origin: ownsFocus ? origin : null, restore: ownsFocus ? rememberSelection() : undefined,
      revision: chat ? w.chat.id : w.editorKey, seed })
  })

  const escape = useEffectEvent((event: KeyboardEvent) => {
    if (!target || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return
    if (document.querySelector(dialogs) || (!bar.current?.contains(event.target as Node) && document.querySelector(popups))) return
    event.preventDefault()
    close()
  })

  useEffect(() => {
    const pointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || event.target.closest(`.nf-find, ${dialogs}, ${popups}`)) return
      // Clicking the page gutter does not necessarily blur a textarea in
      // WebView2, so DOM focus alone cannot identify the user's active pane.
      lastPane.current = event.target.closest('.shell-chat:not([inert])') ? 'chat' : 'page'
    }
    document.addEventListener('pointerdown', pointer, true)
    window.addEventListener('keydown', open, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', pointer, true)
      window.removeEventListener('keydown', open, true)
      document.removeEventListener('keydown', escape)
    }
  }, [])

  useLayoutEffect(() => {
    // The native Search dialog remembers the focused element on showModal().
    // Give it the editor or composer before the Find input is removed.
    if (target && w.searchOpen) close()
    else if (target && (target.pane.closest('[inert]') ||
        target.revision !== (target.chat ? w.chat.id : w.editorKey))) setTarget(null)
  }, [target, w.searchOpen, w.chat.id, w.editorKey, w.ai, w.fullChat, w.sidebar])
  useLayoutEffect(() => {
    if (!target) return
    const modalFocus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest(dialogs)) setTarget(null)
    }
    document.addEventListener('focusin', modalFocus)
    field.current?.focus({ preventScroll: true })
    field.current?.select()
    return () => document.removeEventListener('focusin', modalFocus)
  }, [target])

  if (!target) return null
  const label = target.chat ? 'Find in chat' : 'Find in page'
  return createPortal(<>
    {!target.chat && query && <div className="nf-find-layer" aria-hidden="true"><div ref={copy} /></div>}
    <div ref={bar} className="nf-find" role="search" aria-label={label}>
      <MagnifyingGlass size={16} aria-hidden />
      <input ref={field} aria-label={label} placeholder={label} maxLength={limit} value={query}
        spellCheck={false} autoComplete="off" onChange={event => setQuery(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          event.preventDefault()
          step.current(event.shiftKey ? -1 : 1)
        }} />
      <span role="status" aria-atomic="true" data-empty={!!query && !count.total}>
        {query && `${count.current} / ${count.total}`}
      </span>
      <button type="button" disabled={!count.total} title="Previous match (Shift+Enter)" aria-label="Previous match"
        onMouseDown={event => event.preventDefault()} onClick={() => step.current(-1)}><CaretUp size={16} aria-hidden /></button>
      <button type="button" disabled={!count.total} title="Next match (Enter)" aria-label="Next match"
        onMouseDown={event => event.preventDefault()} onClick={() => step.current(1)}><CaretDown size={16} aria-hidden /></button>
      <button type="button" title="Close find (Esc)" aria-label="Close find"
        onMouseDown={event => event.preventDefault()} onClick={close}><X size={16} aria-hidden /></button>
    </div>
  </>, target.pane)
}
