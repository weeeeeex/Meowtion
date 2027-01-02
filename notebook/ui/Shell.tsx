import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  Archive, ArrowBendUpLeft, ArrowsInSimple, ChatCircle, FileText, MagnifyingGlass, PushPin, SidebarSimple, X,
} from '@phosphor-icons/react'
import type { Page, Workspace } from './types'
import { persist, readSetting } from './bridge'
import Sidebar from './Sidebar'
import Editor from './Editor'
import Chat from './Chat'
import { Mascot } from './Mascot'
import { PageGlyph } from './PageGlyph'
import Search from './Search'
import Find from './Find'
import WindowButtons from './WindowButtons'
import PageMenu from './PageMenu'
import TabMenu, { type TabMenuTarget } from './TabMenu'
import { useHistoryButtons } from './shellInput'
import { useShellMotion } from './shellMotion'
import './Shell.css'
import './Motion.css'

type Props = { w: Workspace }

const PageLabel = memo(function PageLabel({ page, current = false, pinned = false }: { page: Page; current?: boolean; pinned?: boolean }) {
  return <>
    {(!current || page.icon) && <span className="shell-page-icon" aria-hidden="true">
      {page.icon ? <PageGlyph icon={page.icon} size={16} /> : !pinned && <FileText size={16} />}
      {pinned && <PushPin className="shell-tab-pin" size={page.icon ? 11 : 14} weight="fill" />}
    </span>}
    <span className="shell-label" dir="auto">{page.title || 'Untitled'}</span>
  </>
})

function Tabs({ w, newTab }: Props & { newTab: () => void }) {
  const [menu, setMenu] = useState<TabMenuTarget | null>(null)
  const dismiss = useCallback(() => setMenu(null), [])

  function showMenu(index: number, tab: HTMLElement, point?: { clientX: number; clientY: number }) {
    const trigger = !point && document.activeElement instanceof HTMLButtonElement && tab.contains(document.activeElement)
      ? document.activeElement : tab.querySelector<HTMLButtonElement>('.shell-tab-page')!
    const rect = tab.getBoundingClientRect()
    setMenu({ index, file: w.tabs[index].file, trigger, x: point?.clientX ?? rect.left, y: point?.clientY ?? rect.bottom })
  }

  // Avoid remounting unrelated tabs when one closes. The same file can also
  // occur more than once; count its copies independently of the strip index.
  const copies = new Map<string, number>()
  const preview = w.archivePreview && w.current
  return <header className="shell-strip" onContextMenu={event => event.preventDefault()} onMouseDown={event => {
    if (event.button !== 0 || (event.target as Element).closest('button, .shell-tab')) return
    w.windowAction(event.detail === 2 ? 'maximize' : 'drag')
  }}>
    <div className="shell-tab-clip">
      <div className="shell-side-open" inert={w.sidebar}>
        <button className="shell-tool" title="Open sidebar (Ctrl+B)" aria-label="Open sidebar (Ctrl+B)" aria-keyshortcuts="Control+b" onClick={w.toggleSidebar}><SidebarSimple size={18} /></button>
      </div>
      <div className="shell-tab-lane">
        <button className="shell-tool shell-nav" title="Go back" aria-label="Go back" disabled={!w.canBack} onClick={w.back}><ToolGlyph name="back" /></button>
        <button className="shell-tool shell-nav" title="Go forward" aria-label="Go forward" disabled={!w.canForward} onClick={w.forward}><ToolGlyph name="forward" /></button>
        <nav className="shell-tabs" data-packed={w.tabs.length + Number(!!preview) >= 8} aria-label="Open pages">
          <span className="shell-selection" aria-hidden="true" />
          {w.tabs.map((page, i) => {
            const copy = copies.get(page.file) ?? 0
            copies.set(page.file, copy + 1)
            const pinned = i < w.pinnedCount
            return <div className="shell-tab" key={`${page.file}:${copy}`} data-current={i === w.activeTab} data-pinned={pinned}
              onContextMenu={event => showMenu(i, event.currentTarget, event)}
              onKeyDown={event => {
                if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
                event.preventDefault()
                event.stopPropagation()
                showMenu(i, event.currentTarget)
              }}
              onAuxClick={event => {
                if (event.button === 1) w.closeTab(i)
              }}>
              <button className="shell-tab-page" aria-current={i === w.activeTab ? 'page' : undefined}
                aria-label={pinned ? `${page.title || 'Untitled'}, pinned` : undefined}
                aria-haspopup="menu" aria-expanded={menu?.index === i}
                onClick={() => {
                  if (i !== w.activeTab) w.open(page.file, false, i)
                  else if (w.fullChat) w.setFullChat(false)
                }} title={page.title}>
                <span className="shell-tab-face"><PageLabel page={page} pinned={pinned} /></span>
              </button>
              <button className="shell-tab-close" title="Close tab (Ctrl+W)" aria-label={`Close ${page.title}`} onClick={() => w.closeTab(i)}><X size={12} /></button>
            </div>
          })}
          {preview && <div className="shell-tab" data-current="true" data-archive-preview=""
            onAuxClick={event=>{if(event.button===1)w.closeArchivePreview()}}>
            <button className="shell-tab-page" aria-current="page" title={preview.title}
              onClick={()=>{if(w.fullChat)w.setFullChat(false)}}>
              <span className="shell-tab-face"><PageLabel page={preview}/></span>
            </button>
            <button className="shell-tab-close" title="Close preview (Ctrl+W)" aria-label="Close archive preview" onClick={w.closeArchivePreview}><X size={12}/></button>
          </div>}
        </nav>
        <button className="shell-tool shell-new" title="New tab (Ctrl+T)" aria-label="New tab (Ctrl+T)" aria-keyshortcuts="Control+t" onClick={newTab}><ToolGlyph name="new" /></button>
      </div>
    </div>
    <div className="shell-drag" />
    <WindowButtons action={w.windowAction} />
    {menu && <TabMenu w={w} target={menu} dismiss={dismiss} />}
  </header>
}

