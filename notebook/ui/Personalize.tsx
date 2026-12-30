import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Markdown from 'react-markdown'
import {
  ArrowCounterClockwiseIcon, ArrowsLeftRightIcon, BookOpenTextIcon, CaretLeftIcon, CaretRightIcon, CheckIcon,
  DotsThreeIcon, FileTextIcon, GlobeIcon, MagnifyingGlassIcon, MinusCircleIcon, PlusIcon, XIcon,
} from '@phosphor-icons/react'
import { rpc } from './bridge'
import { accessoryNames, Mascot } from './Mascot'
import { PageGlyph } from './PageGlyph'
import type { Doc, Page, Workspace } from './types'
import './Personalize.css'

const defaultName = 'Meowtion AI'
const accessories = accessoryNames.length
const globalFile = 'AGENTS.md'
type Instructions = { body: string; rules: string; revision: string }
type Draft = { doc: Instructions; body: string; rules: string } | { doc: Doc; body: string }
type SaveError = { message: string; file?: string }
type Popup = { kind: 'accessories' | 'options' | 'pages'; anchor: HTMLButtonElement }

function revealInstructions(section: HTMLElement, focus: boolean) {
  // Reveal the two boxes and the page row together. The text itself scrolls
  // inside each box, independently of the profile and the dialog footer.
  section.closest('.np-panel')?.scrollIntoView({ block: 'start' })
  if (focus) section.querySelector('textarea')?.focus({ preventScroll: true })
}

// Rules come from the user's file. Keep markup inert, including links and remote images.
const RulesPreview = memo(function RulesPreview({ rules }: { rules: string }) {
  return <div className="np-reference" role="region" aria-label="Meowtion Default Rules" tabIndex={0}>
    <Markdown components={{ img: ({ alt }) => alt, a: ({ children }) => children }}>{rules}</Markdown>
  </div>
})

function RulesEditor({ rules, change }: { rules: string; change: (rules: string) => void }) {
  const [open, setOpen] = useState(true)
  const [unlocked, setUnlocked] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const area = useRef<HTMLTextAreaElement>(null)
  const warning = useRef<HTMLDialogElement>(null)
  const heading = useId()
  const description = useId()

  function focusEditor() {
    row.current?.closest('.np-rules')?.scrollIntoView({ block: 'nearest' })
    area.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (!open || !row.current?.contains(document.activeElement)) return
    if (unlocked) focusEditor()
    else row.current.closest('.np-rules')?.scrollIntoView({ block: 'nearest' })
  }, [open, unlocked])

  function edit() {
    if (!unlocked) warning.current?.showModal()
    else if (!open) setOpen(true)
    else focusEditor()
  }

  return <div className="np-rules">
    <div className="np-row" ref={row}>
      <button className="np-title" aria-expanded={open} onClick={() => setOpen(!open)}>
        <BookOpenTextIcon size={21} aria-hidden />
        <strong>Meowtion Default Rules</strong>
        <CaretRightIcon className="np-chevron" size={13} weight="bold" aria-hidden />
      </button>
      <button className="np-action" aria-haspopup={unlocked ? undefined : 'dialog'} onClick={edit}>Edit Meowtion Rules</button>
    </div>
    {open && (unlocked
      ? <textarea ref={area} aria-label="Meowtion Default Rules" value={rules} onChange={e => change(e.target.value)} />
      : <RulesPreview rules={rules} />)}
    <dialog ref={warning} className="np-warning" role="alertdialog" aria-labelledby={heading} aria-describedby={description}
      onCancel={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          if (!e.repeat) e.currentTarget.close()
        } else if (e.key === 'Tab') {
          e.preventDefault()
          const [cancel, confirm] = e.currentTarget.querySelectorAll('button')
          const next = e.target === cancel ? confirm : cancel
          next.focus()
        }
      }}>
      <h3 id={heading}>Edit Meowtion Rules?</h3>
      <p id={description}>This action may have a negative impact on the Meowtion user experience.</p>
      <div>
        <button className="np-action" onClick={() => warning.current?.close()}>Cancel</button>
        <button className="np-confirm" onClick={() => {
          warning.current?.close()
          setOpen(true)
          setUnlocked(true)
        }}>Edit anyway</button>
      </div>
    </dialog>
  </div>
}

