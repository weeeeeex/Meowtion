import { useLayoutEffect, useRef, useState } from 'react'
import { Archive, ArrowCounterClockwise, CaretRight, FileText, MagnifyingGlass, X } from '@phosphor-icons/react'
import { PageGlyph } from './PageGlyph'
import type { Page, Workspace } from './types'
import './ArchiveDialog.css'

export default function ArchiveDialog({w,close}:{w:Workspace;close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null)
  const [query,setQuery]=useState('')
  const [expanded,setExpanded]=useState(new Map<string,boolean>())
  const [error,setError]=useState('')
  useLayoutEffect(()=>{
    const node=dialog.current!
    node.showModal()
    node.querySelector('input')?.select()
    return ()=>node.close()
  },[])
  const term=query.trim().toLowerCase()
  const matches=(text:string)=>text.toLowerCase().includes(term)
  const list=w.archived.filter(({page,path,descendants})=>matches(page.title)||matches(path)||descendants.some(p=>matches(p.title)))
  function open(page:Page, detail:string) {
    return <button className="na-open" aria-label={`Open archived ${page.title}`} title={`Open ${page.title} in read-only view`}
      onClick={()=>{setError('');void w.openArchived(page.file).catch(()=>setError('Could not open this page. Check that its file is available.'))}}>
      {page.icon?<PageGlyph icon={page.icon} size={20}/>:<FileText size={19}/>}
      <span><strong dir="auto">{page.title}</strong><small title={page.file}>{detail}</small></span>
    </button>
  }
  return <dialog className="nf-archive" ref={dialog} aria-label="Archive" onCancel={close}
    onClick={e=>{if(e.target===e.currentTarget)close()}}>
    <div className="na-content">
      <header><Archive className="na-box" size={21}/><h2>Archive</h2><button aria-label="Close archive" onClick={close}><X size={16}/></button></header>
      <label><MagnifyingGlass size={17}/><input aria-label="Search archive" placeholder="Search archived pages" autoFocus
        value={query} onChange={e=>{setError('');setExpanded(new Map());setQuery(e.currentTarget.value)}}/></label>
      {error && <p className="na-hint" role="alert">{error}</p>}
      <div className="na-list">
        {list.map(({page,path,descendants})=>{
          const matched=term ? descendants.filter(child=>matches(child.title)) : []
          const showAll=expanded.get(page.file)
          const shown=showAll ?? (matched.length>0)
          const children=showAll ? descendants : shown ? matched : []
          return <div key={page.file}>
            <div className="na-row">
              {!!descendants.length && <button className="na-expand" aria-label={`${shown ? 'Hide' : 'Show'} subpages of ${page.title}`} aria-expanded={shown}
                onClick={()=>setExpanded(prev=>new Map(prev).set(page.file,!shown))}><CaretRight size={13}/></button>}
              {open(page,path+(descendants.length ? ` · ${descendants.length} subpage${descendants.length===1?'':'s'}` : ''))}
              <button className="na-restore" aria-label={`Restore ${page.title}`} onClick={()=>w.restoreArchived(page.file)}>
                <ArrowCounterClockwise size={15}/>Restore
              </button>
            </div>
            {children.map(child=><div className="na-row na-child" key={child.file}>{open(child,page.title)}</div>)}
          </div>
        })}
        {!list.length && <div className="na-empty" role="status"><Archive className="na-box" size={30}/>
          <strong>{w.archived.length?'No matching pages':'Archive is empty'}</strong>
          {!w.archived.length && <span>Choose Move to Archive from a page menu or drag a page onto the archive icon.</span>}
        </div>}
      </div>
      {!!w.archived.length && <footer>Open a page to read it. It stays archived until you restore it.</footer>}
    </div>
  </dialog>
}