function PageActions({ w }: Props) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [open])

  return <div className="shell-actions" ref={box} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
  }} onKeyDown={event => {
    if (!open) return
    if (event.key === 'Escape') {
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('.shell-menu button:enabled'))
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      event.preventDefault()
      items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    }
  }}>
    <button ref={trigger} className="shell-tool" title="More actions" aria-label="More actions" aria-expanded={open} onClick={() => setOpen(!open)}><ToolGlyph name="more" /></button>
    {open && <div className="shell-menu" role="group" aria-label="Page actions">
      <PageMenu w={w} close={()=>setOpen(false)}/>
    </div>}
  </div>
}

function ChatLauncher({ w, compact = false }: Props & { compact?: boolean }) {
  const button = w.ai ? null : <button className={compact ? 'shell-tool shell-chat-tool' : 'shell-mascot'}
    title="Open AI chat (Ctrl+J)" aria-label="Open AI chat" aria-keyshortcuts="Control+j" onClick={w.toggleAI}>
    {w.settings.launcher ? <Mascot size={compact ? 26 : 40} accessory={w.profile.accessory} dark={!compact} /> : <ChatCircle size={18} />}
  </button>
  // Keep the empty slot in flow while the rest of the toolbar changes width.
  return compact ? <div className="shell-chat-slot">{button}</div> : button
}

const Edited = memo(function Edited({when}:{when:number}){
  const [now,setNow]=useState(Date.now)
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),60000);return ()=>clearInterval(timer)},[])
  const minutes=Math.max(0,Math.floor((now-when)/60000))
  const age=!minutes?'just now':minutes<60?`${minutes}m ago`:minutes<1440?`${Math.floor(minutes/60)}h ago`:minutes<10080?`${Math.floor(minutes/1440)}d ago`:new Date(when).toLocaleDateString(undefined,{month:'short',day:'numeric'})
  return <time className="shell-edited" title={new Date(when).toLocaleString()}>Edited {age}</time>
})