function InstructionEditor({ file, save, draft, edit }: {
  file: string
  save: Workspace['save']
  draft?: Draft
  edit: (file: string, draft: Draft) => void
}) {
  const [failure, setFailure] = useState('')
  const [attempt, setAttempt] = useState(0)
  const area = useRef<HTMLTextAreaElement>(null)
  const ready = !!draft
  useLayoutEffect(() => {
    const el = area.current
    const section = el?.closest('section')
    if (!section || !section.contains(document.activeElement)) return
    if (file === globalFile) revealInstructions(section, document.activeElement === section.querySelector('.np-action'))
    else el?.focus()
  }, [file, ready])
  useEffect(() => {
    if (draft) return
    let cancelled = false
    async function load() {
      if (file !== globalFile) await save()
      if (cancelled) return
      const doc = file === globalFile
        ? await rpc<Instructions>('instructions')
        : await rpc<Doc>('read', { file })
      if (!cancelled) edit(file, 'rules' in doc ? { doc, body: doc.body, rules: doc.rules } : { doc, body: doc.body })
    }
    void load().catch(error => { if (!cancelled) setFailure(String(error)) })
    return () => { cancelled = true }
  }, [file, save, draft, edit, attempt])

  if (failure) return <div className="np-error" role="alert">
    <span>{failure}</span>
    <button onClick={() => { setFailure(''); setAttempt(n => n + 1) }}>Retry</button>
  </div>
  if (!draft) return <div className="np-loading" role="status">Loading instructions…</div>
  if ('rules' in draft) return <>
    <textarea ref={area} aria-label="Global instructions" value={draft.body}
      placeholder="Add instructions on top of the global prompt"
      onChange={e => edit(file, { ...draft, body: e.target.value })} />
    <RulesEditor rules={draft.rules} change={rules => edit(file, { ...draft, rules })} />
  </>
  return <textarea ref={area} aria-label="Page instructions"
    value={draft.body} placeholder="Write instructions…"
    onChange={e => edit(file, { ...draft, body: e.target.value })} />
}

function parentPath(page: Page) {
  const parts = page.file.split('/').slice(1, -1)
  if (parts.at(-1) === page.title) parts.pop()
  return parts.join(' / ')
}

function PagePicker({ pages, selected, choose }: {
  pages: Page[]; selected: string | null; choose: (file: string | null) => void
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(() => pages.findIndex(page => page.file === selected) + 1)
  const choices = useMemo(() => {
    const text = query.toLowerCase().trim()
    if (!text) return [null, ...pages]
    const terms = text.split(/\s+/)
    const matches = pages.filter(page => {
      const name = `${page.title} ${page.file}`.toLowerCase()
      return terms.every(term => name.includes(term))
    })
    return 'no instruction'.includes(text) ? [...matches, null] : matches
  }, [pages, query])
  const active = Math.min(index, choices.length - 1)
  const activeId = active < 0 ? undefined : `${id}-${active}`
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [activeId, query])

  return <>
    <label className="np-search">
      <MagnifyingGlassIcon size={16} aria-hidden />
      <input role="combobox" aria-label="Search pages" placeholder="Search pages…" value={query}
        autoComplete="off" spellCheck={false} aria-expanded="true" aria-autocomplete="list"
        aria-controls={id} aria-activedescendant={activeId}
        onChange={e => { setQuery(e.target.value); setIndex(0) }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || active < 0) return
          if (e.key === 'Enter') {
            e.preventDefault()
            choose(choices[active]?.file ?? null)
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            setIndex((active + (e.key === 'ArrowUp' ? -1 : 1) + choices.length) % choices.length)
          }
        }} />
    </label>
    <div className="np-results" role="listbox" id={id} aria-label="Instruction pages">
      {choices.map((page, i) => {
        const path = page && parentPath(page)
        const file = page?.file ?? null
        const title = page?.title ?? 'No instruction'
        return <div key={file ?? 'none'} id={`${id}-${i}`} role="option" aria-selected={selected === file}
          data-active={active === i} title={path ? `${path} / ${title}` : title}
          onMouseDown={e => e.preventDefault()} onMouseMove={() => setIndex(i)} onClick={() => choose(file)}>
          <span className="np-icon" aria-hidden>
            {page?.icon ? <PageGlyph icon={page.icon} size={16} /> : page ? <FileTextIcon size={17} /> : <MinusCircleIcon size={17} />}
          </span>
          <span className="np-label">{title}</span>
          {path && <small>{path}</small>}
          {selected === file && <CheckIcon size={15} weight="bold" aria-label="Selected" />}
        </div>
      })}
    </div>
    {!choices.length && <div className="np-empty" role="status">No matching pages</div>}
  </>
}

