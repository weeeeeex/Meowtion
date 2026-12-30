// node qa/tooltips.mjs — actual shell, synthetic notes and IPC, isolated headless Edge.
import assert from 'node:assert/strict'
import {mkdirSync} from 'node:fs'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium, expect} from '@playwright/test'
import {createServer, transformWithEsbuild} from 'vite'
import config from '../vite.config.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = resolve(process.env.MEOWTION_QA_OUTPUT ?? resolve(root, 'qa/.output/tooltips'))
const cacheDir = resolve(root, '../../scratch/vite-tooltips')
const browserTemp = resolve(root, '../../scratch/edge-tooltips')
const id = '\0virtual:tooltips-qa.jsx'
const fixture = `
import React, {useState} from 'react'
import {createRoot} from 'react-dom/client'
import Shell from '/ui/Shell.tsx'
import ArchiveDialog from '/ui/ArchiveDialog.tsx'
import Guide from '/ui/Guide.tsx'
import {useTooltips} from '/ui/tooltips.ts'
import '/ui/typography.css'

const pages = ['Field notes', 'Reading list', 'Weekend walks', 'Sketchbook', 'Garden journal'].map((title,i) => ({
  file: 'pages/'+title+'.md', title, icon: ['🌿','📚','🏔️','✏️',null][i], children: [],
}))
const current = pages[0]
const doc = {file: current.file, icon: current.icon, body:
  '# Field notes\\n\\nThe tide was out when we reached the headland. A pair of oystercatchers picked their way along the rocks.\\n\\n## Next walk\\n\\n- Follow the lower trail to the lighthouse.\\n- Bring the binoculars and a pencil.\\n- Sketch the cove from the footbridge.\\n'}
function Tips() { useTooltips(); return null }
function Fixture() {
  const [sidebar, setSidebar] = useState(innerWidth >= 920)
  const [ai, setAI] = useState(false)
  const [access, setAccess] = useState('ask')
  const [archive, setArchive] = useState(false)
  const [tour, setTour] = useState(false)
  const [extra, setExtra] = useState(false)
  const [tips, setTips] = useState(true)
  const [title, setTitle] = useState('Open details (Shift+Enter)')
  Object.assign(window.qa, {setExtra, setTitle, setTips, setTour})
  const w = {
    settings: {motion:true, sidebarSearch:true, chatTabs:true, showFavorites:true, centered:true,
      launcher:true, fitTables:true, quietEditor:true},
    current, doc, tree:pages, pages, tabs:pages.slice(0,2), activeTab:0, pinnedCount:0, breadcrumbs:[],
    favorites:[pages[1].file], recent:[], sidebar, toggleSidebar:()=>setSidebar(value=>!value),
    create:()=>window.qa.creates++, showArchive:()=>setArchive(true),
    archived:[{page:pages[4], path:'Private', descendants:[]}],
    ai, toggleAI:()=>setAI(value=>!value), prepareLevels:()=>{}, fullChat:false, floatingChat:false, access, setAccess, busyId:null,
    chat:{id:1,title:'',messages:[],draft:'',updated:0}, chats:[], profiles:[], levels:[],
    models:[['sample/quick','Quick'],['sample/compact','Compact'],['sample/standard','Standard'],['sample/large','Large']],
    endGuide:()=>setTour(false),
    profile:{name:'Meowtion AI',accessory:0}, skills:[], limits:{}, subscribeChat:()=>()=>{}, chatVersion:()=>0,
    windowAction:()=>{}, editorKey:0, notify:()=>{}, edit:()=>{},
  }
  return <>
    {tips && <Tips/>}
    <Shell w={w}/>
    {tour && <Guide w={w}/>}
    {archive && <ArchiveDialog w={w} close={()=>setArchive(false)}/>}
    {extra && <div style={{position:'fixed',right:0,bottom:0,zIndex:30,background:'#222'}}>
      <button id="extra" title={title} aria-describedby="note">Details</button>
      <span id="note">Additional help</span>
      <a id="link" title="Link title" href="#local">Local</a>
      <div contentEditable suppressContentEditableWarning><span id="prose" title="Note title">Note</span></div>
      <svg id="drawing" width="30" height="30"><title>SVG title</title><circle cx="15" cy="15" r="14"/></svg>
    </div>}
  </>
}
createRoot(document.getElementById('root')).render(<React.StrictMode><Fixture/></React.StrictMode>)
`

