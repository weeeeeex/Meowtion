import {useEffect, useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {rpc} from './bridge'
import type {Workspace} from './types'

type Location = {root:string; result?:{ok:boolean; error?:string; backup?:string}}
export default function DataSettings({w}:{w:Workspace}) {
  const [location,setLocation]=useState<Location>()
  const [destination,setDestination]=useState('')
  const [busy,setBusy]=useState(false)
  const [confirmed,setConfirmed]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    let active=true
    rpc<Location>('dataLocation').then(value=>{if(active)setLocation(value)}).catch(error=>{if(active)setError(String(error))})
    return ()=>{active=false}
  },[])
  async function browse() {
    setBusy(true); setError('')
    try {
      const path=await invoke<string|null>('choose_data_folder')
      if(path){setDestination(path);setConfirmed(false)}
    } catch(error){setError(String(error))} finally{setBusy(false)}
  }
  async function move() {
    setBusy(true);setError('')
    try {
      await w.flushWorkspace()
      await invoke('relocate_data',{destination:destination.trim()})
    } catch(error){setError(String(error));setBusy(false)}
  }
  return <div className="nf-storage" aria-busy={busy}>
    <section>
      <h3>Current data folder</h3>
      <p className="nf-storage-path">{location?.root ?? 'Loading…'}</p>
      <p>Pages, attachments, chats, settings and local AI state are stored here. The app installation stays separate.</p>
      {location?.result?.ok === true && <p role="status">Data was moved and verified. Recovery copy: <span className="nf-storage-path">{location.result.backup}</span></p>}
      {location?.result?.ok === false && <p role="alert">The last move did not complete: {location.result.error} Your original data is still active.</p>}
    </section>
    <section>
      <h3>Move data</h3>
      <p>Choose an empty folder, or a new folder inside an existing parent. Meowtion saves your work, closes, copies and verifies the data, then restarts. Existing files are never merged or overwritten.</p>
      <label htmlFor="meowtion-data-destination">New data folder</label>
      <div className="nf-storage-destination">
        <input id="meowtion-data-destination" value={destination} disabled={busy} spellCheck={false}
          onChange={event=>{setDestination(event.target.value);setConfirmed(false)}} placeholder="D:\Meowtion Data" />
        <button type="button" onClick={()=>void browse()} disabled={busy || !location}>Browse…</button>
      </div>
      <label className="nf-storage-confirm"><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={event=>setConfirmed(event.target.checked)}/>I understand Meowtion will restart. The old folder will remain as a recovery copy.</label>
      {w.busyId != null && <p role="status">Wait for the AI reply to finish before moving data.</p>}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="nf-storage-primary" disabled={busy || !location || !destination.trim() || !confirmed || w.busyId != null}
        onClick={()=>void move()}>{busy ? 'Preparing…' : 'Move data and restart'}</button>
    </section>
  </div>
}
