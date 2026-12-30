import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import type { Workspace } from './types'
import type { BeginSendScroll } from './chatMotion'
import './sendMotion.css'

const reduced = matchMedia('(prefers-reduced-motion: reduce)')
function subscribe(change: () => void) {
  reduced.addEventListener('change', change)
  return () => reduced.removeEventListener('change', change)
}

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (n: number) => Math.max(0, Math.min(1, n))
const translate = (x: number, y: number) => `translate(${x}px, ${y}px)`

// Fit to the first letter in frames 25–36 and 153–165 of the supplied clip.
// Solve the time coordinate independently for each axis. A single easing on
// a diagonal path would miss the rapid contraction at the start of the send.
const duration = 250
function bezier(x1:number, y1:number, x2:number, y2:number) {
  const value = (u:number, a:number, b:number) => 3*u*(1-u)*((1-u)*a+u*b)+u**3
  return (time:number) => {
    if (time<=0 || time>=1) return clamp(time)
    let lo=0, hi=1
    for (let i=0; i<16; i++) {
      const u=(lo+hi)/2
      if (value(u,x1,x2)<time) lo=u
      else hi=u
    }
    return value((lo+hi)/2,y1,y2)
  }
}
const single = { slide:bezier(.256,1,.451,.987), rise:bezier(.172,0,.289,.908) }
const multiline = { slide:bezier(.418,.575,.169,.993), rise:bezier(.243,0,.283,.865) }

function capture(pane: HTMLElement, input: HTMLTextAreaElement) {
  const field = input.closest<HTMLElement>('.nc-composer')!
  const root = pane.getBoundingClientRect()
  const box = field.getBoundingClientRect()
  const area = input.getBoundingClientRect()
  // A scrolled draft has no visible first line to lift out of the field.
  if (!area.width || !area.height || input.scrollTop || input.scrollLeft || input.scrollHeight > input.clientHeight + 1) return
  const style = getComputedStyle(input)
  return {
    root, field, fieldHeight: box.height, text:input.value,
    left: box.left - root.left + 1,
    textWidth: input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
    textX: area.left - root.left + input.clientLeft + parseFloat(style.paddingLeft),
    textY: area.top - root.top + input.clientTop + parseFloat(style.paddingTop),
    line: parseFloat(style.lineHeight), size:parseFloat(style.fontSize),
    radius: parseFloat(getComputedStyle(field).borderTopLeftRadius),
  }
}

type Submission = { id: number; index: number; text: string; source: ReturnType<typeof capture> }

// Mirror just the painted runs at their final line width. Keep links, buttons
// and the single accessible copy of the message in the real conversation.
function messageInk(message: HTMLElement, width: number, style: CSSStyleDeclaration) {
  const ink = document.createElement('div')
  ink.className = 'nc-send-ink'
  ink.style.width = `${width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)}px`
  ink.style.fontSize = style.fontSize
  ink.style.lineHeight = style.lineHeight
  for (const child of message.childNodes) {
    if (child instanceof Text) ink.append(child.cloneNode())
    else if (child instanceof HTMLElement && child.classList.contains('ncc-mention')) {
      const span = document.createElement('span')
      span.className = 'ncc-mention'
      span.textContent = child.textContent
      ink.append(span)
    }
  }
  return ink
}

