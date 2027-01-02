import {useEffect,useState} from 'react'
import {rpc} from './bridge'
import type {Workspace} from './types'
type Status={installed:boolean;version:string;bytes:number}
export default function EngineSettings({w}:{w:Workspace}){
  const [status,setStatus]=useState<Status|null>(null)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{let alive=true;rpc<Status>('engineStatus').then(s=>{if(alive)setStatus(s)}).catch(e=>{if(alive)setError(String(e))});return()=>{alive=false}},[])
  async function action(remove=false){setBusy(true);setError('');try{setStatus(await rpc<Status>(remove?'removeEngine':'installEngine'));if(!remove)w.prepareLevels()}catch(e){setError(String(e))}finally{setBusy(false)}}
  return <section aria-label="AI engine"><h3>AI engine</h3>
    <p>{status?.installed?`Installed · OpenCode ${status.version} · ${Math.round(status.bytes/1024/1024)} MB`:'Download the AI engine when you first enable AI. Notes work without it.'}</p>
    <p>The engine stays installed between app updates. Removing it keeps your notes, chats and provider settings.</p>
    <button type="button" disabled={!status||busy||w.busyId!==null} onClick={()=>void action(!!status?.installed)}>{busy?'Please wait…':status?.installed?'Remove AI engine':'Download AI engine'}</button>
    {busy&&!status?.installed&&<p role="status">Downloading and verifying the AI engine. This may take a few minutes.</p>}
    {error&&<p role="alert">{error}</p>}
    <p>Built-in web search and web page fetching work without MCP. Search queries are sent to the engine’s search service.</p>
  </section>
}
