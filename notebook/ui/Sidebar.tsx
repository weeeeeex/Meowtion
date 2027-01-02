import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, PointerEvent as RowPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive, ArrowSquareOut, CaretDoubleLeft, CaretDown, CaretRight, ChatCircle, SidebarSimple,
  ClockCounterClockwise, Copy, DotsThree, FileText, House, MagnifyingGlass, ArrowBendUpLeft,
  PencilSimple, Plus, SquareHalf, NotePencil, Star, Trash, GearSix, ArrowsClockwise,
} from '@phosphor-icons/react'
import { Mascot } from './Mascot'
import { PageGlyph } from './PageGlyph'
import { WorkspaceIcon } from './PageIcon'
import {persist,readSetting} from './bridge'
import type { Page, Workspace } from './types'
import { attachPages } from './pageReferences'
import './Sidebar.css'

type Menu = {
  target: HTMLElement
  x: number
  y: number
  above?: number
  page?: Page
  group?: string[]
  recent?: boolean
}

function SidebarMenu({ w, menu, dismiss }: { w: Workspace; menu: Menu; dismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const { target, page, recent } = menu
  const favorite = page && w.favorites.includes(page.file)
  const history = w.recent.flatMap(file => w.pages.find(p => p.file === file) ?? []).slice(0, 8)

  useLayoutEffect(() => {
    const el = ref.current!
    const { width, height } = el.getBoundingClientRect()
    el.style.left = `${Math.max(6, Math.min(menu.x, innerWidth - width - 6))}px`
    // Keep the menu beside its trigger. For a context click both edges
    // use the pointer's y position, instead of the bounds of the row.
    const above = menu.above ?? menu.y
    const belowSpace = innerHeight - menu.y - 6
    const upward = !!recent || (height > belowSpace && above - 6 > belowSpace)
    el.toggleAttribute('data-above', upward)
    const top = upward ? above - height : menu.y
    el.style.top = `${Math.max(6, Math.min(top, innerHeight - height - 6))}px`
    el.querySelector('button')?.focus({ preventScroll: true })
  }, [menu, recent])

  useEffect(() => {
    function outside(e: Event) {
      const node = e.target as Node
      if (!ref.current?.contains(node) && !(target.matches('button') && target.contains(node))) dismiss()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('resize', dismiss)
    window.addEventListener('blur', dismiss)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('blur', dismiss)
    }
  }, [target, dismiss])

  function run(action?: () => void) {
    dismiss()
    const trigger = target.closest<HTMLElement>('.nb-side-row') ?? target
    trigger.focus({ preventScroll: true })
    action?.()
  }

  function keyDown(e: KeyboardEvent) {
    const items = Array.from(ref.current!.querySelectorAll('button'))
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'Escape' || e.key === 'Tab') run()
    else if (e.key === 'Home') items[0].focus()
    else if (e.key === 'End') items.at(-1)?.focus()
    else if (e.key === 'ArrowDown') items[(at + 1) % items.length].focus()
    else if (e.key === 'ArrowUp') items[(at + items.length - 1) % items.length].focus()
    else {
      if (e.ctrlKey || e.metaKey) dismiss()
      return
    }
    if (e.key !== 'Tab') e.preventDefault()
    e.stopPropagation()
  }

  return createPortal(
    <div ref={ref} className="nb-side-menu" role="menu" aria-label={page?.title ?? (recent ? 'Recent pages' : 'Menu')}
      onKeyDown={keyDown} onContextMenu={e => e.preventDefault()}>
      {page ? <>
        <button role="menuitem" onClick={() => run(() => w.open(page.file, true))}><ArrowSquareOut />Open in new tab</button>
        <button role="menuitem" onClick={() => run(() => w.favorite(page.file))}>
          <Star weight={favorite ? 'fill' : 'regular'} />{favorite ? 'Remove from favorites' : 'Add to favorites'}
        </button>
        <hr />
        <button role="menuitem" onClick={() => run(() => w.create(page.file))}><Plus />Add subpage</button>
        <button role="menuitem" onClick={() => run(() => w.rename(page.file))}><PencilSimple />Rename<kbd>F2</kbd></button>
        <button role="menuitem" onClick={() => run(() => w.duplicate(page.file))}><Copy />Duplicate</button>
        <hr />
        <button role="menuitem" onClick={() => run(() => w.archive(menu.group ?? [page.file]))}><Archive className="na-box" />{menu.group && menu.group.length>1 ? `Archive ${menu.group.length} pages` : 'Move to Archive'}</button>
        <button role="menuitem" className="nb-side-danger" onClick={() => run(() => w.trash(page.file))}><Trash />Move to Trash<kbd>Del</kbd></button>
      </> : recent ? <>
        <div className="nb-side-caption">{history.length ? 'Recent pages' : 'No recent pages'}</div>
        {history.map(p => <button key={p.file} role="menuitem" onClick={() => run(() => w.open(p.file))}>
          <PageIcon page={p} /><span className="nb-side-label">{p.title}</span>
        </button>)}
        {history.length > 0 && <hr />}
        <button role="menuitem" onClick={() => run(w.showSearch)}><MagnifyingGlass />Search pages<kbd>Ctrl+K</kbd></button>
        <button role="menuitem" onClick={() => run(w.openSettings)}><GearSix />Settings<kbd>Ctrl+,</kbd></button>
      </> : <>
        <button role="menuitem" onClick={() => run(() => w.create())}><NotePencil />New page<kbd>Ctrl+N</kbd></button>
        <button role="menuitem" onClick={() => run(w.showSearch)}><MagnifyingGlass />Search or ask<kbd>Ctrl+K</kbd></button>
        <button role="menuitem" onClick={() => run(w.newChat)}><ChatCircle />New AI chat</button>
        <button role="menuitem" onClick={() => run(w.openSettings)}><GearSix />Settings<kbd>Ctrl+,</kbd></button>
        <hr />
        <button role="menuitem" onClick={() => run(w.toggleAI)}><SquareHalf />{w.ai ? 'Hide' : 'Show'} chat<kbd>Ctrl+J</kbd></button>
        <button role="menuitem" onClick={() => run(w.toggleSidebar)}><CaretDoubleLeft />Close sidebar<kbd>Ctrl+B</kbd></button>
        <hr />
        <button role="menuitem" onClick={() => run(w.showArchive)}><Archive className="na-box" />Archive</button>
        <button role="menuitem" onClick={() => run(w.showTrash)}><Trash />Trash</button>
      </>}
    </div>, document.body,
  )
}

