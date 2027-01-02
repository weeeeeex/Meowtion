// Real React components in a disposable headless browser; no native app or user profile.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { chromium, expect } from '@playwright/test'

const root = fileURLToPath(new URL('..', import.meta.url)), id = '\0virtual:ui-release-fixes-qa'
const fixture = `
import React,{useCallback,useRef,useState} from 'react'
import {createRoot} from 'react-dom/client'
import Composer from '/ui/Composer.tsx'
import Chat from '/ui/Chat.tsx'
import Editor from '/ui/Editor.tsx'
import Sidebar from '/ui/Sidebar.tsx'
import Find from '/ui/Find.tsx'
import {useLayout} from '/ui/Shell.tsx'
import {pageForHref,referenceTransfer} from '/ui/pageReferences.ts'
import '/ui/Shell.css'
import '/ui/Motion.css'
import '/ui/typography.css'
const noop=()=>{},subscribe=()=>noop,version=()=>0
const pages=[{file:'pages/Alpha.md',title:'Alpha',icon:null,children:[]},
  {file:'pages/Beta.md',title:'Beta',icon:null,children:[]},
  {file:'pages/Routes/Gamma.md',title:'Gamma',icon:null,children:[]}]
const settings={mentions:true,tabCompletion:true,motion:false,chatTabs:true,sidebarSearch:true,
  showAgents:true,showFavorites:true,showChanges:true,compareVersions:true,centered:true,fitTables:true,
  compactApproval:false,headerNewChat:true,launcher:false,quietEditor:true}
function LayoutFixture(){
  const [sidebar,setSide]=useState(true),[ai,setAI]=useState(true)
  const toggleSidebar=useCallback(()=>setSide(value=>!value),[]),toggleAI=useCallback(()=>setAI(value=>!value),[])
  const w={sidebar,ai,toggleSidebar,toggleAI,current:pages[0],settings,fullChat:false}
  const layout=useLayout(w)
  return <><output id="layout">{JSON.stringify({sidebar,ai,sideDrawer:layout.floatingSide,chatDrawer:layout.floatingChat,
    sideWidth:layout.sideWidth,chatWidth:layout.chatWidth})}</output>
    <button onClick={toggleSidebar}>Toggle sidebar</button><button onClick={toggleAI}>Toggle chat</button></>
}
function Fixture(){
  const [draft,setDraft]=useState(''),[model,setModel]=useState('test/one'),[level,setLevel]=useState('high'),[access,setAccess]=useState('review')
  const changes=pages.slice(0,2).map(page=>({file:page.file,before:'# '+page.title+'\\n\\nOld text',after:'# '+page.title+'\\n\\nNew text'}))
  const chat={id:1,draft,title:'QA chat',model,messages:[{role:'user',text:'Edit two pages'},
    {role:'assistant',text:'Updated both pages. [Official announcement](https://example.com)',activity:'Reading Beta.md',startedAt:window.qa.startedAt,changes}]}
  const w={chat,chats:[chat],ai:true,sidebar:true,busyId:1,pages,tree:pages,current:pages[0],
    doc:{file:pages[0].file,body:'# Alpha\\n\\n[Beta](Beta.md)\\n\\nA page paragraph.\\n',revision:'qa'},editorKey:1,
    profile:{name:'Meowtion AI',accessory:0},profiles:[],settings,skills:[],favorites:[],recent:[],archived:[],
    breadcrumbs:[pages[0]],models:[['test/one','Model One'],['test/two','Model Two']],limits:{},levels:[['high','High'],['low','Low']],
    level,levelName:level==='high'?'High':'Low',access,modelLoading:false,loadingLevels:false,fullChat:false,searchOpen:false,
    subscribeChat:subscribe,chatVersion:version,prepareLevels:noop,draft:setDraft,ask:setDraft,setModel,setLevel,setAccess,
    notify:noop,open:noop,follow:href=>window.qa.links.push(href),edit:noop,rename:noop,setIcon:noop,
    openSettings:noop,editSkills:noop,personalize:noop,stop:noop,newChat:noop,toggleSidebar:noop,toggleAI:noop,
    create:noop,windowAction:noop,movePages:()=>{window.qa.moves++;return Promise.resolve({})},
    jumpToEdit:noop,revert:noop}
  return <div className="shell" style={{display:'grid',gridTemplateColumns:'260px minmax(0,1fr) 400px'}}>
    <div><Sidebar w={w}/></div>
    <main className="shell-main" style={{height:'100vh',minWidth:0}}><div id="gutter" style={{height:35,flex:'none'}}/><Editor w={w}/></main>
    <aside className="shell-chat" style={{width:400,margin:0}}><Chat w={w}/></aside>
    <Find w={w}/><output id="draft" hidden>{draft}</output><output id="choices" hidden>{JSON.stringify({model,level,access})}</output>
  </div>
}
window.qa.helpers={pageForHref:(href,source,extra=[])=>pageForHref(href,[...pages,...extra],source)?.file,
  transfer:(plain,html='',extra=[])=>{const data=new DataTransfer();data.setData('text/plain',plain);data.setData('text/html',html);return referenceTransfer(data,[...pages,...extra],'pages/Alpha.md')}}
createRoot(document.getElementById('root')).render(location.search==='?layout'?<LayoutFixture/>:<Fixture/>);`

