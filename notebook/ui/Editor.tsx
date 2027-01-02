import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BlockNoteEditor } from '@blocknote/core'
import { filterSuggestionItems, SuggestionMenu } from '@blocknote/core/extensions'
import { BlockNoteView } from '@blocknote/mantine'
import {
  BasicTextStyleButton, BlockTypeSelect, CreateLinkButton,
  FileDeleteButton, FileRenameButton, FileReplaceButton,
  FormattingToolbar, FormattingToolbarController,
  getDefaultReactSlashMenuItems, SuggestionMenuController, useBlockNoteEditor,
  type SuggestionMenuProps, type DefaultReactSuggestionItem,
} from '@blocknote/react'
import { Code, FileText } from '@phosphor-icons/react'
import type { Page, Workspace } from './types'
import { pageForHref, writePageReferences } from './pageReferences'
import { usePageLinkDrag } from './pageLinkDrag'
import { hasImportLink, readMarkdown, relativePageHref, splitPage } from './editorMarkdown'
import { importSettingsHref } from './appLinks'
import { pageFolder } from './Mentions'
import { PageGlyph } from './PageGlyph'
import { PageIcon } from './PageIcon'
import { useTableWidths } from './tableWidths'
import { dropAttachments } from './attachmentDrop'
import '@blocknote/mantine/style.css'
import { BlockColorButton, BlockSideMenu } from './BlockColor'
import './Editor.css'

type Props = { w: Workspace }

const markdownCommands = new Set([
  'heading', 'heading_2', 'heading_3', 'heading_4', 'heading_5', 'paragraph', 'quote',
  'numbered_list', 'bullet_list', 'check_list', 'code_block', 'divider', 'table', 'image', 'emoji',
])

// BlockNote renders an empty image while the attachment is still being copied.
const pendingImage = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs='

function PageMenu({ items, selectedIndex, onItemClick, loadingState, tabCompletion }:
  SuggestionMenuProps<Page> & { tabCompletion: boolean }) {
  const editor = useBlockNoteEditor()
  const active = useRef<HTMLButtonElement>(null)
  const selected = selectedIndex === undefined ? undefined : items[selectedIndex]
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  // BlockNote owns arrows, Enter and Escape. Only intercept a plain Tab when
  // a result is selected and the user has opted in to completion.
  useEffect(() => {
    const node = editor.domElement
    if (!tabCompletion || !node || !selected || loadingState !== 'loaded') return
    const complete = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
      event.preventDefault()
      event.stopPropagation()
      onItemClick?.(selected)
    }
    node.addEventListener('keydown', complete, true)
    return () => node.removeEventListener('keydown', complete, true)
  }, [editor, tabCompletion, selected, loadingState, onItemClick])

  return <div id="bn-suggestion-menu" className="editor-references" role="listbox" aria-label="Page references">
    {items.map((page, i) => <button key={page.file} ref={i === selectedIndex ? active : undefined}
      type="button" role="option" aria-selected={i === selectedIndex} tabIndex={-1}
      id={`bn-suggestion-menu-item-${i}`} title={page.file} onClick={() => onItemClick?.(page)}>
      <span aria-hidden="true">{page.icon ? <PageGlyph icon={page.icon} size={16} /> : <FileText size={17} />}</span>
      <span>{page.title}<small>{pageFolder(page)}</small></span>
    </button>)}
    {!items.length && loadingState === 'loaded' && <div role="status">No matching pages</div>}
  </div>
}

function PageReferences({ w }: Props) {
  const editor = useBlockNoteEditor()
  const file = w.doc!.file
  const { tabCompletion } = w.settings
  const menu = useCallback((props: SuggestionMenuProps<Page>) =>
    <PageMenu {...props} tabCompletion={tabCompletion} />, [tabCompletion])
  const getPages = useCallback(async (query: string) => {
    const terms = query.trim().toLowerCase().split(/\s+/)
    const matches = w.pages.filter(page => {
      const text = `${page.title} ${page.file}`.toLowerCase()
      return terms.every(term => text.includes(term))
    })
    const active = matches.findIndex(page => page.file === file)
    if (active > 0) matches.unshift(...matches.splice(active, 1))
    return matches.slice(0, 50)
  }, [w.pages, file])
  const insertPage = useCallback((page: Page) => {
    const href = relativePageHref(file, page.file)
    editor.insertInlineContent([{ type: 'link', href, content: page.title }, ' '], { updateSelection: true })
    editor.focus()
  }, [editor, file])
  useEffect(() => {
    // The 0.46 controller registers its trigger but doesn't unregister it.
    const suggestions = editor.getExtension(SuggestionMenu)
    return () => {
      if (suggestions?.store.state?.triggerCharacter === '@' && suggestions.shown()) suggestions.closeMenu()
      suggestions?.removeTriggerCharacter('@')
    }
  }, [editor])
  return createPortal(
    <SuggestionMenuController triggerCharacter="@" getItems={getPages}
      onItemClick={insertPage} suggestionMenuComponent={menu}
      floatingUIOptions={{ useFloatingOptions: { strategy: 'fixed' }, elementProps: { className: 'editor-reference-popup' } }} />,
    document.body,
  )
}