function PageIcon({ page }: { page: Page }) {
  return <span className="nb-side-icon" aria-hidden="true">
    {page.icon ? <PageGlyph icon={page.icon} size={16} /> : <FileText size={18} />}
  </span>
}

type Row = { page: Page; level: number; parent?: string; position: number; total: number }

const indentAt = (level:number) => Math.min(level-1,4)*16 + Math.min(4,Math.max(0,level-5))*8

function visibleRows(pages: Page[], expanded: Set<string>) {
  const rows: Row[] = []
  function visit(group: Page[], level: number, parent?: string) {
    group.forEach((page, index) => {
      rows.push({ page, level, parent, position: index + 1, total: group.length })
      if (expanded.has(page.file)) visit(page.children,level+1,page.file)
    })
  }
  visit(pages, 1)
  return rows
}

type Drag = { page: Page; files: Set<string>; nested: boolean; target?: string }

// Use pointer capture rather than OS file dragging. Release is hit-tested again
// so a fast release, auto-scroll or Escape can't commit a stale hover target.
function usePageDrag(enabled: boolean, move: (files: string[], parent: string | null) => void) {
  const [drag, setDrag] = useState<Drag>()
  const preview = useRef<HTMLDivElement>(null)
  const cancel = useRef<(() => void) | null>(null)
  const skipClick = useRef(false)
  useEffect(() => () => cancel.current?.(), [enabled])

  function press(e: RowPointerEvent<HTMLDivElement>, page: Page, group: Pick<Row,'page'|'parent'>[]) {
    if (e.button !== 0 || !e.isPrimary || cancel.current) return
    skipClick.current = !!(e.target as Element).closest('button, .nb-side-actions')
    if (skipClick.current || e.pointerType === 'touch') return
    const { currentTarget: source, clientX: startX, clientY: startY, pointerId } = e
    const scroller = source.closest<HTMLElement>('.nb-side-scroll')!
    const listeners = new AbortController()
    const options = { signal: listeners.signal, capture: true }
    const files = new Set(group.map(row => row.page.file))
    const parents = new Set(group.map(row => row.parent ?? ''))
    const blocked = parents.size === 1 ? parents : new Set<string>()
    const nested = group.some(row => row.parent && !files.has(row.parent))
    let active = false
    let target: string | undefined
    let frame = 0
    let x = startX, y = startY
    source.setPointerCapture(pointerId)

    function blockTree(node: Page) {
      blocked.add(node.file)
      node.children.forEach(blockTree)
    }
    function hit() {
      const element = document.elementFromPoint(x, y)
      const chat = element?.closest<HTMLElement>('.nc-chat')
      if (chat && !chat.closest('[inert]')) return 'chat'
      const hit = element?.closest<HTMLElement>('[data-nb-drop],[data-nb-archive]')
      if(hit?.hasAttribute('data-nb-archive'))return 'archive'
      const id = hit?.dataset.nbDrop
      return id !== undefined && !blocked.has(id) ? id : undefined
    }
    function hover(first = false) {
      const next = hit()
      if (first || next !== target) {
        target = next
        setDrag({ page, files, nested, target })
      }
      document.querySelector<HTMLElement>('.nc-chat')?.toggleAttribute('data-page-drop', next === 'chat')
      if (preview.current) preview.current.style.transform = `translate(${x + 12}px, ${y + 10}px)`
      const { left, right, top, bottom } = scroller.getBoundingClientRect()
      if (x < left || x > right || y < top || y > bottom) return
      const step = y < top + 26 ? -7 : y > bottom - 26 ? 7 : 0
      if (step && !frame) {
        frame = requestAnimationFrame(() => {
          frame = 0
          const prev = scroller.scrollTop
          scroller.scrollTop += step
          if (prev !== scroller.scrollTop) hover()
        })
      }
    }
    function stop() {
      cancel.current = null
      listeners.abort()
      cancelAnimationFrame(frame)
      if (source.hasPointerCapture(pointerId)) source.releasePointerCapture(pointerId)
      if (active) setDrag(undefined)
      document.querySelector<HTMLElement>('.nc-chat')?.removeAttribute('data-page-drop')
    }
    cancel.current = stop
    window.addEventListener('pointermove', event => {
      if (event.pointerId !== pointerId) return
      if (!(event.buttons & 1)) return stop()
      x = event.clientX
      y = event.clientY
      if (!active && Math.hypot(x - startX, y - startY) < 5) return
      if (!active) {
        for (const {page} of group) if (!blocked.has(page.file)) blockTree(page)
        source.focus({preventScroll:true})
        skipClick.current = true
      }
      hover(!active)
      active = true
    }, options)
    window.addEventListener('pointerup', event => {
      if (event.pointerId !== pointerId) return
      x = event.clientX
      y = event.clientY
      const destination = active ? hit() : undefined
      stop()
      if (destination === 'chat') attachPages([...files])
      else if (destination !== undefined) move([...files], destination || null)
    }, options)
    window.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); skipClick.current = true; stop() }
    }, options)
    window.addEventListener('blur', stop, { signal: listeners.signal })
    source.addEventListener('lostpointercapture', stop, options)
    source.addEventListener('pointercancel', stop, options)
  }
  return { press, skipClick, drag, preview }
}

