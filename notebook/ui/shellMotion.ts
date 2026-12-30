import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { Workspace } from './types'
import { useWheelMotion } from './shellInput'

const preference = matchMedia('(prefers-reduced-motion: reduce)')
function subscribe(change: () => void) {
  preference.addEventListener('change', change)
  return () => preference.removeEventListener('change', change)
}

const easing = 'cubic-bezier(.22,.8,.26,1)'

// Keep the old label out of layout, hit testing and the accessibility tree.
// Both faces travel one button height, so even tall icons never overlap.
function rollTab(previous: HTMLElement, active: HTMLElement) {
  const old = previous.querySelector<HTMLElement>('.shell-tab-face:not([aria-hidden])')
  const face = active.querySelector<HTMLElement>('.shell-tab-face')
  if (!old || !face) return
  const outgoing = old.cloneNode(true) as HTMLElement
  outgoing.setAttribute('aria-hidden', 'true')
  face.after(outgoing)
  const timing = { duration: 220, easing }
  const leave = outgoing.animate([
    { transform: 'none', opacity: 1 }, { transform: 'translateY(-100%)', opacity: 0 },
  ], { ...timing, fill: 'forwards' })
  const enter = face.animate([
    { transform: 'translateY(100%)', opacity: 0 }, { transform: 'none', opacity: 1 },
  ], timing)
  const clear = () => {
    outgoing.remove()
    leave.onfinish = leave.oncancel = null
    leave.cancel()
  }
  leave.onfinish = leave.oncancel = clear
  return () => {
    leave.cancel()
    enter.cancel()
    clear()
  }
}

