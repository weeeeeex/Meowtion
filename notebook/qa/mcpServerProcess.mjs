// End-to-end stdio and concurrent-client checks. Only a generated notebook is used.
// node qa/mcpServerProcess.mjs /absolute/path/to/meowtion-mcp.exe
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp,mkdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve,sep} from 'node:path'
import {createInterface} from 'node:readline'
const executable=resolve(process.argv[2]||'../target/release/meowtion-mcp.exe')
const root=await mkdtemp(join(tmpdir(),'meowtion-mcp-process-'))
await mkdir(join(root,'pages'))
const clients=[]
function connect(readOnly=false){
  const child=spawn(executable,['--vault',root,...(readOnly?['--read-only']:[])],{windowsHide:true,stdio:['pipe','pipe','pipe']})
  const pending=new Map();let seq=0,errors=''
  child.stderr.on('data',chunk=>{errors+=chunk})
  createInterface({input:child.stdout}).on('line',line=>{const message=JSON.parse(line);const item=pending.get(message.id);if(item){clearTimeout(item.timer);pending.delete(message.id);item.resolve(message)}})
  child.on('error',error=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(error)}pending.clear()})
  child.on('exit',code=>{for(const item of pending.values()){clearTimeout(item.timer);item.reject(Error(`MCP exited ${code}: ${errors}`))}pending.clear()})
  const request=(method,params={})=>new Promise((yes,no)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);no(Error(`MCP timeout: ${method}`))},15000);pending.set(id,{resolve:yes,reject:no,timer});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
  const tool=async(name,args={})=>(await request('tools/call',{name,arguments:args})).result
  const client={child,request,tool};clients.push(client);return client
}
const value=result=>{assert.equal(result.isError,false,JSON.stringify(result));return result.structuredContent.result}
try{
  const a=connect(),b=connect(),reader=connect(true)
  for(const client of clients){const init=await client.request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'disposable-regression',version:'1'}});assert.equal(init.result.serverInfo.name,'meowtion-mcp');client.child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')}
  assert.equal((await a.request('tools/list')).result.tools.length,10)
  const created=value(await a.tool('notion-create-pages',{pages:[{title:'One',content:'Starting text'},{title:'Two',content:'Other text'}]}))
  const first=created.pages[0]
  const writes=await Promise.all([a.tool('notion-update-page',{id:first.file,content:'Winner A',revision:first.revision}),b.tool('notion-update-page',{id:first.file,content:'Winner B',revision:first.revision})])
  assert.equal(writes.filter(result=>!result.isError).length,1,'Exactly one revision-checked concurrent write must succeed')
  assert.equal((await reader.tool('notion-update-page',{id:first.file,content:'Forbidden',revision:first.revision})).isError,true)
  assert.equal((await reader.tool('notion-fetch',{id:'pages/../AGENTS.md'})).isError,true)
  const current=value(await a.tool('notion-fetch',{id:first.file}))
  assert.equal((await a.tool('notion-update-page',{id:first.file,content:'Must not save',revision:current.revision,icon:42})).isError,true)
  assert.equal(value(await a.tool('notion-fetch',{id:first.file})).revision,current.revision)
  assert.equal(value(await a.tool('notion-search',{query:'Winner'})).results.length,1)
  const moved=value(await a.tool('notion-move-pages',{page_ids:[first.file],new_parent:created.pages[1].file}))
  const id=moved[first.file]
  assert.ok(id.includes('/Two/'))
  value(await a.tool('meowtion-trash-page',{id}))
  const trash=value(await a.tool('meowtion-list-trash'))
  assert.equal(trash.length,1)
  value(await a.tool('meowtion-restore-page',{id:trash[0].id}))
  assert.match(value(await a.tool('notion-fetch',{id})).body,/Winner/)
  console.log(JSON.stringify({passed:true,clients:3,tools:10,stdio:true,concurrentRevisionCheck:true,readOnly:true,atomicMetadata:true,search:true,move:true,trashRestore:true}))
}finally{
  await Promise.all(clients.map(({child})=>new Promise(resolve=>{if(child.exitCode!==null)return resolve();child.once('exit',resolve);child.stdin.end();setTimeout(()=>child.kill(),1000).unref()})))
  assert.ok(resolve(root).startsWith(resolve(tmpdir())+sep+'meowtion-mcp-process-'))
  await rm(root,{recursive:true,force:true})
}
