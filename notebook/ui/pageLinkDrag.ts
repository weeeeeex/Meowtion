import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react'
import type { Page } from './types'
import { attachPages, pageForHref } from './pageReferences'

// Editable links otherwise turn a mouse drag into a text selection in WebView2.
// Keep a click as navigation and copy a held page reference on release over chat.
export function usePageLinkDrag(pages: Page[], file: string) {
  const cancel = useRef<(() => void) | null>(null)
  const skipClick = useRef(false)
  useEffect(() => () => cancel.current?.(), [pages, file])

  function press(event: ReactPointerEvent<HTMLElement>) {
    if (event.button === 0 && event.isPrimary) skipClick.current = false
    if (event.button !== 0 || !event.isPrimary || event.pointerType === 'touch' || event.shiftKey || event.ctrlKey || event.metaKey || cancel.current) return
    const anchor = (event.target as Element).closest<HTMLAnchorElement>('.bn-editor a[href]')
    const page = anchor && pageForHref(anchor.getAttribute('href')!, pages, file)
    if (!anchor || !page) return
    event.preventDefault()
    event.stopPropagation()
    window.getSelection()?.removeAllRanges()
    const { pointerId, clientX: startX, clientY: startY } = event
    const listeners = new AbortController()
    const options = { signal: listeners.signal, capture: true }
    let active = false
    let preview: HTMLDivElement | undefined
    anchor.setPointerCapture(pointerId)

    const chatAt = (x: number, y: number) => {
      const chat = document.elementFromPoint(x, y)?.closest<HTMLElement>('.nc-chat')
      return chat && !chat.closest('[inert]') ? chat : null
    }
    const stop = () => {
      cancel.current = null
      listeners.abort()
      preview?.remove()
      document.querySelector('.nc-chat')?.removeAttribute('data-page-drop')
      if (anchor.hasPointerCapture(pointerId)) anchor.releasePointerCapture(pointerId)
    }
    cancel.current = stop
    window.addEventListener('pointermove', moved => {
      if (moved.pointerId !== pointerId) return
      if (!(moved.buttons & 1)) return stop()
      if (!active && Math.hypot(moved.clientX - startX, moved.clientY - startY) < 5) return
      moved.preventDefault()
      if (!active) {
        active = true
        skipClick.current = true
        preview = document.createElement('div')
        preview.className = 'editor-page-drag'
        preview.textContent = page.title
        preview.setAttribute('aria-hidden', 'true')
        document.body.append(preview)
      }
      preview!.style.transform = `translate(${moved.clientX + 12}px, ${moved.clientY + 10}px)`
      document.querySelector('.nc-chat')?.toggleAttribute('data-page-drop', !!chatAt(moved.clientX, moved.clientY))
    }, options)
    window.addEventListener('pointerup', released => {
      if (released.pointerId !== pointerId) return
      const destination = active && chatAt(released.clientX, released.clientY)
      stop()
      if (destination) attachPages([page.file])
      // The compatibility click follows pointerup in the same browser task.
      if (active) window.setTimeout(() => { skipClick.current = false }, 0)
    }, options)
    window.addEventListener('keydown', key => {
      if (key.key !== 'Escape') return
      key.preventDefault()
      stop()
    }, options)
    window.addEventListener('blur', stop, { signal: listeners.signal })
    anchor.addEventListener('lostpointercapture', stop, options)
    anchor.addEventListener('pointercancel', stop, options)
  }
  return { press, skipClick }
}
