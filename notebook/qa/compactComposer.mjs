// Actual Composer, isolated headless browser. No desktop input/native API.
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import {createServer} from 'vite'
import {chromium,expect} from '@playwright/test'
const root=fileURLToPath(new URL('..',import.meta.url)),id='\0virtual:compact-composer-qa'
const fixture=`
import React,{useState,useRef} from 'react'
import {createRoot} from 'react-dom/client'
import Composer from '/ui/Composer.tsx'
import '/ui/Shell.css'
import '/ui/Motion.css'
function Fixture(){
  const [draft,setDraft]=useState(''),input=useRef(null)
  const w={chat:{id:1,draft},ai:true,pages:[],current:null,profile:{name:'Meowtion AI'},
    settings:{mentions:true,tabCompletion:true,motion:true},
    skills:[{name:'compact',prompt:'DO NOT SUBSTITUTE A CUSTOM PROMPT'}],
    draft:setDraft,openSettings:()=>window.qa.settings++,editSkills(){},personalize(){}}
  return <div className="shell"><div className="nc-composer" style={{width:'min(400px,100%)',marginTop:200}}>
    <Composer w={w} input={input} submit={()=>window.qa.sent.push(draft)}/>
  </div></div>
}
createRoot(document.getElementById('root')).render(<Fixture/>);`
const server=await createServer({root,logLevel:'error',plugins:[{
  name:'compact-composer-qa',resolveId:value=>value===id?id:undefined,
  async load(value){if(value===id){const ts=await import('typescript');return ts.default.transpileModule(fixture,{compilerOptions:{jsx:ts.default.JsxEmit.ReactJSX,module:ts.default.ModuleKind.ESNext,target:ts.default.ScriptTarget.ES2022}}).outputText}},
  configureServer(vite){vite.middlewares.use(async(req,res,next)=>{
    if(req.url?.split('?')[0]!=='/__qa_compact.html')return next()
    res.setHeader('Content-Type','text/html');res.end(await vite.transformIndexHtml('/__qa_compact.html','<!doctype html><html><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:compact-composer-qa"></script></body></html>'))
  })},
}],server:{host:'127.0.0.1',port:0,open:false}})
let browser
try{
  await server.listen();const origin=`http://127.0.0.1:${server.httpServer.address().port}`
  browser=await chromium.launch({channel:process.env.QA_BROWSER_CHANNEL??'msedge',headless:true})
  for(const width of [1280,320]){
    const context=await browser.newContext({viewport:{width,height:800}}),page=await context.newPage(),errors=[]
    page.on('pageerror',error=>{errors.push(error.message);console.error(error.message)})
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort())
    await page.addInitScript(()=>{window.qa={sent:[],settings:0}})
    await page.goto(origin+'/__qa_compact.html',{timeout:150000,waitUntil:'domcontentloaded'})
    const input=page.getByRole('textbox',{name:'AI message',exact:true})
    await input.fill('/compact')
    const options=page.getByRole('option')
    await expect(options.first()).toContainText('Compact chat context')
    await expect(options.first()).toContainText('keep pages and chat history')
    await input.press('Enter')
    await expect(input).toHaveValue('/compact ')
    assert.deepEqual(await page.evaluate(()=>window.qa.sent),[],'Selecting the command must not send unexpectedly')
    await input.press('Enter')
    assert.deepEqual(await page.evaluate(()=>window.qa.sent),['/compact '])
    await input.fill('/mcp')
    await expect(options.first()).toContainText('Manage MCP servers')
    await input.press('Enter')
    assert.equal(await page.evaluate(()=>window.qa.settings),1)
    assert.deepEqual(errors,[])
    await context.close()
  }
  console.log('PASS: real /compact composer autocomplete at 1280px and 320px, reserved-command precedence, deliberate send, /mcp unchanged')
}finally{await browser?.close();await server.close()}
