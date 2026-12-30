// Full native save/exit/helper-copy/restart flow with disposable data only.
// No installation, registry changes, visible windows, real credentials or input.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,openSync,closeSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium,expect} from '@playwright/test'

const executable=resolve(process.argv[2]),home=resolve(process.argv[3])
const temp=mkdtempSync(join(process.env.MEOWTION_QA_TEMP??tmpdir(),'meowtion-data-location-'))
const source=join(temp,'original-data'),destination=join(temp,'moved-data'),occupied=join(temp,'occupied')
mkdirSync(source);mkdirSync(occupied);writeFileSync(join(occupied,'keep.txt'),'Do not replace')
const socket=createServer().listen(0,'127.0.0.1');await once(socket,'listening')
const port=socket.address().port;await new Promise(done=>socket.close(done))
const endpoint=`http://127.0.0.1:${port}`
const options={cwd:home,windowsHide:true,env:{...process.env,
  NOTIONIFY_TEST_HIDDEN:'1',NOTIONIFY_TEST_INIT:'1',NOTIONIFY_TEST_PROFILE:join(temp,'profile'),
  NOTIONIFY_TEST_DATA_ROOT:source,NOTIONIFY_HOME:home,TMP:temp,TEMP:temp,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port} --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`,
}}
// An empty override is not omission: WebView2 would use an EXE-side fallback.
// Exercise the app-selected, movable WebView profile instead.
delete options.env.WEBVIEW2_USER_DATA_FOLDER
let child
const launch=()=>child=spawn(executable,[],options)
launch()
let browser,page,held
const errors=[]
const click=locator=>locator.evaluate(el=>el.click())
const rpc=(op,args={})=>page.evaluate(({op,args})=>window.__TAURI_INTERNALS__.invoke('notebook',{op,args}),{op,args})
async function connect(){
  await expect.poll(async()=>{try{return (await(await fetch(endpoint+'/json/list')).json()).some(p=>p.url.includes('tauri.localhost'))}catch{return false}},{timeout:45000}).toBe(true)
  browser=await chromium.connectOverCDP(endpoint)
  page=browser.contexts()[0].pages().find(p=>p.url().includes('tauri.localhost'))??browser.contexts()[0].pages()[0]
  await page.waitForURL(/tauri\.localhost/);page.setDefaultTimeout(15000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.waitForFunction(()=>!!window.__TAURI_INTERNALS__)
}
async function restartMove(path){
  const disconnected=new Promise(done=>browser.once('disconnected',done))
  await page.evaluate(destination=>window.__TAURI_INTERNALS__.invoke('relocate_data',{destination}),path).catch(()=>{})
  await disconnected
  await browser.close().catch(()=>{});browser=page=undefined
  await connect()
}
async function stop(){
  if(!browser)return
  const disconnected=new Promise(done=>browser.once('disconnected',done))
  await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('window_action',{action:'quit'})).catch(()=>{})
  await disconnected
  await browser.close().catch(()=>{});browser=page=undefined
}
const same=(a,b)=>a.replace(/^\\\\\?\\/,'').replaceAll('/','\\').replace(/\\$/,'').toLowerCase()===b.replace(/^\\\\\?\\/,'').replaceAll('/','\\').replace(/\\$/,'').toLowerCase()
try{
  await connect()
  assert.ok(same((await rpc('dataLocation')).root,source))
  await page.evaluate(()=>localStorage.setItem('nf:onboarding',JSON.stringify('done')))
  await page.reload({waitUntil:'domcontentloaded'})
  const setup=page.getByRole('dialog',{name:'Set up API providers',exact:true})
  if(await setup.count())await click(setup.getByRole('button',{name:'Not now',exact:true}))
  const file=await rpc('create',{title:'Relocation fixture',parent:null})
  const doc=await rpc('read',{file})
  await rpc('write',{file,revision:doc.revision,body:'# Relocation fixture\n\nA generic Unicode note: 🐈.\n'})
  await rpc('icon',{file,icon:'🐈'})
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4WQAAAAASUVORK5CYII=','base64')
  writeFileSync(join(source,'notebook/assets/retained.png'),png)
  await rpc('saveProvider',{name:'Relocation fixture',baseUrl:'http://127.0.0.1:9/v1',apiKey:'fixture-not-a-real-secret',models:['fixture']})
  await rpc('saveMcp',{name:'Relocation MCP fixture',type:'remote',url:'http://127.0.0.1:9/mcp',headers:{},enabled:false})
  const providerBytes=readFileSync(join(source,'desktop/providers.dpapi'))
  const mcpBytes=readFileSync(join(source,'desktop/mcp.dpapi'))
  await page.evaluate(file=>{
    localStorage.setItem('nf:view',JSON.stringify({sidebar:true,ai:false,tabs:[file],current:file,favorites:[file],recent:[file]}))
    localStorage.setItem('nf:settings',JSON.stringify({motion:false,centered:false,mentions:false,tabCompletion:false,fitTables:false,sidebarSearch:false,showFavorites:false,showAgents:false,chatTabs:false,showEdited:false}))
    localStorage.setItem('nf:history',JSON.stringify([{id:1,title:'Retained fixture chat',messages:[],draft:'retained draft',updated:1}]))
    localStorage.setItem('nf:qa-relocation',JSON.stringify('retained local setting'))
  },file)
  await page.reload({waitUntil:'domcontentloaded'})
  await expect(page.getByRole('textbox',{name:'Page content',exact:true})).toBeVisible()
  await expect.poll(()=>page.locator('.editor-icon img').evaluateAll(images=>images.length===1&&images.every(image=>image.complete&&image.naturalWidth>0&&new URL(image.src).hostname==='tauri.localhost'&&new URL(image.src).pathname.endsWith('.webp')))).toBe(true)
  await expect.poll(()=>existsSync(join(source,'desktop/webview/EBWebView/Default/Local Storage'))).toBe(true)
  await expect(page.locator('.editor-scroll')).toHaveAttribute('data-centered','true')
  await expect(page.locator('.editor-scroll')).toHaveAttribute('data-fit-tables','true')
  await expect(page.locator('.shell-private')).toHaveCount(0)
  await expect(page.locator('.shell-tool:is([data-tooltip="Copy link"], [aria-label="Copy link"], [title="Copy link"])')).toHaveCount(0)
  await click(page.getByRole('button',{name:'Menu',exact:true}))
  await expect(page.getByRole('menuitemcheckbox',{name:'Windows Mica',exact:true})).toHaveCount(0)
  await click(page.getByRole('menuitem',{name:/^Settings/}))
  const settings=page.getByRole('dialog',{name:'Settings',exact:true})
  await click(settings.getByRole('tab',{name:'Storage',exact:true}))
  await settings.getByLabel('New data folder',{exact:true}).fill(occupied)
  await settings.getByRole('checkbox').check()
  await click(settings.getByRole('button',{name:'Move data and restart',exact:true}))
  await expect(settings.getByRole('alert')).toContainText('empty folder')
  assert.equal(readFileSync(join(occupied,'keep.txt'),'utf8'),'Do not replace')
  await click(settings.getByRole('button',{name:'Close settings',exact:true}))
  // Another writer holds a generic file: helper must fail without switching roots.
  const locked=join(source,'locked-fixture.txt');writeFileSync(locked,'held by a test writer')
  held=openSync(locked,'r+')
  await restartMove(destination)
  const failed=await rpc('dataLocation')
  assert.equal(failed.result.ok,false)
  assert.ok(same(failed.root,source));assert.equal(existsSync(destination),false)
  closeSync(held);held=undefined
  await restartMove(destination)
  const moved=await rpc('dataLocation')
  assert.equal(moved.result.ok,true,JSON.stringify(moved.result))
  assert.ok(same(moved.root,destination))
  assert.ok(existsSync(join(source,'notebook',file)),'Recovery copy remains')
  assert.equal(readFileSync(join(destination,'notebook',file),'utf8'),readFileSync(join(source,'notebook',file),'utf8'))
  assert.deepEqual(readFileSync(join(destination,'notebook/assets/retained.png')),png)
  assert.deepEqual(readFileSync(join(destination,'desktop/providers.dpapi')),providerBytes)
  assert.deepEqual(readFileSync(join(destination,'desktop/mcp.dpapi')),mcpBytes)
  assert.ok(existsSync(join(destination,'desktop/webview/EBWebView/Default/Local Storage')),'Actual WebView profile moved inside the data root')
  assert.equal((await rpc('providers'))[0].name,'Relocation fixture')
  assert.equal((await rpc('mcpServers'))[0].name,'Relocation MCP fixture')
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('nf:qa-relocation'))),'retained local setting')
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('nf:history'))[0].draft),'retained draft')
  assert.ok(await page.evaluate(file=>JSON.parse(localStorage.getItem('nf:view')).favorites.includes(file),file))
  await expect(page.locator('.editor-scroll')).toHaveAttribute('data-centered','true')
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('nf:settings')).motion),false)
  const second=spawn(executable,[],options)
  assert.equal((await once(second,'exit'))[0],0,'Second process exits without opening the active data')
  const control=join(temp,'location-control'),pending=join(control,'relocation.json')
  await stop()
  writeFileSync(pending,JSON.stringify({source:destination,destination:join(temp,'not-committed'),application:home,parent:0}))
  launch();await connect()
  const interrupted=await rpc('dataLocation')
  assert.ok(same(interrupted.root,destination));assert.equal(interrupted.result.ok,false)
  assert.match(interrupted.result.error,/interrupted/);assert.equal(existsSync(pending),false)
  await stop()
  writeFileSync(pending,JSON.stringify({source,destination,application:home,parent:0}))
  launch();await connect()
  assert.equal((await rpc('dataLocation')).result.ok,true,'A committed move is recognized after interruption')
  await stop()
  const unavailable=join(temp,'unavailable-drive-data')
  writeFileSync(join(control,'location.json'),JSON.stringify(unavailable))
  launch();assert.equal((await once(child,'exit'))[0],0)
  assert.equal(existsSync(unavailable),false,'Unavailable selected data is never replaced with an empty notebook')
  assert.match(readFileSync(join(control,'startup-error.txt'),'utf8'),/selected data folder is unavailable/)
  writeFileSync(join(control,'location.json'),JSON.stringify(destination))
  launch();await connect()
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('nf:qa-relocation'))),'retained local setting')
  assert.deepEqual(errors,[])
  console.log('PASS: actual hidden native relocation: occupied-folder refusal; locked-file rollback; verified restart; notes, attachments, chats, UI state and DPAPI provider/MCP bytes retained; recovery copy; exclusive instance; interrupted/unavailable-root recovery; no registry or desktop input')
}finally{
  if(held!==undefined)closeSync(held)
  await stop()
  if(child.exitCode===null){const timer=setTimeout(()=>child.kill(),5000);await once(child,'exit');clearTimeout(timer)}
  await browser?.close().catch(()=>{})
}