// Config loading via Vite's default bundler would put a temporary file in node_modules.
const server = await createServer({
  root, cacheDir, configFile:false, envFile:false, resolve:config.resolve, logLevel:'error',
  server:{host:'127.0.0.1',port:0,open:false,watch:null,hmr:false,fs:{allow:[root,cacheDir]}},
  optimizeDeps:{entries:['ui/Shell.tsx','ui/ArchiveDialog.tsx'], include:['react-dom/client','react/jsx-runtime']},
  plugins:[{
    name:'tooltips-qa', enforce:'pre',
    resolveId(source) { if (source === id) return id },
    transform(code,file) {
      // Limit the eager icon catalog to the local assets used in these notes.
      if (file.endsWith('/ui/pageIcons.ts')) return code.replace('emoji_u*.webp','emoji_u{1f33f,1f4da,1f3d4,270f,2604}.webp')
    },
    async load(source) {
      if (source === id) return (await transformWithEsbuild(fixture, 'fixture.jsx', {loader:'jsx',jsx:'automatic'})).code
    },
    configureServer(vite) {
      vite.middlewares.use(async (req,res,next) => {
        if (req.url?.split('?')[0] !== '/__qa_tooltips.html') return next()
        res.setHeader('Content-Type','text/html')
        res.end(await vite.transformIndexHtml('/__qa_tooltips.html', '<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:tooltips-qa.jsx"></script></body></html>'))
      })
    },
  }],
})