export default function Personalize({ w, close }: { w: Workspace; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const alert = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const pageTitle = useRef<HTMLButtonElement>(null)
  const heading = useId()
  const [name, setName] = useState(w.profile.name)
  const [accessory, setAccessory] = useState(accessoryNames[w.profile.accessory] ? w.profile.accessory : 0)
  const [instruction, setInstruction] = useState(w.profile.name ? w.chat.instruction || null : null)
  const [globalOpen, setGlobalOpen] = useState(false)
  const [pageOpen, setPageOpen] = useState(false)
  const [popup, setPopup] = useState<Popup | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [saving, setSaving] = useState(false)
  const [remove,setRemove]=useState(false)
  const [error, setError] = useState<SaveError | null>(null)
  const page = w.pages.find(p => p.file === instruction)
  const pageName = page?.title || instruction?.split('/').at(-1)?.replace(/\.md$/, '') || 'No instruction'
  const edit = useCallback((file: string, draft: Draft) => {
    setDrafts(previous => ({ ...previous, [file]: draft }))
  }, [])

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  useLayoutEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' })
  }, [error])

  useLayoutEffect(() => {
    if (!popup) return
    const el = menu.current!
    const modal = dialog.current!
    const scroll = content.current!
    const { anchor, kind } = popup
    function position() {
      const box = anchor.getBoundingClientRect()
      const bounds = scroll.getBoundingClientRect()
      if (box.bottom < bounds.top || box.top > bounds.bottom) {
        setPopup(null)
        return
      }
      const above = box.top - 16
      const below = innerHeight - box.bottom - 16
      const up = below < (kind === 'options' ? 90 : 280) && above > below
      const left = kind === 'accessories' ? box.left + (box.width - el.offsetWidth) / 2 : box.right - el.offsetWidth
      el.style.left = `${Math.max(10, Math.min(left, innerWidth - el.offsetWidth - 10))}px`
      el.style.top = up ? 'auto' : `${box.bottom + 6}px`
      el.style.bottom = up ? `${innerHeight - box.top + 6}px` : 'auto'
      el.style.maxHeight = `${Math.min(316, up ? above : below)}px`
    }
    function outside(e: Event) {
      const target = e.target as Node
      if (!el.contains(target) && !anchor.contains(target)) setPopup(null)
    }
    position()
    const focus = el.querySelector<HTMLElement>('input, [aria-pressed="true"]') ?? el.querySelector('button')
    focus?.focus({ preventScroll: true })
    el.querySelector('[aria-pressed="true"], [data-active="true"]')?.scrollIntoView({ block: 'nearest' })
    const observer = new ResizeObserver(position)
    observer.observe(scroll)
    scroll.addEventListener('scroll', position)
    modal.addEventListener('pointerdown', outside)
    modal.addEventListener('focusin', outside)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      scroll.removeEventListener('scroll', position)
      modal.removeEventListener('pointerdown', outside)
      modal.removeEventListener('focusin', outside)
      window.removeEventListener('resize', position)
    }
  }, [popup])

  function toggle(kind: Popup['kind'], anchor: HTMLButtonElement) {
    setPopup(popup?.kind === kind && popup.anchor === anchor ? null : { kind, anchor })
  }
  function dismiss() {
    setPopup(null)
    popup?.anchor.focus({ preventScroll: true })
  }
  function choose(file: string | null) {
    if (file !== instruction) {
      setPageOpen(false)
      if (error?.file === instruction) setError(null)
    }
    setInstruction(file)
    setPopup(null)
    pageTitle.current?.focus({ preventScroll: true })
  }
  function cycle(step: number) {
    setAccessory(current => (current + step + accessories) % accessories)
  }
  function reload(file: string) {
    setDrafts(previous => {
      const next = { ...previous }
      delete next[file]
      return next
    })
    if (file === globalFile) setGlobalOpen(true)
    else setPageOpen(true)
    setError(null)
  }
  async function done() {
    if (saving) return
    const nextName=name.trim() || defaultName
    if (!name.trim() && !w.profile.name) {setError({message:'Choose a name for your agent.'});return}
    if (w.profiles.some(p=>p.name!==w.profile.name && p.name.toLowerCase()===nextName.toLowerCase())) {
      setError({message:'There’s already an agent with that name.'});return
    }
    setSaving(true)
    setError(null)
    let writing: string | undefined
    const saved: string[] = []
    try {
      // Keep other pages' drafts local if the selection changed while editing.
      const selected = instruction && drafts[instruction]
      if (instruction && selected && selected.body !== selected.doc.body) {
        writing = instruction
        const doc = await rpc<Doc>('write', { ...selected.doc, body: selected.body })
        writing = undefined
        saved.push(instruction)
        edit(instruction, { doc, body: doc.body })
        await w.refresh()
      }
      const global = drafts[globalFile]
      if (global && 'rules' in global && (global.body !== global.doc.body || global.rules !== global.doc.rules)) {
        writing = globalFile
        await rpc('saveInstructions', { body: global.body, rules: global.rules, revision: global.doc.revision })
        writing = undefined
        saved.push(globalFile)
      }
      await w.setProfile({ name: name.trim() || defaultName, accessory }, instruction)
      close()
    } catch (reason) {
      // A successful write may precede a failure in a different file or the profile.
      if (saved.includes(globalFile)) reload(globalFile)
      const names = saved.map(file => file === globalFile ? globalFile : pageName)
      const prefix = names.length ? `Saved ${names.join(' and ')}. ` : ''
      const target = writing ? `${writing === globalFile ? 'Global' : pageName}: ` : ''
      setError({ message: `${prefix}${target}${String(reason)}`, file: writing })
      setSaving(false)
    }
  }

  function cancel() {
    if (saving) return
    if (popup) dismiss()
    else close()
  }

  return createPortal(<dialog className="nf-personalize" ref={dialog} aria-labelledby={heading} data-motion={w.settings?.motion}
    onKeyDown={e => {
      e.stopPropagation()
      if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
        e.preventDefault()
        if (!e.repeat) cancel()
      }
    }}
    onCancel={e => { e.preventDefault(); cancel() }}>
    <fieldset disabled={saving}>
      <button className="np-close" title="Close (Esc)" aria-label="Close" onClick={close}><XIcon size={15} /></button>
      <h2 id={heading}>{w.profile.name?'Personalize AI':'New agent'}</h2>
      <div className="np-content" ref={content}>
        <div className="np-hero" onKeyDown={e => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            cycle(e.key === 'ArrowLeft' ? -1 : 1)
          }
        }}>
          <button className="np-arrow" aria-label="Previous accessory" title="Previous accessory" onClick={() => cycle(-1)}>
            <CaretLeftIcon size={16} weight="bold" />
          </button>
          <button className="np-avatar" title="Choose accessory" aria-label={`Choose accessory, ${accessoryNames[accessory]}, ${accessory + 1} of ${accessories}`}
            aria-expanded={popup?.kind === 'accessories'} onClick={e => toggle('accessories', e.currentTarget)}>
            <Mascot key={accessory} size={76} accessory={accessory} />
          </button>
          <button className="np-arrow" aria-label="Next accessory" title="Next accessory" onClick={() => cycle(1)}>
            <CaretRightIcon size={16} weight="bold" />
          </button>
        </div>
        <input className="np-name" aria-label="AI name" placeholder={defaultName} autoComplete="off" spellCheck={false}
          value={name} onChange={e => setName(e.target.value)} />

        <div className="np-panel">
          <section className="np-global">
            <div className="np-row">
              <button className="np-title" aria-expanded={globalOpen} onClick={() => setGlobalOpen(!globalOpen)}>
                <GlobeIcon size={21} aria-hidden />
                <strong>Global</strong>
                <CaretRightIcon className="np-chevron" size={13} weight="bold" aria-hidden />
              </button>
              <button className="np-action" onClick={e => {
                if (globalOpen) revealInstructions(e.currentTarget.closest('section')!, true)
                else setGlobalOpen(true)
              }}>Edit instructions</button>
            </div>
            {globalOpen && <InstructionEditor file={globalFile} save={w.save} draft={drafts[globalFile]} edit={edit} />}
          </section>
          <section>
            <div className="np-row">
              <button ref={pageTitle} className="np-title" aria-expanded={instruction ? pageOpen : popup?.kind === 'pages'}
                onClick={e => instruction ? setPageOpen(!pageOpen) : toggle('pages', e.currentTarget)}>
                <span className="np-icon" aria-hidden>{page?.icon ? <PageGlyph icon={page.icon} size={20} /> : <FileTextIcon size={21} />}</span>
                <span><strong>Instructions</strong><small title={instruction ?? undefined}>{pageName}</small></span>
                <CaretRightIcon className="np-chevron" size={13} weight="bold" aria-hidden />
              </button>
              {instruction ? <>
                <button className="np-action" aria-expanded={pageOpen} onClick={() => setPageOpen(!pageOpen)}>Edit instructions</button>
                <button className="np-more" aria-label="Instruction options" title="Instruction options"
                  aria-expanded={popup?.kind === 'options'} onClick={e => toggle('options', e.currentTarget)}>
                  <DotsThreeIcon size={20} weight="bold" />
                </button>
              </> : <button className="np-action" aria-expanded={popup?.kind === 'pages'} onClick={e => toggle('pages', e.currentTarget)}>
                <PlusIcon size={14} weight="bold" aria-hidden />Add instructions
              </button>}
            </div>
            {instruction && pageOpen && <InstructionEditor key={instruction} file={instruction} save={w.save}
              draft={drafts[instruction]} edit={edit} />}
          </section>
        </div>
        {error && <div className="np-error" ref={alert} role="alert">
          <span>{error.message}</span>
          {error.file && <button onClick={() => reload(error.file!)}>Discard draft and reload</button>}
        </div>}
      </div>
      <footer>
        <button className="np-reset" title="Reset appearance" onClick={() => { setName(w.profile.name||''); setAccessory(0) }}>
          <ArrowCounterClockwiseIcon size={16} aria-hidden />Reset
        </button>
        {w.profile.name && w.profile.name!==defaultName && <button className="np-reset" style={{color:'#ef8579'}} onBlur={()=>setRemove(false)}
          onClick={()=>{if(remove){w.removeAgent();close()}else setRemove(true)}}>{remove?'Confirm removal':'Remove agent'}</button>}
        <button className="np-done" onClick={done} aria-live="polite">{saving ? 'Saving…' : 'Done'}</button>
      </footer>
    </fieldset>

    {popup && <div ref={menu} className={`np-popup np-${popup.kind}`} role="group" aria-label={
      popup.kind === 'accessories' ? 'Choose accessory' : popup.kind === 'pages' ? 'Choose page' : 'Instruction options'
    } onKeyDown={e => {
      if (popup.kind === 'pages') return
      const step = popup.kind === 'accessories' ? 4 : 1
      const offsets: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -step, ArrowDown: step }
      if (!offsets[e.key]) return
      e.preventDefault()
      const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
      const index = buttons.indexOf(e.target as HTMLButtonElement)
      const next = index + offsets[e.key]
      // The plain cat occupies its own row above the four-column grid.
      if (step === 4 && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        buttons[index === 0 ? (e.key === 'ArrowUp' ? buttons.length - step : 1)
          : next < 1 || next >= buttons.length ? 0 : next]?.focus()
      } else buttons[(next + buttons.length) % buttons.length]?.focus()
    }}>
      {popup.kind === 'pages' && <PagePicker pages={w.pages} selected={instruction} choose={choose} />}
      {popup.kind === 'options' && <>
        <button onClick={() => toggle('pages', popup.anchor)}><ArrowsLeftRightIcon size={16} />Change</button>
        <button onClick={() => choose(null)}><MinusCircleIcon size={16} />Remove</button>
      </>}
      {popup.kind === 'accessories' && accessoryNames.map((label, i) =>
        <button key={i} title={label} aria-label={label}
          aria-pressed={i === accessory} onClick={() => { setAccessory(i); dismiss() }}>
          <Mascot size={i ? 40 : 31} accessory={i} />{!i && label}
        </button>)}
    </div>}
  </dialog>, document.body)
}
