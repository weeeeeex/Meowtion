import {useEffect,useState} from 'react'
import {rpc} from './bridge'
export default function LocalMcpSettings(){
  const [config,setConfig]=useState<{json:string;toml:string}|null>(null)
  const [message,setMessage]=useState('')
  useEffect(()=>{let alive=true;rpc<{json:string;toml:string}>('localMcpConfig').then(c=>{if(alive)setConfig(c)}).catch(e=>{if(alive)setMessage(String(e))});return()=>{alive=false}},[])
  async function copy(text:string){try{await navigator.clipboard.writeText(text);setMessage('Configuration copied')}catch{setMessage('Could not copy. Select and copy the configuration below.')}}
  return <section><h3>Use Meowtion from another CLI</h3>
    <p>Connect another AI client to this notebook to search, read, create and edit its pages. Meowtion does not need to be open and no AI engine is required.</p>
    <p>Use the read-only argument <code>--read-only</code> if the client should only read pages.</p>
    {config&&<><details><summary>JSON configuration</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',userSelect:'text'}}>{config.json}</pre><button type="button" onClick={()=>void copy(config.json)}>Copy JSON</button></details>
    <details><summary>Codex configuration</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',userSelect:'text'}}>{config.toml}</pre><button type="button" onClick={()=>void copy(config.toml)}>Copy Codex config</button></details></>}
    <p role="status">{message}</p>
  </section>
}
