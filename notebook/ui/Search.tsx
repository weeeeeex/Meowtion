import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { ArrowElbowDownLeft, FileText, MagnifyingGlass, Sparkle, X } from '@phosphor-icons/react'
import { PageGlyph } from './PageGlyph'
import { rememberSelection } from './Find'
import type { Hit, Page, Workspace } from './types'
import './Search.css'

type Response = { query: string; hits: Hit[]; failed?: boolean }

function quickMatches(pages: Page[], recent: string[], query: string) {
  if (!query) {
    const index = new Map(pages.map(page => [page.file, page]))
    const visited = recent.flatMap(file => index.get(file) ?? [])
    return { pages: visited.length ? visited : pages.slice(0, 10), recent: !!visited.length }
  }
  const phrase = query.toUpperCase()
  const words = phrase.split(/\s+/)
  const matches = pages.flatMap(page => {
    const title = page.title.toUpperCase()
    if (!words.every(word => title.includes(word))) return []
    const rank = title === phrase ? 0 : title.startsWith(phrase) ? 1 : title.includes(phrase) ? 2 : 3
    return [{ page, rank }]
  })
  return { pages: matches.sort((a, b) => a.rank - b.rank).map(match => match.page), recent: false }
}

function locationOf(page: Page | Hit) {
  const folders = page.file.split('/').slice(1, -1)
  if (folders.at(-1) === page.title) folders.pop()
  return folders.join(' / ')
}

function highlight(text: string, pattern: RegExp | null) {
  if (!pattern) return text
  return text.split(pattern).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)
}

