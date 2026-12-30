import { useEffect, useEffectEvent, useLayoutEffect, type RefObject } from 'react'
import type { Workspace } from './types'

export function useHistoryButtons(w: Workspace) {
  const navigate = useEffectEvent((button: number) => {
    if (w.searchOpen || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return
    if (button === 3 && w.canBack) w.back()
    if (button === 4 && w.canForward) w.forward()
  })

  useEffect(() => {
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    let pressed = -1
    let last = { button: -1, key: false, time: 0 }
    function dispatch(button: number, key: boolean, time: number) {
      // Some drivers also emit BrowserBack/Forward for a mouse gesture. Only
      // coalesce across sources, so two real presses can still be very quick.
      if (button === last.button && key !== last.key && time - last.time < 100) return
      last = { button, key, time }
      navigate(button)
    }
    function mouse(event: MouseEvent) {
      const { button, type, timeStamp } = event
      if (button !== 3 && button !== 4) return
      event.preventDefault()
      if (type === 'mousedown') {
        pressed = button
        dispatch(button, false, timeStamp)
      } else if (type === 'mouseup') {
        if (pressed !== button) dispatch(button, false, timeStamp)
        pressed = -1
        last = { button, key: false, time: timeStamp }
      } else {
        if (pressed !== button && (last.button !== button || timeStamp - last.time >= 100)) {
          // Some WebViews deliver only auxclick for extended buttons.
          dispatch(button, false, timeStamp)
        }
        pressed = -1
      }
    }
    function key(event: KeyboardEvent) {
      const code = event.key === 'BrowserBack' || event.key === 'BrowserForward' ? event.key : event.code
      if (code !== 'BrowserBack' && code !== 'BrowserForward') return
      if (event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      const button = code === 'BrowserBack' ? 3 : 4
      if (!event.repeat && button !== pressed) dispatch(button, true, event.timeStamp)
    }
    window.addEventListener('mousedown', mouse, options)
    window.addEventListener('mouseup', mouse, options)
    window.addEventListener('auxclick', mouse, options)
    window.addEventListener('keydown', key, options)
    // A page switch can blur the editor between press and release. Only a
    // real window blur should clear the in-progress side-button gesture.
    window.addEventListener('blur', () => { pressed = -1 }, { signal: controller.signal })
    return () => controller.abort()
  }, [])
}

function isWheelStep(event: WheelEvent) {
  if (event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return true
  const pixels = Math.abs(event.deltaY)
  // Windows typically reports 100 CSS px or 120 legacy units per notch.
  // Precision touchpads often report legacy units at 3x their pixel delta.
  const units = Math.abs((event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY ?? 0)
  if (pixels < 48 || units === pixels * 3) return false
  return (units > 0 && units % 120 === 0) || pixels % 100 === 0 || pixels % 120 === 0
}

type Travel = { pane: HTMLElement; axis: 'scrollLeft' | 'scrollTop'; position: number; target: number; time: number }

// Keep the non-passive listener local to the four panes. A precision gesture,
// scrollbar drag, key press or other scroll writer immediately takes control.
export function useWheelMotion(root: RefObject<HTMLElement | null>, motion: boolean, editorKey: number) {
  useLayoutEffect(() => {
    const shell = root.current!
    const controller = new AbortController()
    const { signal } = controller
    let travel: Travel | undefined
    let frame = 0
    function stop() {
      if (frame) cancelAnimationFrame(frame)
      travel = undefined
      frame = 0
    }
    function step() {
      frame = 0
      if (!travel) return
      const { pane, axis, position, target, time } = travel
      if (!pane.isConnected || Math.abs(pane[axis] - position) > 1) return stop()
      const now = performance.now()
      const remaining = (target - position) * Math.exp(-(now - time) / 39)
      if (Math.abs(remaining) < .5) {
        pane[axis] = target
        return stop()
      }
      travel.time = now
      travel.position = target - remaining
      pane[axis] = travel.position
      frame = requestAnimationFrame(step)
    }
    function wheel(event: WheelEvent) {
      const el = event.target
      if (!event.cancelable || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        event.deltaX || !event.deltaY || !(el instanceof Element)) return stop()
      const pane = el.closest<HTMLElement>('.shell-tabs, .editor-scroll, .editor-source textarea, .nb-side-scroll, .nc-scroll')
      if (!pane || (el !== pane && el.closest('textarea, input, select, pre, .tableWrapper, .nc-table, .nc-popup, .editor-icons, [role=menu], [role=listbox]'))) return stop()
      const horizontal = pane.classList.contains('shell-tabs')
      const smooth = motion && isWheelStep(event)
      if (!horizontal && !smooth) return stop()
      const axis = horizontal ? 'scrollLeft' : 'scrollTop'
      const size = horizontal ? pane.clientWidth : pane.clientHeight
      const max = (horizontal ? pane.scrollWidth : pane.scrollHeight) - size
      if (max <= 0) return stop()
      const units = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 20 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? size : 1
      const delta = event.deltaY * units
      const position = pane[axis]
      if (travel && (travel.pane !== pane || Math.abs(travel.position - position) > 1 ||
        (travel.target - position) * delta <= 0 || !smooth)) stop()
      const target = Math.max(0, Math.min(max, (travel?.target ?? position) + delta))
      if (target === position) return stop()
      event.preventDefault()
      if (!smooth) {
        pane[axis] = target
        return
      }
      if (travel) travel.target = target
      else {
        // Cancel a browser-initiated reveal before the next frame changes
        // scrollLeft/Top and makes it look like a competing user gesture.
        pane[axis] = position
        travel = { pane, axis, position, target, time: performance.now() }
        frame = requestAnimationFrame(step)
      }
    }
    const panes = motion ? '.shell-tabs, .editor-scroll, .editor-source textarea, .nb-side, .nc-scroll' : '.shell-tabs'
    for (const pane of shell.querySelectorAll<HTMLElement>(panes)) {
      pane.addEventListener('wheel', wheel, { passive: false, signal })
    }
    window.addEventListener('pointerdown', stop, { capture: true, passive: true, signal })
    window.addEventListener('keydown', stop, { capture: true, signal })
    window.addEventListener('blur', stop, { signal })
    return () => { stop(); controller.abort() }
  }, [root, motion, editorKey])
}
