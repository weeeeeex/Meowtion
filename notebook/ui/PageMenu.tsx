import { useRef, useState, type KeyboardEvent } from 'react'
import {
  Archive, ArrowSquareOut, ClipboardText, Code, Copy, LinkSimple,
  MagnifyingGlass, PencilSimple, Plus, Star, Trash, type Icon,
} from '@phosphor-icons/react'
import type { Page, Workspace } from './types'
import './PageMenu.css'

type Action = {
  label: string
  icon: Icon
  run: () => void
  disabled?: boolean
  checked?: boolean
}

export function pageLink({ title, file }: Page) {
  const label = (title || 'Untitled').replace(/[\\[\]`*_~<>]/g, '\\$&')
  // Keep the vault's pages/ prefix so the link works from any subpage.
  const href = file.split('/').map(part => encodeURIComponent(part)
    .replace(/[!'()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())).join('/')
  return `[${label}](${href})`
}

export default function PageMenu({ w, close }: { w: Workspace; close: () => void }) {
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const page = w.current
  if (!page) return null
  const { file } = page
  const favorite = w.favorites.includes(file)
  const doc = w.doc?.file === file ? w.doc : null

  async function copy(text: string, message: string) {
    try {
      await navigator.clipboard.writeText(text)
      w.notify(message)
    } catch {
      w.notify('Couldn’t copy to the clipboard')
    }
  }

  const groups: Action[][] = [
    [
      { label: 'Copy link', icon: LinkSimple, run: () => copy(pageLink(page), 'Link copied') },
      { label: 'Copy page contents', icon: ClipboardText, disabled: !doc,
        run: () => doc && copy(doc.body, 'Page contents copied') },
      { label: 'Open in new tab', icon: ArrowSquareOut, run: () => w.open(file, true) },
      { label: favorite ? 'Remove from favorites' : 'Add to favorites', icon: Star, run: () => w.favorite(file) },
    ],
    [
      { label: 'New subpage', icon: Plus, run: () => w.create(file) },
      { label: 'Rename', icon: PencilSimple, run: () => w.rename(file) },
      { label: 'Duplicate', icon: Copy, run: () => w.duplicate(file) },
    ],
    [
      { label: w.raw ? 'Return to visual editor' : 'Edit Markdown source', icon: Code, disabled: !doc, run: w.toggleRaw },
    ],
    [{ label: 'Move to Archive', icon: Archive, run: () => w.archive([file]) },
     { label: 'Move to Trash', icon: Trash, run: () => w.trash(file) }],
  ]
  const term = query.trim().toLowerCase()
  const visible = groups.map(group => group.filter(action => action.label.toLowerCase().includes(term)))
    .filter(group => group.length)

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
    const input = search.current!
    const typing = event.target === input
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
    const items = [input, ...buttons]
    const index = items.findIndex(item => item === event.target)
    const { key } = event
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      items[(index + (key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus()
    } else if (typing && key === 'Enter') buttons[0]?.click()
    else if (!typing && key === 'Home') buttons[0]?.focus()
    else if (!typing && key === 'End') buttons.at(-1)?.focus()
    else if (!typing && (key === 'Backspace' || (key.length === 1 && key !== ' '))) {
      input.focus()
      setQuery(key === 'Backspace' ? query.slice(0, -1) : query + key)
    } else return // Escape and focus leaving the popup are handled by PageActions.
    event.preventDefault()
    event.stopPropagation()
  }

  return <div className="page-menu" onKeyDown={keyDown} onClick={event => event.stopPropagation()}>
    <label className="page-menu-search">
      <MagnifyingGlass size={16} aria-hidden="true" />
      <input ref={search} autoFocus aria-label="Search actions" placeholder="Search actions"
        spellCheck={false} autoComplete="off" value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    <div className="page-menu-results">
      {visible.map(group => <div className="page-menu-group" key={group[0].label}>
        {group.map(({ label, icon: Glyph, checked, disabled, run }) => <button key={label} type="button"
          disabled={disabled} className={Glyph === Trash ? 'shell-trash' : undefined}
          role={checked === undefined ? undefined : 'switch'} aria-checked={checked}
          onClick={() => {
            if (checked === undefined) close()
            run()
          }}>
          <Glyph aria-hidden="true" weight={Glyph === Star && favorite ? 'fill' : 'regular'}
            className={Glyph === Archive ? 'na-box' : Glyph === Star && favorite ? 'page-menu-starred' : undefined} />
          {label}
          {checked !== undefined && <span className="page-menu-switch" aria-hidden="true" />}
        </button>)}
      </div>)}
      {!visible.length && <div className="page-menu-empty" role="status">No matching actions</div>}
    </div>
  </div>
}
