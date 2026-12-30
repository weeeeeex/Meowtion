// Actual Editor/BlockNote + native form controls, isolated headless Edge.
// Generic fixtures only; no desktop input, system clipboard or provider.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {createServer} from 'vite'
import {chromium, expect} from '@playwright/test'
import ts from 'typescript'

const root=fileURLToPath(new URL('..',import.meta.url)), id='\0virtual:field-caret-qa.jsx'
const fixture=`
import React,{useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import {BlockNoteEditor} from '@blocknote/core'
import {BlockNoteView} from '@blocknote/mantine'
import Editor from '/ui/Editor.tsx'
import {useFieldCaretMotion} from '/ui/fieldCaretMotion.ts'
import '/ui/Shell.css'
import '/ui/Motion.css'
import '/ui/typography.css'
import '/ui/Editor.css'
const blocks=BlockNoteEditor.create({initialContent:[
 {type:'heading',props:{level:2},content:'Heading Wi'},
 {type:'bulletListItem',content:'List Wi'},
 {type:'codeBlock',props:{language:'javascript'},content:'const Wi'},
 {type:'table',content:{type:'tableContent',rows:[{cells:['Cell Wi','Other']}]}},
 {type:'paragraph',content:[]},
]})
function Fixture(){
 const [enabled,setEnabled]=useState(true),[raw,setRaw]=useState(false)
 const dialog=useRef(null),popup=useRef(null)
 useFieldCaretMotion(enabled)
 window.qa={...window.qa,setEnabled,setRaw}
 const w={settings:{motion:enabled,centered:true,fitTables:true,mentions:true,tabCompletion:true,quietEditor:true},
 current:{file:'pages/Fixture.md',title:'Fixture',children:[]},
  doc:{file:'pages/Fixture.md',body:'# Fixture\\n\\nParagraph Wi\\n\\nSecond paragraph for caret travel.\\n'},pages:[],editorKey:Number(raw),raw,
 edit:text=>window.qa.edits.push(text),rename(){},notify(){},assetUrl:async()=>'',upload:async()=>''}
 return <>
 <section id="fields" style={{padding:16,display:'grid',gap:12,maxWidth:440}}>
  <input aria-label="Search fixture" type="search" defaultValue="Search Wi"/>
  <input aria-label="URL fixture" type="url" defaultValue="https://fixture.invalid/Wi"/>
  <input aria-label="Password fixture" type="password" defaultValue="GenericMaskedWi"/>
  <textarea aria-label="Instructions fixture" defaultValue="Instructions Wi" rows={3}/>
  <input aria-label="Read only fixture" readOnly defaultValue="Read only"/>
  <button onClick={()=>dialog.current.showModal()}>Open modal</button>
  <button onClick={()=>popup.current.showPopover()}>Open popover</button>
 </section>
 <dialog ref={dialog} style={{padding:32}}><input aria-label="Rename fixture" defaultValue="Rename Wi"/>
 <button onClick={()=>dialog.current.close()}>Close modal</button></dialog>
 <div popover="manual" ref={popup} style={{padding:32}}><input aria-label="Popup fixture" defaultValue="Popup Wi"/>
 <button onClick={()=>popup.current.hidePopover()}>Close popover</button></div>
 <section id="page" style={{height:430}}><Editor w={w}/></section>
 <section id="blocks" style={{height:440,overflow:'auto'}}><BlockNoteView editor={blocks} theme="dark"/></section>
 <div className="ncc-field"><textarea aria-label="Existing AI owner" defaultValue="AI Wi"/></div>
 </>
}
window.qa={edits:[]}
createRoot(document.getElementById('root')).render(<Fixture/> )
`

