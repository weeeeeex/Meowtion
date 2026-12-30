// Hidden disposable WebView only; no desktop input, clipboard, or real API.
import {chromium, expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer} from 'node:http'
import {createServer as netServer} from 'node:net'
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mcpFixture, checkMcpIntegration} from './mcpIntegration.mjs'

const executable = resolve(process.argv[2] ?? '../target/release/meowtion-desktop.exe')
const home = resolve(process.argv[3] ?? join(executable, '..'))
const temp = mkdtempSync(join(process.env.MEOWTION_QA_TEMP ?? tmpdir(), 'meowtion-public-'))
const vault = join(temp, 'notebook'), runtime = join(temp, 'desktop'), profile = join(temp, 'private-ai')
const otherHome = join(temp, 'unrelated-user')
mkdirSync(join(otherHome, '.config/opencode'), {recursive:true})
writeFileSync(join(otherHome, '.config/opencode/opencode.json'), JSON.stringify({providers:{'must-not-import':{models:{private:{}}}}}))
const requests = []
const mcp = mcpFixture()
const fixtureSummary='## Objective\n- Return Local fixture OK in an isolated test.\n\n## Requirements\n- Use generic disposable data only.\n\n## Decisions\n- Use the loopback provider.\n\n## Work State\n### Completed\n- Returned the local fixture response.\n\n### Active\n- (none)\n\n### Blocked\n- (none)\n\n## Next Move\n1. Continue local verification.\n\n## Relevant Files\n- (none)\n\n## Important Context\n- No real credentials or external model are used.'
const provider = createServer(async (req,res) => {
  let body = ''; for await (const chunk of req) body += chunk
  if (mcp.handle(req, res, body)) return
  if (!req.url.endsWith('/chat/completions')) {res.writeHead(404);res.end();return}
  const payload = JSON.parse(body); requests.push(payload)
  const base = {id:'chatcmpl-public-fixture',model:payload.model,created:1}
  const summary=payload.messages?.some(m=>{
    const text=typeof m.content==='string'?m.content:JSON.stringify(m.content)
    return ['You MUST use this format for your response','Return only the updated Markdown sections','The previous response did not fill in the required summary template'].some(marker=>text.includes(marker))
  })
  const reply = summary ? {content:fixtureSummary} : mcp.response(payload) ?? {content: 'Local fixture OK'}
  if (!payload.stream) {
    res.writeHead(200, {'Content-Type':'application/json'})
    res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message:{role:'assistant',...reply},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14}}));return
  }
  res.writeHead(200, {'Content-Type':'text/event-stream'})
  for (const [delta,finish_reason] of [[{role:'assistant'},null],[reply,null],[{},reply.tool_calls ? 'tool_calls' : 'stop']]) {
    res.write(`data: ${JSON.stringify({...base,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason}],...(finish_reason?{usage:{prompt_tokens:10,completion_tokens:4,total_tokens:14}}:{})})}\n\n`)
  }
  res.end('data: [DONE]\n\n')
}).listen(0, '127.0.0.1')
await once(provider,'listening')
let child, browser, page
const errors = []
async function launch() {
  const socket=netServer().listen(0,'127.0.0.1');await once(socket,'listening')
  const port=socket.address().port;await new Promise(done=>socket.close(done))
  child=spawn(executable,[],{cwd:home,windowsHide:true,env:{...process.env,
    OPENCODE_CONFIG:join(otherHome,'.config/opencode/opencode.json'),
    NOTIONIFY_TEST_HIDDEN:'1',NOTIONIFY_TEST_INIT:'1',NOTIONIFY_TEST_PROFILE:profile,
    NOTIONIFY_HOME:home,NOTIONIFY_DATA:runtime,NOTIONIFY_VAULT:vault,
    NOTIONIFY_ACP_LOG:join(temp,'acp.log'),
    WEBVIEW2_USER_DATA_FOLDER:join(temp,'webview'),TMP:temp,TEMP:temp,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:`--remote-debugging-port=${port} --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`,
    MEOWTION_UNRELATED_API_KEY:'must-not-be-inherited',
  }})
  child.on('error',error=>errors.push(error.message))
  child.stderr.on('data',bytes=>writeFileSync(join(temp,'startup-stderr.txt'),bytes,{flag:'a'}))
  const endpoint=`http://127.0.0.1:${port}`
  await expect.poll(async()=>{if(child.exitCode!==null) throw Error(`App exited: ${child.exitCode}; evidence: ${temp}`);try{return (await (await fetch(endpoint+'/json/list')).json()).some(p=>p.url.includes('tauri.localhost'))}catch{return false}}, {timeout:25000}).toBe(true)
  browser=await chromium.connectOverCDP(endpoint)
  const context=browser.contexts()[0]
  page=context.pages().find(p=>p.url().includes('tauri.localhost'))??context.pages()[0]??await context.waitForEvent('page',{timeout:10000})
  await page.waitForURL(/tauri\.localhost/,{timeout:10000})
  page.setDefaultTimeout(10000)
  page.on('pageerror',error=>errors.push(error.message))
  await page.waitForFunction(()=>!!window.__TAURI_INTERNALS__)
}
const rpc=(op,args={})=>page.evaluate(({op,args})=>window.__TAURI_INTERNALS__.invoke('notebook',{op,args}),{op,args})
async function shutdown() {
  if(page) await page.evaluate(()=>window.__TAURI_INTERNALS__.invoke('window_action',{action:'quit'})).catch(()=>{})
  if(child?.exitCode===null) {const timer=setTimeout(()=>child.kill(),5000);await once(child,'exit');clearTimeout(timer)}
  await browser?.close().catch(()=>{});page=browser=undefined
}
try {
  await launch()
  assert.equal(readFileSync(join(vault,'pages/Welcome.md'),'utf8'),
    readFileSync(new URL('../resources/Welcome.md',import.meta.url),'utf8'))
  assert.ok(existsSync(join(vault,'AGENTS.md')))
  const seed=readFileSync(new URL('../resources/AGENTS.md',import.meta.url),'utf8')
  const instructions=await rpc('instructions')
  assert.equal(instructions.rules,seed)
  assert.equal(instructions.body,'')
  assert.equal(readFileSync(join(vault,'AGENTS.md'),'utf8'),seed)
  const personal='Use the fictional test style for this notebook.'
  await rpc('saveInstructions',{...instructions,body:personal})
  const combined=readFileSync(join(vault,'AGENTS.md'),'utf8')
  assert.ok(combined.startsWith(seed)&&combined.endsWith(personal))
  assert.deepEqual(await rpc('providers'),[])
  assert.deepEqual((await rpc('models')).models,[])
  const guide=await rpc('providerGuide')
  assert.match(JSON.parse(guide.json)._meowtionSetup.targetConfig,/LOCALAPPDATA/)
  assert.deepEqual(await rpc('pageIcons'),{})
  await page.evaluate(()=>{localStorage.setItem('nf:onboarding',JSON.stringify('done'))})
  await page.reload({waitUntil:'domcontentloaded'})
  await page.locator('.ProseMirror[contenteditable=true]').first().waitFor()
  const setup=page.getByRole('dialog',{name:'Set up API providers',exact:true})
  await expect(setup).toBeVisible()
  await setup.getByRole('button',{name:'Not now',exact:true}).click()
  const file=await rpc('create',{title:'Release persistence test',parent:null})
  const original=await rpc('read',{file})
  await rpc('write',{file,revision:original.revision,body:'# Release persistence test\n\nA generic saved note.\n'})
  assert.match(readFileSync(join(vault,file),'utf8'),/A generic saved note/)
  await page.getByRole('button',{name:'Menu',exact:true}).click()
  await page.getByRole('menuitem',{name:/^Settings/}).click()
  const settings=page.getByRole('dialog',{name:'Settings',exact:true})
  await expect(settings.locator('h3')).toHaveText(['Getting started','Window'])
  await expect(settings.getByRole('tabpanel')).not.toContainText(/Meowtion \d+\.|Copyright|PolyForm|HarmonyOS Sans|Noto 3D/)
  await settings.getByRole('tab',{name:'Legal',exact:true}).click()
  await expect(settings).toContainText('HarmonyOS Sans © 2021–2025 Huawei Device Co., Ltd.')
  await expect(settings.locator('summary')).toHaveText('HarmonyOS Sans Fonts License Agreement')
  await page.getByRole('button',{name:'Close settings',exact:true}).click()
  await rpc('saveProvider',{name:'Local release fixture',baseUrl:`http://127.0.0.1:${provider.address().port}/v1`,apiKey:'fixture-not-a-real-secret',models:['release-test']})
  const rows=await rpc('providers')
  assert.equal(rows.length,1);assert.equal(rows[0].source,'local')
  assert.ok(!JSON.stringify(rows).includes('fixture-not-a-real-secret'))
  assert.ok(!readFileSync(join(runtime,'providers.dpapi')).includes(Buffer.from('fixture-not-a-real-secret')))
  const models=await rpc('models',{refresh:true})
  assert.equal(models.models.length,1)
  const model=models.models[0][0]
  await rpc('ask',{id:1,text:'Return a short reply. Do not call tools.',access:'read',model})
  let events=[]
  await expect.poll(async()=>{events.push(...await rpc('events',{access:'read'}));return events.some(e=>e.type==='TurnDone')},{timeout:120000}).toBe(true)
  const done=events.find(e=>e.type==='TurnDone')
  assert.ok(!done.data.error,done.data.error)
  assert.match(events.filter(e=>e.type==='MessageDelta').map(e=>e.data.text).join(''),/Local fixture OK/)
  assert.ok(requests.length>0)
  const requestText=JSON.stringify(requests)
  assert.ok(requestText.includes('Meowtion notebook assistant'),'Global instructions should reach the local provider')
  assert.ok(requestText.includes(JSON.stringify(combined).slice(1,-1)), 'The whole rules file including personal instructions must reach the loopback provider')
  assert.ok(!requestText.includes('must-not-import'))
  const tools=requests.flatMap(p=>p.tools??[]).map(t=>t.function?.name)
  assert.ok(!tools.includes('write')&&!tools.includes('edit')&&!tools.includes('shell')&&!tools.includes('bash'))
  let compactSession
  async function compact(session,id) {
    const before=requests.length
    await rpc('ask',{id,text:' /CoMPACT ',session,access:'read',model,review:true,file:'pages/context-must-not-be-injected.md',instruction:'pages/missing-instruction.md',manualEffort:true,effort:'not-a-real-effort'})
    const updates=[]
    await expect.poll(async()=>{updates.push(...await rpc('events',{access:'read'}));return updates.some(e=>e.type==='TurnDone')},{timeout:120000}).toBe(true)
    const finished=updates.find(e=>e.type==='TurnDone')
    assert.ok(!finished.data.error,finished.data.error)
    const status=updates.filter(e=>e.type==='Compaction')
    assert.ok(status.some(e=>e.data.status==='started'),'Real engine must start compaction')
    assert.ok(status.some(e=>e.data.status==='completed'),'Real engine must confirm compaction')
    const started=status.findLast(e=>e.data.status==='started').data
    assert.ok(started.compaction_id)
    assert.ok(status.some(e=>e.data.status==='completed'&&e.data.compaction_id===started.compaction_id))
    assert.ok(status.every(e=>!('summary' in e.data)))
    const compactionRequests=requests.slice(before)
    assert.ok(compactionRequests.length>0,'Real compaction must call the loopback model')
    assert.ok(!JSON.stringify(compactionRequests).includes('context-must-not-be-injected'))
    assert.ok(!compactionRequests.some(p=>p.messages?.some(m=>m.role==='user'&&typeof m.content==='string'&&m.content.trim().toLowerCase()==='/compact')),'Slash command must not become a normal provider prompt')
    assert.match((await rpc('read',{file})).body,/A generic saved note/)
  }
  if(process.argv.includes('--compact')) {
    compactSession=done.data.session_id
    assert.ok(compactSession)
    await compact(compactSession,2)
    // A second compaction without any newer conversation correctly reports
    // "Nothing to compact yet". Add a real post-compaction turn before restart.
    await rpc('ask',{id:9,text:'Return a short local fixture reply after compaction. Do not call tools.',session:compactSession,access:'read',model})
    const continuation=[]
    await expect.poll(async()=>{continuation.push(...await rpc('events',{access:'read'}));return continuation.some(e=>e.type==='TurnDone')},{timeout:120000}).toBe(true)
    assert.ok(!continuation.find(e=>e.type==='TurnDone').data.error)
    assert.match(continuation.filter(e=>e.type==='MessageDelta').map(e=>e.data.text).join(''),/Local fixture OK/)
  }
  const mcpModes = process.argv.includes('--mcp') ? await checkMcpIntegration(rpc, mcp, `http://127.0.0.1:${provider.address().port}/mcp`, model) : []
  await shutdown();await launch()
  const reopened=await rpc('instructions')
  assert.equal(reopened.rules,seed);assert.equal(reopened.body,personal)
  assert.match((await rpc('read',{file})).body,/A generic saved note/)
  assert.equal((await rpc('providers')).length,1)
  if(compactSession)await compact(compactSession,3)
  assert.deepEqual(errors,[])
  const result={passed:true,checks:['fresh generic notebook','external profile not imported','empty model/provider state','private emoji absent','revision-checked write','HarmonyOS notice','DPAPI key storage','real bundled engine with loopback provider','global instructions delivered','read-only tools','note and provider persistence','no JavaScript exceptions',...(compactSession?['manual ACP compaction and matched engine confirmation','compaction after restart/session resume','conversation continues after compaction','no prepended page context or manual-effort negotiation','compaction keeps notebook bytes']:[])],providerRequests:requests.length,mcpModes}
  writeFileSync(join(temp,'result.json'),JSON.stringify(result,null,2)+'\n')
  console.log(JSON.stringify(result,null,2));console.log('Disposable evidence:',temp)
} finally {
  await shutdown();provider.close();provider.closeAllConnections()
}