const glyphs = {
  code: 'M4.5 4.5 1 8l3.5 3.5M11.5 4.5 15 8l-3.5 3.5M9.5 2l-3 12',
  check: 'M2 8l4 4 8-8',
  link: 'M6.5 5.5l3-3a2.83 2.83 0 0 1 4 4l-3 3M9.5 10.5l-3 3a2.83 2.83 0 0 1-4-4l3-3M5.5 10.5l5-5',
  star: 'M8 1l2.15 4.46 4.9.69-3.56 3.43.86 4.87L8 12.12l-4.35 2.33.86-4.87L.95 6.15l4.9-.69Z',
  back: 'M14 7.5H2M7.5 2l-5.5 5.5L7.5 13',
  forward: 'M2 7.5h12M8.5 2l5.5 5.5L8.5 13',
  new: 'M2 7.5h11M7.5 2v11',
  more: '',
}

function ToolGlyph({ name, filled = false }: { name: keyof typeof glyphs; filled?: boolean }) {
  return <svg className="shell-glyph" aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"
    stroke="currentColor" strokeWidth={name==='new'||name==='forward'||name==='back'?1:1.2} strokeLinecap="round"
    strokeLinejoin="round" fill={filled ? 'currentColor' : 'none'}>
    {name==='more' ? [3,8,13].map(x=><circle key={x} cx={x} cy={8} r={1} stroke="none" fill="currentColor" />) : <path d={glyphs[name]} />}
  </svg>
}

