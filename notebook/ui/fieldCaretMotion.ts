import { useLayoutEffect } from 'react'
import './fieldCaretMotion.css'

// Decorative only: the browser/BlockNote still owns text, selection and undo.
// The AI composer retains its existing, independently tested caret owner.
const hold = 32, duration = 144, limit = 20_000
const bidi = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u200e\u200f\u202a-\u202e\u2066-\u2069\u{10800}-\u{10fff}\u{1e800}-\u{1eeff}]/u
const metrics = ['font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch',
  'font-variant', 'font-feature-settings', 'font-variation-settings', 'font-kerning',
  'font-size-adjust', 'font-synthesis', 'line-height', 'letter-spacing', 'word-spacing',
  'white-space', 'overflow-wrap', 'word-break', 'tab-size', 'text-align', 'text-indent',
  'text-transform', 'text-rendering']
type Field = HTMLInputElement | HTMLTextAreaElement | HTMLElement
type State = { field: Field; block: HTMLElement | null; value: string; end: number; masked: boolean }
type Box = { left: number; top: number; width: number; height: number }
type Point = { x: number; y: number; height: number; color: string; clip: Box; box: Box; scrollLeft: number; scrollTop: number }
type Before = State & { point: Point; kind: string; event: InputEvent }
type Job = State & { point: Point }
type Travel = { from: number; to: number; y: number; speed: number; start: number }

const plain = (field: Field): field is HTMLInputElement | HTMLTextAreaElement =>
  field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
const mask = (value: string) => '\u2022'.repeat(value.length)
const same = (a: State | null, b: State) => !!a && a.field === b.field && a.block === b.block &&
  a.value === b.value && a.end === b.end
const bounds = (rect: DOMRect): Box => ({ left: rect.left, top: rect.top, width: rect.width, height: rect.height })
const close = (a: number, b: number) => Math.abs(a - b) < .5

function fieldAt(target: EventTarget | null): Field | null {
  if (!(target instanceof HTMLElement) || target.closest('.ncc-field')) return null
  if (target instanceof HTMLInputElement) {
    return ['text', 'search', 'url', 'tel', 'password'].includes(target.type) ? target : null
  }
  if (target instanceof HTMLTextAreaElement) return target
  return target.isContentEditable ? target.closest<HTMLElement>('[contenteditable="true"], [contenteditable="plaintext-only"]') : null
}

function state(field: Field, forClick = false): State | null {
  if (!field.isConnected || field.closest('[inert]') ||
      !(field === document.activeElement || field.contains(document.activeElement))) return null
  if (plain(field)) {
    const end = field.selectionEnd
    if (field.disabled || field.readOnly || end === null || field.selectionStart !== end || field.value.length > limit) return null
    const masked = field instanceof HTMLInputElement && field.type === 'password'
    return { field, block: null, value: masked ? mask(field.value) : field.value, end, masked }
  }
  if (!field.isContentEditable || field.getAttribute('aria-readonly') === 'true') return null
  const selection = getSelection()
  if (!selection?.isCollapsed || !selection.rangeCount) return null
  const range = selection.getRangeAt(0)
  const node = range.startContainer
  const element = node instanceof HTMLElement ? node : node.parentElement
  if (!element || !field.contains(node) || element.closest('[contenteditable="false"]')) return null
  const block = element.closest<HTMLElement>('.bn-inline-content, p, h1, h2, h3, h4, h5, h6, pre, li, td, th') ?? field
  if (!field.contains(block) || (!forClick && block.querySelector('[contenteditable="false"], img, br:not(.ProseMirror-trailingBreak)'))) return null
  // Work on the current inline block, never serialize the whole notebook.
  const value = block.textContent ?? ''
  if (value.length > limit) return null
  const prefix = range.cloneRange()
  prefix.selectNodeContents(block)
  try { prefix.setEnd(node, range.startOffset) } catch { return null }
  return { field, block, value, end: prefix.toString().length, masked: false }
}

