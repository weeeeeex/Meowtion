import { useCallback, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { ArrowLeft, ArrowRight, X } from '@phosphor-icons/react'
import type { Workspace } from './types'
import Settings from './Settings'
import './Guide.css'

type Placement = 'right' | 'left' | 'top' | 'bottom'
type Step = {
  heading: string
  title: string
  body: string
  target?: string
  prefer?: Placement
  sidebar?: boolean
  next?: string
  mcp?: boolean
  import?: boolean
}

// Keep the tour short. Every target is a visible part of the normal workspace.
const steps: Step[] = [
  {
    heading: 'Welcome',
    title: 'Your notes, in your own space',
    body: 'A local notebook. Your pages stay on this computer as Markdown.',
  },
  {
    heading: 'Import',
    title: 'Bring your notes along',
    body: 'Use Settings → Import for Notion ZIP exports, Markdown, HTML or CSV files, browser bookmarks and .url shortcuts. Preview first; existing pages stay unchanged.',
    import: true,
  },
  {
    heading: 'Pages',
    title: 'Find your pages',
    body: 'Open, create and organize pages here. Right-click for more actions.',
    target: '.nb-side-scroll:not([inert]), .shell-side-open .shell-tool',
    prefer: 'right',
    sidebar: true,
  },
  {
    heading: 'Writing',
    title: 'Make the page yours',
    body: 'Type / for blocks or @ to link another page.',
    target: '.shell-main .editor-heading, .shell-main .shell-empty',
    prefer: 'bottom',
  },
  {
    heading: 'Tabs',
    title: 'Keep related pages close',
    body: 'Open pages in tabs. Press Ctrl+K to search your notebook.',
    target: '.shell-tabs, .shell-tab-lane',
    prefer: 'bottom',
  },
  {
    heading: 'AI assistant',
    title: 'Ask your notebook',
    body: 'Ask, search or edit with AI. You’ll connect a provider when you open chat.',
    target: '.shell-chat, .shell-chat-slot .shell-chat-tool, .shell-mascot',
    prefer: 'left',
  },
  {
    heading: 'MCP',
    title: 'Connect your tools',
    body: 'Optional: add MCP servers now, or set them up later in Settings → MCP.',
    next: 'Skip for now',
    mcp: true,
  },
  {
    heading: 'Archive & Trash',
    title: 'Tidy up without losing anything',
    body: 'Archive or Trash a page from its menu. Restore either from the sidebar.',
    target: '.nb-side-footer, .shell-tools button[aria-label="More actions"]',
    prefer: 'right',
    sidebar: true,
  },
  {
    heading: 'Settings',
    title: 'Change things your way',
    body: 'Appearance, providers and this tour are in Settings. Ctrl+, works too.',
    target: '.nb-side-footer > button:first-child, .shell-side-open .shell-tool',
    prefer: 'right',
    sidebar: true,
  },
  {
    heading: 'Ready',
    title: 'You’re all set',
    body: 'Start with a page, or open chat to connect an AI provider.',
    next: 'Get started',
  },
]

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max))

