import { useId, useLayoutEffect } from 'react'
import './tooltips.css'

// The shell also renders controls in body portals and native dialogs. Keep a
// single tooltip for all of them; do not rewrite document or link metadata.
const content = 'a, [role=link], [contenteditable], .bn-editor, .cm-editor, .editor-source, [role=tooltip]'
const excluded = `svg, ${content}`
const controls = 'button, input, label, [role], span, small, strong, code, time, .nf-prompt div'
const shortcut = / \(((?:(?:Ctrl|Shift|Alt)\+)+(?:[A-Z]|Enter)|Esc|Enter)\)$/

function adopt(node: Element) {
  if (!(node instanceof HTMLElement) || !node.title || !node.matches(controls) || node.closest(excluded)) return
  node.dataset.tooltip = node.title
  // Empty titles suppress both the native bubble and inherited ancestor titles.
  // Keep the attribute so React removing an optional title is observable too.
  node.title = ''
}

function scan(node: Element) {
  if (node.closest(excluded)) return
  adopt(node)
  if (node.childElementCount) node.querySelectorAll('[title]').forEach(adopt)
}

function owner(target: EventTarget | null) {
  if (!(target instanceof Element) || target.closest(content)) return null
  if (target.closest('svg')?.querySelector('title')) return null
  return target.closest<HTMLElement>('[data-tooltip]')
}

function place(tip: HTMLElement, anchor: HTMLElement) {
  const box = anchor.getBoundingClientRect()
  const { width, height } = tip.getBoundingClientRect()
  const gap = 7, pad = 8
  const clamp = (n: number, max: number) => Math.round(Math.max(pad, Math.min(n, max - pad)))
  const tall = box.height > innerHeight / 2
  const above = box.bottom + gap + height > innerHeight - pad && box.top > innerHeight - box.bottom
  const x = tall ? (box.right + gap + width <= innerWidth - pad ? box.right + gap : box.left - gap - width)
    : box.left + (box.width - width) / 2
  const y = tall ? box.top + (box.height - height) / 2 : above ? box.top - gap - height : box.bottom + gap
  tip.style.left = `${clamp(x, innerWidth - width)}px`
  tip.style.top = `${clamp(y, innerHeight - height)}px`
}

export function useTooltips() {
  const id = useId()
  useLayoutEffect(() => {
    const tip = document.createElement('div')
    tip.className = 'nf-tooltip'
    tip.id = id
    tip.role = 'tooltip'
    tip.popover = 'manual'
    const label = document.createElement('span')
    label.dir = 'auto'
    const key = document.createElement('kbd')
    tip.append(label, key)

    let anchor: HTMLElement | null = null
    let timer = 0, warmUntil = 0
    let keyboard = false
    const resize = new ResizeObserver(() => {
      if (!anchor?.getClientRects().length) hide()
      else place(tip, anchor)
    })
    function hide() {
      if (!anchor) return
      clearTimeout(timer)
      resize.disconnect()
      if (anchor.getAttribute('aria-describedby') === id) anchor.removeAttribute('aria-describedby')
      tip.remove()
      anchor = null
    }
    function show() {
      const text = anchor?.dataset.tooltip
      if (!anchor || !text || !anchor.isConnected || !anchor.getClientRects().length || anchor.closest('[inert], [hidden]')) return hide()
      const keys = anchor instanceof HTMLButtonElement && text.match(shortcut)
      label.textContent = keys ? text.slice(0, keys.index) : text
      key.textContent = keys ? keys[1] : ''
      if (!tip.isConnected) {
        // Keep the accessible description within the modal's non-inert subtree.
        const parent = anchor.closest('dialog[open]') ?? document.body
        parent.append(tip)
        tip.showPopover()
        resize.observe(anchor)
        resize.observe(tip)
      }
      if (!anchor.hasAttribute('aria-describedby') && !anchor.hasAttribute('aria-description') &&
          text !== (anchor.getAttribute('aria-label') ?? anchor.textContent?.trim())) anchor.setAttribute('aria-describedby', id)
      place(tip, anchor)
    }
    function enter(next: HTMLElement, focus: boolean) {
      if (next === anchor && (!focus || keyboard)) return
      hide()
      keyboard = focus
      anchor = next
      if (focus) show()
      else timer = window.setTimeout(show, performance.now() < warmUntil ? 60 : 440)
    }

    scan(document.body)
    const changes = new MutationObserver(records => {
      // A React commit may change a title several times, including on a newly
      // mounted control. Read each final value once before scanning additions.
      const updated = new Set<HTMLElement>()
      for (const record of records) {
        if (record.type === 'attributes' && record.target instanceof HTMLElement) updated.add(record.target)
      }
      for (const node of updated) {
        if (node.title) adopt(node)
        else if (node.matches(controls) && !node.closest(excluded)) delete node.dataset.tooltip
      }
      for (const record of records) {
        for (const node of record.addedNodes) if (node instanceof HTMLElement) scan(node)
      }
      // Ignore the empty titles written by adopt() in this batch.
      changes.takeRecords()
      if (anchor && (!anchor.isConnected || !anchor.dataset.tooltip)) hide()
      else if (anchor && updated.has(anchor) && tip.isConnected) show()
    })
    changes.observe(document.body, { subtree: true, childList: true, attributeFilter: ['title'] })

    const listeners = new AbortController()
    const capture = { capture: true, signal: listeners.signal }
    document.addEventListener('pointerover', event => {
      if (event.pointerType === 'touch' || event.buttons) return
      const next = owner(event.target)
      if (next && next !== owner(event.relatedTarget)) enter(next, false)
    }, capture)
    document.addEventListener('pointerout', event => {
      if (!keyboard && anchor && owner(event.relatedTarget) !== anchor) {
        if (tip.isConnected) warmUntil = performance.now() + 350
        hide()
      }
    }, capture)
    document.addEventListener('focusin', event => {
      const target = event.target
      hide()
      if (!(target instanceof Element) || !target.matches(':focus-visible')) return
      // A portal can focus a newly inserted button before the observer runs.
      queueMicrotask(() => {
        const next = owner(target)
        if (next && !listeners.signal.aborted && document.activeElement === target) enter(next, true)
      })
    }, capture)
    document.addEventListener('focusout', hide, capture)
    for (const event of ['keydown', 'pointerdown', 'pointercancel', 'click', 'scroll', 'visibilitychange']) {
      document.addEventListener(event, hide, capture)
    }
    window.addEventListener('blur', hide, { signal: listeners.signal })
    window.addEventListener('resize', hide, { signal: listeners.signal })
    return () => {
      listeners.abort()
      changes.disconnect()
      hide()
      document.querySelectorAll<HTMLElement>('[data-tooltip][title=""]').forEach(node => {
        node.title = node.dataset.tooltip!
        delete node.dataset.tooltip
      })
    }
  }, [id])
}
