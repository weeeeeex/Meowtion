// Run with node qa/workspaceIcon.mjs. Only the two components and synthetic notes are mounted.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { build, normalizePath } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = join(root, 'qa/.output/workspaceIcon')
const scratch = join(output, 'scratch')
await mkdir(scratch, {recursive: true})
process.env.TMP = process.env.TEMP = scratch

const entry = normalizePath(join(root, 'qa/workspaceIcon.fixture.jsx'))
const fixture = `
import {useState} from 'react'
import {createRoot} from 'react-dom/client'
import Sidebar from '../ui/Sidebar'
import {PageIcon} from '../ui/PageIcon'
import '../ui/Editor.css'
import '../ui/Shell.css'
import '../ui/Motion.css'
import '../ui/typography.css'

const qa = window.qa = {writes: [], notices: []}
window.__TAURI_INTERNALS__ = {invoke: async (command, payload) => qa.writes.push([command, payload])}
const notes = [['Reading list', '📚'], ['Garden journal', '🌱'], ['June sketches', '🎨'], ['Weekend walks', '🥾']]
  .map(([title, icon]) => ({title, icon, file: title + '.md', children: []}))
function Fixture() {
  const [active, select] = useState(0)
  const [sidebar, show] = useState(true)
  qa.select = select
  qa.show = show
  const pages = active === null ? [] : notes
  const current = pages[active] ?? null
  const w = {
    pages, tree: pages, current, doc: current, breadcrumbs: [], sidebar, favorites: [], profiles: [], chats: [],
    recent: pages.map(p => p.file), settings: {sidebarSearch: true, chatTabs: true},
    setIcon: icon => qa.writes.push(['setIcon', icon]), notify: text => qa.notices.push(text),
    open: file => select(pages.findIndex(p => p.file === file)), toggleSidebar: () => show(!sidebar),
  }
  const narrow = innerWidth < 920
  const width = narrow ? '212px' : '277px'
  return <div className="shell" data-sidebar={sidebar} style={{'--side-alone': width, '--side-paired': width}}>
    {narrow && sidebar && <div className="shell-shade shell-side-shade" />}
    <aside className={narrow ? 'shell-sidebar shell-drawer' : 'shell-sidebar'} inert={!sidebar}>
      <Sidebar w={w}/>
    </aside>
    <main className="editor-scroll" style={{flex: 1}} inert={narrow && sidebar}>
      {current && <div className="editor-page"><div className="editor-heading">
        <PageIcon w={w}/><div className="editor-title">{current.title}</div>
      </div></div>}
    </main>
  </div>
}
createRoot(document.getElementById('root')).render(<Fixture/>)`

// Bundle just the fixture in memory so the Noto URL index doesn't issue thousands
// of dev-module requests. No app entry, project config, output directory or profile.
const bundle = await build({
  root, configFile: false, envFile: false, publicDir: false, cacheDir: join(scratch, 'vite'),
  esbuild: {jsx: 'automatic'}, logLevel: 'error',
  plugins: [{name: 'workspace-icon-fixture', resolveId: id => id === entry ? id : null,
    load: id => id === entry ? fixture : null}],
  build: {write: false, target: 'chrome120', minify: false, reportCompressedSize: false,
    rollupOptions: {input: entry, output: {entryFileNames: 'fixture.js'}}},
})
const files = new Map(bundle.output.map(f => ['/' + f.fileName, f.type === 'chunk' ? f.code : f.source]))
const styles = [...files.keys()].filter(f => f.endsWith('.css')).map(f => `<link rel="stylesheet" href="${f}">`).join('')
files.set('/index.html', `<!doctype html><meta charset="utf-8">${styles}<div id="root"></div><script type="module" src="/fixture.js"></script>`)
const mime = {'.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.ttf': 'font/ttf'}
const server = createServer((req, res) => {
  if (!files.has(req.url)) return res.writeHead(404).end()
  res.setHeader('Content-Type', mime[extname(req.url)] ?? 'application/octet-stream')
  res.end(files.get(req.url))
})

