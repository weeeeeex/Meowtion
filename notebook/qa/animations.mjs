// Hidden native WebView + real bundled engine + deterministic loopback provider.
// No desktop input, installed profile, real API key or system clipboard.
// node qa/animations.mjs <Meowtion.exe> <application-folder> [--setup]
import {chromium, expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createServer as httpServer} from 'node:http'
import {createServer as netServer} from 'node:net'
import {mkdtempSync, mkdirSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {caretTest} from './caret.mjs'
import {testTabMotion} from './tabMotion.mjs'

const executable = resolve(process.argv[2])
const home = resolve(process.argv[3])
const temp = mkdtempSync(join(process.env.MEOWTION_QA_TEMP ?? tmpdir(), 'meowtion-motion-'))
const vault = join(temp, 'notebook'), runtime = join(temp, 'desktop'), profile = join(temp, 'profile')
mkdirSync(join(vault, 'pages'), {recursive: true})
for (const title of ['Motion A', 'Motion B', 'Motion C']) {
  writeFileSync(join(vault, 'pages', title + '.md'), `# ${title}\n\n` + 'A generic animation test paragraph.\n\n'.repeat(70))
}
let requests = 0
const provider = httpServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk
  if (!req.url.endsWith('/chat/completions')) { res.writeHead(404); res.end(); return }
  const data = JSON.parse(raw)
  const base = {id: `qa-${++requests}`, model: data.model, created: 1}
  if (!data.stream) {
    res.writeHead(200, {'Content-Type': 'application/json'})
    res.end(JSON.stringify({...base, choices: [{message: {role: 'assistant', content: 'Motion test'}, finish_reason: 'stop'}]}))
    return
  }
  res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache'})
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({...base, object: 'chat.completion.chunk', choices: [{index: 0, delta, finish_reason}]})}\n\n`)
  send({role: 'assistant'})
  for (let i = 0; i < 28 && !res.destroyed; i++) {
    send({content: `Streaming animation sample ${i}.\n\n`})
    await new Promise(done => setTimeout(done, 55))
  }
  send({}, 'stop'); res.end('data: [DONE]\n\n')
}).listen(0, '127.0.0.1')
await once(provider, 'listening')
const server = netServer().listen(0, '127.0.0.1'); await once(server, 'listening')
const port = server.address().port; await new Promise(done => server.close(done))
let browser, page, child
const errors = []
const click = locator => locator.evaluate(el => el.click())
try {
  child = spawn(executable, [], {cwd: home, windowsHide: true, env: {...process.env,
    NOTIONIFY_TEST_HIDDEN: '1', NOTIONIFY_TEST_PROFILE: profile,
    NOTIONIFY_HOME: home, NOTIONIFY_DATA: runtime, NOTIONIFY_VAULT: vault,
    WEBVIEW2_USER_DATA_FOLDER: join(temp, 'webview'), TMP: temp, TEMP: temp,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows`,
  }})
  const endpoint = `http://127.0.0.1:${port}`
  await expect.poll(async () => {
    if (child.exitCode !== null) throw Error(`Native app exited: ${child.exitCode}`)
    try { return (await (await fetch(endpoint + '/json/list')).json()).some(tab => tab.url.includes('tauri.localhost')) }
    catch { return false }
  }, {timeout: 30000}).toBe(true)
  browser = await chromium.connectOverCDP(endpoint)
  const context = browser.contexts()[0]
  page = context.pages().find(p => p.url().includes('tauri.localhost')) ?? context.pages()[0] ?? await context.waitForEvent('page')
  await page.waitForURL(/tauri\.localhost/)
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(15000)
  const rpc = (op, args = {}) => page.evaluate(({op, args}) => window.__TAURI_INTERNALS__.invoke('notebook', {op, args}), {op, args})
  await rpc('saveProvider', {name: 'Animation fixture', baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'fixture-not-a-secret', models: ['first', 'second']})
  await page.evaluate(() => {
    localStorage.setItem('nf:onboarding', JSON.stringify('done'))
    localStorage.setItem('nf:view', JSON.stringify({sidebar: true, ai: true, tabs: ['pages/Motion C.md'], current: 'pages/Motion C.md', favorites: [], recent: []}))
  })
  await page.reload({waitUntil: 'domcontentloaded'})
  const input = page.getByRole('textbox', {name: 'AI message', exact: true})
  await expect(input).toBeVisible()
  await expect(page.locator('.nc-model > button')).toBeEnabled({timeout: 30000})
  console.log('Default motion state:', await page.evaluate(() => ({app: document.documentElement.dataset.motion, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, forced: matchMedia('(forced-colors: active)').matches})))
  await page.emulateMedia({reducedMotion: 'no-preference'})
  const size = async (width, height) => {
    await page.setViewportSize({width, height})
    // Native WebView resize and responsive drawer changes arrive separately.
    await page.waitForTimeout(300)
  }
  const shot = async () => {} // No screenshots or private desktop captures.
  await size(1600, 960)

  // Reuse the full Notionify caret suite: real compositor frames and native CDP input.
  if (!process.argv.includes('--skip-caret')) await caretTest(page, shot, size)
  await size(1440, 820)
  if (await page.locator('.shell[data-sidebar=false]').count()) await click(page.getByRole('button', {name: 'Open sidebar (Ctrl+B)', exact: true}))
  await expect(page.getByRole('treeitem', {name: 'Motion A', exact: true})).toBeVisible()
  await testTabMotion(page, size)
  await page.emulateMedia({reducedMotion: 'no-preference'})
  await page.keyboard.press('Control+,')
  const settings = page.getByRole('dialog', {name: 'Settings', exact: true})
  const toggle = settings.getByRole('switch', {name: 'Interface animations', exact: true})
  if (await toggle.getAttribute('aria-checked') !== 'true') await click(toggle)
  await click(settings.getByRole('button', {name: 'Close settings', exact: true}))
  await size(1600, 960)
  if (!await input.isVisible()) await page.keyboard.press('Control+j')

  // Inspect actual effects; observing is not a substitute animation implementation.
  await page.evaluate(() => {
    const original = Element.prototype.animate
    window.motionProbe = {effects: [], css: [], flights: 0, restore: () => { Element.prototype.animate = original }}
    document.addEventListener('animationstart', event => window.motionProbe.css.push(event.animationName), true)
    Element.prototype.animate = function(frames, options) {
      const animation = original.call(this, frames, options)
      window.motionProbe.effects.push({target: this.className, duration: options?.duration, frames})
      return animation
    }
    new MutationObserver(changes => {
      for (const change of changes) for (const node of change.addedNodes) {
        if (node.matches?.('.nc-send-flight')) window.motionProbe.flights++
      }
    }).observe(document.querySelector('.nc-chat'), {childList: true})
  })
  if (await page.locator('.shell[data-sidebar=false]').count()) await click(page.getByRole('button', {name: 'Open sidebar (Ctrl+B)', exact: true}))
  const panel = await page.locator('.shell').evaluate(async shell => {
    await new Promise(done => setTimeout(done, 250))
    const samples = [], start = performance.now()
    shell.querySelector('[aria-label="Close sidebar"]').click()
    do {
      await new Promise(requestAnimationFrame)
      samples.push(Number(getComputedStyle(shell).getPropertyValue('--nf-side-open')))
    } while (performance.now() - start < 280)
    shell.querySelector('.shell-tool[aria-label="Open sidebar (Ctrl+B)"]').click()
    await new Promise(done => setTimeout(done, 250))
    return samples
  })
  assert.ok(panel.some(value => value > 0 && value < 1), 'Sidebar actually paints intermediate positions')
  await page.keyboard.press('Control+,')
  await expect(settings).toBeVisible()
  await click(settings.getByRole('tab', {name: 'MCP', exact: true}))
  // Observe the first paint before immediately closing the dialog; otherwise
  // its CSS animations may legitimately be cancelled before animationstart.
  await expect.poll(() => page.evaluate(() => window.motionProbe.css)).toContain('nf-fade')
  await expect.poll(() => page.evaluate(() => window.motionProbe.css)).toContain('nf-label')
  await click(settings.getByRole('button', {name: 'Close settings', exact: true}))
  await click(page.locator('.nc-approval > button'))
  await expect(page.locator('.nc-approval .nc-popup')).toHaveCSS('animation-name', 'nf-pop')
  // Keep it open through its first painted frame; removing it immediately can
  // legitimately cancel CSS animationstart before the event is dispatched.
  await expect.poll(() => page.evaluate(() => window.motionProbe.css)).toContain('nf-pop')
  // The caret/control suite may leave any access mode selected. Pick a real
  // change, not the already-current mode (which intentionally never animates).
  const accessChoice = page.locator('.nc-approval .nc-options button:not([aria-current="true"])').first()
  await click(accessChoice)
  await expect.poll(() => page.evaluate(() => window.motionProbe.effects.some(effect => effect.target === 'nc-access-motion' && effect.duration === 180))).toBe(true)
  const controls = await page.evaluate(() => window.motionProbe)
  assert.ok(controls.css.includes('nf-fade') && controls.css.includes('nf-label'), 'Dialog and settings-tab animations start')
  assert.ok(controls.effects.some(effect => effect.target === 'nc-access-motion' && effect.duration === 180), 'Access icon settles on a real mode change')
  console.log('PASS: measured sidebar travel, dialog fade, menu pop, settings-tab fade and access-icon settle')
  await input.fill('Streaming check - animation regression')
  await input.press('Enter')
  await page.locator('.nc-log[aria-busy=true]').waitFor()
  // First launch of the bundled engine can take longer than a UI interaction.
  // Sample every frame while streaming: the word spans disappear on completion.
  await page.waitForFunction(() => {
    const last = Array.from(document.querySelectorAll('.nc-assistant')).at(-1)
    return last && last.querySelectorAll('.nc-word').length > 5
  }, undefined, {timeout: 60000})
  await page.locator('.nc-log[aria-busy=false]').waitFor({timeout: 60000})
  await expect(page.locator('.nc-error')).toHaveCount(0)
  const probe = await page.evaluate(() => window.motionProbe)
  assert.ok(probe.flights > 0, 'Real send-flight animation starts')
  assert.ok(probe.effects.some(effect => effect.target === 'nc-word' && effect.duration === 185), 'Streamed reply words fade in')
  await expect(page.locator('.nc-send-flight,.nc-user[data-sending],.nc-composer[data-releasing]')).toHaveCount(0)
  await expect.poll(() => page.locator('.nc-scroll').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(3)
  await page.locator('.nc-scroll').evaluate(el => {el.scrollTop = 0})
  await expect(page.locator('.nc-jump')).toBeVisible()
  await click(page.locator('.nc-jump'))
  await expect.poll(() => page.locator('.nc-scroll').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(3)
  console.log('PASS: send flight, streaming word reveal, automatic scroll following and interruption/jump cleanup')

  for (const disabledBy of ['Windows reduced motion', 'Interface animations off']) {
    if (disabledBy === 'Windows reduced motion') await page.emulateMedia({reducedMotion: 'reduce'})
    else {
      await page.emulateMedia({reducedMotion: 'no-preference'})
      await page.keyboard.press('Control+,')
      await click(settings.getByRole('tab', {name: 'Appearance', exact: true}))
      await click(toggle)
      await click(settings.getByRole('button', {name: 'Close settings', exact: true}))
    }
    const before = await page.evaluate(() => ({flights: window.motionProbe.flights, words: window.motionProbe.effects.filter(e => e.target === 'nc-word').length}))
    await input.fill(disabledBy)
    await input.press('Enter')
    await page.locator('.nc-log[aria-busy=true]').waitFor()
    await page.locator('.nc-log[aria-busy=false]').waitFor({timeout: 60000})
    const after = await page.evaluate(() => ({flights: window.motionProbe.flights, words: window.motionProbe.effects.filter(e => e.target === 'nc-word').length}))
    assert.deepEqual(after, before, disabledBy + ' disables send/reply effects without losing text')
    await expect(page.locator('.nc-assistant').last()).toContainText('Streaming animation sample 27.')
  }
  console.log('PASS: app-level and Windows reduced-motion fallbacks suppress effects without delaying or dropping replies')

  if (process.argv.includes('--setup')) {
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async value => {window.qaCopied = value}}}))
    await page.keyboard.press('Control+,')
    await click(settings.getByRole('tab', {name: 'MCP', exact: true}))
    await click(settings.locator('.nf-mcp-setup summary'))
    await expect(settings.locator('.nf-mcp-setup button')).toHaveCount(1)
    await click(settings.getByRole('button', {name: 'Copy MCP setup guide', exact: true}))
    assert.ok(JSON.parse(await page.evaluate(() => window.qaCopied)).exampleConfig.mcp)
    await click(settings.getByRole('tab', {name: 'AI', exact: true}))
    // Removing this disposable provider exercises first-time setup without touching user data.
    const rows = await rpc('providers')
    await rpc('removeProvider', {id: rows[0].id})
    await click(settings.getByRole('button', {name: 'Refresh providers and models', exact: true}))
    await expect(settings.getByRole('button', {name: 'Refresh providers and models', exact: true})).toHaveAttribute('aria-busy', 'false', {timeout: 30000})
    await click(settings.getByRole('button', {name: 'Close settings', exact: true}))
    await click(page.getByRole('button', {name: 'Hide chat', exact: true}))
    await page.keyboard.press('Control+j')
    const setup = page.getByRole('dialog', {name: 'Set up API providers', exact: true})
    await expect(setup).toBeVisible()
    await expect(setup.locator('.nf-ai-guide button')).toHaveCount(1)
    await click(setup.getByRole('button', {name: 'Copy JSON setup guide', exact: true}))
    assert.ok(JSON.parse(await page.evaluate(() => window.qaCopied))._meowtionSetup)
    console.log('PASS: provider and MCP setup each expose exactly one working Copy JSON button; no system clipboard use')
  }
  assert.deepEqual(errors, [])
  console.log(`PASS: hidden release animation suite; ${requests} loopback provider requests, no uncaught WebView errors`)
} finally {
  if (page) await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('window_action', {action: 'quit'})).catch(() => {})
  if (child?.exitCode === null) {const timer = setTimeout(() => child.kill(), 5000); await once(child, 'exit'); clearTimeout(timer)}
  await browser?.close().catch(() => {})
  provider.close(); provider.closeAllConnections()
}
