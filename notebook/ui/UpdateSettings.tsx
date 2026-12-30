import { useSyncExternalStore } from 'react'
import { Channel, invoke } from '@tauri-apps/api/core'
import { ArrowSquareOut, ArrowsClockwise, CaretDown, DownloadSimple } from '@phosphor-icons/react'
import { persist, readSetting, rpc } from './bridge'
import type { Workspace } from './types'
import { version } from '../package.json'
import appLogo from '../icons/icon.png'
import './UpdateSettings.css'

const choices = { startup:'Every start', daily:'Daily', normal:'Every 2 days', weekly:'Weekly', never:'Never' }
type Frequency = keyof typeof choices
type Offer = {status:'available'; version:string; size:number}
type Result = Offer | {status:'unconfigured'|'current'}
type State = {frequency:Frequency; status:'idle'|'checking'|'downloading'|'ready'|'installing'|Result['status'];
  offer?:Offer; bytes:number; error?:string; last?:number}
const pref=readSetting<string>('updateFrequency','normal')
let state:State={frequency:Object.hasOwn(choices,pref)?pref as Frequency:'normal', status:'idle',bytes:0,
  last:readSetting('updateLastSuccess',0)}
const listeners=new Set<()=>void>()
const subscribe=(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}}
const update=(patch:Partial<State>)=>{state={...state,...patch};listeners.forEach(fn=>fn())}
const active=()=>['checking','available','downloading','ready','installing'].includes(state.status)

async function check(notify?:(message:string)=>void) {
  if(active())return
  update({status:'checking',error:undefined})
  try {
    const result=await rpc<Result>('checkUpdate')
    if(result.status==='unconfigured'){update({status:result.status});return}
    const last=Date.now()
    try {persist('updateLastSuccess',last)} catch { /* The in-memory schedule remains active. */ }
    update({status:result.status,last,offer:result.status==='available'?result:undefined})
    if(result.status==='available') notify?.(`Meowtion ${result.version} is available in Settings → Update.`)
  } catch(error){update({status:'idle',error:String(error)})}
}

export function due(frequency:Frequency, last:number, now:number, startup:boolean) {
  if (frequency==='never') return false
  if (frequency==='startup') return startup
  return !last || last>now || now-last>=({daily:1,normal:2,weekly:7}[frequency]*86_400_000)
}

// No process outside the app. The interval also covers long-running tray sessions.
export function scheduleUpdates(notify:(message:string)=>void) {
  const tick=(start:boolean)=>{
    if(state.status!=='unconfigured' && due(state.frequency,state.last??0,Date.now(),start)) void check(notify)
  }
  window.setTimeout(()=>tick(true),5000)
  window.setInterval(()=>tick(false),60*60*1000)
}

async function download(){
  if(state.status!=='available'||!state.offer)return
  const total=state.offer.size
  update({status:'downloading',bytes:0,error:undefined})
  try {
    const progress = new Channel<number>()
    progress.onmessage = bytes=>{if(state.status==='downloading')update({bytes:Math.min(total,bytes)})}
    await invoke('download_update',{progress})
    update({status:'ready',bytes:total})
  } catch(error){update({status:'available',error:String(error),bytes:0})}
}

async function install(w:Workspace){
  if(state.status!=='ready'||w.busyId!=null)return
  update({status:'installing',error:undefined})
  try {
    await w.flushWorkspace()
    await invoke('install_update')
  } catch(error){update({status:'ready',error:String(error)})}
}

export default function UpdateSettings({w}:{w:Workspace}) {
  const {frequency,status,offer,error,bytes,last}=useSyncExternalStore(subscribe,()=>state)
  const percent=offer?Math.floor(bytes*100/offer.size):0
  const label={idle:'Check for updates',current:'Check for updates',checking:'Checking…',unconfigured:'Check for updates',
    available:'Update',downloading:`Downloading ${percent}%`,ready:'Install and close',installing:'Installing…'}[status]
  const busy=status==='downloading'||status==='checking'||status==='installing'
  const message={idle:'',current:'Meowtion is up to date.',checking:'Checking for a newer version…',
    unconfigured:'Online updates aren’t configured yet. Quit Meowtion from the tray, open a newer Meowtion Setup EXE and choose Update.',
    available:`Meowtion ${offer?.version} is available.`,downloading:`${(bytes/1048576).toFixed(1)} of ${((offer?.size??0)/1048576).toFixed(1)} MB`,
    ready:w.busyId!=null?'Wait for the AI reply to finish before installing.':`Version ${offer?.version} is ready. Meowtion will save your work and close.`,
    installing:'Saving your work and starting Windows Installer…'}[status]
  return <div className="nf-updates">
    <h2><img src={appLogo} alt="" width={44} height={44} draggable={false}/>Meowtion</h2>
    <div className="nf-update-actions">
      <button type="button" className="nf-update-primary" disabled={busy||(status==='ready'&&w.busyId!=null)}
        aria-busy={status==='checking'} onClick={()=>void (status==='available'?download():status==='ready'?install(w):check())}>
        {offer?<DownloadSimple size={16} aria-hidden/>:<ArrowsClockwise size={16} aria-hidden/>}{label}</button>
      <button type="button" onClick={()=>void rpc('openReleases').catch(e=>update({error:String(e)}))}>
        GitHub Releases <ArrowSquareOut size={15} aria-hidden/></button>
    </div>
    {status==='downloading'&&<progress max={offer?.size} value={bytes} aria-label="Update download"/>}
    <div className="nf-update-status" role={error?'alert':'status'}>{error||message}</div>
    <label className="nf-settings-row">Check automatically
      <span><select aria-label="Check automatically" value={frequency} onChange={e=>{
        const value=e.target.value as Frequency
        try {persist('updateFrequency',value);update({frequency:value})}catch{update({error:'Could not save update frequency.'})}
      }}>{Object.entries(choices).map(([value,text])=><option key={value} value={value}>{text}</option>)}</select><CaretDown size={13} aria-hidden/></span>
    </label>
    <footer>
      <small>Last checked: {last ? new Date(last).toLocaleString() : 'Never'}</small>
      <span>Version {version} · Windows x64</span>
    </footer>
  </div>
}
