import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AirplaneTilt, Basketball, ClockCounterClockwise, Flag, Hamburger, HeartStraight,
  Lightbulb, MagnifyingGlass, PawPrint, Shuffle, Smiley, XCircle,
} from '@phosphor-icons/react'
import { PageGlyph, pageIconKey, meowtionLogo } from './PageGlyph'
import { persist, readSetting } from './bridge'
import { isEmoji, loadCatalog, type Catalog, type EmojiGroup } from './emojiCatalog'
import type { Workspace } from './types'

const categories = [
  ['recent', 'Recent', ClockCounterClockwise], ['people', 'People', Smiley],
  ['nature', 'Animals & Nature', PawPrint], ['foods', 'Food & Drink', Hamburger],
  ['activity', 'Activities', Basketball], ['places', 'Travel & Places', AirplaneTilt],
  ['objects', 'Objects', Lightbulb], ['symbols', 'Symbols', HeartStraight], ['flags', 'Flags', Flag],
] as const
const labels = Object.fromEntries(categories.map(([id, label]) => [id, label]))
const recentKey = 'nf:recentEmoji'

type IconProps = {
  w: Pick<Workspace, 'pages' | 'recent' | 'sidebar'>
  icon: string | null | undefined
  onChange: (icon: string | null) => void
  workspace?: boolean
}

function recentIcons(w: IconProps['w'], current: IconProps['icon']) {
  let saved: unknown = []
  try { saved = JSON.parse(localStorage.getItem(recentKey) ?? '[]') } catch { /* Storage is optional. */ }
  const icons = new Map<string, string>()
  for (const icon of [
    ...(Array.isArray(saved) ? saved.slice(0, 11) : []), current,
    ...w.recent.map(file => w.pages.find(page => page.file === file)?.icon),
  ]) {
    if (isEmoji(icon)) icons.set(pageIconKey(icon), icon)
    if (icons.size === 11) break
  }
  return [...icons.values()]
}

// Keep scrolling and category highlighting independent of the full button list.
const EmojiGroups = memo(function EmojiGroups({ groups, catalog, selected }: {
  groups: EmojiGroup[]; catalog: Catalog; selected: string
}) {
  return groups.map(({ id, icons }) => <section key={id} data-section={id}>
    <h3>{labels[id] ?? 'Search results'}</h3>
    <div className="editor-emoji-rows">
      {icons.map((icon, i) => {
        const key = pageIconKey(icon)
        const name = icon === meowtionLogo ? 'Meowtion logo' : catalog.names.get(key) ?? icon
        return <button type="button" key={key} data-emoji={icon} title={name}
          aria-label={icon === meowtionLogo ? name : id === 'recent' ? `Recent: ${name}` : icon} aria-description={name}
          aria-pressed={selected === key} tabIndex={i === 0 ? 0 : -1}>
          <PageGlyph icon={icon} size={25} />
        </button>
      })}
    </div>
  </section>)
})