const blockOrder=['paragraph','heading','heading_2','heading_3','check_list','bullet_list','numbered_list','quote','divider','table','code_block','image','emoji','heading_4','heading_5']
const blockNames:Record<string,string>={paragraph:'Text',check_list:'To-do list',bullet_list:'Bulleted list',numbered_list:'Numbered list',code_block:'Code'}
const blockKeys:Record<string,string>={heading:'#',heading_2:'##',heading_3:'###',heading_4:'####',heading_5:'#####',check_list:'[]',bullet_list:'-',numbered_list:'1.',quote:'>',divider:'---',code_block:'```'}
function BlocksMenu({items,selectedIndex,onItemClick,loadingState}:SuggestionMenuProps<DefaultReactSuggestionItem>){
  const active=useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{
    const row=active.current
    if(!row?.parentElement)return
    if(!selectedIndex)row.parentElement.scrollTop=0
    else row.scrollIntoView({block:'nearest'})
  },[selectedIndex])
  return <div id="bn-suggestion-menu" className="editor-references editor-blocks" role="listbox" aria-label="Insert a block">
    <div className="editor-blocks-title">Basic blocks</div>
    {items.map((item,i)=>{
      const key=String('key' in item?item.key:item.title)
      return <button type="button" key={key} id={`bn-suggestion-menu-item-${i}`} role="option" aria-selected={i===selectedIndex}
        ref={i===selectedIndex?active:undefined} tabIndex={-1} onMouseDown={e=>e.preventDefault()} onClick={()=>onItemClick?.(item)}>
        <span aria-hidden>{item.icon}</span><span>{blockNames[key]??item.title}</span><kbd>{blockKeys[key]}</kbd>
      </button>
    })}
    {!items.length&&loadingState==='loaded'&&<div role="status">No matching blocks</div>}
  </div>
}

function MarkdownFormats() {
  return <FormattingToolbar>
    <BlockTypeSelect />
    <BasicTextStyleButton basicTextStyle="bold" />
    <BasicTextStyleButton basicTextStyle="italic" />
    <BasicTextStyleButton basicTextStyle="strike" />
    <BasicTextStyleButton basicTextStyle="code" />
    <BlockColorButton />
    <CreateLinkButton />
    <FileReplaceButton /><FileRenameButton /><FileDeleteButton />
  </FormattingToolbar>
}

function Source({ w }: Props) {
  const body = w.doc!.body
  const crlf = useRef(body.includes('\r\n')).current
  return <div className="editor-source" data-centered={w.settings.centered}>
    {!w.raw && !w.archivePreview && <div className="editor-source-info" role="status"><Code size={18} />
      This page uses formatting best edited in Markdown. Your original text is intact.
    </div>}
    {hasImportLink(body) && <nav className="editor-source-actions" aria-label="Page actions">
      <a href={importSettingsHref} onClick={event => { event.preventDefault(); w.follow(importSettingsHref) }}>Import your notes</a>
    </nav>}
    <textarea aria-label="Markdown source" readOnly={!!w.archivePreview} spellCheck={false} defaultValue={body}
      onChange={event => {
        const value = event.target.value
        w.edit(crlf ? value.replace(/\n/g, '\r\n') : value)
      }} />
  </div>
}

