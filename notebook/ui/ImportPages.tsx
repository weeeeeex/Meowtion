import { useEffect, useRef, useState } from 'react'
import { ArrowRight, FileZip, CheckCircle } from '@phosphor-icons/react'
import { rpc } from './bridge'
import { importFiles, planImport, type Plan } from './importPlan'
import { PageGlyph } from './PageGlyph'
import type { Workspace } from './types'

const discard=(session:string)=>void rpc('discardExport',{session}).catch(()=>{})
const count=(n:number,word:string)=>`${n} ${word}${n===1?'':'s'}`
export default function ImportPages({w,close}:{w:Workspace;close:()=>void}) {
  const input=useRef<HTMLInputElement>(null)
  const active=useRef('')
  const work=useRef<AbortController | null>(null)
  const [preview,setPreview]=useState<Plan>()
  const [autoIcons,setAutoIcons]=useState(true)
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  const [result,setResult]=useState('')
  useEffect(()=>()=>{work.current?.abort();const id=active.current;active.current='';if(id)discard(id)},[])

  function clear() {
    work.current?.abort()
    if(active.current)discard(active.current)
    active.current='';setPreview(undefined);setError('');setMessage('');setResult('')
  }
  async function prepare(files:File[]) {
    if(!files.length || message)return
    clear()
    const id=crypto.randomUUID(); active.current=id
    setMessage('Reading files locally…')
    try {
      work.current=new AbortController()
      const plan=await planImport(files,id,work.current.signal)
      if(active.current===id)setPreview(plan)
    } catch(e) {discard(id);if(active.current===id)setError(String(e))}
    finally {if(active.current===id)setMessage('');else discard(id)}
  }
  async function commit() {
    if(!preview || message)return
    setError('');setMessage('Creating pages…')
    try {
      await w.save()
      const file=await rpc<string>('commitExport',{session:preview.session,name:preview.name,files:importFiles(preview,autoIcons)})
      w.refresh()
      if(active.current===preview.session)setResult(file)
      else w.notify(`Imported ${preview.name}`)
    } catch(e){setError(String(e))}
    finally {setMessage('')}
  }
  return <div className="nf-import">
    {!preview && !message && <>
      <section>
        <h3>Notion exports</h3>
        <p>One ZIP is enough. Choose Markdown &amp; CSV or HTML. If you select both, Meowtion combines Markdown text with icons from HTML.</p>
        <input ref={input} type="file" hidden multiple accept=".zip,.html,.htm,.md,.csv,.url" aria-label="Import files"
          onChange={e=>{void prepare(Array.from(e.target.files??[]));e.target.value=''}} />
        <button className="nf-import-pick" onClick={()=>input.current?.click()}><FileZip size={21}/>Choose files<ArrowRight size={16}/></button>
        <p>Browser bookmarks (.html), web shortcuts (.url) and individual pages also work. ZIP limit: 128 MB each.</p>
      </section>
    </>}
    {preview && <section>
      <h3>{result?'Import complete':'Import preview'}</h3>
      <strong>{result && <CheckCircle size={20}/>} {preview.name}</strong>
      <p>{count(preview.count,'page')} · {count(preview.attachments,'attachment')}{preview.bookmarks>0 && ` · ${count(preview.bookmarks,'bookmark')}`}</p>
      {!result && <>
        <ul>{preview.roots.slice(0,5).map(({title,icon,output})=>{
          const symbol=icon || (autoIcons && preview.suggestions.get(output))
          return <li key={output}>{symbol && !symbol.startsWith('assets/') && <PageGlyph icon={symbol} size={16}/>}
            <span dir="auto">{title}</span></li>
        })}{preview.roots.length>5 && <li>+ {preview.roots.length-5} more</li>}</ul>
        {!!preview.suggestions.size && <button type="button" className="nf-settings-row" role="switch" disabled={!!message}
          aria-checked={autoIcons} onClick={()=>setAutoIcons(enabled=>!enabled)}>
          <span>Choose emojis for {count(preview.suggestions.size,'page')} without icons</span>
          <span className="nf-settings-track" aria-hidden />
        </button>}
        <p>Creates a separate page under Private. Databases are static copies.</p>
        {!!preview.matches && <p className="nf-import-warning">Already in this notebook: {preview.matches}. These pages will be copied again.</p>}
        {!!preview.remote && <p>Remote images and icons skipped: {preview.remote}. External links stay as links.</p>}
        {!!preview.missing && <p className="nf-import-warning">Unresolved links: {preview.missing}. Include all export parts to keep their targets.</p>}
      </>}
      <div className="nf-import-actions">
        <button disabled={!!message} onClick={clear}>{result?'Import more':'Cancel'}</button>
        <button className="nf-import-primary" disabled={!!message} onClick={result?()=>{close();w.open(result)}:commit}>{result?'Open page':'Import pages'}</button>
      </div>
    </section>}
    {message && <p role="status">{message}</p>}
    {message && !preview && <button onClick={clear}>Cancel</button>}
    {error && <p role="alert">{error}</p>}
    <section><p>Files stay on this PC. Review the import before creating a new page. Existing pages stay unchanged.</p></section>
  </div>
}
