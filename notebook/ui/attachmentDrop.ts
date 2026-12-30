import type { BlockNoteEditor, PartialBlock } from '@blocknote/core'
import type { DragEvent as ReactDragEvent } from 'react'
import type { Workspace } from './types'
import { rpc } from './bridge'

const images = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i
const downloadable = /\.(?:pdf|docx?|pptx?|xlsx?|txt|md|csv|zip|epub|odt|mp4|m4a|mp3|wav|ogg|webm|json)$/i
const imageTypes: Record<string,string> = {
  'image/png':'png', 'image/jpeg':'jpg', 'image/gif':'gif', 'image/webp':'webp',
  'image/avif':'avif', 'image/bmp':'bmp', 'image/x-icon':'ico',
}
type Source = { file: File } | { url: string; name: string }

// Read all formats while the drop data store is still accessible. Browser
// image drags often include a link to a different page AND the actual file.
function sources(dt: DataTransfer): Source[] {
  if (dt.types.includes('blocknote/html')) return []
  const files = Array.from(dt.files).filter(f => f.size)
  if (files.length) return files.map(file => ({ file }))
  const fragment = document.createElement('template')
  fragment.innerHTML = dt.getData('text/html')
  const image = fragment.content.querySelector('img[src]')
  const link = fragment.content.querySelector('a[href]')
  const download = dt.getData('DownloadURL').match(/^[^:]+:([^:]*):(.+)$/i)
  const uri = dt.getData('text/uri-list').split(/\r?\n/).find(v => v && !v.startsWith('#'))
  const src = image?.getAttribute('src')?.trim()
  const raw = [src, download?.[2], uri, link?.getAttribute('href'), dt.getData('text/plain').trim()]
    .find(v => v && /^(https?:\/\/|data:)/i.test(v))
  if (!raw) {
    if (image || dt.files.length || /^(blob:|file:)/i.test(uri ?? '')) {
      throw Error('The browser didn’t share a file. Save it first, then drag it here.')
    }
    return []
  }
  const url = new URL(raw)
  if (url.username || url.password) throw Error('Save this file first, then drag it here.')
  if (!image && !download && !link?.hasAttribute('download') && url.protocol !== 'data:' &&
      !images.test(url.pathname) && !downloadable.test(url.pathname)) return []
  const name = download?.[1] || link?.getAttribute('download') || image?.getAttribute('alt') ||
    link?.textContent?.trim() || url.pathname.split('/').pop() || 'Attachment'
  return [{url:url.href, name:name.slice(0,140)}]
}

function safeFile(file: File) {
  let name = file.name.replace(/[\u0000-\u001f<>:"/\\|?*]/g,'_').replace(/^\.+|[ .]+$/g,'').trim() || 'Attachment'
  const ext = imageTypes[file.type]
  if (ext && !images.test(name)) name += '.' + ext
  if (name.length > 120) name = name.slice(0,90) + name.slice(-28)
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = '_' + name
  return name === file.name ? file : new File([file], name, {type:file.type})
}

function linkBlock(href: string, label: string): PartialBlock {
  return {type:'paragraph', content:[{type:'link',href,content:label.replace(/[\r\n]+/g,' ')}]}
}

async function importOne(item: Source, w: Workspace): Promise<PartialBlock> {
  let href: string
  if ('file' in item) {
    href = await w.upload(safeFile(item.file))
  } else if (item.url.startsWith('data:')) {
    const mime = item.url.slice(5).split(/[;,]/,1)[0].toLowerCase()
    const ext = imageTypes[mime] || (mime === 'application/pdf' ? 'pdf' : '')
    if (!ext || item.url.length > 45_000_000) throw Error('Save this file first, then drag it here.')
    const body = item.url.slice(item.url.indexOf(',')+1)
    const binary = /^data:[^,]*;base64,/i.test(item.url) ? atob(body) : decodeURIComponent(body)
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0))
    href = await w.upload(new File([bytes], `Attachment.${ext}`, {type:mime}))
  } else {
    try {
      href = await rpc<string>('dropAttachment', {file:w.doc!.file,url:item.url})
    } catch {
      w.notify('Saved a link. To keep a local copy, download the file and drag it here.')
      return linkBlock(item.url, item.name)
    }
  }
  const name = decodeURIComponent(href.split('/').pop()!)
  return images.test(name) ? {type:'image',props:{url:href,name}} : linkBlock(href,name)
}

// Capture before BlockNote picks text/html ahead of Files. Leave its own
// drag handles, selections, plain text, and ordinary links to the editor.
export function dropAttachments(event: ReactDragEvent<HTMLElement>, editor: BlockNoteEditor, w: Workspace) {
  if (!editor.isEditable || editor.prosemirrorView.dragging) return
  let items: Source[]
  try { items = sources(event.dataTransfer) }
  catch (error) {
    event.preventDefault()
    event.stopPropagation()
    editor.domElement?.dispatchEvent(new DragEvent('dragend'))
    w.notify(error instanceof Error ? error.message : 'Save this file first, then drag it here.')
    return
  }
  if (!items.length) return
  event.preventDefault()
  event.stopPropagation()
  // Capture owns this drop, so ProseMirror never receives the real drop event
  // and otherwise leaves its drag indicator until its five-second timeout.
  // Notify its native drop-cursor listener without forwarding transfer data.
  editor.domElement?.dispatchEvent(new DragEvent('dragend'))
  const host = event.currentTarget
  const blocks = host.querySelectorAll<HTMLElement>('.bn-editor > .bn-block-group > .bn-block-outer')
  const y = event.clientY
  const below = Array.from(blocks).find(el => {
    const box = el.getBoundingClientRect()
    return y < box.top + box.height/2
  })
  const anchor = below ?? blocks[blocks.length-1]
  const target = anchor?.dataset.id ?? anchor?.querySelector<HTMLElement>('[data-id]')?.dataset.id ?? editor.document.at(-1)!.id
  const ready = () => host.isConnected && !!editor.getBlock(target)
  if (items.some(item => 'url' in item && /^https?:/.test(item.url))) w.notify('Saving attachment…')
  void (async () => {
    const inserts: PartialBlock[] = []
    for (const item of items) {
      if (!ready()) return
      try { inserts.push(await importOne(item,w)) }
      catch { w.notify('Couldn’t copy this file. Save it to disk and try again.') }
    }
    if (!inserts.length || !ready()) return
    const block = editor.getBlock(target)!
    if (block.type === 'paragraph' && !block.content.length && !block.children.length) {
      editor.replaceBlocks([block], inserts)
    } else editor.insertBlocks(inserts, block, below ? 'before' : 'after')
  })().catch(() => w.notify('Couldn’t insert this attachment. Try dropping it again.'))
}