function createPage(current: { current: Workspace }) {
  const w = current.current
  const page = splitPage(w.doc!.body, w.current?.title ?? '')
  try {
    const markdown = readMarkdown(page.body, page.eol)
    const editor = BlockNoteEditor.create({
      initialContent: markdown.blocks.length ? markdown.blocks : undefined,
      uploadFile: w.archivePreview ? undefined : file => current.current.upload(file),
      resolveFileUrl: url => !url ? Promise.resolve(pendingImage) : current.current.assetUrl(url).catch(() => {
        current.current.notify('Could not load an attachment.')
        return pendingImage
      }),
      tables: { headers: true },
      _tiptapOptions: { editorProps: {
        handleTextInput(view, from, to, text) {
          if (from !== to || !['@', '/', ':'].includes(text) || !current.current.settings.mentions) return false
          const menu = editor.getExtension(SuggestionMenu)?.store.state
          const searching = menu?.show && menu.triggerCharacter === '@'
          const pos = view.state.doc.resolve(from)
          // Keep email addresses literal and allow '/' in a page path query.
          if (searching ||
              (text === '@' && (pos.marks().some(mark => mark.type.spec.code) ||
                /[\p{L}\p{M}\p{N}_@]$/u.test(pos.parent.textBetween(0, pos.parentOffset))))) {
            view.dispatch(view.state.tr.insertText(text, from, to))
            return true
          }
          return false
        },
      } },
      domAttributes: { editor: { 'aria-label': 'Page content', role: 'textbox', 'aria-multiline': 'true', 'aria-readonly': String(!!w.archivePreview) } },
    })
    // Reject unexpected normalization before attaching any change listener.
    if (!w.archivePreview && markdown.write(editor) !== page.body) return null
    // BlockNote 0.46 retains the command key at runtime but omits it from the React type.
    const commands:DefaultReactSuggestionItem[] = getDefaultReactSlashMenuItems(editor).filter(item =>
      'key' in item && typeof item.key === 'string' && markdownCommands.has(item.key))
      .sort((a,b)=>blockOrder.indexOf('key' in a?String(a.key):'')-blockOrder.indexOf('key' in b?String(b.key):''))
      .map(item=>({...item,aliases:[...(item.aliases??[]),blockNames['key' in item?String(item.key):'']??item.title]}))
    const getItems = async (query: string) => filterSuggestionItems(commands, query)
    return { page, editor, markdown, getItems, title: page.title, body: page.body }
  } catch {
    return null
  }
}

