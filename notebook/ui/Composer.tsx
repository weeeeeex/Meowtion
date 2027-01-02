import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowElbowDownLeftIcon, AtIcon, CardsIcon, FilePlusIcon, FileTextIcon, MagnifyingGlassIcon,
  QuestionIcon, SlidersHorizontalIcon, TextAlignLeftIcon, TranslateIcon, MagicWandIcon, PlusIcon, PlugsConnectedIcon,
} from '@phosphor-icons/react'
import type { Workspace } from './types'
import { mentionView, pageFolder, renderMentions } from './Mentions'
import { PageGlyph } from './PageGlyph'
import { useCaretMotion } from './caretMotion'
import { attachPagesEvent, pageReferenceMime, referenceTransfer } from './pageReferences'
import './Composer.css'

type View = ReturnType<typeof mentionView>
type Selection = { start: number; end: number }
type Snapshot = { draft: string; range: Selection }
const mentionClipboard = 'application/x-notionify-mentions'
type Trigger = { kind: '@' | '/'; start: number; end: number; query: string; text: string }
type Option = {
  key: string; title: string; icon: React.ReactNode; detail?: string; insert: string
  current?: boolean; action?: 'mention' | 'personalize' | 'skills' | 'mcp'
}

const commands: Option[] = [
  { key: 'compact', title: 'Compact chat context', icon: <TextAlignLeftIcon />, insert: '/compact', detail: 'Summarize older AI context; keep pages and chat history' },
  { key: 'summarize', title: 'Summarize this page', icon: <TextAlignLeftIcon />, insert: 'Summarize this page in a few bullet points, highlighting the key ideas.' },
  { key: 'translate', title: 'Translate to English', icon: <TranslateIcon />, insert: 'Translate this page into English, preserving its formatting.' },
  { key: 'flashcards', title: 'Make flashcards', icon: <CardsIcon />, insert: 'Make a set of question-and-answer flashcards from this page.' },
  { key: 'quiz', title: 'Quiz me', icon: <QuestionIcon />, insert: 'Quiz me on this page, one question at a time. Wait for my answer before giving feedback.' },
  { key: 'find', title: 'Find notes', icon: <MagnifyingGlassIcon />, insert: 'Find notes in my notebook about ' },
  { key: 'new', title: 'Create a new page', icon: <FilePlusIcon />, insert: 'Create a new page in my notebook about ' },
  { key: 'mention', title: 'Mention a page', icon: <AtIcon />, insert: '@', action: 'mention' },
  { key: 'personalize', title: 'Personalize AI', icon: <SlidersHorizontalIcon />, insert: '', action: 'personalize' },
  { key: 'mcp', title: 'Manage MCP servers', icon: <PlugsConnectedIcon />, insert: '', action: 'mcp' },
]