function clipping(field: Field): Box | null {
  let left = 0, top = 0, right = innerWidth, bottom = innerHeight
  for (let node: HTMLElement | null = field; node; node = node.parentElement) {
    const style = getComputedStyle(node), rect = node.getBoundingClientRect()
    if (style.visibility !== 'visible' || style.display === 'none' || style.opacity === '0') return null
    if ((node === field && plain(field)) || /hidden|clip|auto|scroll/.test(style.overflowX)) {
      left = Math.max(left, rect.left + node.clientLeft)
      right = Math.min(right, rect.left + node.clientLeft + node.clientWidth)
    }
    if ((node === field && plain(field)) || /hidden|clip|auto|scroll/.test(style.overflowY)) {
      top = Math.max(top, rect.top + node.clientTop)
      bottom = Math.min(bottom, rect.top + node.clientTop + node.clientHeight)
    }
  }
  return right > left && bottom > top ? { left, top, width: right - left, height: bottom - top } : null
}

// One event-driven owner for all other editable surfaces, including portals and
// newly mounted fields. No observer scan or permanently running animation loop.
export function installFieldCaretMotion() {
  // Older WebView hosts must keep their native cursor, including on focus.
  if (typeof HTMLElement.prototype.showPopover !== 'function' || !CSS.supports('selector(:popover-open)')) return () => {}
  const events = new AbortController(), { signal } = events
  const reduce = matchMedia('(prefers-reduced-motion: reduce), (forced-colors: active)')
  const overlay = document.createElement('div'), viewport = document.createElement('div'), line = document.createElement('span')
  overlay.className = 'nf-edit-caret'
  overlay.setAttribute('popover', 'manual')
  overlay.setAttribute('aria-hidden', 'true')
  overlay.inert = true
  viewport.className = 'nf-edit-caret-viewport'
  line.className = 'nf-edit-caret-line'
  viewport.append(line); overlay.append(viewport); document.body.append(overlay)
  let probe: HTMLDivElement | null = null
  let text: Text | null = null
  let range: Range | null = null
  let before: Before | null = null, pending: Job | null = null, expected: Job | null = null
  let owner: Field | null = null, composing: Field | null = null, committed: Field | null = null
  let frame = 0, timer = 0, showing = false
  let travel: Travel | null = null
  let clickFrame = 0, clicking = false
  let shownX = 0, shownSpeed = 0, shownAt = 0, holdUntil = 0

  const enabled = () => !reduce.matches && document.documentElement.dataset.motion !== 'off' && !document.hidden
  const eligible = (field: Field) => enabled() && field !== composing && field !== committed
  function reset() {
    cancelAnimationFrame(frame); clearTimeout(timer)
    cancelAnimationFrame(clickFrame); clickFrame = 0; clicking = false
    frame = timer = 0
    before = pending = expected = null
    travel = null; showing = false
    if (owner) delete owner.dataset.editCaret
    owner = null
    if (text) text.data = '' // Also immediately clear the bounded layout probe.
    if (overlay.matches(':popover-open')) overlay.hidePopover()
    delete overlay.dataset.clickTravel
  }

  function measure(current: State): Point | null {
    const { field, value, end, block } = current
    if (!eligible(field) || bidi.test(value)) return null
    const style = getComputedStyle(field), box = field.getBoundingClientRect(), clip = clipping(field)
    if (!clip || style.writingMode !== 'horizontal-tb' || style.direction !== 'ltr' ||
        Math.abs(box.width - field.offsetWidth) > 1 || !box.width || !box.height) return null
    let x: number, y: number, height: number, color = style.color
    if (plain(field)) {
      if (field instanceof HTMLTextAreaElement && field.wrap === 'off') return null
      if (!probe) {
        probe = document.createElement('div')
        probe.className = 'nf-edit-caret-measure'
        probe.setAttribute('aria-hidden', 'true')
        probe.style.cssText = 'all:initial;position:fixed;left:-100000px;top:0;display:block;box-sizing:content-box;direction:ltr;visibility:hidden;pointer-events:none;contain:layout style paint;'
        text = document.createTextNode(''); probe.append(text); document.body.append(probe)
        range = document.createRange()
      }
      for (const name of metrics) probe.style.setProperty(name, style.getPropertyValue(name))
      probe.lang = field.closest('[lang]')?.getAttribute('lang') ?? ''
      const single = field instanceof HTMLInputElement
      if (single) probe.style.whiteSpace = 'pre'
      const pl = parseFloat(style.paddingLeft), pr = parseFloat(style.paddingRight), pt = parseFloat(style.paddingTop), pb = parseFloat(style.paddingBottom)
      probe.style.width = `${field.clientWidth - pl - pr}px`
      text!.data = value + '\u200b' // Password state is bullets only, never secret text.
      range!.setStart(text!, end); range!.collapse(true)
      const rect = range!.getBoundingClientRect(), origin = probe.getBoundingClientRect()
      x = box.left + field.clientLeft + pl + rect.left - origin.left - field.scrollLeft
      y = box.top + field.clientTop + pt + rect.top - origin.top - field.scrollTop
      if (single) y += (field.clientHeight - pt - pb - origin.height) / 2
      height = rect.height
    } else {
      const selection = getSelection()
      if (!selection?.rangeCount || !block) return null
      const caret = selection.getRangeAt(0).cloneRange()
      let rect = caret.getBoundingClientRect()
      if (!rect.height && caret.startContainer instanceof Text) {
        const node = caret.startContainer, offset = caret.startOffset
        if (offset > 0) { caret.setStart(node, offset - 1); rect = caret.getBoundingClientRect(); x = rect.right }
        else if (node.length) { caret.setEnd(node, 1); rect = caret.getBoundingClientRect(); x = rect.left }
        else return null
      } else x = rect.left
      if (!rect.height && !value) {
        const br = block.querySelector('br'), rects = br?.getClientRects()
        if (!rects?.length || !rects[0].height) return null
        rect = rects[0]; x = rect.left
      }
      y = rect.top; height = rect.height
      const container = selection.anchorNode
      color = getComputedStyle(container instanceof Element ? container : container?.parentElement ?? field).color
    }
    if (![x!, y, height].every(Number.isFinite) || height <= 0 || x! < clip.left - .5 ||
        x! + 1 > clip.left + clip.width + .5 || y < clip.top - .5 || y + height > clip.top + clip.height + .5) return null
    return { x: x!, y, height, color, clip, box: bounds(box), scrollLeft: field.scrollLeft, scrollTop: field.scrollTop }
  }

  function valid(job: Job) {
    if (!eligible(job.field) || !same(state(job.field, clicking), job)) return false
    const box = job.field.getBoundingClientRect()
    return close(box.left, job.point.box.left) && close(box.top, job.point.box.top) && close(box.width, job.point.box.width) &&
      job.field.scrollLeft === job.point.scrollLeft && job.field.scrollTop === job.point.scrollTop
  }
  function flush() {
    const job = pending; pending = null
    if (!job) return
    if (!valid(job)) return reset()
    const point = measure(job), from = job.point
    if (!point || !close(point.y, from.y) || !close(point.height, from.height) ||
        !Object.keys(from.clip).every(key => close(from.clip[key as keyof Box], point.clip[key as keyof Box])) ||
        Math.abs(point.x - from.x) < .1) return reset()
    Object.assign(viewport.style, { left: `${point.clip.left}px`, top: `${point.clip.top}px`,
      width: `${point.clip.width}px`, height: `${point.clip.height}px`, color: point.color })
    line.style.height = `${point.height}px`
    const now = performance.now()
    if (!showing) {
      // A manual top-layer popover paints above real dialogs and other popovers
      // without receiving focus or pointer input. Unsupported hosts stay native.
      try { overlay.showPopover() } catch { return reset() }
      if (!overlay.matches(':popover-open')) return reset()
      shownX = from.x; shownSpeed = 0; shownAt = now; holdUntil = now + hold
      line.style.transform = `translate(${from.x - point.clip.left}px, ${from.y - point.clip.top}px)`
      owner = job.field; owner.dataset.editCaret = 'true'
    }
    showing = true
    expected = { ...job, point }
    const distance = point.x - shownX
    const speed = Math.sign(distance) * Math.max(0, Math.min(Math.sign(distance) * shownSpeed, 3 * Math.abs(distance) / duration))
    travel = { from: shownX, to: point.x, y: point.y, speed, start: Math.max(holdUntil, shownAt, now - 32) }
    clearTimeout(timer); timer = window.setTimeout(reset, hold + duration + 120)
  }
  function paint(now: number) {
    frame = 0
    if (pending) flush()
    if (!travel || !expected) return
    if (!valid(expected)) return reset()
    const { from, to, y, speed, start } = travel
    const t = Math.max(0, Math.min(1, (now - start) / duration)), remaining = 1 - t, distance = to - from
    shownX = from + distance * t * t * (3 - 2 * t) + speed * duration * t * remaining * remaining
    shownSpeed = now < start ? 0 : distance * 6 * t * remaining / duration + speed * remaining * (1 - 3 * t)
    shownAt = now
    line.style.transform = `translate(${shownX - expected.point.clip.left}px, ${y - expected.point.clip.top}px)`
    if (t === 1) return reset()
    frame = requestAnimationFrame(paint)
  }
  function selected() {
    const job = pending ?? expected
    if (job && !same(state(job.field, clicking), job)) reset()
  }
  // Snapshot the old caret before the browser moves the real insertion point.
  // Only use positions inside the open document and its visible chat composer.
  // Selection, focus, scrolling and edits are always owned by the native editor.
  function pageField(target: EventTarget | null) {
    if (!(target instanceof HTMLElement) || target.closest('a, button, [contenteditable="false"]')) return null
    if (target.matches('.ncc-field textarea')) return target
    const field = fieldAt(target)
    return field?.matches('.editor-page [contenteditable="true"], .editor-title, .editor-source textarea') ? field : null
  }
  document.addEventListener('pointerdown', event => {
    const source = pageField(document.activeElement), field = pageField(event.target)
    if (!source || !field || !eligible(source) || !eligible(field) || !event.isPrimary ||
        event.pointerType !== 'mouse' || event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return reset()
    const previous = state(source, true), point = previous && measure(previous)
    if (!point) return reset()
    const visible = owner === source && showing ? line.getBoundingClientRect() : null
    const x = visible?.left ?? point.x, y = visible?.top ?? point.y, height = visible?.height ?? point.height
    reset()
    // The focus change between a title, paragraph and composer is synchronous.
    // Measure the resulting collapsed range immediately before its first paint.
    clickFrame = requestAnimationFrame(start => {
      clickFrame = 0
      const next = state(field, true), to = next && measure(next)
      if (!next || !to || !source.isConnected || event.defaultPrevented) return reset()
      const dx = to.x - x, dy = to.y - y, distance = Math.hypot(dx, dy)
      if (distance < 1) return reset()
      const clip = field === source ? to.clip : {left:0, top:0, width:innerWidth, height:innerHeight}
      overlay.dataset.clickTravel = 'true'
      Object.assign(viewport.style, { left: `${clip.left}px`, top: `${clip.top}px`,
        width: `${clip.width}px`, height: `${clip.height}px`, color: to.color })
      try { overlay.showPopover() } catch { return reset() }
      if (!overlay.matches(':popover-open')) return reset()
      clicking = showing = true
      owner = field; owner.dataset.editCaret = 'true'
      expected = { ...next, point: to }
      // The reference approximately halves the remaining distance per 60 Hz
      // frame. Use elapsed time so high refresh displays follow the same path.
      function glide(now: number) {
        if (!expected || !valid(expected)) return reset()
        const remaining = 2 ** (-(now - start) * .06)
        if (distance * remaining < .45 || now - start >= 200) return reset()
        line.style.height = `${to!.height + (height - to!.height) * remaining}px`
        line.style.transform = `translate(${to!.x - dx * remaining - clip.left}px, ${to!.y - dy * remaining - clip.top}px)`
        frame = requestAnimationFrame(glide)
      }
      timer = window.setTimeout(reset, 300)
      glide(start)
    })
  }, { capture: true, signal })
  document.addEventListener('pointercancel', reset, { capture: true, signal })
  document.addEventListener('pointermove', event => {
    if ((clickFrame || clicking) && event.buttons) reset()
  }, { capture: true, signal })
  document.addEventListener('beforeinput', event => {
    if (clickFrame || clicking) reset()
    if (pending) flush()
    const e = event as InputEvent, field = fieldAt(e.target)
    const insert = e.inputType === 'insertText', deletion = ['deleteContentBackward', 'deleteContentForward'].includes(e.inputType)
    if (!field || !eligible(field) || e.defaultPrevented || e.isComposing || (!insert && !deletion) ||
        (insert && (!e.data || e.data.length > 32 || /[\r\n]/.test(e.data)))) return reset()
    if (committed && committed !== field) committed = null
    const current = state(field), point = current && measure(current)
    if (!current || !point) return reset()
    if (owner && owner !== field) reset()
    before = { ...current, point, kind: e.inputType, event: e }
  }, { capture: true, signal })
  document.addEventListener('input', event => {
    const e = event as InputEvent, source = before; before = null
    const field = fieldAt(e.target)
    if (!source || source.event.defaultPrevented || e.isComposing || field !== source.field || e.inputType !== source.kind) {
      if (field !== composing) committed = null
      return reset()
    }
    const next = state(source.field)
    if (!next || next.block !== source.block) return reset()
    let safe: boolean
    if (source.kind === 'insertText') {
      const data = source.masked ? mask(e.data ?? '') : e.data
      safe = !!data && next.value === source.value.slice(0, source.end) + data + source.value.slice(source.end) && next.end === source.end + data.length
    } else {
      const count = source.value.length - next.value.length
      const at = source.kind === 'deleteContentBackward' ? source.end - count : source.end
      safe = count > 0 && count <= 32 && at >= 0 && next.end === at &&
        !/[\r\n]/.test(source.value.slice(at, at + count)) && next.value === source.value.slice(0, at) + source.value.slice(at + count)
    }
    if (!safe) return reset()
    pending = { ...next, point: source.point }
    if (!frame) frame = requestAnimationFrame(paint)
  }, { signal })
  document.addEventListener('selectionchange', selected, { signal })
  document.addEventListener('select', selected, { capture: true, signal })
  for (const name of ['focusin', 'focusout']) document.addEventListener(name, () => { if (!clickFrame) reset() }, { capture: true, signal })
  for (const name of ['paste', 'cut']) document.addEventListener(name, reset, { capture: true, signal })
  document.addEventListener('keydown', event => {
    if (clickFrame || clicking || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey ||
        /^(Arrow|Home$|End$|Page|Enter$|Tab$|Escape$)/.test(event.key)) reset()
  }, { capture: true, signal })
  document.addEventListener('compositionstart', event => { composing = fieldAt(event.target); committed = null; reset() }, { capture: true, signal })
  document.addEventListener('compositionend', event => { committed = fieldAt(event.target); composing = null; reset() }, { capture: true, signal })
  window.addEventListener('blur', reset, { signal })
  for (const name of ['resize', 'scroll']) window.addEventListener(name, reset, { capture: true, signal })
  document.addEventListener('visibilitychange', reset, { signal })
  document.fonts.addEventListener('loadingdone', reset, { signal })
  reduce.addEventListener('change', reset, { signal })
  const preference = new MutationObserver(reset)
  preference.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] })
  return () => { events.abort(); preference.disconnect(); reset(); probe?.remove(); overlay.remove() }
}

export function useFieldCaretMotion(enabled: boolean) {
  useLayoutEffect(() => enabled ? installFieldCaretMotion() : undefined, [enabled])
}
