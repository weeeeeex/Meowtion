import { useLayoutEffect, useRef, type RefObject } from 'react'

// An unpainted layout probe, not an input replacement. Keep expensive layout
// bounded; ambiguous bidi/vertical carets and very large drafts stay native.
const maxLength = 20_000
const initialHold = 32, travelTime = 144
const bidi = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u200e\u200f\u202a-\u202e\u2066-\u2069\u{10800}-\u{10fff}\u{1e800}-\u{1eeff}]/u
const metrics = [
  'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
  'font-variant', 'font-feature-settings', 'font-variation-settings', 'font-kerning',
  'font-size-adjust', 'font-synthesis', 'line-height', 'letter-spacing', 'word-spacing',
  'white-space', 'overflow-wrap', 'word-break', 'tab-size', 'text-align', 'text-indent',
  'text-transform', 'text-rendering',
]
type Point = {
  x: number; y: number; height: number; line: number; color: string
  left: number; top: number; width: number; viewportHeight: number
  scrollTop: number; scrollLeft: number
}
type Before = { point: Point; value: string; end: number; kind: string }
type Travel = { from: number; to: number; y: number; speed: number; start: number }

export function useCaretMotion(input: RefObject<HTMLTextAreaElement | null>, enabled: boolean, id: number) {
  const overlay = useRef<HTMLDivElement>(null)
  const synchronize = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    const field = input.current
    const viewport = overlay.current
    const child = viewport?.firstElementChild
    if (!enabled || !field || !viewport || !(child instanceof HTMLElement)) return
    const line = child
    const reduce = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
    const events = new AbortController()
    const { signal } = events
    let probe: HTMLDivElement | null = null
    let text: Text | null = null
    let range: Range | null = null
    let before: Before | null = null
    let pending: Before | null = null
    let expected: { value: string; end: number } | null = null
    let composing = false, compositionCommit = false, showing = false
    let frame = 0, paintFrame = 0, timer = 0
    let travel: Travel | null = null
    let shownX = 0, shownSpeed = 0, shownAt = 0, holdUntil = 0

    const eligible = () => !reduce.matches && document.documentElement.dataset.motion !== 'off' &&
      document.activeElement === field && field.isConnected && !field.disabled && !field.readOnly &&
      !composing && !compositionCommit && field.selectionStart === field.selectionEnd

    function reset() {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(paintFrame)
      clearTimeout(timer)
      frame = paintFrame = timer = 0
      before = pending = expected = null
      travel = null
      showing = false
      delete field!.dataset.caretMotion
      line!.style.transition = 'none'
      if (text) text.data = ''
    }

    function measure(): Point | null {
      if (!eligible() || field!.value.length > maxLength || bidi.test(field!.value) || field!.wrap === 'off') return null
      const style = getComputedStyle(field!)
      const box = field!.getBoundingClientRect()
      const host = viewport!.parentElement?.getBoundingClientRect()
      if (!host || !box.width || !box.height || style.visibility !== 'visible' || style.writingMode !== 'horizontal-tb' ||
          style.direction !== 'ltr' || Math.abs(box.width - field!.offsetWidth) > 1) return null
      const pl = parseFloat(style.paddingLeft), pr = parseFloat(style.paddingRight), pt = parseFloat(style.paddingTop)
      const width = field!.clientWidth - pl - pr
      if (width <= 0) return null
      try {
        if (!probe) {
          probe = document.createElement('div')
          probe.className = 'ncc-caret-measure'
          probe.setAttribute('aria-hidden', 'true')
          probe.style.cssText = 'all:initial;position:fixed;left:-100000px;top:0;display:block;box-sizing:content-box;direction:ltr;visibility:hidden;pointer-events:none;contain:layout style paint;'
          text = document.createTextNode('')
          probe.append(text)
          document.body.append(probe)
          range = document.createRange()
        }
        probe.lang = field!.closest('[lang]')?.getAttribute('lang') ?? ''
        for (const property of metrics) {
          const value = style.getPropertyValue(property)
          if (probe.style.getPropertyValue(property) !== value) probe.style.setProperty(property, value)
        }
        probe.style.width = `${width}px`
        // One complete text node preserves shaping/ligatures across the caret.
        // The zero-width sentinel gives an empty final line a measurable box.
        const value = field!.value + '\u200b'
        if (text!.data !== value) text!.data = value
        range!.setStart(text!, field!.selectionEnd)
        range!.collapse(true)
        const rect = range!.getBoundingClientRect()
        const origin = probe.getBoundingClientRect()
        const x = pl + rect.left - origin.left - field!.scrollLeft
        const y = pt + rect.top - origin.top - field!.scrollTop
        if (![x, y, rect.height].every(Number.isFinite) || rect.height <= 0 || x < 0 ||
            x + 1 > field!.clientWidth || y < -.5 || y + rect.height > field!.clientHeight + .5) return null
        return {
          x, y, height: rect.height, line: rect.top - origin.top, color: style.color,
          left: box.left - host.left + field!.clientLeft, top: box.top - host.top + field!.clientTop,
          width: field!.clientWidth, viewportHeight: field!.clientHeight,
          scrollTop: field!.scrollTop, scrollLeft: field!.scrollLeft,
        }
      } catch { return null }
    }

    function paint(now: number) {
      paintFrame = 0
      if (pending) flush()
      if (!travel) return
      if (!eligible() || field!.value !== expected?.value || field!.selectionEnd !== expected.end) return reset()
      const { from, to, y, speed, start } = travel
      const t = Math.max(0, Math.min(1, (now - start) / travelTime))
      // Cubic Hermite: an isolated move is smoothstep (3t² - 2t³), with
      // zero speed at both ends. Retargets inherit the last painted speed.
      const remaining = 1 - t, distance = to - from
      shownX = from + distance * t * t * (3 - 2 * t) + speed * travelTime * t * remaining * remaining
      shownSpeed = now < start ? 0 : distance * 6 * t * remaining / travelTime + speed * remaining * (1 - 3 * t)
      shownAt = now
      line!.style.transform = `translate(${shownX}px, ${y}px)`
      if (t === 1) return reset()
      if (!paintFrame) paintFrame = requestAnimationFrame(paint)
    }

    function flush() {
      cancelAnimationFrame(frame)
      frame = 0
      const job = pending
      pending = null
      if (!job) {
        if (showing && (!eligible() || field!.value !== expected?.value || field!.selectionEnd !== expected.end)) reset()
        return
      }
      if (!field!.value || field!.value !== job.value || field!.selectionEnd !== job.end) return reset()
      const to = measure(), from = job.point
      // No diagonal travel on wraps, auto-scroll, scrollbar changes or resize.
      if (!to || Math.abs(to.line - from.line) > .5 || to.width !== from.width ||
          to.viewportHeight !== from.viewportHeight || to.scrollTop !== from.scrollTop || to.scrollLeft !== from.scrollLeft ||
          Math.abs(to.x - from.x) < .1) return reset()
      Object.assign(viewport!.style, {
        left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.viewportHeight}px`, color: to.color,
      })
      line!.style.height = `${to.height}px`
      const now = performance.now()
      if (!showing) {
        line!.style.transition = 'none'
        line!.style.transform = `translate(${from.x}px, ${from.y}px)`
        shownX = from.x
        shownSpeed = 0
        shownAt = now
        holdUntil = now + initialHold
        field!.dataset.caretMotion = 'true'
      }
      showing = true
      expected = { value: job.value, end: job.end }
      const distance = to.x - shownX
      // Limit the inherited tangent to keep the segment monotone/no-overshoot.
      // A direction change starts gently, without moving the displayed caret.
      const speed = Math.sign(distance) * Math.max(0, Math.min(Math.sign(distance) * shownSpeed, 3 * Math.abs(distance) / travelTime))
      travel = { from: shownX, to: to.x, y: to.y, speed,
        // Keep the original hold through the burst. Count from the last paint,
        // not each keystroke, so even edits faster than rAF cannot starve motion.
        // Bound a delayed frame's first step instead of jumping after a stall.
        start: Math.max(holdUntil, shownAt, now - 32) }
      if (!paintFrame) paintFrame = requestAnimationFrame(paint)
      clearTimeout(timer)
      timer = window.setTimeout(reset, initialHold + travelTime + 120) // Bounded stalled-frame watchdog.
    }

    function prepare(event: InputEvent) {
      if (pending) flush()
      const insert = event.inputType === 'insertText'
      const deletion = event.inputType === 'deleteContentBackward' || event.inputType === 'deleteContentForward'
      if (event.defaultPrevented || event.isComposing || (!insert && !deletion) ||
          (insert && (!event.data || event.data.length > 32 || /[\r\n]/.test(event.data)))) return reset()
      const point = measure()
      if (!point) return reset()
      before = { point, value: field!.value, end: field!.selectionEnd, kind: event.inputType }
    }

    function typed(event: Event) {
      const e = event as InputEvent
      const source = before
      before = null
      if (!source || e.isComposing || composing || compositionCommit || e.inputType !== source.kind) {
        if (!composing) compositionCommit = false
        return reset()
      }
      const value = field!.value, end = field!.selectionEnd
      let safe: boolean
      if (source.kind === 'insertText') {
        safe = !!e.data && value === source.value.slice(0, source.end) + e.data + source.value.slice(source.end)
      } else {
        // A single native deletion may remove a whole Unicode grapheme. Accept
        // only a small, exact adjacent removal, never a selection or line join.
        const count = source.value.length - value.length
        const start = source.kind === 'deleteContentBackward' ? source.end - count : source.end
        safe = count > 0 && count <= 32 && start >= 0 && start + count <= source.value.length &&
          end === start && field!.selectionStart === end && !/[\r\n]/.test(source.value.slice(start, start + count)) &&
          value === source.value.slice(0, start) + source.value.slice(start + count)
      }
      if (!safe) return reset()
      pending = { ...source, value, end }
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(flush)
    }

    function selected() {
      const target = pending ?? expected
      if (!eligible() || (target && (field!.value !== target.value || field!.selectionEnd !== target.end))) reset()
    }

    field.addEventListener('beforeinput', prepare, { signal })
    field.addEventListener('input', typed, { signal })
    field.addEventListener('select', selected, { signal })
    document.addEventListener('selectionchange', selected, { signal })
    for (const name of ['focus', 'blur', 'pointerdown', 'paste', 'cut']) field.addEventListener(name, reset, { signal })
    field.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229 || e.ctrlKey || e.metaKey ||
          /^(Arrow|Home$|End$|Page|Enter$|Tab$|Escape$)/.test(e.key) ||
          (e.key === 'Backspace' && field.selectionStart === 0) ||
          (e.key === 'Delete' && field.selectionEnd === field.value.length)) reset()
    }, { signal })
    field.addEventListener('compositionstart', () => { composing = true; reset() }, { signal })
    field.addEventListener('compositionend', () => { composing = false; compositionCommit = true; reset() }, { signal })
    reduce.addEventListener('change', reset, { signal })
    window.addEventListener('blur', reset, { signal })
    window.addEventListener('resize', reset, { signal })
    window.addEventListener('scroll', reset, { signal, capture: true })
    document.addEventListener('visibilitychange', reset, { signal })
    document.fonts.addEventListener('loadingdone', reset, { signal })
    let width = field.clientWidth, height = field.clientHeight
    const observer = new ResizeObserver(() => {
      if (width !== field.clientWidth || height !== field.clientHeight) reset()
      width = field.clientWidth
      height = field.clientHeight
    })
    observer.observe(field)
    synchronize.current = flush
    return () => {
      events.abort()
      observer.disconnect()
      reset()
      probe?.remove()
      viewport.removeAttribute('style')
      line.removeAttribute('style')
      synchronize.current = () => {}
    }
  }, [input, enabled, id])

  // Runs after Composer's native/mention selection restoration, before paint.
  useLayoutEffect(() => { synchronize.current() })
  return overlay
}