// The selection background glides between tabs in strip-local coordinates.
function layoutShell(shell: HTMLElement, motion: boolean) {
  const tabs = shell.querySelector<HTMLElement>('.shell-tabs')!
  const marker = tabs.querySelector<HTMLElement>('.shell-selection')!
  let lastActive: HTMLElement | null = null
  let lastLabel: HTMLElement | null = null
  let lastWidth = 0
  let markerX = 0, markerWidth = -1
  let glide: Animation | undefined
  let fade: Animation | undefined
  let stopRoll: (() => void) | undefined
  let previous: { node: HTMLElement; width: number }[] = []
  const exits = new Map<Animation, HTMLElement>()

  function clearExits() {
    for (const [effect, node] of exits) {
      effect.onfinish = effect.oncancel = null
      observer.unobserve(node)
      effect.cancel()
      node.remove()
    }
    exits.clear()
  }

  // The logical close commits immediately. Only a non-interactive label
  // remains to ease the gap shut, including when the last tab closes.
  function closeGaps(indices: number[], remaining: HTMLElement[]) {
    let removed = 0
    for (const index of indices) {
      const next = remaining[index - removed++] ?? null
      const slot = previous[index]
      if (!slot?.width) continue
      const exit = document.createElement('span')
      exit.className = 'shell-tab-exit'
      exit.setAttribute('aria-hidden', 'true')
      exit.inert = true
      exit.dataset.current = String(slot.node === lastActive)
      const label = slot.node.querySelector<HTMLElement>('.shell-tab-face')?.cloneNode(true) as HTMLElement | undefined
      if (label) {
        label.style.width = `${slot.width}px`
        exit.append(label)
      }
      tabs.insertBefore(exit, next)
      observer.observe(exit)
      const shrink = exit.animate([
        { width: `${slot.width}px`, marginRight: '0px', opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'translateY(-5px) scale(.94)', offset: .78 },
        { width: '0px', marginRight: '-3px', opacity: 0, transform: 'translateY(-5px) scale(.94)' },
      ], { duration: 175, easing: 'cubic-bezier(.32,.08,.22,1)', fill: 'both' })
      exits.set(shrink, exit)
      shrink.onfinish = shrink.oncancel = () => {
        observer.unobserve(exit)
        exits.delete(shrink)
        exit.remove()
        if (shell.isConnected) update(false)
      }
    }
  }

  function update(changed: boolean, change?: Workspace['tabChange']) {
    const replacement = change?.kind === 'replace'
    const active = tabs.querySelector<HTMLElement>('.shell-tab[data-current=true]')
    const selectionChanged = active !== lastActive
    const animate = motion && changed && !!lastActive && typeof marker.animate === 'function'
    if (selectionChanged) {
      stopRoll?.()
      stopRoll = undefined
    }
    const slots = Array.from(tabs.querySelectorAll<HTMLElement>('.shell-tab'))
    if (changed && change?.kind !== 'close' && exits.size) clearExits()
    if (motion && change?.kind === 'close') closeGaps(change.removed, slots)
    if (animate && replacement && active && lastActive) stopRoll = rollTab(lastActive, active)
    previous = slots.map(node => ({ node, width: node.getBoundingClientRect().width }))
    // Integer offsetLeft + offsetWidth can extend one pixel past the last
    // tab during a collapse. That scroll would dismiss an open tab menu.
    const strip = tabs.getBoundingClientRect()
    const rect = active?.getBoundingClientRect()
    const width = strip.width
    const left = tabs.scrollLeft
    const x = rect ? rect.left - strip.left + left : 0
    const tabWidth = rect?.width ?? 0
    const reveal = active && (selectionChanged || lastWidth !== width || changed)
    const move = x < left - .5 ? x : x + tabWidth > left + width + .5 ? x + tabWidth - width : left

    // The style serializer rounds fractional coordinates. Comparing CSS strings
    // here would let the newly observed tab cancel its own glide after one frame.
    const moved = Math.abs(x - markerX) > .025
    const resized = Math.abs(tabWidth - markerWidth) > .025
    if (selectionChanged || moved || resized) {
      // Both tab clicks and ordinary sidebar opens select the same existing
      // slot. Start an interrupted trip exactly where the marker is painted.
      const slide = animate && selectionChanged && !change && !exits.size && tabWidth && markerWidth > 0
      const dx = slide ? marker.getBoundingClientRect().left - rect!.left : 0
      glide?.cancel()
      glide = undefined
      markerX = x
      marker.style.left = `${x}px`
      if (resized) {
        markerWidth = tabWidth
        marker.style.width = `${tabWidth}px`
      }
      if (Math.abs(dx) >= .5) {
        glide = marker.animate([
          { transform: `translateX(${dx}px)` }, { transform: 'translateX(0px)' },
        ], { duration: 235, easing: 'cubic-bezier(.25,.65,.28,1)' })
      }
    }
    if (changed) {
      const label = shell.querySelector<HTMLElement>('.shell-current .shell-label')
      if (animate && lastLabel && label && label !== lastLabel) {
        fade?.cancel()
        fade = label.animate([{ opacity: .68 }, { opacity: 1 }], { duration: 120, easing })
      }
      lastLabel = label
    }
    // A new tab may already be visible halfway through an earlier reveal.
    // Explicitly stop the old scroll in that case, too.
    if (reveal && (selectionChanged || Math.abs(move - left) >= 1)) {
      const smooth = animate && selectionChanged && !change && Math.abs(move - left) >= 1
      tabs.scrollTo({ left: move, behavior: smooth ? 'smooth' : 'instant' })
    }
    if (selectionChanged) {
      if (lastActive) observer.unobserve(lastActive)
      if (active) observer.observe(active)
      lastActive = active
    }
    lastWidth = width
  }

  const observer = new ResizeObserver(() => update(false))
  function resize() {
    if (exits.size) { clearExits(); update(false) }
  }
  window.addEventListener('resize', resize)
  observer.observe(tabs)
  return {
    update,
    dispose() {
      window.removeEventListener('resize', resize)
      observer.disconnect()
      clearExits()
      stopRoll?.()
      glide?.cancel()
      fade?.cancel()
    },
  }
}

export function useShellMotion(w: Workspace) {
  const root = useRef<HTMLDivElement>(null)
  const layout = useRef<ReturnType<typeof layoutShell> | null>(null)
  const lastChange = useRef(w.tabChange)
  const reduced = useSyncExternalStore(subscribe, () => preference.matches)
  const motion = w.settings.motion && !reduced
  useWheelMotion(root, motion, w.editorKey)
  useLayoutEffect(() => {
    // Narrow windows can close restored panels during the first layout.
    const shell = root.current!
    const frame = requestAnimationFrame(() => { shell.dataset.ready = '' })
    return () => cancelAnimationFrame(frame)
  }, [])
  useLayoutEffect(() => {
    const current = layoutShell(root.current!, motion)
    layout.current = current
    return () => current.dispose()
  }, [motion])
  useLayoutEffect(() => {
    layout.current?.update(true, w.tabChange !== lastChange.current ? w.tabChange : undefined)
    lastChange.current = w.tabChange
  }, [motion, w.tabChange, w.editorKey, w.current?.file, w.current?.icon, w.current?.title, w.activeTab, w.tabs.length, w.pinnedCount,
    w.sidebar, w.ai, w.floatingChat, w.fullChat, w.settings.centered, w.settings.launcher, w.settings.showEdited])
  return root
}