let browser
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  mkdirSync(output, {recursive:true})
  mkdirSync(browserTemp, {recursive:true})
  process.env.TEMP = process.env.TMP = browserTemp
  browser = await chromium.launch({channel:'msedge',headless:true})
  for (const width of [1240,375]) {
    const height = width === 375 ? 680 : 760
    const context = await browser.newContext({viewport:{width,height}, serviceWorkers:'block',
      reducedMotion:width === 375 ? 'reduce' : 'no-preference'})
    const errors = []
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin || !['http:', 'https:'].includes(url.protocol)) return route.continue()
      errors.push('Unexpected network request: '+url.origin)
      return route.abort()
    })
    const page = await context.newPage()
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message) })
    page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0,300)) })
    page.on('response', res => { if (res.status() >= 400) console.error(res.status(), res.url().split('?')[0]) })
    await page.addInitScript(() => {
      window.qa = {creates:0}
      window.__TAURI_INTERNALS__ = {invoke:async command => {
        if (command === 'is_maximized') return false
        throw Error('Unexpected IPC: '+command)
      }}
      Object.defineProperty(navigator,'clipboard',{value:{}})
    })
    await page.goto(origin+'/__qa_tooltips.html',{waitUntil:'commit',timeout:120000})
    await page.locator('.shell[data-ready]').waitFor({timeout:300000})
    await page.evaluate(() => document.fonts.ready)
    const button = name => page.getByRole('button',{name,exact:true})
    const tip = page.getByRole('tooltip')
    const label = tip.locator('span')
    const key = tip.locator('kbd')
    const none = () => expect(page.locator('.nf-tooltip')).toHaveCount(0)
    const shot = name => page.screenshot({path:resolve(output,`tooltip-${name}-${width}.png`),animations:'disabled'})
    async function check(text, shortcut='') {
      await expect(tip).toHaveCount(1)
      await expect(label).toHaveText(text)
      await expect(key).toHaveText(shortcut)
      if (!shortcut) await expect(key).toBeHidden()
      const rect = await tip.boundingBox()
      assert.ok(rect && rect.x >= 7 && rect.y >= 7 && rect.x + rect.width <= width - 7 && rect.y + rect.height <= height - 7,
        `Tooltip within ${width}×${height}: ${JSON.stringify(rect)}`)
      assert.equal(await tip.evaluate(node => getComputedStyle(node).pointerEvents),'none')
      return rect
    }
    if (width === 375) await button('Open sidebar (Ctrl+B)').click()
    const create = button('New page'), close = button('Close sidebar')
    await expect(create).toHaveAttribute('data-tooltip','New page (Ctrl+N)')
    await expect(create).toHaveAttribute('aria-keyshortcuts','Control+n')
    await expect(page.locator('.shell button[title]:not([title=""])')).toHaveCount(0)
    await expect(page.locator('.shell-star')).toHaveAccessibleName('Add to favorites')
    await expect(page.locator('.shell-actions > button')).toHaveAccessibleName('More actions')
    await expect(page.locator('.shell-tools > button').first()).toHaveAccessibleName('Edit Markdown source')
    const before = await create.boundingBox()
    await create.hover()
    await none()
    const first = await check('New page','Ctrl+N')
    assert.ok(first.y > before.y + before.height && first.height <= 36)
    assert.deepEqual(await create.boundingBox(),before,'Showing a tooltip preserves the toolbar geometry')
    if (width === 375) assert.equal(await tip.evaluate(el => el.getAnimations().length),0)
    await shot('new-page')
    await close.hover()
    await expect(label).toHaveText('Close sidebar',{timeout:350})
    assert.equal((await check('Close sidebar','Ctrl+B')).x,8)
    if (width === 375) await shot('left-edge')
    await page.keyboard.press('Escape')
    await none()
    await create.hover()
    await check('New page','Ctrl+N')
    await create.click()
    await none()
    assert.equal(await page.evaluate(() => window.qa.creates),1,'A click reaches the original action once')
    await page.keyboard.press('Shift+Tab')
    await expect(close).toBeFocused()
    await check('Close sidebar','Ctrl+B')
    await page.keyboard.press('Tab')
    await check('New page','Ctrl+N')
    await expect(create).toBeFocused()
    assert.equal(await create.getAttribute('aria-describedby'),await tip.getAttribute('id'))
    await page.keyboard.press('Escape')
    await none()
    await expect(create).toBeFocused()
    await expect(create).not.toHaveAttribute('aria-describedby', /.+/)
    await button('Trash').hover()
    const trash = await check('Trash')
    assert.ok(trash.y + trash.height < (await button('Trash').boundingBox()).y)
    if (width === 375) await shot('bottom-edge')
    await page.locator('.nb-side-scroll').first().dispatchEvent('scroll')
    await none()
    await page.locator('.nb-side-row').first().hover()
    await check('Reading list')
    await page.locator('.nb-side-row').first().locator('button').first().hover()
    await check('Page actions')
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    await none()
    await button('Archive').click()
    const archiveInput=page.locator('.na-content label input')
    await archiveInput.focus()
    await expect(archiveInput).toHaveCSS('outline-style','none')
    const focusedField = async field => {
      await expect(field).toHaveCSS('background-color','rgb(28, 28, 28)')
      await expect(field).toHaveCSS('border-radius','6px')
      await expect(field).toHaveCSS('box-shadow','none')
    }
    await focusedField(page.locator('.na-content label'))
    await page.locator('.na-open strong').hover()
    await check('Open Garden journal in read-only view')
    await expect(page.locator('dialog[open] .nf-tooltip:popover-open')).toHaveCount(1)
    await page.locator('.na-open small').hover()
    await check('pages/Garden journal.md')
    await button('Close archive').click()
    await none()
    if (width === 375) await close.click()
    await button('Close window').hover()
    const right = await check('Close window')
    assert.ok(Math.abs(right.x + right.width - width + 8) < 1)
    if (width > 375) await shot('right-edge')
    await button('Open AI chat').click()
    await button('Choose AI model').click()
    const input=page.locator('.nc-model .nc-filter input')
    await expect(input).toBeFocused()
    await expect(input).toHaveCSS('outline-style','none')
    await focusedField(page.locator('.nc-model .nc-filter'))
    const lens = page.locator('.nc-model .nc-filter > svg')
    const tint = await lens.evaluate(el => getComputedStyle(el).color)
    await page.locator('.nc-model .nc-popup').screenshot({path:resolve(output,`model-search-${width}.png`),animations:'disabled'})
    await input.fill('compact');await expect(page.locator('.nc-model .nc-options button')).toHaveCount(1)
    await input.press('ArrowDown');await expect(page.locator('.nc-model .nc-options button')).toBeFocused()
    await expect(lens).toHaveCSS('color',tint)
    await focusedField(page.locator('.nc-model .nc-filter'))
    await page.keyboard.press('Escape');await expect(button('Choose AI model')).toBeFocused()
    const access = button('Notebook access')
    await expect(access).toHaveAttribute('data-tooltip','Ask first')
    await access.click()
    await page.locator('.nc-approval .nc-options button[data-tooltip="Only Safe"]').click()
    await expect(access).toHaveAttribute('data-tooltip','Only Safe')
    await expect(access).toHaveAccessibleName('Notebook access')
    await access.hover()
    await check('Only Safe')
    await button('Hide chat').click()
    if(width>375) {
      await page.evaluate(()=>window.qa.setTour(true))
      const next=page.locator('.nf-guide-next')
      await next.click();await next.click()
      const spot=page.locator('.nf-guide-spot')
      await expect(spot).toBeVisible()
      await expect(spot).toHaveCSS('border-width','0px')
      await expect(spot).toHaveCSS('background-color','rgba(90, 166, 234, 0.12)')
      await page.screenshot({path:resolve(output,'guide-pages.png'),animations:'disabled'})
      await next.click();await expect(spot).toBeVisible()
      await page.screenshot({path:resolve(output,'guide-writing.png'),animations:'disabled'})
      await page.keyboard.press('Escape');await expect(spot).toHaveCount(0)
    }
    await page.evaluate(() => window.qa.setExtra(true))
    const extra = page.locator('#extra')
    await extra.hover()
    await check('Open details','Shift+Enter')
    await extra.evaluate(node => { node.title='Pending'; node.title='Ready' })
    await check('Ready')
    const long = 'A very long label · ' + 'example'.repeat(16)
    await page.evaluate(value => window.qa.setTitle(value),long)
    await check(long)
    await expect(extra).toHaveAttribute('aria-describedby','note')
    await expect(extra).toHaveAttribute('title','')
    await page.evaluate(() => window.qa.setTitle(undefined))
    await none()
    await expect(extra).not.toHaveAttribute('data-tooltip',/.+/)
    await expect(page.locator('#link')).toHaveAttribute('title','Link title')
    await expect(page.locator('#prose')).toHaveAttribute('title','Note title')
    await expect(page.locator('#drawing title')).toHaveText('SVG title')
    await page.locator('#link').hover()
    await page.evaluate(() => window.qa.setTitle('Updated label (draft)'))
    await extra.hover()
    await check('Updated label (draft)')
    await page.evaluate(() => window.qa.setExtra(false))
    await none()
    await button('Minimize').hover()
    await page.evaluate(() => window.qa.setTips(false))
    await expect(button('Minimize')).toHaveAttribute('title','Minimize')
    await page.waitForTimeout(500) // A pending hover timer must not reopen after teardown.
    await none()
    assert.deepEqual(errors,[])
    console.log(`PASS ${width}px: tooltip delay, shortcuts, navigation, focus, dismissal, modal, chat picker, React updates, content exclusions and edges`)
    await context.close()
  }
} finally {
  await browser?.close()
  await server.close()
}
