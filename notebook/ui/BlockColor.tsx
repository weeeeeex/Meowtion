import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Block } from '@blocknote/core'
import { SideMenuExtension } from '@blocknote/core/extensions'
import {
  BlockColorsItem, DragHandleMenu, RemoveBlockItem, SideMenu, SideMenuController,
  useBlockNoteEditor, useComponentsContext, useDictionary, useEditorState, useExtensionState,
} from '@blocknote/react'
import { Menu } from '@mantine/core'
import { CaretLeft, CaretRight, Check, Eraser, PaintBucket } from '@phosphor-icons/react'
import './BlockColor.css'

const tones = ['gray', 'brown', 'red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink'] as const
const types = new Set(['paragraph', 'heading', 'bulletListItem', 'numberedListItem', 'checkListItem'])
type Target = { id: string; color: string }

function target(block?: Block): Target | undefined {
  if (!block || !types.has(block.type) || !('backgroundColor' in block.props)) return
  return { id: block.id, color: block.props.backgroundColor.replace(/grey$/, 'gray') }
}

function ColorRow({ outline, current, apply }: {
  outline: boolean; current?: string; apply: (color: string) => void
}) {
  const caption = outline ? 'Outline' : 'Fill'
  const [preview, setPreview] = useState('')
  return <div className="editor-color-row" role="group" aria-label={caption}>
    <div className="editor-color-label">{caption}<span aria-hidden>{preview}</span></div>
    <div className="editor-color-swatches" onMouseLeave={() => setPreview('')}>
      {tones.map(tone => {
        const value = outline ? `outline-${tone}` : tone
        const name = tone === 'gray' ? 'Grey' : tone[0].toUpperCase() + tone.slice(1)
        const label = `${name} ${caption.toLowerCase()}`
        return <Menu.Item key={tone} className="editor-color-option" data-color={value}
          aria-label={label} aria-current={current === value} title={label}
          onMouseEnter={() => setPreview(name)} onFocus={() => setPreview(name)} onBlur={() => setPreview('')}
          onClick={() => apply(value)}>
          <span className="editor-color-sample" data-tone={tone} data-outline={outline}>
            {current === value && <Check size={14} weight="bold" aria-hidden />}
          </span>
        </Menu.Item>
      })}
    </div>
  </div>
}

function Palette({ targets, back }: { targets: Target[]; back?: () => void }) {
  const editor = useBlockNoteEditor()
  const panel = useRef<HTMLDivElement>(null)
  const current = targets.every(t => t.color === targets[0].color) ? targets[0].color : undefined
  useLayoutEffect(() => {
    const root = panel.current!
    const item = root.querySelector<HTMLButtonElement>('[aria-current=true]') ??
      root.querySelector<HTMLButtonElement>('[data-color]')
    item?.focus({ preventScroll: true })
  }, [])

  function apply(backgroundColor: string) {
    // A single undo restores every selected block. Leave text, links, children
    // and unrelated properties (including heading level / checked) untouched.
    editor.transact(() => {
      for (const { id } of targets) {
        const block = target(editor.getBlock(id))
        if (block && block.color !== backgroundColor) editor.updateBlock(id, { props: { backgroundColor } })
      }
    })
    // Let Mantine release the menu focus trap before restoring the selection.
    requestAnimationFrame(() => {
      if (editor.domElement?.isConnected && (document.activeElement === document.body ||
        document.activeElement?.closest('.bn-container') === editor.domElement.closest('.bn-container'))) editor.focus()
    })
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (!event.key.startsWith('Arrow') && !['Home', 'End'].includes(event.key)) return
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
    const index = buttons.indexOf(event.target as HTMLButtonElement)
    if (index === -1) return
    const first = buttons.findIndex(button => button.classList.contains('editor-color-option'))
    if (first === -1) return
    const cols = getComputedStyle(buttons[first].parentElement!).gridTemplateColumns.split(' ').length
    event.preventDefault()
    event.stopPropagation()
    let next = index
    switch (event.key) {
      case 'Home': next = 0; break
      case 'End': next = buttons.length - 1; break
      case 'ArrowRight': next++; break
      case 'ArrowLeft':
        if (back && !index) return back()
        next--
        break
      case 'ArrowDown':
      case 'ArrowUp': {
        // Treat the two swatch grids as separate rows even when each wraps.
        const down = event.key === 'ArrowDown'
        const rows = Math.ceil(tones.length / cols)
        const lastRow = first + tones.length * 2 - (tones.length % cols || cols)
        if (index < first) next = down ? first : lastRow
        else {
          const group = Math.floor((index - first) / tones.length)
          const offset = (index - first) % tones.length
          const row = group * rows + Math.floor(offset / cols) + (down ? 1 : -1)
          next = row < 0 || row >= 2 * rows ? first - 1 :
            first + Math.floor(row / rows) * tones.length + Math.min(tones.length - 1, (row % rows) * cols + offset % cols)
        }
        break
      }
    }
    buttons[(next + buttons.length) % buttons.length].focus()
  }

  return <div ref={panel} className="editor-color-palette" role="group" aria-label="Block color"
    onKeyDownCapture={navigate}>
    <div className="editor-color-header">
      {back ? <Menu.Item className="editor-color-back" aria-label="Back to block actions"
        closeMenuOnClick={false} onClick={back} leftSection={<CaretLeft size={13} />}>Block color</Menu.Item>
        : <span>Block color</span>}
      <Menu.Item className="editor-color-reset" data-color="default" aria-label="None"
        aria-current={current === 'default'} leftSection={<Eraser size={15} />}
        onClick={() => apply('default')}>None</Menu.Item>
    </div>
    <ColorRow outline={false} current={current} apply={apply} />
    <ColorRow outline current={current} apply={apply} />
  </div>
}

