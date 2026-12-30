import { useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { pageLink } from './PageMenu'
import type { Workspace } from './types'
import './TabMenu.css'

export type TabMenuTarget = {
  index: number
  file: string
  trigger: HTMLButtonElement
  x: number
  y: number
}

type Action = 'copy' | Parameters<Workspace['tabAction']>[1]
type Props = { w: Workspace; target: TabMenuTarget; dismiss: () => void }

export default function TabMenu({ w, target, dismiss }: Props) {
  const menu = useRef<HTMLDivElement>(null)
  const { index, trigger } = target
  const page = w.tabs[index]
  const canCloseLeft = index > w.pinnedCount
  const canCloseRight = Math.max(index + 1, w.pinnedCount) < w.tabs.length

  // A workspace shortcut can replace a tab while its menu is open.
  useLayoutEffect(() => {
    if (page?.file !== target.file) dismiss()
  }, [page, target, dismiss])

  useLayoutEffect(() => {
    const el = menu.current!
    // Layout dimensions exclude the scale applied by the shared menu animation.
    el.style.left = `${Math.max(6, Math.min(target.x, innerWidth - el.offsetWidth - 6))}px`
    el.style.top = `${Math.max(6, Math.min(target.y, innerHeight - el.offsetHeight - 6))}px`
    el.querySelector('button')?.focus({ preventScroll: true })

    const listeners = new AbortController()
    const { signal } = listeners
    function outside(event: Event) {
      if (!el.contains(event.target as Node)) dismiss()
    }
    document.addEventListener('pointerdown', outside, { capture: true, signal })
    document.addEventListener('focusin', outside, { capture: true, signal })
    const strip = trigger.closest('.shell-tabs')
    if (strip) {
      const left = strip.scrollLeft
      strip.addEventListener('scroll', () => {
        if (Math.abs(strip.scrollLeft - left) > 1) dismiss()
      }, { signal })
    }
    window.addEventListener('resize', dismiss, { signal })
    window.addEventListener('blur', dismiss, { signal })
    return () => listeners.abort()
  }, [target, dismiss])

  function restoreFocus() {
    dismiss()
    trigger.focus({ preventScroll: true })
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    switch (event.key) {
      case 'Tab':
      case 'Escape': restoreFocus(); break
      case 'Home': items[0].focus(); break
      case 'End': items.at(-1)?.focus(); break
      case 'ArrowDown': items[(at + 1) % items.length].focus(); break
      case 'ArrowUp': items[(at + items.length - 1) % items.length].focus(); break
      default:
        if (event.ctrlKey || event.metaKey) dismiss()
        return
    }
    if (event.key !== 'Tab') event.preventDefault()
    event.stopPropagation()
  }

  async function run(action: Action) {
    restoreFocus()
    if (action !== 'copy') {
      w.tabAction(index, action)
      return
    }
    try {
      await navigator.clipboard.writeText(pageLink(page))
      w.notify('Link copied')
    } catch {
      w.notify("Couldn't copy to the clipboard")
    }
  }

  function item(action: Action, label: string, disabled = false) {
    return <button type="button" role="menuitem" tabIndex={-1} disabled={disabled}
      onClick={() => void run(action)}>{label}</button>
  }

  return createPortal(
    <div ref={menu} className="shell-tab-menu" role="menu" aria-label="Tab actions"
      onKeyDown={keyDown} onMouseDown={event => {
        // Keep keyboard focus in the menu even on the separator and padding.
        event.preventDefault()
        event.stopPropagation()
      }}>
      {item('copy', 'Copy link')}
      {item('duplicate', 'Duplicate tab')}
      {item('pin', index < w.pinnedCount ? 'Unpin tab' : 'Pin tab')}
      <hr />
      {item('close', 'Close tab')}
      {item('others', 'Close other tabs', !canCloseLeft && !canCloseRight)}
      {item('left', 'Close tabs to the left', !canCloseLeft)}
      {item('right', 'Close tabs to the right', !canCloseRight)}
      {item('reopen', 'Reopen last closed tab', !w.canReopenTab)}
    </div>,
    document.body,
  )
}