// Also reusable from the hidden packaged-native integration suite.
export async function traceField(page, field, edit, {motion=true, name='field'}={}) {
  await field.evaluate(el=>{el.focus()})
  await page.waitForTimeout(320)
  await field.evaluate(el=>{
    let start=null,frame=0,timer=0,finish,finished=false
    const samples=[],edits=[]
    const value=()=>el instanceof HTMLInputElement||el instanceof HTMLTextAreaElement?el.value:el.textContent
    const promise=new Promise(done=>finish=done)
    const sample=()=>{
      const overlay=document.querySelector('.nf-edit-caret'),line=overlay?.querySelector('.nf-edit-caret-line')
      const visible=!!overlay?.matches(':popover-open')
      const box=visible?line.getBoundingClientRect():null
      samples.push({t:performance.now()-start,visible,active:el.dataset.editCaret==='true',
        native:getComputedStyle(el).caretColor!=='rgba(0, 0, 0, 0)'&&getComputedStyle(el).caretColor!=='transparent',
        localX:visible?new DOMMatrixReadOnly(getComputedStyle(line).transform).m41:null,
        x:box?.left??null,y:box?.top??null,height:box?.height??null})
      if(!finished)frame=requestAnimationFrame(sample)
    }
    const done=()=>{
      if(finished)return;finished=true;cancelAnimationFrame(frame);clearTimeout(timer);clearTimeout(watchdog)
      el.removeEventListener('input',changed)
      finish({samples,edits,final:value(),focused:document.activeElement===el})
    }
    const changed=e=>{
      if(start===null){start=performance.now();queueMicrotask(sample)}
      edits.push({t:performance.now()-start,type:e.inputType,value:value()})
      clearTimeout(timer);timer=setTimeout(done,310)
    }
    const watchdog=setTimeout(done,5000)
    el.addEventListener('input',changed)
    window.__fieldTrace={promise,cancel:done}
  })
  await edit()
  const result=await page.evaluate(async()=>{const r=await window.__fieldTrace.promise;delete window.__fieldTrace;return r})
  const visible=result.samples.filter(s=>s.visible)
  assert.ok(result.edits.length,`${name}: native input must happen`)
  assert.ok(result.focused,`${name}: decorative top-layer caret must not steal focus`)
  assert.ok(result.samples.at(-1)?.native,`${name}: native caret must return`)
  if(motion){
    assert.ok(visible.length>=3,`${name}: no observed glide; ${result.edits.length} native edits; ${result.samples.length} observed frames`)
    assert.ok(visible.every(s=>s.active),`${name}: overlay must own native caret hiding`)
    const first=visible[0],last=visible.at(-1)
    assert.ok(Math.abs(last.x-first.x)>.5,`${name}: actual painted caret must move`)
    assert.ok(visible.some(s=>Math.abs(s.x-first.x)>.15&&Math.abs(s.x-last.x)>.15),`${name}: need intermediate frames`)
  } else assert.equal(visible.length,0,`${name}: native fallback must not show the overlay`)
  return result
}

