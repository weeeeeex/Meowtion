// Real Settings/Editor components, headless Edge, disposable IPC fixtures only.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {mkdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {createServer} from 'vite'
import {chromium,expect} from '@playwright/test'
import ts from 'typescript'

const root=fileURLToPath(new URL('..',import.meta.url)), id='\0virtual:meowtion-polish-qa.jsx'
const fixture=`
import React,{useState} from 'react'
import {createRoot} from 'react-dom/client'
import Settings from '/ui/Settings.tsx'
import {due} from '/ui/UpdateSettings.tsx'
window.qa.due=due
import Editor from '/ui/Editor.tsx'
import {PageGlyph} from '/ui/PageGlyph.tsx'
import '/ui/Shell.css'
import '/ui/Motion.css'
import '/ui/typography.css'
function Fixture(){
  const [settings,setSettings]=useState(false)
  const w={settings:{motion:true,centered:true,fitTables:true,showEdited:true,mentions:true,tabCompletion:true,
      sidebarSearch:true,chatTabs:true,showAgents:true,showFavorites:true},
    backdrop:'solid',setBackdrop(){},configure(){},notify:text=>window.qa.notices.push(text),
    flushWorkspace:async()=>{window.qa.flushes++;if(window.qa.failSave)throw Error('Fixture save failed')},
    current:{file:'pages/Fixture.md',title:'Fixture',icon:'🐈',children:[]},
    doc:{file:'pages/Fixture.md',body:'# Fixture\\n\\nFirst paragraph.\\n\\nSecond paragraph.\\n',icon:'🐈'},
    pages:[],models:[],busyId:null,editorKey:0,edit:text=>window.qa.edits.push(text),rename(){},
    assetUrl:async()=> 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=',
    upload:async()=>{window.qa.uploads++;await new Promise(done=>window.qa.finishUpload=done);return 'assets/Fixture.png'},
  }
  return <><button onClick={()=>setSettings(true)}>Open settings</button><div id="emoji-qa"><PageGlyph icon="🐈" size={24}/><PageGlyph icon="🇺🇦" size={24}/><PageGlyph icon="👩🏽‍💻" size={24}/></div>
    <div style={{height:600}}><Editor w={w}/></div>{settings&&<Settings w={w} close={()=>setSettings(false)}/>}</>
}
createRoot(document.getElementById('root')).render(<Fixture/>)
`
const server=await createServer({root,logLevel:'error',plugins:[{
  name:'polish-qa',resolveId(value){if(value===id)return id},load(value){if(value===id)return ts.transpileModule(fixture,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText},
  configureServer(vite){vite.middlewares.use(async(req,res,next)=>{
    if(req.url?.split('?')[0]!=='/__qa_polish.html')return next()
    res.setHeader('Content-Type','text/html')
    res.end(await vite.transformIndexHtml('/__qa_polish.html','<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:meowtion-polish-qa.jsx"></script></body></html>'))
  })},
}],server:{host:'127.0.0.1',port:0,open:false}})
let browser
try{
  await server.listen()
  const origin=`http://127.0.0.1:${server.httpServer.address().port}`
  browser=await chromium.launch({channel:process.env.QA_BROWSER_CHANNEL??'msedge',headless:true})
  for(const width of [1280,510,320]){
    const context=await browser.newContext({viewport:{width,height:800}}),page=await context.newPage(),errors=[],external=[]
    page.on('pageerror',error=>errors.push(error.message))
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin===origin||!['http:','https:'].includes(url.protocol))return route.continue()
      external.push(url.origin);return route.abort()
    })
    await page.addInitScript(()=>{
      window.qa={notices:[],edits:[],flushes:0,uploads:0,calls:[]}
      window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(command,args={})=>{
        window.qa.calls.push({command,op:args.op})
        if(command==='choose_data_folder')return 'D:\\Generic test data'
        if(command==='relocate_data')throw Error('Fixture: choose an empty folder')
        if(command==='download_update'){
          args.progress.onmessage(64*1024*1024)
          await new Promise(resolve=>window.qa.complete=resolve);return
        }
        if(command==='install_update')return
        if(command!=='notebook')throw Error('Unexpected IPC')
        if(args.op==='checkUpdate')return window.qa.offer??{status:'unconfigured'}
        if(args.op==='openReleases')return
        if(args.op==='dataLocation')return {root:'C:\\Generic test data'}
        if(['providers','mcpServers'].includes(args.op))return []
        if(args.op==='importInfo')return {root:'notebook',pages:0}
        if(args.op==='providerGuide'||args.op==='mcpGuide')return {json:'{}',configUrl:'file:///C:/Generic/config.json'}
        throw Error('Unexpected IPC '+args.op)
      }}
    })
    await page.goto(origin+'/__qa_polish.html',{timeout:120000})
    await expect(page.getByRole('textbox',{name:'Page content',exact:true})).toBeVisible()
    assert.equal(await page.locator('#emoji-qa img').count(),3)
    await expect.poll(()=>page.locator('#emoji-qa img').evaluateAll(images=>images.every(image=>image.complete&&image.naturalWidth>0))).toBe(true)
    assert.ok((await page.locator('#emoji-qa img').evaluateAll(images=>images.map(image=>image.src))).every(src=>new URL(src).pathname.includes('/ui/noto3d/emoji_u')&&new URL(src).pathname.endsWith('.webp')))
    await page.getByRole('button',{name:'Open settings',exact:true}).click()
    const settings=page.getByRole('dialog',{name:'Settings',exact:true})
    await expect(settings.getByRole('tab',{name:'Sidebar',exact:true})).toHaveCount(0)
    for(const label of ['Center pages','Fit tables to page','Show last edit time'])await expect(settings.getByRole('switch',{name:label,exact:true})).toHaveCount(0)
    await expect(settings.locator('summary')).toHaveCount(0)
    await expect(settings.locator('h3')).toHaveText(['Getting started','Window'])
    await expect(settings.getByRole('tabpanel')).not.toContainText(/Meowtion \d+\.|Copyright|PolyForm|HarmonyOS Sans|Noto 3D/)
    if(process.env.MEOWTION_QA_OUTPUT){
      mkdirSync(process.env.MEOWTION_QA_OUTPUT,{recursive:true})
      await settings.screenshot({path:join(process.env.MEOWTION_QA_OUTPUT,`appearance-${width}.png`),animations:'disabled'})
    }
    await settings.getByRole('tab',{name:'Editor',exact:true}).click()
    for(const label of ['Page mentions','Tab completion'])await expect(settings.getByRole('switch',{name:label,exact:true})).toHaveCount(0)
    await settings.getByRole('tab',{name:'AI',exact:true}).click()
    await expect(settings.getByRole('button',{name:'Manage chats',exact:true})).toHaveCount(0)
    await settings.getByRole('tab',{name:'Import',exact:true}).click()
    await expect(settings).not.toContainText('Save a bookmark')
    await settings.getByRole('tab',{name:'Legal',exact:true}).click()
    await expect(settings).toContainText('Copyright: weex | https://github.com/weeeeeex')
    await expect(settings).toContainText('PolyForm Noncommercial 1.0.0')
    await expect(settings.locator('summary')).toHaveText('HarmonyOS Sans Fonts License Agreement')
    await expect(settings).toContainText('Google Noto 3D © 2022 Google Inc.')
    await expect(settings).toContainText('SIL Open Font License 1.1')
    await expect(settings).toContainText('licenses/Noto-3D-OFL-1.1.txt')
    const tabs=await settings.getByRole('tab').allTextContents()
    assert.deepEqual(tabs.slice(-2),['Update','Legal'])
    const update=()=>settings.getByRole('tab',{name:'Update',exact:true}).click()
    await update()
    const check=settings.getByRole('button',{name:'Check for updates',exact:true})
    const releases=settings.getByRole('button',{name:'GitHub Releases',exact:true})
    const frequency=settings.getByLabel('Check automatically',{exact:true})
    await expect(frequency).toHaveValue('normal')
    assert.deepEqual(await frequency.locator('option').allTextContents(),['Every start','Daily','Every 2 days','Weekly','Never'])
    if(width>=510)assert.equal((await check.boundingBox()).y,(await releases.boundingBox()).y)
    await expect(settings.locator('.nf-updates h2 img')).toHaveCSS('border-radius','50%')
    const last=settings.locator('footer small'),version=settings.locator('footer span')
    await expect(last).toHaveText('Last checked: Never')
    await expect(version).toContainText('Version '+JSON.parse(readFileSync(new URL('../package.json', import.meta.url),'utf8')).version)
    const capture=process.env.MEOWTION_QA_OUTPUT
    if(capture){mkdirSync(capture,{recursive:true});await settings.screenshot({path:join(capture,`update-idle-${width}.png`),animations:'disabled'})}
    assert.deepEqual(await page.evaluate(()=>{
      const due=window.qa.due,d=86400000
      return [due('normal',d,3*d-1,false),due('normal',d,3*d,false),due('daily',d,2*d,false),due('weekly',d,7*d,false),due('weekly',d,8*d,false),due('startup',d,d,true),due('startup',d,10*d,false),due('never',0,10*d,true)]
    }),[false,true,true,false,true,true,false,false])
    await frequency.selectOption('never');await releases.click();await check.click()
    await expect(settings.getByRole('status')).toContainText('aren’t configured')
    await page.evaluate(()=>window.qa.offer={status:'available',size:160*1024*1024,version:'1.0.1'})
    await check.click();await settings.getByRole('button',{name:'Update',exact:true}).click()
    await expect(settings.getByRole('progressbar')).toHaveAttribute('value',String(64*1024*1024))
    await settings.getByRole('tab',{name:'Editor',exact:true}).click();await update()
    await expect(frequency).toHaveValue('never');await frequency.selectOption('normal')
    await expect(settings.getByRole('button',{name:'Downloading 40%'})).toBeVisible()
    await expect(last).not.toContainText('Never')
    const meta=await last.boundingBox(),build=await version.boundingBox()
    assert.ok(build.y>=meta.y+meta.height && build.y-meta.y-meta.height<=5)
    if(capture)await settings.screenshot({path:join(capture,`update-progress-${width}.png`),animations:'disabled'})
    await page.evaluate(()=>{window.qa.complete();window.qa.failSave=true})
    const install=settings.getByRole('button',{name:'Install and close'})
    await install.click();await expect(settings.getByRole('alert')).toContainText('Fixture save failed')
    assert.equal(await page.evaluate(()=>window.qa.calls.some(c=>c.command==='install_update')),false)
    await page.evaluate(()=>window.qa.failSave=false);await install.click()
    await expect.poll(()=>page.evaluate(()=>window.qa.calls.some(c=>c.command==='install_update'))).toBe(true)
    console.log(`PASS: ${width}px Update tab, schedule, placeholder, progress, save failure and install dispatch`)
    await settings.getByRole('tab',{name:'Storage',exact:true}).click()
    await expect(settings).toContainText('C:\\Generic test data')
    const move=settings.getByRole('button',{name:'Move data and restart',exact:true})
    await expect(move).toBeDisabled()
    await settings.getByRole('button',{name:'Browse…',exact:true}).click()
    await expect(settings.getByLabel('New data folder',{exact:true})).toHaveValue('D:\\Generic test data')
    await settings.getByRole('checkbox').check()
    await page.evaluate(()=>window.qa.failSave=true)
    await move.click()
    await expect(settings.getByRole('alert')).toHaveText('Error: Fixture save failed')
    assert.ok(!(await page.evaluate(()=>window.qa.calls)).some(call=>call.command==='relocate_data'))
    await page.evaluate(()=>window.qa.failSave=false)
    await move.click()
    await expect(settings.getByRole('alert')).toContainText('choose an empty folder')
    const bounds=await settings.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,panel:el.querySelector('[role=tabpanel]').clientWidth,panelScroll:el.querySelector('[role=tabpanel]').scrollWidth}))
    assert.ok(bounds.scroll<=bounds.width+1&&bounds.panelScroll<=bounds.panel+1,'Storage fits the settings layout')
    await settings.getByRole('button',{name:'Close settings',exact:true}).click()
    if(width===1280){
      const cursor=page.locator('.prosemirror-dropcursor-block,.prosemirror-dropcursor-inline')
      const target=page.locator('.bn-editor .bn-inline-content').first()
      const box=await target.boundingBox(),point={x:box.x+30,y:box.y+box.height-1}
      const transfer=await page.evaluateHandle(()=>{const data=new DataTransfer();data.setData('text/html','<img src="data:image/png;base64,iVBORw0KGgo=">');return data})
      await target.dispatchEvent('dragover',{dataTransfer:transfer,clientX:point.x,clientY:point.y})
      await expect(cursor).toHaveCount(1)
      const start=Date.now()
      await target.dispatchEvent('drop',{dataTransfer:transfer,clientX:point.x,clientY:point.y})
      await expect(cursor).toHaveCount(0,{timeout:500})
      assert.equal(await page.evaluate(()=>window.qa.uploads),1)
      assert.equal(await page.evaluate(()=>window.qa.edits.length),0,'Indicator disappears before pending upload finishes')
      await page.evaluate(()=>window.qa.finishUpload())
      await expect.poll(()=>page.evaluate(()=>window.qa.edits.some(text=>text.includes('assets/Fixture.png')))).toBe(true)
      console.log(`PASS: real editor browser-image drop line removed in ${Date.now()-start}ms; attachment inserted once`)
    }
    assert.deepEqual(errors,[]);assert.deepEqual(external,[])
    console.log(`PASS: ${width}px marked settings removals, Noto 3D/OFL notices, local lossless WebP including flag/ZWJ, storage consent/save failure/validation, no external asset requests`)
    await context.close()
  }
}finally{await browser?.close();await server.close()}