function launch(scroll: HTMLElement, input: HTMLTextAreaElement, message: HTMLElement, from: NonNullable<Submission['source']>, beginSend: BeginSendScroll) {
  const pane = scroll.parentElement!
  const root = pane.getBoundingClientRect()
  const viewport = scroll.getBoundingClientRect()
  const target = message.getBoundingClientRect()
  const remaining = Math.max(0, scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop)
  const landing = target.top - remaining
  if (root.width !== from.root.width || root.height !== from.root.height || !target.width || !target.height ||
      target.left < viewport.left - 1 || target.right > viewport.right + 1 ||
      remaining > viewport.height || landing < viewport.top - 1 || landing + target.height > viewport.bottom + 1) return

  const style = getComputedStyle(message)
  const padX = parseFloat(style.paddingLeft), padY = parseFloat(style.paddingTop)
  const radius = parseFloat(style.borderTopLeftRadius)
  const line = parseFloat(style.lineHeight)
  const initialScale = from.size / parseFloat(style.fontSize)
  const padBottom = parseFloat(style.paddingBottom)
  const rows = Math.round((target.height - padY - padBottom)/line)
  const motion = rows>1 ? multiline : single
  // The scroll gutter can put the message up to one scrollbar width inside
  // the composer. Anchor to the real row from the very first frame.
  const endX = target.left-root.left, right = target.right-root.left, endY = landing-root.top
  const startY = from.textY-padY
  const { field } = from
  const fieldBox = field.getBoundingClientRect()
  const collapse = Math.max(0, from.fieldHeight - fieldBox.height)
  const ink = messageInk(message, target.width, style)
  const waiting = message.nextElementSibling?.querySelector<HTMLElement>(':scope > .nc-activity:only-child')
  const bubble = document.createElement('div')
  bubble.className = 'nc-send-flight'
  bubble.inert = true
  bubble.setAttribute('aria-hidden', 'true')
  bubble.style.setProperty('--nc-send-paper', getComputedStyle(field).backgroundColor)
  bubble.append(ink)
  // Keep a single copy of the glyphs even when the destination wraps at a
  // different word. Narrow its line box as the left edge moves in.
  const reflow = rows !== from.text.split('\n').length || ink.childElementCount>0
  const finalWidth = parseFloat(ink.style.width)
  if (reflow) {
    ink.style.width = `${from.textWidth}px`
    ink.style.lineHeight = `${from.line}px`
  }
  pane.append(bubble)
  const startHeight = padY + (reflow ? ink.getBoundingClientRect().height : rows*from.line) + padBottom

  const controller = new AbortController()
  const { signal } = controller
  const stop = () => controller.abort()
  const history = beginSend(stop)
  let frame = 0
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame)
    bubble.remove()
    history.release()
    message.removeAttribute('data-sending')
    waiting?.style.removeProperty('--nc-send-status')
    field.removeAttribute('data-releasing')
    field.style.removeProperty('--nc-send-icon')
    field.style.removeProperty('--nc-send-fold')
    field.style.removeProperty('--nc-send-hint')
  }, { once: true })
  window.addEventListener('resize', stop, { signal })
  input.addEventListener('input', stop, { signal })
  field.addEventListener('pointerdown', stop, { signal })
  scroll.addEventListener('wheel', stop, { signal, passive: true })
  scroll.addEventListener('pointerdown', stop, { signal })
  message.addEventListener('focusin', stop, { signal })

  function paint(ms: number) {
    const slide = motion.slide(ms/134), rise = motion.rise(ms/duration)
    const fill = clamp(ms/106)
    const x = mix(from.left,endX,slide), y = mix(startY,endY,rise)
    const inset = mix(from.textX-from.left,padX,slide)
    history.move(rise)
    bubble.style.transform = translate(x, y)
    bubble.style.width = `${right-x}px`
    bubble.style.height = `${mix(startHeight,target.height,reflow ? slide : rise)}px`
    bubble.style.borderRadius = `${mix(from.radius,radius,fill)}px`
    bubble.style.setProperty('--nc-send-fill', `${fill*100}%`)
    const scale = mix(initialScale,1,fill)
    ink.style.transform = `${translate(inset,padY)} scale(${scale})`
    ink.style.lineHeight = `${mix(from.line,line,rise)/scale}px`
    if (reflow) ink.style.width = `${mix(from.textWidth,finalWidth,slide)}px`
    if (collapse) field.style.setProperty('--nc-send-fold', `${collapse*(1-rise)}px`)
    field.style.setProperty('--nc-send-hint', String(clamp((ms-18)/(duration-18))))
    field.style.setProperty('--nc-send-icon', String(fill))
    waiting?.style.setProperty('--nc-send-status', String(clamp((ms-100)/145)))
  }

  // Pre-paint handoff. The existing row sizes the log and owns its scroll
  // position throughout; the flight lives outside the scrolling clip.
  message.dataset.sending = ''
  field.dataset.releasing = collapse ? 'fold' : ''
  const start = performance.now()
  paint(0)
  function tick() {
    const ms = performance.now() - start
    if (!message.isConnected || reduced.matches) return stop()
    if (ms>=duration) { history.move(1); return stop() }
    const area = scroll.getBoundingClientRect()
    const rect = message.getBoundingClientRect()
    if (area.width !== viewport.width || area.height !== viewport.height ||
        rect.width !== target.width || rect.height !== target.height) return stop()
    paint(ms)
    frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
  return controller
}

function revealChat(scroll: HTMLElement) {
  const content = scroll.firstElementChild
  const title = scroll.parentElement?.querySelector('.nc-history > button > span')
  if (!content || !title) return []
  // Moving from above keeps the scrollable lower edge exactly where it was.
  const easing = 'cubic-bezier(.22,.8,.26,1)'
  return [
    content.animate([{ transform: 'translateY(-9px)', opacity: .36 }, { transform: 'none', opacity: 1 }], { duration: 175, easing }),
    title.animate([{ opacity: .6 }, { opacity: 1 }], { duration: 130, easing }),
  ]
}

export function useSendMotion(w: Workspace, scroll: RefObject<HTMLDivElement | null>, input: RefObject<HTMLTextAreaElement | null>, beginSend: RefObject<BeginSendScroll|null>) {
  const { id, messages } = w.chat
  const reduce = useSyncExternalStore(subscribe, () => reduced.matches)
  const enabled = w.ai && w.settings.motion && !reduce
  const previous = useRef(id)
  const entry = useRef<Animation[]>([])
  const flight = useRef<AbortController | undefined>(undefined)
  const [turn, setTurn] = useState<Submission>()
  const inserted = enabled && turn && turn.id === id ? messages[turn.index] : undefined
  const freshIndex = turn && inserted?.role === 'user' && inserted.text === turn.text ? turn.index : undefined

  useLayoutEffect(() => {
    const switched = previous.current !== id
    previous.current = id
    setTurn(undefined)
    if (switched && enabled) entry.current = revealChat(scroll.current!)
    return () => { entry.current.forEach(a => a.cancel()); entry.current = [] }
  }, [id, enabled, scroll])

  // Saving a page can delay or reject a send. Wait for the exact submitted
  // message at the old end of the log, never for a timer or a busy flag.
  useLayoutEffect(() => {
    if (!turn?.source || freshIndex === undefined || !beginSend.current) return
    const message = scroll.current!.querySelector<HTMLElement>('.nc-user[data-fresh]')
    if (!message) return
    flight.current = launch(scroll.current!, input.current!, message, turn.source, beginSend.current)
    return () => { flight.current?.abort(); flight.current = undefined }
  }, [turn, freshIndex, input, scroll, beginSend])

  function rememberDraft(text: string) {
    if (!enabled) return
    entry.current.forEach(a => a.cancel())
    entry.current = []
    flight.current?.abort()
    const source = capture(scroll.current!.parentElement!, input.current!)
    setTurn({ id, index: messages.length, text, source })
  }
  return { rememberDraft, freshIndex }
}