function preview(text: string, pattern: RegExp | null) {
  const plain = text
    .replace(/<!--meowtion:(?:outline-)?[a-z]+-->/g, '')
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*(\)|…$)/g, (_, label, end) => label + (end === '…' ? end : ''))
    .replace(/(^|[\s…])#{1,6}\s+/g, '$1')
    .replace(/(\*{1,3}|~~|`+)(?=\S)(.+?)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}])(_{1,3})(?=\S)(.+?)\1(?![\p{L}\p{N}])/gu, '$2')
    .replace(/\s+/g, ' ').trim()
  // A search can match the link destination or the Markdown syntax itself.
  const lostMatch = pattern && text.match(pattern)?.some(term => !plain.includes(term))
  return highlight(lostMatch ? text : plain, pattern)
}

function focusComposer() {
  const composer = document.querySelector<HTMLTextAreaElement>('.nc-composer textarea')
  const panel = composer?.closest('.shell-chat')
  if (!composer || !panel) return
  const origin = document.activeElement
  const focus = () => {
    if (document.activeElement !== origin || !composer.isConnected || composer.closest('[inert]')) return
    // A drawer can still be hidden during the first frames of its transition.
    if (getComputedStyle(composer).visibility === 'hidden' && panel.getAnimations().length) {
      requestAnimationFrame(focus)
      return
    }
    composer.focus({ preventScroll: true })
    composer.setSelectionRange(composer.value.length, composer.value.length)
  }
  focus()
}

export default function Search({ w }: { w: Workspace }) {
  return w.searchOpen ? <SearchDialog w={w} /> : null
}

function SearchDialog({ w }: { w: Workspace }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const listId = useId()
  const search = useRef(w.search)
  const destination = useRef<'chat' | 'page' | null>(null)
  const [value, setValue] = useState('')
  const [answer, setAnswer] = useState<Response | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const prompt = value.trim()
  const query = prompt.replace(/\s+/g, ' ')
  const chatId = prompt.match(/^(?:\[.*\]\()?(?:#(?:meowtion|notionify)-chat-|(?:meowtion|notionify):\/\/chat\/)(\d+)\)?$/i)?.[1]
  const chat = chatId ? w.chats.find(c => c.id === Number(chatId)) : undefined

  useLayoutEffect(() => {
    const modal = dialog.current!
    const restore = rememberSelection()
    modal.showModal()
    field.current?.focus()
    return () => {
      modal.close()
      // React removes inert from a newly opened chat in this same commit.
      if (destination.current === 'chat') queueMicrotask(focusComposer)
      else restore?.()
    }
  }, [])

  useLayoutEffect(() => { search.current = w.search }, [w.search])
  useEffect(() => {
    if (!query) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const hits = await search.current(query)
        if (!cancelled) setAnswer({ query, hits })
      } catch {
        if (!cancelled) setAnswer({ query, hits: [], failed: true })
      }
    }, 120)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [query, attempt])

  const quick = useMemo(() => quickMatches(w.pages, w.recent, query), [w.pages, w.recent, query])
  const pattern = useMemo(() => {
    if (!query || query.length > 1024) return null
    const words = query.split(' ').sort((a, b) => b.length - a.length)
    return new RegExp(`(${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'giu')
  }, [query])
  const result = answer?.query === query ? answer : null
  const pending = !!query && !result
  const pages: (Page | Hit)[] = result && !result.failed ? result.hits : quick.pages
  // A copied chat link can also occur in notes. Give every destination a
  // single place in the combobox so Enter always opens the selected row.
  const rows = chat ? [{ file: null, title: `Open chat: ${chat.title}`, icon: null, chat }, ...pages] : pages
  const active = Math.max(0, rows.findIndex(row => row.file === selected))
  const activeId = rows.length ? `${listId}-${active}` : undefined
  const label = query ? (result?.failed ? 'Title matches' : 'Search results') : quick.recent ? 'Recently visited' : 'Pages'

  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId, query, result])

  function dismissFor(next: 'chat' | 'page') {
    destination.current = next
    w.hideSearch()
    if (w.sidebar && document.querySelector('.shell-sidebar.shell-drawer')) w.toggleSidebar()
    if (next === 'page' && w.ai && document.querySelector('.shell-panes > .shell-shade')) w.toggleAI()
  }

  function open(row: typeof rows[number], newTab: boolean) {
    dismissFor(row.file === null ? 'chat' : 'page')
    if (row.file === null) w.selectChat(row.chat.id)
    else w.open(row.file, newTab)
  }

  function ask() {
    if (!query) return
    dismissFor('chat')
    const draft = w.chat.draft
    w.ask(draft + (draft && !draft.endsWith('\n') ? '\n' : '') + prompt)
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (!chat && (event.ctrlKey || event.metaKey)) ask()
      else if (rows[active]) open(rows[active], event.shiftKey)
    } else if (rows.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      const next = active + (event.key === 'ArrowDown' ? 1 : -1)
      setSelected(rows[(next + rows.length) % rows.length].file)
    }
  }

  return (
    <dialog ref={dialog} className="nf-search" aria-label="Search or ask"
      onCancel={event => { event.preventDefault(); w.hideSearch() }}
      onClick={event => { if (event.target === event.currentTarget) w.hideSearch() }}>
      <div className="nf-search-panel">
        <div className="nf-search-field">
          <MagnifyingGlass size={21} aria-hidden />
          <input ref={field} role="combobox" aria-expanded="true" aria-autocomplete="list"
            aria-label="Search or ask" aria-controls={listId} aria-activedescendant={activeId}
            placeholder="Search or ask" autoComplete="off" spellCheck={false} value={value}
            onChange={event => { setValue(event.target.value); setSelected(null) }} onKeyDown={onKeyDown} />
          <button type="button" aria-label="Close search" title="Close search (Esc)" onClick={w.hideSearch}>
            <X size={17} aria-hidden />
          </button>
        </div>
        <div className="nf-search-heading" role="status">
          <span>{label}</span>
          {pending ? 'Searching pages…' : query && !result?.failed ? `${pages.length} ${pages.length === 1 ? 'page' : 'pages'}` : null}
        </div>
        {result?.failed && <div className="nf-search-error" role="alert">
          Full-text search failed.
          <button type="button" onClick={() => { setAnswer(null); setAttempt(n => n + 1); field.current?.focus() }}>Retry</button>
        </div>}
        <div className="nf-search-results" id={listId} role="listbox" aria-label={label} aria-busy={pending}>
          {rows.map((row, i) => {
            const path = row.file === null ? '' : locationOf(row)
            return <div className="nf-search-row" role="option" key={row.file ?? 'chat'} id={`${listId}-${i}`}
              aria-selected={active === i} title={path ? `${path} / ${row.title}` : row.title}
              onMouseDown={event => event.preventDefault()}
              onMouseMove={() => setSelected(row.file)}
              onClick={event => open(row, event.ctrlKey || event.metaKey || event.shiftKey)}>
              <span className="nf-search-icon" aria-hidden>{row.file === null ? <Sparkle size={18} /> :
                row.icon ? <PageGlyph icon={row.icon} size={16} /> : <FileText size={18} />}</span>
              <div className="nf-search-copy">
                <div className="nf-search-title">
                  <span>{highlight(row.title, pattern)}</span>
                  {path && <small>{path}</small>}
                </div>
                {'snippet' in row && row.snippet && <div className="nf-search-snippet">{preview(row.snippet, pattern)}</div>}
              </div>
              <ArrowElbowDownLeft className="nf-search-return" size={16} aria-hidden />
            </div>
          })}
        </div>
        {!rows.length && !result?.failed && <div className="nf-search-empty">
          {pending ? 'Looking through your notes…' : query ? 'No matching pages' : 'No pages yet'}
        </div>}
        {query && !chat && <button className="nf-search-ask" type="button" onClick={ask}>
          <Sparkle size={18} aria-hidden /> <span>Ask AI about “{query}”</span> <kbd>Ctrl+Enter</kbd>
        </button>}
        <div className="nf-search-keys" aria-hidden>
          <span><kbd>↑</kbd> <kbd>↓</kbd> Navigate</span>
          <span><kbd>Enter</kbd> Open</span>
          <span><kbd>Shift+Enter</kbd> New tab</span>
          <span><kbd>Esc</kbd> Close</span>
        </div>
      </div>
    </dialog>
  )
}
