import { useLayoutEffect,useRef,useState } from 'react'
import { ChatCircle, MagnifyingGlass, PencilSimple, Trash, X } from '@phosphor-icons/react'
import type { Workspace } from './types'
import './Chats.css'

export default function Chats({w,close}:{w:Workspace;close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null)
  const [query,search]=useState('')
  const [editing,edit]=useState<{id:number;mode:'rename'|'remove'}>()
  useLayoutEffect(()=>{
    const el=dialog.current!
    el.showModal()
    return ()=>el.close()
  },[])
  const q=query.trim().toLowerCase()
  const list=w.chats.filter(chat=>!q || chat.title.toLowerCase().includes(q)||chat.messages.some(msg=>msg.text.toLowerCase().includes(q)))
    .sort((a,b)=>b.updated-a.updated)
  function select(id:number){w.selectChat(id);close()}
  return <dialog className="nf-chats" ref={dialog} aria-label="Manage chats" onClick={e=>{if(e.target===e.currentTarget)close()}}
    onCancel={e=>{e.preventDefault();if(editing)edit(undefined);else close()}}>
    <div className="nf-chats-content">
      <header>Manage chats<button aria-label="Close chats" onClick={close}><X size={16}/></button></header>
      <label><MagnifyingGlass size={17}/><input autoFocus value={query} placeholder="Search titles and messages" aria-label="Search titles and messages"
        onChange={e=>{search(e.target.value);edit(undefined)}} onKeyDown={e=>{
          if(e.key==='Enter'&&!e.nativeEvent.isComposing&&list[0]){e.preventDefault();select(list[0].id)}
        }}/></label>
      <div className="nf-chats-list">
        {list.map(chat=><div className="nf-chat-row" key={chat.id} data-selected={chat.id===w.chat.id}>
          {editing?.id===chat.id ? editing.mode==='rename'? <form onSubmit={e=>{
            e.preventDefault()
            const title=String(new FormData(e.currentTarget).get('title')||'').trim()
            if(title){w.renameChat(chat.id,title);edit(undefined);search('')}
          }}>
            <input autoFocus aria-label="Chat name" name="title" maxLength={160} required defaultValue={chat.title} onFocus={e=>e.target.select()}/>
            <button type="button" onClick={()=>edit(undefined)}>Cancel</button><button>Save</button>
          </form>:<><span>Remove from history? Pages will stay in the notebook.</span>
            <button onClick={()=>edit(undefined)}>Cancel</button>
            <button className="nf-chat-remove" onClick={()=>{w.removeChat(chat.id);edit(undefined)}}>Remove</button></>:<>
            <button className="nf-chat-open" onClick={()=>select(chat.id)}><ChatCircle size={17}/><span>{chat.title}</span>
              <time>{new Date(chat.updated).toLocaleDateString(undefined,{month:'short',day:'numeric'})}</time></button>
            <button aria-label="Rename chat" title="Rename chat" disabled={w.busyId===chat.id} onClick={()=>edit({id:chat.id,mode:'rename'})}><PencilSimple size={16}/></button>
            <button aria-label="Remove from history" title="Remove from history" disabled={w.busyId===chat.id} onClick={()=>edit({id:chat.id,mode:'remove'})}><Trash size={16}/></button>
          </>}
        </div>)}
        {!list.length && <p>No matching chats</p>}
      </div>
    </div>
  </dialog>
}