// Match only the text before the caret. Embedded @ and / belong to addresses or paths.
function triggerAt({ text, refs }: View, end: number, mentions: boolean): Trigger | null {
  const prefix = text.slice(0, end)
  const start = Math.max(prefix.lastIndexOf('@'), prefix.lastIndexOf('/'))
  if (start < 0 || (start && !/[\s(“"‘]/u.test(prefix[start - 1]))) return null
  if (refs.some(ref => ref.end > start && ref.start < end)) return null
  if (prefix.slice(0, start).endsWith('((')) return null
  const query = prefix.slice(start + 1)
  const kind = prefix[start] === '@' ? '@' : '/'
  if (/^\s|[\r\n\t\\[\]]/.test(query)) return null
  if (kind === '@' ? !mentions : /[^\p{L}\p{N} _-]/u.test(query)) return null
  return { kind, start, end, query, text }
}

function choices(trigger: Trigger, pages: Workspace['pages'], current: Workspace['current'], mentions: boolean, skills:Workspace['skills']): Option[] {
  const words = trigger.query.toLowerCase().trim().split(/\s+/)
  const matches = (value: string) => words.every(word => value.includes(word))
  if (trigger.kind === '/') {
    const custom = skills.map(s=>({key:`custom-${s.name}`,title:s.name,icon:<MagicWandIcon/>,insert:s.prompt,detail:'Workspace'}))
    const exact = ['mcp','compact'].includes(trigger.query.toLowerCase()) ? trigger.query.toLowerCase() : ''
    const all:Option[] = [...commands.filter(c => c.key === exact),...custom,...commands.filter(c => c.key !== exact),{key:'skills',title:'Manage skills',icon:<PlusIcon/>,insert:'',action:'skills'}]
    return all.filter(c => (mentions || c.action !== 'mention') && matches(`${c.key} ${c.title}`.toLowerCase()))
  }
  const ordered = current ? [current, ...pages.filter(p => p.file !== current.file)] : pages
  return ordered.filter(p => matches(`${p.title} ${p.file.slice(6, -3)}`.toLowerCase())).map(page => ({
    key: page.file, title: page.title, current: page.file === current?.file,
    icon: page.icon ? <PageGlyph icon={page.icon} size={16} /> : <FileTextIcon />,
    detail: pageFolder(page), insert: `[[${page.file}]]`,
  }))
}

function selection(el: HTMLTextAreaElement): Selection {
  return { start: el.selectionStart, end: el.selectionEnd }
}

// Native undo only remembers the visible titles. Start retaining canonical
// checkpoints with the first mention and discard them on send or chat switch.
function editHistory(id: number, draft: string) {
  return { id, draft, undo: [] as Snapshot[], redo: [] as Snapshot[], group: '', caret: -1 }
}

function expandSelection(view: View, { start, end }: Selection): Selection {
  for (const ref of view.refs) {
    if (start > ref.start && start < ref.end) start = ref.start
    if (end > ref.start && end < ref.end) end = ref.end
  }
  return { start, end }
}

function sourceRange(view: View, range: Selection) {
  const { start, end } = expandSelection(view, range)
  let from = start, to = end
  for (const ref of view.refs) {
    if (ref.end <= start) from += ref.extra
    if (ref.end <= end) to += ref.extra
  }
  return { from, to }
}

function visibleCaret(view: View, caret: number) {
  for (const ref of view.refs) {
    if (caret <= ref.start) break
    caret = Math.max(ref.end, caret - ref.extra)
  }
  return caret
}

// Bound the common prefix/suffix by the actual selection and new caret. A
// text-only diff can't tell which of two adjacent, identical labels was edited.
function inputEdit(text: string, before: Selection | null, el: HTMLTextAreaElement) {
  const { value, selectionStart, selectionEnd } = el
  let start = 0, end = text.length, nextEnd = value.length
  const limit = Math.min(before?.start ?? end, selectionStart)
  while (start < limit && text[start] === value[start]) start++
  while (end > (before?.end ?? start) && nextEnd > selectionEnd && text[end - 1] === value[nextEnd - 1]) {
    end--
    nextEnd--
  }
  return { start, end, insert: value.slice(start, nextEnd) }
}

function replaceRange(text: string, start: number, end: number, insert: string, opening: boolean) {
  const before = text.slice(0, start)
  const after = text.slice(end)
  if (opening && before && !/[\s(“"‘]$/u.test(before)) insert = ` ${insert}`
  const completing = !opening && !!insert
  if (completing) insert = insert.trimEnd() + (/^[\s.,;:!?)}\]]/.test(after) ? '' : ' ')
  const caret = before.length + insert.length + (completing && after.startsWith(' ') ? 1 : 0)
  return { text: before + insert + after, caret }
}

type Props = { w: Workspace; input: React.RefObject<HTMLTextAreaElement | null>; submit: () => void }

export default function Composer({ w, input, submit }: Props) {
  const { id } = w.chat
  const draft = w.chat.draft.replace(/\r\n?/g, '\n')
  const { mentions, tabCompletion } = w.settings
  const [trigger, setTrigger] = useState<Trigger | null>(null)
  const [index, setIndex] = useState(0)
  const [keyboard, setKeyboard] = useState(false)
  const popup = useRef<HTMLDivElement>(null)
  const mirror = useRef<HTMLDivElement>(null)
  const pendingSelection = useRef<Selection | null>(null)
  const beforeInput = useRef<(Selection & { kind: string }) | null>(null)
  const history = useRef(editHistory(id, draft))
  const listId = useId()
  const view = useMemo(() => mentionView(draft, w.pages), [draft, w.pages])
  const menu = trigger?.text === view.text && (mentions || trigger.kind === '/') ? trigger : null
  const options = useMemo(() => menu ? choices(menu, w.pages, w.current, mentions,w.skills) : [], [menu, w.pages, w.current, mentions,w.skills])
  const active = Math.min(index, options.length - 1)

  useLayoutEffect(() => {
    setTrigger(null)
    pendingSelection.current = beforeInput.current = null
  }, [id, w.ai, mentions])

  useLayoutEffect(() => {
    if (history.current.id !== id || history.current.draft !== draft) history.current = editHistory(id, draft)
  }, [id, draft])

  const restore = useCallback((redo: boolean) => {
    const h = history.current
    const target = (redo ? h.redo : h.undo).pop()
    if (!target) return false
    const opposite = redo ? h.undo : h.redo
    opposite.push({ draft, range: selection(input.current!) })
    h.draft = target.draft
    h.group = ''
    beforeInput.current = null
    pendingSelection.current = target.range
    setTrigger(null)
    w.draft(target.draft)
    return true
  }, [draft, input, w.draft])

  const commit = useCallback((text: string, caret: number, suggest: boolean) => {
    const next = mentionView(text, w.pages)
    const position = visibleCaret(next, caret)
    const h = history.current
    const before = beforeInput.current
    if (text !== draft && (view.refs.length || next.refs.length || h.undo.length || h.redo.length)) {
      const group = before && before.start === before.end && view.refs.length === next.refs.length &&
        /^(insertText|insertCompositionText|deleteContentBackward|deleteContentForward)$/.test(before.kind) ? before.kind : ''
      if (!group || h.group !== group || h.caret !== before?.start) {
        h.undo.push({ draft, range: before ?? selection(input.current!) })
        if (h.undo.length > 50) h.undo.shift()
      }
      h.group = group
      h.caret = position
      h.redo.length = 0
    }
    h.draft = text
    beforeInput.current = null
    // Leave native typing, IME composition and scrolling alone unless a
    // completion or a pasted reference changed the visible text.
    if (input.current!.value !== next.text || !suggest) pendingSelection.current = { start: position, end: position }
    setTrigger(suggest ? triggerAt(next, position, mentions) : null)
    setIndex(0)
    w.draft(text)
  }, [draft, view, input, mentions, w.pages, w.draft])

  const replace = useCallback((start: number, end: number, insert: string, opening = false) => {
    const { from, to } = sourceRange(view, { start, end })
    const edit = replaceRange(draft, from, to, insert.replace(/\r\n?/g, '\n'), opening)
    commit(edit.text, edit.caret, opening)
  }, [view, draft, commit])

  function change(el: HTMLTextAreaElement) {
    if (!view.refs.length) return commit(el.value, el.selectionStart, true)
    const edit = inputEdit(view.text, beforeInput.current, el)
    const { from, to } = sourceRange(view, edit)
    commit(draft.slice(0, from) + edit.insert + draft.slice(to), from + edit.insert.length, true)
  }

  function copy(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const range = selection(e.currentTarget)
    if (!view.refs.some(ref => ref.start >= range.start && ref.end <= range.end)) return
    const { from, to } = sourceRange(view, range)
    e.preventDefault()
    e.clipboardData.setData('text/plain', view.text.slice(range.start, range.end))
    e.clipboardData.setData(mentionClipboard, draft.slice(from, to))
    if (e.type === 'cut') commit(draft.slice(0, from) + draft.slice(to), from, false)
  }

  function paste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const source = e.clipboardData.getData(mentionClipboard).replace(/\r\n?/g, '\n')
    // Only retain metadata for matching titles from the current notebook.
    const pasted = mentionView(source, w.pages)
    const canonical = source && pasted.refs.length && pasted.refs.every(ref => ref.page) &&
      pasted.text === e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')
      ? source : referenceTransfer(e.clipboardData, w.pages, w.current?.file)
    if (!canonical) return
    const { from, to } = sourceRange(view, selection(e.currentTarget))
    e.preventDefault()
    commit(draft.slice(0, from) + canonical + draft.slice(to), from + canonical.length, false)
  }

  useLayoutEffect(() => {
    const el = input.current!
    const chat = el.closest<HTMLElement>('.nc-chat') ?? el.closest<HTMLElement>('.nc-composer')!
    const insert = (text: string) => {
      const range = selection(el)
      beforeInput.current = null
      replace(range.start, range.end, text)
      el.focus({ preventScroll: true })
    }
    const attach = (event: Event) => {
      const files: unknown = (event as CustomEvent).detail
      if (!w.ai || chat.closest('[inert]') || !Array.isArray(files)) return
      const known = [...new Set(files)].filter((file): file is string => typeof file === 'string' && w.pages.some(page => page.file === file))
      if (known.length) insert(known.map(file => `[[${file}]]`).join(' '))
    }
    const over = (event: DragEvent) => {
      if (!event.dataTransfer || chat.closest('[inert]')) return
      const formats = event.dataTransfer.types
      if (!formats.some(type => [pageReferenceMime, 'text/uri-list', 'text/html', 'text/plain'].includes(type))) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      chat.dataset.pageDrop = 'true'
    }
    const clear = () => delete chat.dataset.pageDrop
    const leave = (event: DragEvent) => { if (!chat.contains(event.relatedTarget as Node)) clear() }
    const drop = (event: DragEvent) => {
      clear()
      if (!event.dataTransfer) return
      const text = referenceTransfer(event.dataTransfer, w.pages, w.current?.file)
      if (!text) {
        // A URL dropped over the conversation must never navigate the WebView.
        if (event.target !== el) event.preventDefault()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      insert(text)
    }
    window.addEventListener(attachPagesEvent, attach)
    chat.addEventListener('dragover', over)
    chat.addEventListener('dragleave', leave)
    chat.addEventListener('drop', drop, true)
    window.addEventListener('dragend', clear)
    return () => {
      window.removeEventListener(attachPagesEvent, attach)
      chat.removeEventListener('dragover', over)
      chat.removeEventListener('dragleave', leave)
      chat.removeEventListener('drop', drop, true)
      window.removeEventListener('dragend', clear)
      clear()
    }
  }, [input, replace, w.ai, w.pages, w.current?.file])

  useLayoutEffect(() => {
    const el = input.current!
    function open(e: Event) {
      const token = e.type === 'notionify-mention' ? '@' : '/'
      if (token === '@' && !mentions) return
      const existing = triggerAt(view, el.selectionStart, mentions)
      if (existing?.kind === token && el.selectionStart === el.selectionEnd) {
        el.focus()
        setTrigger(existing)
        setIndex(0)
      } else replace(el.selectionStart, el.selectionEnd, token, true)
    }
    function remember(e: InputEvent) {
      if (e.cancelable && (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') && restore(e.inputType === 'historyRedo')) {
        e.preventDefault()
        return
      }
      beforeInput.current = { ...selection(el), kind: e.inputType }
    }
    el.addEventListener('beforeinput', remember)
    el.addEventListener('notionify-mention', open)
    el.addEventListener('notionify-command', open)
    return () => {
      el.removeEventListener('beforeinput', remember)
      el.removeEventListener('notionify-mention', open)
      el.removeEventListener('notionify-command', open)
    }
  }, [input, mentions, replace, restore, view])

  useLayoutEffect(() => {
    const el = input.current!
    if (pendingSelection.current) {
      el.focus({ preventScroll: true })
      el.setSelectionRange(pendingSelection.current.start, pendingSelection.current.end)
      pendingSelection.current = null
    }
    if (mirror.current) mirror.current.scrollTop = el.scrollTop
  })

  const hasReference = view.refs.length > 0
  useLayoutEffect(() => {
    const el = input.current!
    // The overlay colors references; the textarea owns input, selection and caret.
    const layer = mirror.current
    if (!layer) return
    const sync = () => {
      layer.style.width = `${el.clientWidth}px`
      layer.style.height = `${el.clientHeight}px`
      layer.scrollTop = el.scrollTop
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    return () => observer.disconnect()
  }, [input, hasReference])

  const open = !!menu
  useLayoutEffect(() => {
    if (!open) return
    const el = input.current!
    const anchor = el.closest('.nc-composer') ?? el
    const box = popup.current!
    function place() {
      const rect = anchor.getBoundingClientRect()
      const width = Math.min(386, rect.width, window.innerWidth - 16)
      const above = rect.top - 16
      const below = window.innerHeight - rect.bottom - 16
      const flip = above < 130 && below > above
      Object.assign(box.style, {
        width: `${width}px`, left: `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`,
        maxHeight: `${Math.min(336, Math.max(0, flip ? below : above))}px`,
        top: flip ? `${rect.bottom + 8}px` : 'auto', bottom: flip ? 'auto' : `${window.innerHeight - rect.top + 8}px`,
      })
    }
    function outside(e: PointerEvent) {
      if (e.target !== el && !box.contains(e.target as Node)) setTrigger(null)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(anchor)
    window.addEventListener('resize', place)
    document.addEventListener('pointerdown', outside, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside, true)
    }
  }, [input, open])

  useLayoutEffect(() => {
    popup.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [menu, active])

  function choose(option: Option) {
    if (!menu) return
    replace(menu.start, menu.end, option.insert, option.action === 'mention')
    if (option.action === 'personalize'|| option.action === 'skills' || option.action === 'mcp') {
      pendingSelection.current = null
      if(option.action==='mcp')w.openSettings('MCP');else if(option.action==='skills')w.editSkills();else w.personalize()
    }
  }

  function keyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyZ' || e.code === 'KeyY')) {
      if (restore(e.shiftKey || e.code === 'KeyY')) e.preventDefault()
      return
    }
    if (menu && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      setTrigger(null)
      return
    }
    if (hasReference && !e.altKey && !e.ctrlKey && !e.metaKey && ['ArrowLeft', 'ArrowRight', 'Backspace', 'Delete'].includes(e.key)) {
      const el = e.currentTarget
      const { start, end } = selection(el)
      const backward = el.selectionDirection === 'backward'
      const head = backward ? start : end
      const left = e.key === 'ArrowLeft' || e.key === 'Backspace'
      const ref = view.refs.find(r => left ? r.end === head : r.start === head)
      if (ref && e.key.startsWith('Arrow') && (e.shiftKey || start === end)) {
        e.preventDefault()
        const next = left ? ref.start : ref.end
        const anchor = e.shiftKey ? (backward ? end : start) : next
        el.setSelectionRange(Math.min(next, anchor), Math.max(next, anchor), next < anchor ? 'backward' : 'forward')
        return
      }
      if (ref && start === end && !e.shiftKey && (e.key === 'Backspace' || e.key === 'Delete')) {
        // Let the browser delete the selected range in a single input event.
        el.setSelectionRange(ref.start, ref.end)
      }
    }
    if (e.shiftKey) return
    if (menu && options.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      setKeyboard(true)
      setIndex((active + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
    } else if (e.key === 'Enter' || (e.key === 'Tab' && tabCompletion && active >= 0)) {
      e.preventDefault()
      if (e.repeat) return
      if (menu && options[active]) choose(options[active])
      else if (menu) setTrigger(null)
      else submit()
    }
  }

  const title = menu?.kind === '@' ? 'Mention a page' : 'Commands & skills'
  const caret = useCaretMotion(input, w.ai && w.settings.motion, id)
  return <div className="ncc-field">
    {hasReference && <div className="ncc-mirror" aria-hidden ref={mirror}>
      {renderMentions(view, ref => <span key={ref.start}>{ref.title}</span>)}{'\u200b'}
    </div>}
    <textarea ref={input} aria-label="AI message" placeholder={`Ask ${w.profile.name || 'Meowtion AI'}`} rows={1} value={view.text}
      aria-autocomplete="list" aria-controls={menu ? listId : undefined}
      aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
      onCopy={copy} onCut={copy} onPaste={paste}
      onChange={e => change(e.currentTarget)}
      onSelect={e => {
        const el = e.currentTarget
        if (el.value !== view.text) return
        const { start, end } = expandSelection(view, selection(el))
        if (start !== el.selectionStart || end !== el.selectionEnd) el.setSelectionRange(start, end, el.selectionDirection)
        if (menu && (start !== menu.end || end !== menu.end)) setTrigger(null)
      }}
      onKeyDown={keyDown} onBlur={() => setTrigger(null)}
      onScroll={e => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop }} />
    <div ref={caret} className="ncc-caret-viewport" aria-hidden="true"><span className="ncc-caret" /></div>
    {menu && createPortal(<div className="ncc-popup" ref={popup} onMouseDown={e => e.preventDefault()}>
      <div className="ncc-heading">{title}{menu.kind==='/'?<button title="Manage skills" onClick={()=>{setTrigger(null);w.editSkills()}}><PlusIcon size={16}/> Add skill</button>:tabCompletion && active >= 0 && <kbd>Tab</kbd>}</div>
      <div role="listbox" aria-label={title} id={listId} className="ncc-list" data-keyboard={keyboard}>
        {options.map((option, i) => <div role="option" id={`${listId}-${i}`} key={option.key}
          aria-selected={i === active} className="ncc-row" onMouseMove={() => { setKeyboard(false); setIndex(i) }} onClick={() => choose(option)}
          title={option.detail ? option.key : option.insert || option.title}>
          <span className="ncc-icon" aria-hidden>{option.icon}</span>
          <span className="ncc-copy"><span>{option.title}</span>{option.detail && <small>{option.detail}</small>}</span>
          {option.current && <small>Current</small>}
          {!option.detail && <small>/{option.key}</small>}
          <ArrowElbowDownLeftIcon className="ncc-return" size={15} aria-hidden />
        </div>)}
      </div>
      {!options.length && <div className="ncc-empty" role="status">{menu.kind === '@' ? 'No matching pages' : 'No matching commands'}</div>}
    </div>, document.body)}
  </div>
}
