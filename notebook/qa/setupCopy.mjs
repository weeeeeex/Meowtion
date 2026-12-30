// Real setup components, local IPC fixtures and a stub clipboard; no desktop input.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createServer} from 'vite'
import {chromium, expect} from '@playwright/test'

const root = fileURLToPath(new URL('..', import.meta.url))
const guides = Object.fromEntries(['provider', 'mcp'].map(kind => [kind, readFileSync(new URL(`../../docs/${kind}-setup.json`, import.meta.url), 'utf8')]))
const id = '\0virtual:meowtion-copy-qa'
const fixture = `
import React, {useState} from 'react'
import {createRoot} from 'react-dom/client'
import AiSetup from '/ui/AiSetup.tsx'
import McpSettings from '/ui/McpSettings.tsx'
import '/ui/Settings.css'
import '/ui/Motion.css'
import '/ui/typography.css'
function Fixture() {
  const [kind, setKind] = useState(new URLSearchParams(location.search).get('kind'))
  window.qaView = setKind
  const w = {settings: {motion: true}, busyId: null, models: [], modelLoading: false,
    loadingLevels: false, loadModels() {}, finishSetup() {}}
  return kind === 'provider' ? React.createElement(AiSetup, {w, close: () => setKind('none')})
    : kind === 'mcp' ? React.createElement('div', {className: 'nf-settings', style: {maxWidth: '100%', padding: 12}}, React.createElement(McpSettings, {w})) : null
}
createRoot(document.getElementById('root')).render(React.createElement(React.StrictMode, null, React.createElement(Fixture)))
`
const server = await createServer({root, logLevel: 'error', plugins: [{
  name: 'copy-qa', resolveId(value) {if (value === id) return id}, load(value) {if (value === id) return fixture},
  configureServer(vite) {vite.middlewares.use(async (req, res, next) => {
    if (req.url?.split('?')[0] !== '/__qa_copy.html') return next()
    res.setHeader('Content-Type', 'text/html')
    res.end(await vite.transformIndexHtml('/__qa_copy.html', '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:meowtion-copy-qa"></script></body></html>'))
  })},
}], server: {host: '127.0.0.1', port: 0, open: false}})
let browser
try {
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  browser = await chromium.launch({channel: process.env.QA_BROWSER_CHANNEL ?? 'msedge', headless: true})
  for (const width of [1280, 320]) for (const kind of ['provider', 'mcp']) {
    const context = await browser.newContext({viewport: {width, height: 800}})
    const page = await context.newPage(), errors = [], external = []
    page.on('pageerror', error => errors.push(error.message))
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin === origin || !['http:', 'https:'].includes(url.protocol)) return route.continue()
      external.push(url.origin); return route.abort()
    })
    await page.addInitScript(({guides, kind}) => {
      window.qa = {clipboard: [], held: [], ready: false, failCopy: false}
      window.qa.release = () => {window.qa.ready = true; window.qa.held.splice(0).forEach(done => done())}
      Object.defineProperty(navigator, 'clipboard', {value: {writeText: async value => {
        if (window.qa.failCopy) throw Error('Fixture clipboard denied')
        if (window.qa.pendingCopy) await new Promise(done => {window.qa.finishCopy = done})
        window.qa.clipboard.push(value)
      }}})
      window.__TAURI_INTERNALS__ = {invoke: async (command, {op}) => {
        if (command !== 'notebook') throw Error('Unexpected IPC')
        if (['providers', 'mcpServers'].includes(op)) return []
        if (['providerGuide', 'mcpGuide'].includes(op)) {
          if (new URLSearchParams(location.search).has('failure')) throw Error('Fixture guide unavailable')
          if (!window.qa.ready) await new Promise(done => window.qa.held.push(done))
          return {configUrl: 'file:///C:/Users/Generic%20Test/AppData/Local/Meowtion/config/opencode.json', json: guides[kind]}
        }
        throw Error('Unexpected operation ' + op)
      }}
    }, {guides, kind})
    await page.goto(`${origin}/__qa_copy.html?kind=${kind}`,{timeout:150000,waitUntil:'domcontentloaded'})
    const section = page.locator(kind === 'provider' ? '.nf-ai-guide' : '.nf-mcp-setup')
    if (kind === 'mcp') await section.locator('summary').click()
    const button = section.getByRole('button')
    await expect(button).toHaveCount(1)
    await expect(button).toBeDisabled()
    await page.evaluate(() => window.qa.release())
    await expect(button).toBeEnabled()
    await button.click()
    await expect(button).toHaveText('Copied')
    assert.deepEqual(JSON.parse(await page.evaluate(() => window.qa.clipboard.at(-1))), JSON.parse(guides[kind]))
    assert.match(JSON.parse(guides[kind])._meowtionSetup.targetConfig, /LOCALAPPDATA/)
    await page.evaluate(() => {window.qa.failCopy = true})
    await button.click()
    await expect(section).toContainText('Couldn’t copy')
    await expect(button).toHaveText('Copy JSON')
    await page.evaluate(() => {window.qa.failCopy = false})
    await button.click()
    await expect(section).not.toContainText('Couldn’t copy')
    await expect(button).toHaveText('Copy JSON', {timeout: 4000})
    await button.scrollIntoViewIfNeeded()
    const box = await button.boundingBox()
    assert.ok(box.x >= 0 && box.x + box.width <= width + 1, 'Copy button fits narrow layout')
    await page.evaluate(() => {window.qa.pendingCopy = true})
    await button.click()
    await page.evaluate(() => {window.qaView('none')})
    await page.evaluate(() => window.qa.finishCopy())
    await page.goto(`${origin}/__qa_copy.html?kind=${kind}&failure=1`,{timeout:150000,waitUntil:'domcontentloaded'})
    if (kind === 'mcp') await section.locator('summary').click()
    await expect(section).toContainText('Couldn’t load')
    if (kind === 'provider') await expect(button).toHaveCount(0)
    else await expect(button).toBeDisabled()
    assert.deepEqual(errors, [])
    assert.deepEqual(external, [])
    console.log(`PASS: ${width}px ${kind}: one Copy JSON, loading, exact guide/destination, failure/retry, timeout, unmount and unavailable guide; no external calls or system clipboard`)
    await context.close()
  }
} finally {await browser?.close(); await server.close()}