const server = await createServer({ root, configLoader: 'native', logLevel: 'error', plugins: [{
  name: 'ui-release-fixes-qa', resolveId: value => value === id ? id : undefined,
  async load(value) {
    if (value !== id) return
    const ts = await import('typescript')
    return ts.default.transpileModule(fixture, { compilerOptions: { jsx: ts.default.JsxEmit.ReactJSX,
      module: ts.default.ModuleKind.ESNext, target: ts.default.ScriptTarget.ES2022 } }).outputText
  },
  configureServer(vite) {
    vite.middlewares.use(async (req, res, next) => {
      if (req.url?.split('?')[0] !== '/__qa_release.html') return next()
      res.setHeader('Content-Type', 'text/html')
      res.end(await vite.transformIndexHtml('/__qa_release.html', '<!doctype html><html><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:ui-release-fixes-qa"></script></body></html>'))
    })
  },
}], server: { host: '127.0.0.1', port: 0, open: false } })

let browser
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({ channel: process.env.QA_BROWSER_CHANNEL ?? 'msedge', headless: true })
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } })
  const page = await context.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await page.addInitScript(() => { window.qa = { startedAt: Date.now() - 2500, links: [], moves: 0 } })
  await page.goto(origin + '/__qa_release.html', { waitUntil: 'networkidle', timeout: 150000 })
  const input = page.getByRole('textbox', { name: 'AI message', exact: true })
  await expect(input).toBeVisible()

  assert.equal(await page.evaluate(() => window.qa.helpers.pageForHref('../Beta.md', 'pages/Routes/Gamma.md')), 'pages/Beta.md')
  assert.equal(await page.evaluate(() => window.qa.helpers.pageForHref('https://example.com/Beta.md')), undefined)
  assert.equal(await page.evaluate(() => window.qa.helpers.transfer('Beta')), '[[pages/Beta.md]]')
  assert.equal(await page.evaluate(() => window.qa.helpers.transfer('[Beta](Beta.md)')), '[[pages/Beta.md]]')
  assert.equal(await page.evaluate(() => window.qa.helpers.transfer('https://example.com/Beta.md')), null)
  assert.equal(await page.evaluate(() => window.qa.helpers.transfer('Beta', '', [{file:'pages/Other/Beta.md',title:'Beta',icon:null,children:[]} ])), null)
  assert.equal(await page.evaluate(() => window.qa.helpers.transfer('See Beta for details', '<p>See <a href="Beta.md">Beta</a> for details</p>')), 'See [[pages/Beta.md]] for details')

  await input.evaluate(el => {
    const data = new DataTransfer()
    data.setData('text/plain', 'Beta')
    data.setData('text/html', '<a href="Beta.md">Beta</a>')
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
  await expect(page.locator('#draft')).toHaveText('[[pages/Beta.md]]')
  await expect(input).toHaveValue('Beta')
  assert.equal(await page.locator('.ncc-mirror span').evaluate(el => getComputedStyle(el).color), 'rgb(115, 164, 240)')

  // The sidebar uses real pointer capture, rather than a synthesized HTML drop.
  await input.fill('')
  const source = await page.locator('.nb-side-row').filter({ has: page.locator('.nb-side-label', { hasText: /^Beta$/ }) }).boundingBox()
  const target = await page.locator('.nc-scroll').boundingBox()
  await page.mouse.move(source.x + 75, source.y + source.height / 2)
  await page.mouse.down()
  await page.mouse.move(target.x + 60, target.y + 75, { steps: 12 })
  await expect(page.locator('.nc-chat')).toHaveAttribute('data-page-drop', '')
  await page.mouse.up()
  await expect(page.locator('#draft')).toHaveText('[[pages/Beta.md]] ')
  assert.equal(await page.evaluate(() => window.qa.moves), 0)

  // A real document anchor supplies canonical identity to native drag/drop.
  const documentLink = page.locator('.bn-editor a').filter({ hasText: /^Beta$/ })
  await expect(documentLink).toHaveAttribute('draggable', 'true')
  const copied = await documentLink.evaluate(el => {
    const range = document.createRange()
    range.selectNodeContents(el)
    const selection = window.getSelection()
    selection.removeAllRanges(); selection.addRange(range)
    const data = new DataTransfer()
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }))
    return {custom:data.getData('application/x-meowtion-pages'),plain:data.getData('text/plain')}
  })
  assert.deepEqual(JSON.parse(copied.custom), ['pages/Beta.md'])
  assert.equal(copied.plain, 'Beta')
  const reference = await documentLink.evaluate(el => {
    const data = new DataTransfer()
    el.dispatchEvent(new DragEvent('dragstart', { dataTransfer: data, bubbles: true, cancelable: true }))
    return {custom:data.getData('application/x-meowtion-pages'),href:el.getAttribute('href'),html:el.outerHTML,
      resolved:window.qa.helpers.pageForHref(el.getAttribute('href'),'pages/Alpha.md')}
  })
  assert.ok(reference.custom, JSON.stringify(reference))
  assert.deepEqual(JSON.parse(reference.custom), ['pages/Beta.md'])
  await input.fill('')
  await page.locator('.nc-scroll').evaluate((el, custom) => {
    const data = new DataTransfer()
    data.setData('application/x-meowtion-pages', custom)
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }))
  }, reference.custom)
  await expect(page.locator('#draft')).toHaveText('[[pages/Beta.md]] ')
  await input.fill('')
  await documentLink.dragTo(page.locator('.nc-scroll'), { targetPosition: { x: 70, y: 80 } })
  await expect(page.locator('#draft')).toHaveText('[[pages/Beta.md]] ')
  await expect(documentLink).toHaveCount(1)
  await documentLink.click()
  assert.deepEqual(await page.evaluate(() => window.qa.links), ['Beta.md'])
  await page.evaluate(() => { window.qa.links = [] })

  // Reproduce WebView2 retaining composer focus when page whitespace is clicked.
  await input.focus()
  await page.locator('#gutter').dispatchEvent('pointerdown', { pointerId: 1, button: 0 })
  await page.keyboard.press('Control+f')
  await expect(page.getByRole('textbox', { name: 'Find in page', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await input.click()
  await page.keyboard.press('Control+f')
  await expect(page.getByRole('textbox', { name: 'Find in chat', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')

  for (const [name, label] of [['model', 'Model Two'], ['effort', 'Low'], ['approval', 'Read only']]) {
    const picker = page.locator('.nc-' + name)
    await expect(picker.locator(':scope > button')).toBeEnabled()
    await picker.locator(':scope > button').click()
    await picker.locator('.nc-options button').filter({ hasText: label }).click()
  }
  assert.deepEqual(JSON.parse(await page.locator('#choices').textContent()), { model: 'test/two', level: 'low', access: 'read' })
  await expect(page.locator('.nc-activity')).toContainText('Reading Beta.md')
  await expect(page.locator('.nc-activity time')).toHaveText(/^\d+:\d{2}$/)
  assert.ok(await page.locator('.nc-activity time').evaluate(el => Number(el.dateTime.slice(2, -1))) >= 2)

  await expect(page.locator('.nr-review .nr-row')).toHaveCount(2)
  for (const title of ['Alpha', 'Beta']) {
    await page.locator('.nr-row').filter({ has: page.locator('.nr-title', { hasText: title }) }).getByRole('button', { name: 'Show changes' }).click()
    await expect(page.getByRole('dialog', { name: 'Changes to ' + title })).toBeVisible()
    await page.getByRole('button', { name: 'Close review' }).click()
  }
  await page.getByRole('link', { name: 'Official announcement' }).click()
  assert.deepEqual(await page.evaluate(() => window.qa.links), ['https://example.com'])
  await page.screenshot({path:fileURLToPath(new URL('./.output/ui-release-fixes.png',import.meta.url))})

  await page.goto(origin + '/__qa_release.html?layout', { waitUntil: 'networkidle' })
  const layout = async () => JSON.parse(await page.locator('#layout').textContent())
  for (const width of [1000, 850]) {
    await page.setViewportSize({ width, height: 900 })
    await expect.poll(layout).toMatchObject({ sidebar: true, ai: true, sideDrawer: false, chatDrawer: false })
  }
  await page.setViewportSize({ width: 790, height: 900 })
  await expect.poll(layout).toMatchObject({ sidebar: false, ai: true, sideDrawer: true, chatDrawer: false })
  await page.setViewportSize({ width: 610, height: 900 })
  await expect.poll(layout).toMatchObject({ sidebar: false, ai: false, sideDrawer: true, chatDrawer: true })
  await page.setViewportSize({ width: 1000, height: 900 })
  await expect.poll(layout).toMatchObject({ sidebar: true, ai: true })
  await page.setViewportSize({ width: 790, height: 900 })
  await expect.poll(layout).toMatchObject({ sidebar: false, ai: true })
  await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await page.setViewportSize({ width: 1000, height: 900 })
  await expect.poll(layout).toMatchObject({ sidebar: false, ai: true })
  await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await page.getByRole('button', { name: 'Toggle chat' }).click()
  await page.setViewportSize({ width: 600, height: 900 })
  await page.setViewportSize({ width: 1000, height: 900 })
  await expect.poll(layout).toMatchObject({ sidebar: false, ai: false })
  assert.deepEqual(errors, [])
  await context.close()
  console.log('PASS: references paste/drag, blue chips, pane-specific Find, live controls/timer, multi-page review, links, responsive restore/manual visibility')
} finally {
  await browser?.close()
  await server.close()
}