async function aligned(field,result,rich=false){
 const native=await field.evaluate((el,rich)=>{
  if(rich){const rect=getSelection().getRangeAt(0).getBoundingClientRect();return {x:rect.left,y:rect.top,height:rect.height}}
  const style=getComputedStyle(el),box=el.getBoundingClientRect(),ctx=document.createElement('canvas').getContext('2d')
  ctx.font=`${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  if('letterSpacing'in ctx)ctx.letterSpacing=style.letterSpacing
  if('wordSpacing'in ctx)ctx.wordSpacing=style.wordSpacing
  let prefix=el.value.slice(0,el.selectionEnd).split('\n').at(-1)
  if(el.type==='password')prefix='\u2022'.repeat(prefix.length)
  return{x:box.left+el.clientLeft+parseFloat(style.paddingLeft)+ctx.measureText(prefix).width-el.scrollLeft}
 },rich)
 const last=result.samples.filter(s=>s.visible).at(-1)
 assert.ok(Math.abs(last.x-native.x)<1.2,`Caret must meet independent native destination: ${JSON.stringify({last,native})}`)
 if(rich)assert.ok(Math.abs(last.y-native.y)<1.2&&Math.abs(last.height-native.height)<1.2)
}

// Trace real pointer placement in the page; do not simulate selection changes.
export async function checkClickCaret(page,body) {
 const paragraphs=body.locator('.bn-inline-content')
 const first=paragraphs.first(),second=paragraphs.nth(1)
 await second.scrollIntoViewIfNeeded();await first.scrollIntoViewIfNeeded()
 const point=(block,n)=>block.evaluate((el,n)=>{
   const node=document.createTreeWalker(el,NodeFilter.SHOW_TEXT).nextNode()
   const r=new Range();r.setStart(node,Math.min(n,node.length));r.collapse(true)
   const box=r.getBoundingClientRect();return{x:box.left,y:box.top+box.height/2}
 },n)
 const a=await point(first,1),b=await point(second,10),c=await point(first,9)
 const click=p=>page.mouse.click(p.x,p.y)
 const caret=()=>page.evaluate(()=>{const r=getSelection().getRangeAt(0).getBoundingClientRect();return{x:r.left,y:r.top}})
 const before=await body.textContent()
 await click(a);await page.waitForTimeout(220)
 for (const dest of [c,b,a]) {
   const from=await caret()
   await page.evaluate(()=>{
     window.clickSamples=[]
     document.addEventListener('pointerdown',()=>{
       const sample=t=>{
         const line=document.querySelector('.nf-edit-caret:popover-open .nf-edit-caret-line')
         if(line){const r=line.getBoundingClientRect();window.clickSamples.push({t,x:r.left,y:r.top})}
         if(t-start<240)requestAnimationFrame(sample)
       }
       const start=performance.now();requestAnimationFrame(sample)
     },{once:true})
   })
   await click(dest);const to=await caret()
   assert.ok(Math.abs(to.x-dest.x)<1.5,'The real caret must move immediately')
   await page.waitForTimeout(275)
   const samples=await page.evaluate(()=>window.clickSamples)
   const distance=s=>Math.hypot(to.x-s.x,to.y-s.y)
   assert.ok(samples.length>=3,`missing click glide ${JSON.stringify({from,to,samples})}`)
   assert.ok(Math.abs(distance(samples[0])-distance(from))<1.5,JSON.stringify({from,to,samples}))
   for(const s of samples){
     const ratio=2**(-.06*(s.t-samples[0].t))
     assert.ok(Math.abs(distance(s)-ratio*distance(from))<1.5,JSON.stringify(samples))
   }
   assert.ok(distance(samples.at(-1))<2,JSON.stringify(samples))
   await expect(body).not.toHaveAttribute('data-edit-caret','true')
   console.log('PASS: page click',JSON.stringify({from,to,frames:samples.length,remaining:distance(samples.at(-1))}))
 }
 await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(c.x,c.y,{steps:4});await page.mouse.up()
 assert.ok(await page.evaluate(()=>!getSelection().isCollapsed))
 await expect(page.locator('.nf-edit-caret:popover-open')).toHaveCount(0)
 await page.emulateMedia({reducedMotion:'reduce'});await click(a);await click(b);await page.waitForTimeout(40)
 await expect(page.locator('.nf-edit-caret:popover-open')).toHaveCount(0)
 await page.emulateMedia({reducedMotion:'no-preference'});assert.equal(await body.textContent(),before)
}

async function run() {
 const server=await createServer({root,logLevel:'error',plugins:[{
  name:'field-caret-qa',resolveId(value){if(value===id)return id},
  load(value){if(value===id)return ts.transpileModule(fixture,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText},
  configureServer(vite){vite.middlewares.use(async(req,res,next)=>{
   if(req.url?.split('?')[0]!=='/__qa_field_caret.html')return next()
   res.setHeader('Content-Type','text/html')
   res.end(await vite.transformIndexHtml('/__qa_field_caret.html','<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:field-caret-qa.jsx"></script></body></html>'))
  })},
 }],server:{host:'127.0.0.1',port:0,open:false,watch:null}})
 let browser
 try {
  await server.listen()
  const origin=`http://127.0.0.1:${server.httpServer.address().port}`
  browser=await chromium.launch({channel:process.env.QA_BROWSER_CHANNEL??'msedge',headless:true})
  for(const width of [1280,510,320]){
   const context=await browser.newContext({viewport:{width,height:900},reducedMotion:'no-preference'})
   const page=await context.newPage(),errors=[],external=[]
   page.on('pageerror',e=>errors.push(e.message))
   await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===origin||!['http:','https:'].includes(url.protocol))return route.continue();external.push(url.origin);return route.abort()})
   await page.goto(origin+'/__qa_field_caret.html',{timeout:120000,waitUntil:'domcontentloaded'})
   await expect(page.getByRole('textbox',{name:'Page title',exact:true})).toBeVisible({timeout:90000})
   const type=async(label,text='M',options={})=>{
    const field=page.getByLabel(label,{exact:true})
    await field.scrollIntoViewIfNeeded();await field.focus();await field.press('Control+End')
    const result=await traceField(page,field,()=>field.pressSequentially(text,{delay:28}),{name:label,...options})
    if(options.motion!==false)await aligned(field,result)
    console.log(`PASS: ${width}px ${label}; ${result.samples.filter(s=>s.visible).length} painted frames`)
    return result
   }
   for(const label of ['Search fixture','URL fixture','Password fixture','Instructions fixture','Page title'])await type(label)
   const password=page.getByLabel('Password fixture',{exact:true})
   await password.focus();await password.press('End');await password.press('M')
   const leak=await page.locator('.nf-edit-caret-measure').evaluate(el=>el.textContent)
   assert.ok(!leak.includes('GenericMaskedWi'),'Password text must never enter the mirror DOM')
   await page.waitForTimeout(320)
   await expect(page.locator('.nf-edit-caret-measure')).toHaveText('')
   await page.getByRole('button',{name:'Open modal',exact:true}).click()
   await type('Rename fixture')
   await page.getByRole('button',{name:'Close modal',exact:true}).click()
   await page.getByRole('button',{name:'Open popover',exact:true}).click()
   await type('Popup fixture')
   await page.getByRole('button',{name:'Close popover',exact:true}).click()
   const body=page.getByRole('textbox',{name:'Page content',exact:true})
   const paragraph=body.locator('.bn-inline-content').first()
   await checkClickCaret(page,body)
   await paragraph.scrollIntoViewIfNeeded();await paragraph.click();await page.keyboard.press('End')
   const rich=await traceField(page,body,()=>page.keyboard.type('M'),{name:'Real page body'})
   await aligned(body,rich,true)
   assert.ok(rich.final.includes('Paragraph WiM'))
   for(const kind of ['heading','bulletListItem','codeBlock','table']){
    const block=page.locator(kind==='table'?'#blocks table td, #blocks table th':`#blocks [data-content-type="${kind}"] .bn-inline-content`).first()
    await block.scrollIntoViewIfNeeded();await block.click();await page.keyboard.press('End')
    const field=page.locator('#blocks [contenteditable=true]').first()
    const result=await traceField(page,field,()=>page.keyboard.type('M'),{name:`BlockNote ${kind}`})
    await aligned(field,result,true)
    console.log(`PASS: ${width}px rich ${kind}`)
   }
   const empty=page.locator('#blocks [data-content-type="paragraph"] .bn-inline-content').last()
   await empty.scrollIntoViewIfNeeded();await empty.click()
   const blockField=page.locator('#blocks [contenteditable=true]').first()
   await traceField(page,blockField,()=>page.keyboard.type('M'),{name:'empty rich block first character'})
   await traceField(page,blockField,()=>page.keyboard.press('Backspace'),{name:'rich block last-character deletion'})
   await page.evaluate(()=>window.qa.setRaw(true))
   await type('Markdown source')
   // The same native edit/selection behavior must survive every fallback.
   const field=page.getByLabel('Search fixture',{exact:true})
   await field.scrollIntoViewIfNeeded();await field.fill('Wi');await field.press('End')
   const rapid=await traceField(page,field,()=>field.pressSequentially('miWiM',{delay:12}),{name:'rapid retargeting'})
   assert.equal(rapid.final,'WimiWiM')
   const sustained=await traceField(page,field,()=>field.pressSequentially('i'.repeat(18),{delay:28}),{name:'sustained typing'})
   const first=sustained.samples.find(s=>s.visible),lastEdit=sustained.edits.at(-1).t
   assert.ok(sustained.samples.filter(s=>s.t>first.t&&s.t<lastEdit).every(s=>s.visible),'Sustained typing must not restart or starve the glide')
   await traceField(page,field,async()=>{for(let i=0;i<4;i++)await page.keyboard.press('Backspace',{delay:12})},{name:'backward deletion'})
   await field.fill('unchanged');await field.press('End');await field.press('Shift+ArrowLeft')
   await traceField(page,field,()=>field.press('x'),{name:'selection replacement',motion:false})
   await field.press('Control+z');await expect(field).toHaveValue('unchanged')
   for(const media of [{reducedMotion:'reduce'},{reducedMotion:'no-preference',forcedColors:'active'}]){
    await page.emulateMedia(media);await type('Search fixture','M',{motion:false})
   }
   await page.emulateMedia({reducedMotion:'no-preference',forcedColors:'none'})
   await page.evaluate(()=>window.qa.setEnabled(false));await type('Instructions fixture','M',{motion:false})
   assert.equal(await page.locator('.nf-edit-caret').count(),0)
   await page.evaluate(()=>window.qa.setEnabled(true));await type('Instructions fixture')
   if(width===1280){
    await field.fill('x'.repeat(20_001));await field.press('End')
    await traceField(page,field,()=>field.press('M'),{name:'very large field native fallback',motion:false})
    await field.fill('שלום ');await field.press('End')
    await traceField(page,field,()=>field.press('M'),{name:'ambiguous bidi native fallback',motion:false})
    await field.fill('Wi');await field.press('End')
    const single=await traceField(page,field,()=>field.press('M'),{name:'matching original timing'})
    const visible=single.samples.filter(s=>s.visible),origin=visible[0],end=visible.at(-1)
    // The original typing popover scales from .99 to 1. Its screen-space
    // position can drift by a fraction of a pixel even when the caret itself
    // is stationary. Verify both the local transform and the rendered bounds.
    const hold=visible.filter(s=>s.t-origin.t>=16&&s.t-origin.t<=30)
    assert.ok(hold.length && hold.every(s=>Math.abs(s.localX-origin.localX)<.01 && Math.abs(s.x-origin.x)<.5),
      '32 ms initial hold must be painted: '+JSON.stringify(visible.map(s=>({t:s.t-origin.t,x:s.x-origin.x,localX:s.localX-origin.localX}))))
    assert.ok(end.t-origin.t>=144&&end.t-origin.t<=212,'Same bounded 32+144 ms envelope as AI caret')
    await field.fill('undo');await field.press('End')
    await traceField(page,field,()=>field.press('M'),{name:'undo/redo fixture typing'})
    await field.press('Control+z');await expect(field).toHaveValue('undo')
    await field.press('Control+y');await expect(field).toHaveValue('undoM')
    await traceField(page,field,()=>field.evaluate(el=>{
      el.dispatchEvent(new Event('paste',{bubbles:true}))
      el.setRangeText(' pasted',el.selectionStart,el.selectionEnd,'end')
      el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:' pasted'}))
    }),{name:'paste without touching system clipboard',motion:false})
    await expect(field).toHaveValue('undoM pasted')
    const area=page.getByLabel('Instructions fixture',{exact:true})
    await area.scrollIntoViewIfNeeded()
    await area.fill('A long wrapped paragraph. '.repeat(12)+'\nTail Wi');await area.press('Control+End')
    await traceField(page,area,()=>area.press('M'),{name:'wrapped and internally scrolled textarea'})
    assert.ok(await area.evaluate(el=>el.scrollHeight>el.clientHeight&&el.scrollTop>0))
    for(const name of ['scroll','resize','selection','blur']){
      await area.fill('Wi');await area.press('End');await page.waitForTimeout(320)
      await area.press('M');await expect(area).toHaveAttribute('data-edit-caret','true')
      await area.evaluate((el,name)=>{
        if(name==='scroll')el.dispatchEvent(new Event('scroll'))
        if(name==='resize')window.dispatchEvent(new Event('resize'))
        if(name==='selection'){el.setSelectionRange(0,1);document.dispatchEvent(new Event('selectionchange'))}
        if(name==='blur')el.blur()
      },name)
      await expect(page.locator('.nf-edit-caret:popover-open')).toHaveCount(0)
      assert.equal(await area.getAttribute('data-edit-caret'),null,`${name}: native cursor restored immediately`)
    }
    const readOnly=page.getByLabel('Read only fixture',{exact:true})
    await readOnly.focus();await readOnly.press('M');await expect(readOnly).toHaveValue('Read only')
    await page.evaluate(()=>{const el=document.createElement('input');el.setAttribute('aria-label','Dynamic field');el.value='Dynamic Wi';document.body.append(el)})
    await type('Dynamic field')
    const dynamic=page.getByLabel('Dynamic field',{exact:true})
    await dynamic.press('M');await dynamic.evaluate(el=>el.remove())
    await expect(page.locator('.nf-edit-caret:popover-open')).toHaveCount(0)
   }
   const cdp=await context.newCDPSession(page)
   await field.focus();await field.fill('')
   await cdp.send('Input.imeSetComposition',{text:'に',selectionStart:1,selectionEnd:1})
   assert.equal(await field.getAttribute('data-edit-caret'),null)
   await cdp.send('Input.insertText',{text:'日本語'});await expect(field).toHaveValue('日本語')
   await cdp.detach()
   await type('Existing AI owner','M',{motion:false})
   assert.deepEqual(errors,[]);assert.deepEqual(external,[])
   console.log(`PASS: ${width}px field caret, password masking, top-layer dialogs/popovers, real editor, undo, selection, IME and motion/accessibility fallbacks`)
   await context.close()
  }
 } finally {await browser?.close();await server.close()}
}

if(process.argv[1]===fileURLToPath(import.meta.url))await run()