function EmojiPicker({ w, icon: current, onChange, workspace, close }: IconProps & { close: (restore: boolean) => void }) {
  const panel = useRef<HTMLDivElement>(null)
  const filter = useRef<HTMLInputElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const [catalog, setCatalog] = useState<Catalog>()
  const [failed, setFailed] = useState(false)
  const [recent] = useState(() => [meowtionLogo, ...recentIcons(w, current).slice(0,10)])
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(recent.length ? 'recent' : 'people')
  const pending = useRef('')
  const selected = pageIconKey(current ?? '')
  const search = query.trim()
  const groups = useMemo(() => {
    if (!catalog) return []
    if (search) {
      const icons = catalog.search(search)
      return [{ id: 'results', icons: 'meowtion logo cat кот кошка'.includes(search.toLowerCase()) ? [meowtionLogo,...icons] : icons }]
    }
    return recent.length ? [{ id: 'recent', icons: recent }, ...catalog.groups] : catalog.groups
  }, [catalog, search, recent])

  useEffect(() => {
    let disposed = false
    loadCatalog().then(data => { if (!disposed) setCatalog(data) }, () => { if (!disposed) setFailed(true) })
    return () => { disposed = true }
  }, [])

  // A native top-layer popover stays inside the trigger's focus tree without being
  // clipped by its scroll container. Follow the trigger during splitter drags.
  useLayoutEffect(() => {
    const pop = panel.current!
    const host = pop.parentElement!
    const trigger = host.querySelector('button')!
    const container = host.closest('.editor-scroll, .nb-side')!
    function place() {
      const rect = trigger.getBoundingClientRect()
      const bounds = container.getBoundingClientRect()
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) return close(false)
      const below = innerHeight - rect.bottom - 14
      const above = rect.top - 14
      const flip = below < 392 && above > below
      pop.style.maxHeight = `${Math.max(226, flip ? above : below)}px`
      const top = flip ? rect.top - pop.offsetHeight - 6 : rect.bottom + 6
      pop.style.top = `${Math.max(8, Math.min(top, innerHeight - pop.offsetHeight - 8))}px`
      pop.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - pop.offsetWidth - 8))}px`
    }
    function outside(event: Event) {
      const target = event.target as Node
      if (!pop.contains(target) && !trigger.contains(target)) close(false)
    }
    pop.showPopover()
    place()
    filter.current?.focus({ preventScroll: true })
    const observer = new ResizeObserver(place)
    observer.observe(container)
    container.addEventListener('scroll', place)
    window.addEventListener('resize', place)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      observer.disconnect()
      container.removeEventListener('scroll', place)
      window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      if (pop.matches(':popover-open')) pop.hidePopover()
    }
  }, [close])

  function jump(id: string) {
    const list = grid.current!
    const section = list.querySelector<HTMLElement>(`[data-section="${id}"]`)
    list.scrollTop = section?.offsetTop ?? 0
    setActive(section?.dataset.section ?? (recent.length ? 'recent' : 'people'))
  }
  useLayoutEffect(() => {
    jump(pending.current)
    pending.current = ''
  }, [groups])

  function choose(icon: string | null) {
    if (icon && icon !== meowtionLogo) {
      const next = [icon, ...recent.filter(item => item !== meowtionLogo && pageIconKey(item) !== pageIconKey(icon))].slice(0, 11)
      try { localStorage.setItem(recentKey, JSON.stringify(next)) } catch { /* Still apply the icon. */ }
    }
    close(true)
    if (icon !== current) onChange(icon)
  }

  return <div ref={panel} className="editor-icons" popover="manual" role="group" aria-label={workspace ? 'Workspace icon' : 'Page icon'}>
    <div className="editor-emoji-header">
      <span>Emoji</span>
      {current && !(workspace && current === meowtionLogo) && <button type="button" onClick={() => choose(null)}>Remove</button>}
    </div>
    <div className="editor-emoji-tools">
      <div className="editor-emoji-filter">
        <MagnifyingGlass size={16} aria-hidden />
        <input ref={filter} placeholder="Filter…" aria-label="Search emoji" spellCheck={false}
          autoComplete="off" value={query} onChange={e => setQuery(e.target.value)}
          onPaste={e => {
            const icon = e.clipboardData.getData('text/plain').trim()
            if (isEmoji(icon)) { e.preventDefault(); choose(icon) }
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || !['Enter', 'ArrowDown'].includes(e.key)) return
            e.preventDefault()
            const section = search ? 'results' : active
            const first = grid.current?.querySelector<HTMLButtonElement>(`[data-section="${section}"] button`)
            if (e.key === 'Enter') first?.click()
            else first?.focus()
          }} />
        {query && <button type="button" aria-label="Clear search" onClick={() => {
          setQuery('')
          filter.current?.focus()
        }}><XCircle size={16} weight="fill" /></button>}
      </div>
      <button type="button" aria-label="Random emoji" title="Random emoji" disabled={!catalog} onClick={() => {
        if (!catalog) return
        const icons = catalog.icons.filter(icon => pageIconKey(icon) !== selected)
        choose(icons[Math.floor(Math.random() * icons.length)])
      }}><Shuffle size={20} /></button>
    </div>
    <div ref={grid} className="editor-icon-grid" onScroll={e => {
      if (search) return
      const list = e.currentTarget
      const section = [...list.querySelectorAll<HTMLElement>('section')].findLast(el => el.offsetTop <= list.scrollTop + 4)
      if (section?.dataset.section) setActive(section.dataset.section)
    }} onClick={e => {
      const icon = (e.target as Element).closest('button')?.dataset.emoji
      if (icon) choose(icon)
    }} onKeyDown={e => {
      if (!e.key.startsWith('Arrow') || !(e.target instanceof HTMLButtonElement)) return
      e.preventDefault()
      const buttons = [...e.currentTarget.querySelectorAll('button')]
      const step = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1
      let next = buttons.indexOf(e.target) + step
      // Recent and the last row of each category may be only partially filled.
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        while (buttons[next]?.offsetTop === e.target.offsetTop) next += step
        const row = buttons[next]?.offsetTop
        while (buttons[next + step] && buttons[next + step].offsetTop === row &&
          (buttons[next + step].offsetLeft - e.target.offsetLeft) * step <= 0) next += step
      }
      if (next < 0) filter.current?.focus()
      else buttons[next]?.focus()
    }}>
      {!catalog || !groups[0]?.icons.length
        ? <div role="status">{failed ? 'Couldn’t load emoji' : catalog ? 'No matching emoji' : 'Loading emoji…'}</div>
        : <EmojiGroups groups={groups} catalog={catalog} selected={selected} />}
    </div>
    <div className="editor-emoji-categories" role="group" aria-label="Emoji categories">
      {categories.map(([id, label, Symbol]) => <button key={id} type="button" title={label} aria-label={label}
        disabled={!catalog || (id === 'recent' && !recent.length)} aria-pressed={!search && active === id}
        onClick={() => {
          if (search) pending.current = id
          else jump(id)
          setQuery('')
          filter.current?.focus({ preventScroll: true })
        }}><Symbol size={19} /></button>)}
    </div>
  </div>
}

function IconControl({ children, ...props }: IconProps & { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const { w, icon, workspace } = props
  const label = workspace ? 'Change workspace icon' : icon ? 'Change page icon' : 'Add icon'
  const close = useCallback((restore: boolean) => {
    setOpen(false)
    if (restore) trigger.current?.focus({ preventScroll: true })
  }, [])
  // The sidebar stays mounted when it slides out of view.
  useLayoutEffect(() => {
    if (workspace && !w.sidebar) close(false)
  }, [workspace, w.sidebar, close])
  return <div className={workspace ? 'nb-workspace-icon' : 'editor-icon-area'} onKeyDown={event => {
    if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      close(true)
    }
  }}>
    <button ref={trigger} type="button" className={workspace ? undefined : icon ? 'editor-icon' : 'editor-add-icon'}
      aria-expanded={open} aria-label={label} title={workspace ? undefined : label} onClick={() => setOpen(!open)}>
      {children}
    </button>
    {open && <EmojiPicker {...props} close={close} />}
  </div>
}

export function PageIcon({ w }: { w: Workspace }) {
  const icon = w.doc?.icon
  return <IconControl w={w} icon={icon} onChange={w.setIcon}>
    {icon ? <PageGlyph icon={icon} size={78} /> : <><Smiley size={16} />Add icon</>}
  </IconControl>
}

export function WorkspaceIcon({ w }: { w: IconProps['w'] & Pick<Workspace, 'notify'> }) {
  const [icon, setIcon] = useState(() => {
    const saved = readSetting<unknown>('workspaceIcon', null)
    return isEmoji(saved) ? saved : meowtionLogo
  })
  function change(value: string | null) {
    const next = value ?? meowtionLogo
    setIcon(next)
    try { persist('workspaceIcon', next) } catch { w.notify('Workspace icon could not be saved.') }
  }
  return <IconControl workspace w={w} icon={icon} onChange={change}>
    <PageGlyph icon={icon} size={18} />
  </IconControl>
}