function visibleTarget(selector?: string) {
  if (!selector) return null
  for (const el of document.querySelectorAll<HTMLElement>(selector)) {
    // Modal inertness is intentional; explicit inert/hidden regions are not targets.
    if (el.closest('[inert], [hidden], [aria-hidden="true"]')) continue
    const rect = el.getBoundingClientRect()
    if (rect.width <= 2 || rect.height <= 2) continue
    let left = 0, top = 0, right = innerWidth, bottom = innerHeight, opacity = 1
    let visible = true
    for (let node: HTMLElement | null = el; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      opacity *= Number(style.opacity)
      if (style.visibility !== 'visible' || style.display === 'none' || opacity <= 0.05) {
        visible = false
        break
      }
      if (node === el) continue
      const clip = node.getBoundingClientRect()
      if (/auto|scroll|hidden|clip/.test(style.overflowX)) {
        left = Math.max(left, clip.left + node.clientLeft)
        right = Math.min(right, clip.left + node.clientLeft + node.clientWidth)
      }
      if (/auto|scroll|hidden|clip/.test(style.overflowY)) {
        top = Math.max(top, clip.top + node.clientTop)
        bottom = Math.min(bottom, clip.top + node.clientTop + node.clientHeight)
      }
    }
    if (!visible || rect.left < left - 0.5 || rect.top < top - 0.5 || rect.right > right + 0.5 || rect.bottom > bottom + 0.5) continue
    // The modal owns hit testing. Check the workspace's overlapping panes by geometry instead.
    if (el.closest('.shell-workspace') && Array.from(document.querySelectorAll<HTMLElement>(
      '.shell-sidebar.shell-drawer, .shell-chat:is(.shell-drawer, .shell-floating, .shell-full)',
    )).some(pane => {
      if (pane.contains(el) || el.contains(pane)) return false
      const style = getComputedStyle(pane)
      if (style.visibility !== 'visible' || style.display === 'none' || Number(style.opacity) <= 0.05) return false
      const cover = pane.getBoundingClientRect()
      return Math.min(rect.right, cover.right) - Math.max(rect.left, cover.left) > 0.5 &&
        Math.min(rect.bottom, cover.bottom) - Math.max(rect.top, cover.top) > 0.5
    })) continue
    return el
  }
  return null
}

function placeCard(rect: DOMRect | null, card: { width: number; height: number }, prefer: Placement) {
  const width = innerWidth, height = innerHeight, gap = 14, pad = 12
  if (!rect) return { x: Math.round((width - card.width) / 2), y: Math.round((height - card.height) / 2) }
  const candidates: Record<Placement, { x: number; y: number }> = {
    right: { x: rect.right + gap, y: clamp(rect.top, pad, height - card.height - pad) },
    left: { x: rect.left - gap - card.width, y: clamp(rect.top, pad, height - card.height - pad) },
    bottom: { x: clamp(rect.left + (rect.width - card.width) / 2, pad, width - card.width - pad), y: rect.bottom + gap },
    top: { x: clamp(rect.left + (rect.width - card.width) / 2, pad, width - card.width - pad), y: rect.top - gap - card.height },
  }
  const fits = ({ x, y }: { x: number; y: number }) =>
    x >= pad && y >= pad && x + card.width <= width - pad && y + card.height <= height - pad
  for (const side of [prefer, 'right', 'bottom', 'left', 'top'] as Placement[]) {
    if (fits(candidates[side])) return candidates[side]
  }
  // Large panes can leave no outside space. Keep the card readable and on-screen.
  return {
    x: clamp(rect.left + (rect.width - card.width) / 2, pad, width - card.width - pad),
    y: clamp(rect.bottom - card.height - gap, pad, height - card.height - pad),
  }
}

type Layout = {
  target: { left: number; top: number; width: number; height: number } | null
  x: number
  y: number
}