function ArchiveBanner({w}:Props) {
  const {root, at, separate} = w.archivePreview!
  const nested = root.file !== w.current?.file
  const date = at ? new Date(at).toLocaleDateString('en-US', {month:'short', day:'numeric',
    year:new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric'}) : ''
  const message = nested ? `Archived with “${root.title}”` : at ? 'This page was archived by you' : 'This page is archived'
  return <div className="na-banner" role="region" aria-label="Archived page">
    <Archive className="na-box" size={16} weight="fill" aria-hidden/>
    <span>{message}{date && ` on ${date}`}{separate && '. This page will stay archived.'}</span>
    <button title={nested ? `Unarchive ${root.title} and its subpages` : 'Unarchive this page'}
      onClick={()=>w.restoreArchived(root.file,w.current?.file)}><ArrowBendUpLeft size={15}/>{nested ? 'Unarchive parent' : 'Unarchive'}</button>
  </div>
}

function Toolbar({ w, dockLauncher }: Props & { dockLauncher: boolean }) {
  const current = w.current
  if (!current) return <div className="shell-toolbar">{dockLauncher && <ChatLauncher w={w} compact />}</div>
  const favorite = w.favorites.includes(current.file)
  const sourceLabel = w.raw ? 'Return to visual editor' : 'Edit Markdown source'
  const favoriteLabel = favorite ? 'Remove from favorites' : 'Add to favorites'
  const parents = w.breadcrumbs.filter(page => page.file !== current.file)
  return <div className="shell-toolbar" onMouseDown={event => {
    if (event.button === 0 && event.target === event.currentTarget) w.windowAction(event.detail === 2 ? 'maximize' : 'drag')
  }}>
    <nav className="shell-path" aria-label="Page breadcrumb">
      {parents.length > 0 && <div className="shell-parents">
        {parents.map(page => <button className="shell-crumb" title={page.title} key={page.file}
          onClick={event => w.open(page.file, event.ctrlKey || event.metaKey)}><PageLabel page={page} /></button>)}
      </div>}
      <div className="shell-current">
        {w.archivePreview ? <span className="shell-crumb" aria-current="page"><PageLabel page={current} current/></span> :
          <button className="shell-crumb" title={`Rename ${current.title}`} aria-current="page" onClick={() => w.rename(current.file)}>
            <PageLabel key={current.file} page={current} current />
          </button>}
      </div>
    </nav>
    <div className="shell-tools">
      {w.archivePreview ? <button className="na-return" title="Back to Archive" onClick={w.showArchive}>
        <Archive className="na-box" size={16}/>Archive</button> : <>
      <span className="shell-status" role="status">
        {w.saveStatus ? <span key={w.saveStatus}>{w.saveStatus}</span> : w.settings.showEdited && !!current.modified &&
          <Edited key={current.file} when={current.modified} />}
      </span>
      <button className="shell-tool" title={sourceLabel} aria-label={sourceLabel} aria-pressed={w.raw} disabled={!w.doc} onClick={w.toggleRaw}>
        <ToolGlyph name={w.raw ? 'check' : 'code'} />
      </button>
      </>}
      {!w.archivePreview && <>
      <button className="shell-tool shell-star" title={favoriteLabel} aria-label={favoriteLabel} aria-pressed={favorite} onClick={() => w.favorite(current.file)}>
        <ToolGlyph name="star" filled={favorite} />
      </button>
      <PageActions w={w} key={current.file} />
      </>}
      {dockLauncher && <ChatLauncher w={w} compact />}
    </div>
  </div>
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

function usePaneWidth(key: string) {
  const [width, setWidth] = useState(() => {
    const saved = readSetting<number | null>(key, null)
    return saved && Number.isFinite(saved) && saved > 0 ? Math.round(saved) : null
  })
  function resize(value: number | null, commit = true) {
    setWidth(value)
    if (commit) {
      try { persist(key, value) } catch { /* Keep the session width if storage is unavailable. */ }
    }
  }
  return [width, resize] as const
}

function Splitter({ side, size, min, max, resize }: {
  side: 'left' | 'right'; size: number; min: number; max: number; resize: (size: number | null, commit?: boolean) => void
}) {
  const start = useRef(0)
  const preview = useRef<number | null>(null)
  const direction = side === 'left' ? 1 : -1
  const label = side === 'left' ? 'Resize sidebar' : 'Resize chat'
  const move = (value: number) => resize(clamp(Math.round(value), min, max))
  return <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={size} title={`${label} · Double-click to reset`}
    className={`shell-split shell-split-${side}`} onDoubleClick={() => resize(null)}
    onPointerDown={event => {
      if (event.button !== 0) return
      start.current = size - event.clientX * direction
      event.currentTarget.setPointerCapture(event.pointerId)
      event.preventDefault()
    }} onPointerMove={event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
      preview.current = clamp(Math.round(start.current + event.clientX * direction), min, max)
      resize(preview.current, false)
    }} onLostPointerCapture={() => {
      if (preview.current !== null) resize(preview.current)
      preview.current = null
    }} onKeyDown={event => {
      switch (event.key) {
        case 'ArrowLeft': move(size - 10 * direction); break
        case 'ArrowRight': move(size + 10 * direction); break
        case 'Home': move(min); break
        case 'End': move(max); break
        case 'Enter': resize(null); break
        default: return
      }
      event.preventDefault()
    }} />
}

export function useLayout(w: Workspace) {
  const [width, setWidth] = useState(window.innerWidth)
  const [sidebar, setSidebar] = usePaneWidth('sidebarWidth')
  const [chat, setChat] = usePaneWidth('chatWidth')
  const floatingSide = width < 800
  const floatingChat = width < 620
  const autoHidden = useRef({ side: false, chat: false })
  const previous = useRef({ floatingSide: false, floatingChat: false, sidebar: w.sidebar, ai: w.ai, file: w.current?.file })
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useLayoutEffect(() => {
    const prev = previous.current
    previous.current = { floatingSide, floatingChat, sidebar: w.sidebar, ai: w.ai, file: w.current?.file }
    // Reopening a hidden panel is an explicit user choice. A later manual
    // close must not be undone when the window grows again.
    if (w.sidebar && !prev.sidebar) autoHidden.current.side = false
    if (w.ai && !prev.ai) autoHidden.current.chat = false
    if (floatingSide && w.sidebar && (!prev.floatingSide || prev.file !== w.current?.file)) {
      autoHidden.current.side = true
      w.toggleSidebar()
    } else if (!floatingSide && autoHidden.current.side) {
      autoHidden.current.side = false
      if (!w.sidebar) w.toggleSidebar()
    }
    if (floatingChat && w.ai && !w.fullChat && !prev.floatingChat) {
      autoHidden.current.chat = true
      w.toggleAI()
    } else if (!floatingChat && autoHidden.current.chat) {
      autoHidden.current.chat = false
      if (!w.ai) w.toggleAI()
    }
  }, [floatingSide, floatingChat, w.sidebar, w.ai, w.fullChat, w.current?.file, w.toggleSidebar, w.toggleAI])

  // Size each panel with and without its neighbour. Interpolating these bounds
  // keeps an already-open panel from jumping when the other one needs room.
  const available = width - 260
  const maxSide = Math.max(212, Math.min(520, available - (w.ai ? 320 : 0)))
  const sideAlone = floatingSide ? Math.min(sidebar ?? 277, width - 44) : clamp(sidebar ?? 277, 212, 520)
  const sidePaired = floatingSide ? sideAlone : Math.min(sideAlone, available - 320)
  const sideWidth = w.ai ? sidePaired : sideAlone
  const workspaceWidth = width - (w.sidebar && !floatingSide ? sideWidth : 0)
  const maxChat = Math.max(320, Math.min(820, workspaceWidth - 260))
  const defaultChat = Math.round(461 * Math.min(1, width / 1350))
  const chatAlone = floatingChat ? Math.min(chat ?? 461, width) : clamp(chat ?? defaultChat, 320, Math.min(820, available))
  const chatPaired = floatingSide ? chatAlone : Math.min(chatAlone, available - sidePaired)
  const chatWidth = w.sidebar ? chatPaired : chatAlone
  const sizes = {
    '--side-alone': `${sideAlone}px`, '--side-paired': `${sidePaired}px`,
    '--chat-alone': `${chatAlone}px`, '--chat-paired': `${chatPaired}px`,
  } as CSSProperties
  const dockLauncher = !w.settings.launcher || workspaceWidth < 990 || !w.settings.centered
  return { sizes, floatingSide, floatingChat, sideWidth, chatWidth, maxSide, maxChat, setSidebar, setChat, dockLauncher, workspaceWidth }
}

function useFullChatEscape(w: Workspace) {
  useEffect(() => {
    if (!w.ai || !w.fullChat || w.searchOpen) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return
      // Let native dialogs, portal menus and composer pickers consume Escape first.
      const overlays = 'dialog[open], [role="dialog"], [role="menu"], [role="listbox"], .nc-popup, .nf-find, [popover]:popover-open'
      if (event.composedPath().some(node => node instanceof Element && node.matches(overlays))) return
      if (Array.from(document.querySelectorAll(overlays)).some(node => !node.closest('[inert], [hidden]'))) return
      event.preventDefault()
      w.setFullChat(false)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [w.ai, w.fullChat, w.searchOpen, w.setFullChat])
}

export default function Shell({ w }: Props) {
  const layout = useLayout(w)
  const root = useShellMotion(w)
  useHistoryButtons(w)
  useFullChatEscape(w)
  const full = w.ai && w.fullChat
  const chatDrawer = layout.floatingChat && !full
  const floating=w.floatingChat && !chatDrawer && !full
  const drag=useRef<{x:number;y:number;right:number;bottom:number}|null>(null)
  const [offset,setOffset]=useState(()=>readSetting('floatPosition',{right:16,bottom:16}))
  const [height,setHeight]=useState(window.innerHeight)
  useEffect(()=>{
    const resize=()=>setHeight(window.innerHeight)
    window.addEventListener('resize',resize)
    return ()=>window.removeEventListener('resize',resize)
  },[])
  const position={right:clamp(offset.right,12,layout.workspaceWidth-layout.chatWidth-12),bottom:clamp(offset.bottom,12,Math.max(20,height-812))}
  const sideOverlay = w.sidebar && layout.floatingSide
  const [newTab, setNewTab] = useState(false)
  useEffect(() => { if (!w.searchOpen) setNewTab(false) }, [w.searchOpen])

  return <div className="shell" ref={root} style={layout.sizes} data-sidebar={w.sidebar} data-chat={w.ai}>
    {layout.floatingSide && <button className="shell-shade shell-side-shade" inert={!w.sidebar} aria-label="Dismiss sidebar" onClick={w.toggleSidebar} />}
    <aside inert={!w.sidebar} className={`shell-sidebar${layout.floatingSide ? ' shell-drawer' : ''}`}>
      <Sidebar w={w} />
      {w.sidebar && !layout.floatingSide && <Splitter side="left" size={layout.sideWidth} min={212} max={layout.maxSide} resize={layout.setSidebar} />}
    </aside>
    <div className="shell-workspace" inert={sideOverlay}>
      <Tabs w={w} newTab={() => { setNewTab(true); w.showSearch() }} />
      <div className="shell-panes">
        <div className="shell-page-clip">
          <main className="shell-main" data-covered={full} inert={full || (w.ai && chatDrawer)}
            data-archived={w.archivePreview ? 'true' : undefined}
            onDragOverCapture={w.archivePreview ? e=>{e.preventDefault();e.dataTransfer.dropEffect='none'} : undefined}
            onDropCapture={w.archivePreview ? e=>{e.preventDefault();e.stopPropagation()} : undefined}>
            <Toolbar w={w} dockLauncher={layout.dockLauncher} />
            {w.archivePreview && <ArchiveBanner w={w}/>}
            {w.doc ? <Editor key={w.editorKey} w={w} /> : <div className="shell-empty">
              {w.current ? <span role="status">Opening page…</span> : <>
                <button onClick={w.showSearch}><MagnifyingGlass size={17} />Open a page<kbd>Ctrl+K</kbd></button>
                <button onClick={() => w.create()}><ToolGlyph name="new" />New page<kbd>Ctrl+N</kbd></button>
              </>}
            </div>}
            {!layout.dockLauncher && <ChatLauncher w={w} />}
          </main>
        </div>
        {layout.floatingChat && <button className="shell-shade" inert={!w.ai || full} aria-label="Dismiss chat" onClick={w.toggleAI} />}
        <aside inert={!w.ai} className={`shell-chat${chatDrawer ? ' shell-drawer' : ''}${full ? ' shell-full' : w.floatingChat && !chatDrawer ? ' shell-floating' : ''}`}
          style={floating ? position : undefined}
          onPointerDown={e=>{
            if(!floating || e.button!==0 || !(e.target instanceof Element) || !e.target.matches('.nc-top'))return
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current={x:e.clientX,y:e.clientY,...position}
          }} onPointerMove={e=>{
            const d=drag.current
            if(d && e.currentTarget.hasPointerCapture(e.pointerId))setOffset({right:d.right+d.x-e.clientX,bottom:d.bottom+d.y-e.clientY})
          }} onLostPointerCapture={()=>{
            if(!drag.current)return
            drag.current=null
            setOffset(position)
            try { persist('floatPosition',position) } catch { w.notify('Chat position could not be saved.') }
          }}>
          <Chat w={w} />
          {full && <button className="shell-tool shell-chat-expand" aria-pressed title="Return chat to sidebar (Esc)" aria-label="Return chat to sidebar (Esc)"
            onClick={() => w.setFullChat(false)}><ArrowsInSimple size={17} /></button>}
          {w.ai && !layout.floatingChat && !full && <Splitter side="right" size={layout.chatWidth} min={320} max={layout.maxChat} resize={layout.setChat} />}
        </aside>
      </div>
    </div>
    <Find w={w} />
    {w.searchOpen && <Search w={newTab ? { ...w, open: file => w.open(file, true) } : w} />}
  </div>
}