export function BlockColorButton() {
  const editor = useBlockNoteEditor()
  const components = useComponentsContext()!
  const targets = useEditorState({
    editor,
    selector: () => (editor.getSelection()?.blocks ?? []).flatMap(block => target(block) ?? []),
  })
  if (!editor.isEditable || !targets.length) return null
  return <Menu withinPortal={false} returnFocus={false} withInitialFocusPlaceholder={false}
    position="top" middlewares={{ flip: true, shift: true, size: true }}>
    <Menu.Target>
      <components.FormattingToolbar.Button className="bn-button editor-color-trigger"
        label="Block color" mainTooltip="Block color" icon={<PaintBucket size={18} />}
        isSelected={targets.some(t => t.color !== 'default')} />
    </Menu.Target>
    <Menu.Dropdown className="bn-menu-dropdown editor-color-dropdown">
      <Palette targets={targets} />
    </Menu.Dropdown>
  </Menu>
}

// Keep the native handle, add button, drag behavior, menu freeze and dismissal.
// Swap the menu's contents in place so the palette can fit beside a narrow page.
function HandleItems({ block }: { block: Target }) {
  const dict = useDictionary()
  const [expanded, setExpanded] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  if (expanded) return <Palette targets={[block]} back={() => {
    setExpanded(false)
    requestAnimationFrame(() => trigger.current?.focus())
  }} />
  return <>
    <Menu.Item ref={trigger} className="bn-menu-item editor-color-trigger" closeMenuOnClick={false}
      leftSection={<PaintBucket size={16} />} rightSection={<CaretRight size={13} />}
      onClick={() => setExpanded(true)} onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.key === 'ArrowRight') { event.preventDefault(); setExpanded(true) }
      }}>Block color</Menu.Item>
    <RemoveBlockItem>{dict.drag_handle.delete_menuitem}</RemoveBlockItem>
    <BlockColorsItem>{dict.drag_handle.colors_menuitem}</BlockColorsItem>
  </>
}

function HandleMenu() {
  const editor = useBlockNoteEditor()
  const id = useExtensionState(SideMenuExtension, { selector: state => state?.block?.id })
  const block = id && target(editor.getBlock(id))
  if (!block || !editor.isEditable) return <DragHandleMenu />
  return <DragHandleMenu><HandleItems key={block.id} block={block} /></DragHandleMenu>
}

function SideControls() {
  return <SideMenu dragHandleMenu={HandleMenu} />
}

export function BlockSideMenu() {
  return <SideMenuController sideMenu={SideControls} />
}