export default function Guide({ w }: { w: Workspace }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const card = useRef<HTMLElement>(null)
  const back = useRef<HTMLButtonElement>(null)
  const primary = useRef<HTMLButtonElement>(null)
  const focusAction = useRef<'back' | 'next'>('next')
  const title = useId()
  const description = useId()
  const [index, setIndex] = useState(0)
  const [setup, setSetup] = useState<'MCP' | 'Import' | null>(null)
  const [mcpVisited, setMcpVisited] = useState(false)
  const [layout, setLayout] = useState<Layout | null>(null)
  const positioned = layout !== null
  const step = steps[index]
  const last = index === steps.length - 1

  const finish = useCallback((completed: boolean) => {
    w.endGuide(completed)
  }, [w])

  useLayoutEffect(() => {
    if (setup) return
    const node = dialog.current!
    if (!node.open) node.showModal()
    return () => { if (node.open) node.close() }
  }, [setup])

  useLayoutEffect(() => {
    setLayout(null)
    if (setup) return
    const measure = () => {
      // Match Shell's drawer breakpoint. endGuide owns restoration of the pre-tour state.
      const showSidebar = !matchMedia('(width < 920px)').matches || !!step.sidebar
      if (w.sidebar !== showSidebar) {
        setLayout(null)
        w.toggleSidebar()
        return
      }
      const target = visibleTarget(step.target)
      const rect = target?.getBoundingClientRect() ?? null
      const box = card.current
      if (!box) return
      const point = placeCard(rect, { width: box.offsetWidth, height: box.offsetHeight }, step.prefer ?? 'bottom')
      // Leave room for rounded corners without cutting into text or icons.
      const left = rect ? Math.max(0, rect.left - 5) : 0
      const top = rect ? Math.max(0, rect.top - 5) : 0
      setLayout({
        target: rect ? { left, top, width: Math.min(innerWidth, rect.right + 5) - left,
          height: Math.min(innerHeight, rect.bottom + 5) - top } : null,
        ...point,
      })
    }
    // Let Shell commit responsive layout before changing or measuring its drawer.
    let frame = 0
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    }
    schedule()
    window.addEventListener('resize', schedule)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', schedule)
    }
  }, [step, w.sidebar, w.toggleSidebar, setup])

  useLayoutEffect(() => {
    if (!positioned) return
    // Each step remounts the card; restore focus only once its controls are visible.
    const button = focusAction.current === 'back' && index > 0 ? back.current : primary.current
    button?.focus({ preventScroll: true })
  }, [index, positioned, setup])

  const go = useCallback((next: number) => {
    if (next < 0) return
    if (next >= steps.length) finish(true)
    else {
      focusAction.current = next < index ? 'back' : 'next'
      setIndex(next)
    }
  }, [finish, index])

  const targetStyle: CSSProperties | undefined = layout?.target ? {
    left: layout.target.left, top: layout.target.top,
    width: layout.target.width, height: layout.target.height,
  } : undefined
  const cardStyle: CSSProperties = layout ? { left: layout.x, top: layout.y, visibility: 'visible' } : { visibility: 'hidden' }

  if (setup) return <Settings w={w} initialCategory={setup} close={() => {
    focusAction.current = 'next'
    if (setup === 'MCP') setMcpVisited(true)
    setSetup(null)
  }} />

  return <dialog ref={dialog} className="nf-guide" aria-label="Meowtion quick tour" aria-labelledby={title} aria-describedby={description}
    data-motion={w.settings.motion ? 'true' : 'false'} data-step={index + 1}
    onCancel={event => { event.preventDefault(); finish(false) }}
    onKeyDown={event => {
      if (event.key === 'ArrowRight' && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        go(index + 1)
      } else if (event.key === 'ArrowLeft' && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault()
        go(index - 1)
      }
    }}>
    {layout?.target
      ? <div className="nf-guide-spot" style={targetStyle} aria-hidden="true" />
      : <div className="nf-guide-dim" aria-hidden="true" />}
    <section ref={card} key={index} className="nf-guide-card" style={cardStyle}
      aria-label={`${step.heading}, ${index + 1} of ${steps.length}`}>
      <header>
        <span className="nf-guide-count" role="status">Quick tour <span aria-hidden="true">·</span> {index + 1} of {steps.length}</span>
        <button type="button" className="nf-guide-skip" onClick={() => finish(false)} title="Skip quick tour (Esc)">
          Skip <X size={13} aria-hidden="true" />
        </button>
      </header>
      <h2 id={title}>{step.title}</h2>
      <p id={description}>{step.body}</p>
      {step.import && <button type="button" className="nf-guide-configure" onClick={() => setSetup('Import')}>Import your notes</button>}
      {step.mcp && <button type="button" className="nf-guide-configure" onClick={() => setSetup('MCP')}>Configure MCP</button>}
      <footer>
        <button ref={back} type="button" className="nf-guide-back" disabled={index === 0}
          aria-describedby={`${title} ${description}`} onClick={() => go(index - 1)}>
          <ArrowLeft size={13} aria-hidden="true" />Back
        </button>
        <div className="nf-guide-dots" aria-hidden="true">
          {steps.map((_, i) => <i key={i} data-active={i === index} />)}
        </div>
        <button ref={primary} type="button" className="nf-guide-next" aria-describedby={`${title} ${description}`} onClick={() => go(index + 1)}>
          {step.mcp && mcpVisited ? 'Next' : step.next ?? 'Next'}{!last && <ArrowRight size={13} aria-hidden="true" />}
        </button>
      </footer>
    </section>
  </dialog>
}