async function exercise(page, size) {
  const button = name => page.getByRole('button', {name, exact: true})
  const icon = button('Change workspace icon')
  const menu = button('Meowtion')
  const recentPages = page.getByRole('menu', {name: 'Recent pages'})
  const panel = page.getByRole('group', {name: 'Workspace icon'})
  const filter = page.getByRole('textbox', {name: 'Search emoji'})
  const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('nf:workspaceIcon')))
  const writes = () => page.evaluate(() => window.qa.writes)
  const cat = () => expect(icon.locator('.nf-mascot')).toBeVisible()

  await cat()
  await expect(page.locator('.nb-side-top .nf-mascot')).toBeVisible()
  await expect(page.locator('.nb-side-footer .nf-mascot')).toHaveCount(1)
  await menu.click()
  await expect(recentPages).toBeVisible()
  await expect(panel).toHaveCount(0)
  await icon.click()
  await expect(recentPages).toHaveCount(0)
  await expect(filter).toBeFocused()
  assert.ok(await filter.evaluate(el => getComputedStyle(el).outlineStyle === 'none' && getComputedStyle(el.parentElement).boxShadow === 'none'),
    'The icon filter should keep the same surface as focus moves')
  await expect(filter.locator('..')).toHaveCSS('background-color', 'rgb(28, 28, 28)')
  await expect(button('Meowtion logo')).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(async () => {
    await document.fonts.ready
    const grid = document.querySelector('.editor-icon-grid').getBoundingClientRect()
    await Promise.all([...document.images].filter(img => img.getBoundingClientRect().top < grid.bottom || !img.closest('.editor-icon-grid'))
      .map(img => img.decode()))
  })
  const [anchor, label, archive, trash, picker] = await Promise.all([icon, menu, button('Archive'), button('Trash'), panel].map(el => el.boundingBox()))
  const {width} = page.viewportSize()
  assert.ok(anchor.x + anchor.width <= label.x && label.x + label.width <= archive.x && archive.x + archive.width <= trash.x)
  assert.ok([label, archive, trash].every(box => box.y === anchor.y && box.height === anchor.height))
  assert.ok(picker.x >= 8 && picker.x + picker.width <= width - 8 && picker.y >= 8 && picker.y + picker.height <= anchor.y - 5)
  assert.ok(await menu.locator('span').evaluate(el => el.scrollWidth <= el.clientWidth))
  assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight))
  await page.screenshot({path: join(output, 'workspace-icon-' + size + '.png'), animations: 'disabled'})

  await button('Animals & Nature').click()
  await expect(button('Animals & Nature')).toHaveAttribute('aria-pressed', 'true')
  await filter.press('ArrowDown')
  await expect(panel.locator('[data-section="nature"] button').first()).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(panel.locator('[data-section="nature"] button').nth(1)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(icon).toBeFocused()
  await expect(panel).toHaveCount(0)
  assert.equal(await saved(), null)
  if (await page.evaluate(() => CSS.supports('reading-flow: flex-visual'))) {
    await page.keyboard.press('Tab')
    await expect(menu).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(icon).toBeFocused()
  }
  await icon.press('Enter')
  await filter.fill('rocket')
  await expect(panel.locator('[data-emoji]').first()).toHaveAttribute('data-emoji', '🚀')
  await filter.press('Enter')
  await expect(icon.locator('img')).toHaveAttribute('src', /emoji_u1f680[-.]/)
  await expect(icon).toBeFocused()
  assert.equal(await saved(), '🚀')
  await page.getByRole('treeitem', {name: 'Garden journal'}).click()
  await expect(page.locator('.editor-title')).toHaveText('Garden journal')
  await expect(icon.locator('img')).toHaveAttribute('src', /emoji_u1f680[-.]/)
  assert.deepEqual(await writes(), [])

  await page.reload()
  await expect(icon.locator('img')).toHaveAttribute('src', /emoji_u1f680[-.]/)
  await page.evaluate(() => window.qa.select(null))
  await expect(button('Add a page')).toBeVisible()
  await icon.click()
  await expect(panel.locator('[data-section="recent"] button').nth(1)).toHaveAttribute('data-emoji', '🚀')
  await button('Random emoji').click()
  const random = await saved()
  assert.ok(random && random !== '🚀')
  await icon.click()
  await panel.locator('[data-section="recent"] [data-emoji="🚀"]').click()
  assert.equal(await saved(), '🚀')
  await icon.click()
  await button('Remove').click()
  await cat()
  await icon.click(); await filter.fill('comet');await filter.press('Enter')
  await expect(icon.locator('img')).toHaveAttribute('src', /emoji_u2604[-.]/)
  await icon.click(); await filter.fill('meowtion'); await button('Meowtion logo').click()
  await cat()
  assert.deepEqual(await writes(), [])
  await icon.click()
  await menu.click()
  await expect(panel).toHaveCount(0)
  await expect(recentPages).toContainText('No recent pages')
  await page.keyboard.press('Escape')
  await expect(menu).toBeFocused()
  assert.deepEqual(await page.evaluate(() => window.qa.notices), [])

  await page.reload()
  await cat()
  await icon.click()
  await page.evaluate(() => window.qa.show(false))
  await expect(page.locator('.editor-icons')).toHaveCount(0)
  await button('Change page icon').click()
  const pagePanel = page.getByRole('group', {name: 'Page icon', exact: true})
  await expect(pagePanel.locator('[data-section="recent"] [aria-pressed=true]')).toHaveAttribute('data-emoji', '📚')
  await filter.fill('rocket')
  await filter.press('Enter')
  assert.deepEqual(await writes(), [['setIcon', '🚀']])
  await page.evaluate(() => window.qa.show(true))
  await cat()
}

let browser
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  browser = await chromium.launch({channel: process.env.QA_BROWSER_CHANNEL ?? 'msedge', headless: true, args: ['--disable-background-networking']})
  for (const [size, width, height] of [['desktop', 1100, 760], ['narrow', 375, 812]]) {
    const context = await browser.newContext({viewport: {width, height}, reducedMotion: 'reduce', serviceWorkers: 'block'})
    const errors = []
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin) return route.continue()
      errors.push('Blocked request: ' + url.origin)
      return route.abort()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin + '/index.html')
    assert.deepEqual(errors, [])
    await exercise(page, size)
    assert.deepEqual(errors, [])
    await context.close()
    console.log(`${size}: workspace and page icon checks passed (${width}×${height})`)
  }
} finally {
  await browser?.close()
  server.close()
}