function VisualPage({ w }: Props) {
  const current = useRef(w)
  useLayoutEffect(() => { current.current = w }, [w])
  const [model] = useState(() => createPage(current))
  const focusTitle = useRef(model?.title ?? '')
  const host = useRef<HTMLElement>(null)
  const reading=!!w.archivePreview
  const pageDrag = usePageLinkDrag(w.pages, w.doc!.file)
  useTableWidths(host,w.doc!.file,w.settings.fitTables,w.notify,reading)
  useEffect(() => {
    if (!model) return
    const enableActionLinks = () => {
      host.current?.querySelectorAll<HTMLAnchorElement>('.bn-editor a[href]').forEach(link => {
        link.draggable = true
        if (link.getAttribute('href') === importSettingsHref) {
          // A real, non-editable anchor remains a keyboard action inside the
          // editable page instead of turning Enter into a paragraph insertion.
          link.contentEditable = 'false'
          link.tabIndex = 0
        }
      })
    }
    enableActionLinks()
    return model.editor.onChange(enableActionLinks)
  }, [model])
  if (!model) return <Source w={w} />
  const { editor, page } = model

  function changeTitle(value: string) {
    if (!model || value === model.title) return
    model.title = value
    w.edit(page.join(value, model.body))
  }

  return <div className="editor-scroll" data-centered={w.settings.centered} data-fit-tables={w.settings.fitTables}
    onPointerDownCapture={pageDrag.press}
    onCopyCapture={event => {
      const selection = window.getSelection()
      if (!selection?.rangeCount || selection.isCollapsed) return
      const range = selection.getRangeAt(0)
      const fragment = range.cloneContents()
      const links = fragment.querySelectorAll<HTMLAnchorElement>('a[href]')
      const container = range.commonAncestorContainer instanceof Element ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement
      const anchor = links.length === 1 ? links[0] : container?.closest<HTMLAnchorElement>('a[href]')
      if (!anchor || selection.toString().trim() !== anchor.textContent?.trim()) return
      const page = pageForHref(anchor.getAttribute('href')!, w.pages, w.doc!.file)
      if (!page) return
      event.preventDefault()
      event.stopPropagation()
      writePageReferences(event.clipboardData, [page])
      const copy = document.createElement('a')
      copy.href = page.file.split('/').map(encodeURIComponent).join('/')
      copy.textContent = page.title
      event.clipboardData.setData('text/html', copy.outerHTML)
    }}
    onDragStartCapture={event => {
      const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]')
      if (!link) return
      const page = pageForHref(link.getAttribute('href')!, w.pages, w.doc!.file)
      if (!page) return
      // ProseMirror's default drag handler clears custom transfer formats.
      // A page reference is copied to chat rather than moved as editor text.
      event.stopPropagation()
      writePageReferences(event.dataTransfer, [page])
      event.dataTransfer.effectAllowed = 'copyLink'
    }}
    onDragOverCapture={event => {
      const formats = event.dataTransfer.types
      if (!formats.includes('blocknote/html') && formats.some(t => ['Files','text/html','text/uri-list','DownloadURL'].includes(t))) event.preventDefault()
    }}
    onDropCapture={reading ? undefined : event => dropAttachments(event,editor,w)}
    onScroll={e=>{if(w.settings.hideOnScroll&&!e.currentTarget.dataset.scrolling)e.currentTarget.dataset.scrolling='true'}} onPointerMove={e=>{if(e.currentTarget.dataset.scrolling)delete e.currentTarget.dataset.scrolling}}>
    <article className="editor-page" ref={host}>
      <header className="editor-heading">
        {reading ? <>
          {w.current?.icon && <div className="editor-icon-area"><PageGlyph icon={w.current.icon} size={78}/></div>}
          <h1 className="editor-title" dir="auto" style={{margin:0}}>{page.title || w.current?.title || 'Untitled'}</h1>
        </> : <>
        <PageIcon w={w} />
        <textarea className="editor-title" rows={1} placeholder="Untitled" aria-label="Page title"
          defaultValue={page.title} onFocus={event => { focusTitle.current = event.currentTarget.value }}
          onChange={event => {
            const input = event.currentTarget
            input.value = input.value.replace(/[\r\n]+/g, ' ')
            changeTitle(input.value)
          }} onBlur={event => {
            const input = event.currentTarget
            const next = input.value.trim() || focusTitle.current
            input.value = next
            changeTitle(next)
            if (next && next !== focusTitle.current && next !== w.current?.title) w.rename(w.doc!.file, next)
          }} onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              event.currentTarget.value = focusTitle.current
              event.currentTarget.blur()
            } else if (event.key === 'Enter') {
              event.preventDefault()
              event.currentTarget.blur()
              editor.setTextCursorPosition(editor.document[0], 'start')
              editor.focus()
            }
          }} />
        </>}
      </header>
      <BlockNoteView editable={!reading} filePanel={reading ? false : undefined} tableHandles={reading ? false : undefined}
        editor={editor} theme="dark" formattingToolbar={false} linkToolbar={false} slashMenu={false}
        sideMenu={false}
        onKeyDownCapture={event => {
          const link = (event.target as Element).closest('.bn-editor a[href]')
          if (event.key === 'Enter' && !event.nativeEvent.isComposing && link?.getAttribute('href') === importSettingsHref) {
            event.preventDefault()
            event.stopPropagation()
            w.follow(importSettingsHref)
            return
          }
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
          const menu = editor.getExtension(SuggestionMenu)
          if (menu?.store.state?.triggerCharacter !== '@' || !menu.shown()) return
          event.stopPropagation()
          event.preventDefault()
          menu.closeMenu()
        }}
        onClickCapture={event => {
          if (pageDrag.skipClick.current) { event.preventDefault(); event.stopPropagation(); return }
          if (reading && (event.target as Element).closest('input,button,select')) {
            event.preventDefault(); event.stopPropagation(); return
          }
          const link = (event.target as Element).closest('.bn-editor a[href]')
          if (!link) return
          event.preventDefault()
          event.stopPropagation()
          if (!window.getSelection()?.toString()) w.follow(link.getAttribute('href')!)
        }}
        onChange={reading ? undefined : () => {
          const next = model.markdown.write(editor)
          if (next === model.body) return
          model.body = next
          current.current.edit(page.join(model.title, next))
        }}>
        {!reading && <>
        <SuggestionMenuController triggerCharacter="/" getItems={model.getItems} suggestionMenuComponent={BlocksMenu} />
        {w.settings.mentions && <PageReferences w={w} />}
        <FormattingToolbarController formattingToolbar={MarkdownFormats} />
        {!w.settings.quietEditor && <BlockSideMenu />}
        </>}
      </BlockNoteView>
    </article>
  </div>
}

export default function Editor({ w }: Props) {
  if (!w.doc) return null // The shell owns the loading and no-page states.
  return w.raw ? <Source key={w.editorKey} w={w} /> : <VisualPage key={w.editorKey} w={w} />
}