export default function Sidebar({ w }: { w: Workspace }) {
  const [chatSelected, setChat] = useState(false)
  const chat = chatSelected && w.settings.chatTabs
  const [filter, setFilter] = useState('')
  const [agentsOpen, setAgentsOpen] = useState(true)
  const [privateOpen, setPrivateOpen] = useState(true)
  const [favoritesOpen, setFavoritesOpen] = useState(true)
  const [expanded, setExpanded] = useState(()=>new Set(readSetting<string[]>('expanded',[])))
  useEffect(()=>{try{persist('expanded',Array.from(expanded))}catch{/* retain the in-memory tree */}},[expanded])
  const [menu, setMenu] = useState<Menu | null>(null)
  const [focus, setFocus] = useState<string>()
  const anchor = useRef<string | null>(null)
  const [selection, setSelection] = useState(new Set<string>())
  const tree = useRef<HTMLDivElement>(null)
  const focusedRow = useRef<string | null>(null)
  useEffect(()=>{
    const changed=(event:FocusEvent)=>{
      const el=event.target
      focusedRow.current=el instanceof HTMLElement && tree.current?.contains(el) ? el.closest<HTMLElement>('[role=treeitem]')?.dataset.nbDrop ?? null : null
    }
    document.addEventListener('focusin',changed)
    return ()=>document.removeEventListener('focusin',changed)
  },[])
  const track = useRef<HTMLDivElement>(null)
  const id = useId()
  const current = w.archivePreview ? undefined : w.current?.file
  const agents = w.profiles.filter(p => p.name !== 'Meowtion AI')
  const favorites = useMemo(() => {
    if (!w.favorites.length) return []
    const pages = new Map(w.pages.map(page => [page.file, page]))
    return w.favorites.flatMap(file => pages.get(file) ?? [])
  }, [w.favorites, w.pages])
  const query = filter.toLowerCase()
  const orderedChats = useMemo(() => w.chats.toSorted((a, b) => b.updated - a.updated), [w.chats])
  const chats = query ? orderedChats.filter(c => c.title.toLowerCase().includes(query)) : orderedChats
  const rows = useMemo(() => visibleRows(w.tree, expanded), [w.tree, expanded])
  const currentRow = rows.find(r => r.page.file === current)
  const tabStop = rows.find(r => r.page.file === focus) ?? currentRow ?? rows[0]
  const currentVisible = privateOpen && !!currentRow
  const parentOf = (file: string) => w.pages.find(p => p.children.some(c => c.file === file))?.file
  const { press, skipClick, drag, preview } = usePageDrag(w.sidebar && !chat, async (files, parent) => {
    if(parent==='archive'){setSelection(new Set());anchor.current=null;w.archive(files);return}
    const paths = await w.movePages(files, parent)
    if (!paths) return
    setPrivateOpen(true)
    setExpanded(prev => {
      const next = new Set(prev)
      for (let id = parent; id; id = parentOf(id) ?? null) next.add(paths[id] ?? id)
      return next
    })
  })
  useLayoutEffect(() => {
    const paths = w.lastMove
    if (!paths) return
    setExpanded(prev => new Set(Array.from(prev, file => paths[file] ?? file)))
    setFocus(prev => prev && (paths[prev] ?? prev))
    anchor.current = null
    setSelection(new Set())
    const target=focusedRow.current && paths[focusedRow.current]
    if(!target || document.activeElement!==document.body)return
    setExpanded(prev=>{
      const next=new Set(prev)
      for(let id=parentOf(target);id;id=parentOf(id))next.add(id)
      return next
    })
    const frame=requestAnimationFrame(()=>{
      if(document.activeElement!==document.body)return
      tree.current?.querySelector<HTMLElement>(`[data-nb-drop="${CSS.escape(target)}"]`)?.focus({preventScroll:true})
    })
    return ()=>cancelAnimationFrame(frame)
  }, [w.lastMove])

  function extend(to: number, start?: string) {
    const from = rows.findIndex(r => r.page.file === (anchor.current ?? start))
    const first = from < 0 ? to : from
    anchor.current = rows[first].page.file
    setSelection(new Set(rows.slice(Math.min(first,to),Math.max(first,to)+1).map(r=>r.page.file)))
  }

  function select(e: MouseEvent, file: string, index: number, favorite: boolean) {
    if (e.detail && skipClick.current) return
    if (!favorite && e.shiftKey) { extend(index,current); return }
    anchor.current = favorite ? null : file
    if (e.ctrlKey) {
      setSelection(prev => {
        const next = new Set(prev)
        if (next.has(file)) next.delete(file)
        else next.add(file)
        return next
      })
      return
    }
    setSelection(new Set())
    w.open(file,e.metaKey)
  }

  function dragGroup(row: Row, favorite: boolean) {
    const single = favorite ? {page: row.page, parent: parentOf(row.page.file)} : row
    if (!selection.has(row.page.file) || selection.size === 1) return [single]
    // A favorite can also be visible in Private. Move each file once, even
    // when dragging from its shortcut or when its parent is collapsed.
    const group = new Map<string, Pick<Row,'page'|'parent'>>()
    if (privateOpen) for (const item of rows) {
      if (selection.has(item.page.file)) group.set(item.page.file, item)
    }
    if (favoritesOpen && w.settings.showFavorites) for (const page of favorites) {
      if (selection.has(page.file) && !group.has(page.file)) group.set(page.file, {page, parent: parentOf(page.file)})
    }
    return [...group.values()]
  }

  function pressFeedback(e: RowPointerEvent<HTMLElement>) {
    if (e.button || e.pointerType === 'touch' || !w.settings.motion || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const el = (e.target as Element).closest<HTMLElement>('.nb-side-row, .nb-side-scroll > .nb-side-link')
    if (!el || (e.target as Element).closest('.nb-side-actions, .nb-side-caret')) return
    el.dataset.pressed = ''
    el.addEventListener('pointerleave',()=>delete el.dataset.pressed,{once:true})
    const surface = el.querySelector('.nb-row-surface') ?? el
    surface.animate([{boxShadow:'inset 0 0 0 40px #ffffff18'}, {boxShadow:'inset 0 0 0 40px #ffffff00'}],{duration:140,easing:'ease-out'})
  }

  useLayoutEffect(() => {
    const list = track.current!
    const shell = list.closest<HTMLElement>('.shell') ?? list
    const listeners = new AbortController()
    // Both panel fractions drive the sidebar geometry. Their transitions can
    // overlap a tab slide; each run has one end or cancel, even on reversal.
    let moving = 0
    function motion(event: TransitionEvent) {
      const { target, propertyName, pseudoElement } = event
      const slide = target === list && propertyName === 'transform'
      const panel = target === shell && (propertyName === '--nf-side-open' || propertyName === '--nf-chat-open')
      if (pseudoElement || !(slide || panel)) return
      moving = event.type === 'transitionrun' ? moving + 1 : Math.max(0, moving - 1)
      list.toggleAttribute('data-sliding', moving > 0)
    }
    for (const type of ['transitionrun', 'transitionend', 'transitioncancel'] as const) {
      shell.addEventListener(type, motion, { signal: listeners.signal })
    }
    return () => listeners.abort()
  }, [])

  // Reveal the page on navigation only. Changing sidebar tabs keeps the tree and its scroll position.
  useLayoutEffect(() => {
    setSelection(new Set())
    anchor.current=current??null
    if (!current) return
    const ancestors = w.breadcrumbs.filter(p => p.file !== current)
    if (ancestors.length) setExpanded(prev => new Set([...prev, ...ancestors.map(p => p.file)]))
    setFocus(current)
    setPrivateOpen(true)
  }, [current,w.activeTab])

  useLayoutEffect(() => {
    if (currentVisible) tree.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' })
  }, [current, currentVisible])

  function toggle(file: string) {
    if (expanded.has(file)) setSelection(new Set())
    if (!selection.size || expanded.has(file)) anchor.current = null
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(file)) next.delete(file)
      else next.add(file)
      return next
    })
  }

  function archiveGroup(page?:Page) {
    if(!page || !selection.has(page.file) || selection.size<2)return
    return [...new Set([...rows.map(r=>r.page),...favorites].filter(p=>selection.has(p.file)).map(p=>p.file))]
  }
  function showMenu(target: HTMLElement, page?: Page, recent = false) {
    const box = target.getBoundingClientRect()
    setMenu(menu?.target === target ? null : {
      target, group:archiveGroup(page), x: box.left, y: box.bottom + 4, above: box.top - 4, page, recent,
    })
  }

  function navigate(e: KeyboardEvent<HTMLDivElement>, row: Row, index: number, favorite: boolean) {
    if (e.target !== e.currentTarget) return
    const { page, parent } = row
    const branch = !favorite && page.children.length > 0
    const open = expanded.has(page.file)
    const items = e.currentTarget.parentElement!.children
    const move = (to: number) => {
      const item=items[to] as HTMLElement | undefined
      if(!item)return
      if(!e.shiftKey && !favorite){anchor.current=item.dataset.nbDrop??null;setSelection(new Set())}
      item.focus()
    }
    if (e.key==='Escape' && selection.size) {setSelection(new Set());anchor.current=null}
    else if (!favorite && e.shiftKey && (e.key==='ArrowUp' || e.key==='ArrowDown')) {
      const next = Math.max(0,Math.min(rows.length-1,index + (e.key==='ArrowUp'?-1:1)))
      extend(next,page.file);move(next)
    }
    else if (e.key === 'Enter' || e.key === ' ') {setSelection(new Set());anchor.current=page.file;w.open(page.file, e.ctrlKey || e.metaKey)}
    else if (e.key === 'ArrowDown') move(index + 1)
    else if (e.key === 'ArrowUp') move(index - 1)
    else if (e.key === 'Home') move(0)
    else if (e.key === 'End') move(items.length - 1)
    else if (e.key === 'ArrowRight' && branch) open ? move(index + 1) : toggle(page.file)
    else if (e.key === 'ArrowLeft' && branch && open) toggle(page.file)
    else if (e.key === 'ArrowLeft' && parent) move(rows.findIndex(r => r.page.file === parent))
    else if (e.key === 'F2') w.rename(page.file)
    else if (e.key === 'Delete' && !e.repeat) w.trash(page.file)
    else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) showMenu(e.currentTarget, page)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  function renderPage(row: Row, index: number, favorite = false) {
    const { page, level } = row
    const { file, title } = page
    const branch = !favorite && page.children.length > 0
    const open = expanded.has(file)
    const active = file === current
    const selected = selection.has(file)
    const context = (e: MouseEvent<HTMLDivElement>) => {
      e.preventDefault()
      e.stopPropagation()
      setMenu({ page, group:archiveGroup(page), target: e.currentTarget, x: e.clientX, y: e.clientY })
    }
    return <div key={file} className="nb-side-row" role={favorite ? 'button' : 'treeitem'}
      style={{ paddingLeft: indentAt(level) }}
      data-nb-drop={file} data-moving={drag?.files.has(file) || undefined} data-drop={drag?.target === file || undefined}
      aria-selected={favorite ? undefined : selected} aria-pressed={favorite ? selected : undefined}
      aria-label={title} aria-current={active ? 'page' : undefined}
      aria-expanded={branch ? open : undefined} aria-level={favorite ? undefined : level}
      aria-posinset={favorite ? undefined : row.position} aria-setsize={favorite ? undefined : row.total}
      title={title}
      tabIndex={favorite || row === tabStop ? 0 : -1} onFocus={() => !favorite && setFocus(file)}
      onPointerDown={e => press(e, page, dragGroup(row, favorite))}
      onMouseDown={e => { if (e.button === 1) e.preventDefault() }}
      onClick={e => select(e,file,index,favorite)} onContextMenu={context}
      onAuxClick={e => {
        if (e.button !== 1 || (e.target as Element).closest('button, .nb-side-actions')) return
        e.preventDefault()
        w.open(file, true)
      }}
      onKeyDown={e => navigate(e, row, index, favorite)}>
      <div className="nb-row-surface">
      {branch && <button className="nb-side-caret" tabIndex={-1} aria-label={`${open ? 'Collapse' : 'Expand'} ${title}`}
        title={open ? 'Collapse' : 'Expand'} onClick={e => {
          e.stopPropagation()
          e.currentTarget.closest<HTMLElement>('.nb-side-row')?.focus({ preventScroll: true })
          toggle(file)
        }}>
        <CaretRight size={9} weight="bold" />
      </button>}
      <PageIcon page={page} /><span className="nb-side-label" dir="auto">{title}</span>
      <div className="nb-side-actions" onClick={e => e.stopPropagation()}>
        <button tabIndex={-1} title="Page actions" aria-label={`Actions for ${title}`} aria-haspopup="menu"
          onClick={e => showMenu(e.currentTarget, page)}><DotsThree weight="bold" size={18} /></button>
        <button tabIndex={-1} title="Add subpage" aria-label={`Add subpage to ${title}`}
          onClick={e => {
            e.currentTarget.closest<HTMLElement>('.nb-side-row')?.focus({preventScroll:true})
            w.create(file)
          }}><Plus size={16} /></button>
      </div>
      </div>
    </div>
  }

  function selectTab(isChat: boolean) {
    setChat(isChat)
    if (isChat && !w.ai) w.toggleAI()
  }

  return <nav className="nb-side" aria-label="Sidebar" data-dragging={!!drag || undefined} onPointerDownCapture={pressFeedback}>
    <div className="nb-side-top" onMouseDown={e => {
      if (e.button === 0 && e.target === e.currentTarget) w.windowAction(e.detail === 2 ? 'maximize' : 'drag')
    }}>
      <button aria-label="Menu" title="Menu" aria-haspopup="menu" onClick={e => showMenu(e.currentTarget)}>
        <Mascot size={20} />
      </button>
      <button aria-label="Close sidebar" aria-keyshortcuts="Control+b" title="Close sidebar (Ctrl+B)" onClick={() => w.toggleSidebar()}><SidebarSimple size={20} /></button>
      <button aria-label="New page" aria-keyshortcuts="Control+n" title="New page (Ctrl+N)" onClick={() => w.create()}><NotePencil size={18} /></button>
    </div>
    {w.settings.sidebarSearch && <button className="nb-side-search" onClick={() => w.showSearch()} aria-keyshortcuts="Control+k">
      <span className="nb-side-label">Search or ask</span><kbd>Ctrl+K</kbd>
    </button>}
    {w.settings.chatTabs && <div className="nb-side-tabs" role="tablist" aria-label="Sidebar views" onKeyDown={e => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const next = e.key === 'End' || (e.key !== 'Home' && !chat)
      selectTab(next)
      const tab = e.currentTarget.children[Number(next)] as HTMLElement
      tab.focus()
    }}>
      <button role="tab" id={`${id}-files`} aria-controls={`${id}-files-panel`} aria-selected={!chat} tabIndex={chat ? -1 : 0}
        onClick={() => selectTab(false)}><House size={18} weight="fill" />Home</button>
      <button role="tab" id={`${id}-chat`} aria-controls={`${id}-chat-panel`} aria-selected={chat} tabIndex={chat ? 0 : -1}
        aria-label="Chat" title="Chat" onClick={() => selectTab(true)}><ChatCircle size={18} weight="fill" /></button>
    </div>}
    <div className="nb-side-track" ref={track} data-chat={chat}>
      <div className="nb-side-scroll" id={`${id}-files-panel`} inert={chat} aria-hidden={chat || undefined}
        role={w.settings.chatTabs ? 'tabpanel' : undefined} aria-labelledby={w.settings.chatTabs ? `${id}-files` : undefined}>
        {w.settings.showAgents && agents.length > 0 && <section>
          <button className="nb-side-caption" aria-expanded={agentsOpen} onClick={() => setAgentsOpen(!agentsOpen)}>
            Agents{agentsOpen ? <CaretDown /> : <CaretRight />}
          </button>
          {agentsOpen && <div role="group" aria-label="Agents">
            {agents.map(p =>
              <button key={p.name} className="nb-side-link" title={p.name} onClick={() => w.switchAgent(p)}>
                <Mascot size={18} accessory={p.accessory} />
                <span className="nb-side-label" dir="auto">{p.name}</span>
              </button>)}
          </div>}
        </section>}
        {w.settings.showFavorites && favorites.length > 0 && <section>
          <button className="nb-side-caption" aria-expanded={favoritesOpen} onClick={() => setFavoritesOpen(!favoritesOpen)}>
            Favorites{favoritesOpen ? <CaretDown /> : <CaretRight />}
          </button>
          {favoritesOpen && <div role="group" aria-label="Favorites">{favorites.map((page, i) =>
            renderPage({ page, level: 1, position: i + 1, total: favorites.length }, i, true))}</div>}
        </section>}
        <section>
          <div className="nb-side-heading" data-nb-drop="" data-drop={drag?.target === '' || undefined}>
            <button className="nb-side-caption" aria-expanded={privateOpen} onClick={() => setPrivateOpen(!privateOpen)}>
              Private{privateOpen ? <CaretDown /> : <CaretRight />}
            </button>
            <button title="New page" aria-label="Add private page" onClick={() => w.create()}><Plus size={16} /></button>
          </div>
          {privateOpen && (rows.length ? <div role="tree" aria-label="Private" aria-multiselectable="true" ref={tree}>
            {rows.map((row, i) => renderPage(row, i))}
          </div> : <button className="nb-side-link" onClick={() => w.create()}><Plus size={18} />Add a page</button>)}
        </section>
      </div>
      <div className="nb-side-scroll" id={`${id}-chat-panel`} inert={!chat} aria-hidden={!chat || undefined}
        role={w.settings.chatTabs ? 'tabpanel' : undefined} aria-labelledby={w.settings.chatTabs ? `${id}-chat` : undefined}>
        <button className="nb-side-link" onClick={() => w.newChat()}><NotePencil size={18} />New AI chat</button>
        <button className="nb-side-link" onClick={w.manageChats}><ClockCounterClockwise size={18} />Manage chats</button>
        <div className="nb-chat-filter">
          <MagnifyingGlass size={16} />
          <input value={filter} aria-label="Search chats" placeholder="Search chats…" onChange={e => setFilter(e.currentTarget.value)} />
          <button title="Reset search" aria-label="Reset search" onClick={() => setFilter('')}><ArrowsClockwise size={15} /></button>
        </div>
        <div className="nb-side-caption">Chat history</div>
        {chats.map(c =>
          <button key={c.id} className="nb-side-link" aria-current={w.chat.id === c.id ? 'true' : undefined}
            title={c.title} onClick={() => w.selectChat(c.id)}>
            <ChatCircle size={17} /><span className="nb-side-label" dir="auto">{c.title || 'New AI chat'}</span>
          </button>)}
        {!chats.length && <div className="nb-side-empty"><ClockCounterClockwise size={16} />{filter ? 'No matching chats' : 'No chats yet'}</div>}
      </div>
    </div>
    <footer className="nb-side-footer">
      <button title="Recent pages" aria-haspopup="menu" onClick={e => showMenu(e.currentTarget, undefined, true)}>
        <span className="nb-side-label">Meowtion</span><CaretDown size={12} />
      </button>
      <WorkspaceIcon w={w} />
      <button data-nb-archive="" data-drop={drag?.target==='archive'||undefined} title="Archive" aria-label="Archive" aria-haspopup="dialog" onClick={w.showArchive}><Archive className="na-box" size={18}/></button>
      <button title="Trash" aria-label="Trash" onClick={() => w.showTrash()}><Trash size={17} /></button>
      {drag?.nested && <div className="nb-side-root-drop" data-nb-drop="" data-drop={drag.target === '' || undefined}>
        <ArrowBendUpLeft size={16} />Move to top level
      </div>}
    </footer>
    {createPortal(<div className="nb-side-preview" ref={preview} aria-hidden="true">
      {drag && <><PageIcon page={drag.page} /><span className="nb-side-label" dir="auto">{drag.files.size>1 ? `${drag.files.size} pages` : drag.page.title}</span></>}
    </div>, document.body)}
    {menu && <SidebarMenu w={w} menu={menu} dismiss={() => setMenu(null)} />}
  </nav>
}
