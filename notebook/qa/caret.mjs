// DOM/CDP input in the disposable WebView only. No system clipboard or desktop input.
import {expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'

export async function caretTest(page, shot, size) {
  const input = page.getByRole('textbox', {name: 'AI message', exact: true})
  const overlay = page.locator('.ncc-caret-viewport')
  const evidence = []
  let passed = false
  const original = await page.evaluate(() => ({
    width: innerWidth, height: innerHeight,
    display: document.querySelector('.shell-chat')?.classList.contains('shell-full') ? 'Full screen'
      : document.querySelector('.shell-chat')?.classList.contains('shell-floating') ? 'Floating' : 'Sidebar',
    keys: Object.keys(localStorage).filter(key => /caret|typing/i.test(key)),
  }))
  let originalMotion
  const settle = () => input.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await Promise.allSettled(document.querySelector('.shell').getAnimations({subtree: true})
      .filter(animation => animation.effect?.getComputedTiming().endTime < 1000).map(animation => animation.finished))
  })
  const animations = async enabled => {
    await page.keyboard.press('Control+,')
    const settings = page.getByRole('dialog', {name: 'Settings', exact: true})
    const toggle = settings.getByRole('switch', {name: 'Interface animations', exact: true})
    await expect(toggle).toBeVisible()
    const current = await toggle.getAttribute('aria-checked') === 'true'
    if (originalMotion === undefined) originalMotion = current
    if (current !== enabled) await toggle.click()
    await page.keyboard.press('Escape')
    await expect(settings).toHaveCount(0)
  }
  const display = async name => {
    await page.getByRole('button', {name: 'Chat actions', exact: true}).click()
    await page.getByRole('group', {name: 'Chat actions', exact: true}).getByRole('button', {name, exact: true}).click()
    await expect(input).toBeVisible()
    await settle()
  }
  const native = async () => {
    await expect(overlay).toBeHidden()
    assert.equal(await input.getAttribute('data-caret-motion'), null)
    assert.notEqual(await input.evaluate(el => getComputedStyle(el).caretColor), 'rgba(0, 0, 0, 0)')
  }
  const noHighlights = async () => {
    assert.deepEqual(await page.evaluate(() => Array.from(CSS.highlights?.keys() ?? []).filter(key => key.startsWith('nc-type-'))), [])
  }

  // Sample the compositor's actual position, not just the inline destination.
  // One bounded trace per test burst; it always stops even if rAF is throttled.
  const traceInput = async (edit, name = 'native-edit') => {
    // Playwright fill() can itself dispatch an eligible native insertText. Let
    // that setup edit flush and actually hand back to native before measuring
    // a fresh burst. Never wait between the edits inside edit() below.
    await settle()
    await native()
    await input.evaluate(el => {
      const line = el.parentElement.querySelector('.ncc-caret')
      const samples = [], values = []
      let frame = 0, timer = 0, startedAt = null, finished = false
      const matrix = value => value && value !== 'none' ? new DOMMatrixReadOnly(value) : new DOMMatrixReadOnly()
      // Independent native destinations within an unwrapped paragraph. This
      // also covers the final short line of the multiline/scrolling fixture;
      // an ambiguous wrapped paragraph deliberately has no canvas target.
      // Never infer a visible destination from the animated inline style.
      const ctx = document.createElement('canvas').getContext('2d')
      const nativeX = () => {
        if (el.value.length > 20_000) return null
        const style = getComputedStyle(el)
        ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        if ('letterSpacing' in ctx) ctx.letterSpacing = style.letterSpacing
        if ('wordSpacing' in ctx) ctx.wordSpacing = style.wordSpacing
        const paragraphStart = el.value.lastIndexOf('\n', el.selectionEnd - 1) + 1
        const newline = el.value.indexOf('\n', el.selectionEnd)
        const paragraph = el.value.slice(paragraphStart, newline < 0 ? el.value.length : newline)
        const width = ctx.measureText(paragraph).width
        const left = parseFloat(style.paddingLeft), right = parseFloat(style.paddingRight)
        const available = el.clientWidth - left - right
        if (width > available) return null
        const offset = style.textAlign === 'right' ? available - width : style.textAlign === 'center' ? (available - width) / 2 : 0
        return left + offset + ctx.measureText(el.value.slice(paragraphStart, el.selectionEnd)).width - el.scrollLeft
      }
      const origin = nativeX()
      let target = origin
      let resolve
      const promise = new Promise(done => { resolve = done })
      const position = () => {
        const lineStyle = getComputedStyle(line), fieldStyle = getComputedStyle(el)
        const active = el.dataset.caretMotion === 'true'
        const visible = line.getClientRects().length > 0 && lineStyle.visibility === 'visible'
        // Chromium may report transform:none below display:none. That is not
        // a visible frame at x=0, and must never enter an easing/speed trace.
        const actual = visible ? matrix(lineStyle.transform) : null
        const native = !active && !visible && document.activeElement === el &&
          fieldStyle.caretColor !== 'transparent' && fieldStyle.caretColor !== 'rgba(0, 0, 0, 0)'
        return {t: performance.now() - startedAt, active, visible, native, x: actual?.m41 ?? null, y: actual?.m42 ?? null,
          height: visible ? parseFloat(lineStyle.height) : null, target}
      }
      const sample = () => {
        samples.push(position())
        if (!finished) frame = requestAnimationFrame(sample)
      }
      const done = () => {
        if (finished) return
        finished = true
        cancelAnimationFrame(frame)
        clearTimeout(timer)
        clearTimeout(watchdog)
        el.removeEventListener('input', changed)
        if (startedAt !== null) samples.push(position())
        // Supplementary logical endpoint diagnostic only; all motion/arrival
        // assertions use observed visible frames and independent nativeX().
        const inline = matrix(line.style.transform)
        resolve({samples, values, origin, target, inlineFinalX: inline.m41, value: el.value, start: el.selectionStart, end: el.selectionEnd})
      }
      const changed = event => {
        const first = startedAt === null
        if (first) startedAt = performance.now()
        target = nativeX()
        values.push({value: el.value, data: event.data, inputType: event.inputType,
          start: el.selectionStart, end: el.selectionEnd, color: getComputedStyle(el).color,
          opacity: getComputedStyle(el).opacity, ...position()})
        if (first) queueMicrotask(sample)
        clearTimeout(timer)
        timer = setTimeout(done, 288) // Observe soft catch-up after the final edit, not just the first.
      }
      const watchdog = setTimeout(done, 8000)
      el.addEventListener('input', changed)
      window.__caretTrace = {promise, cancel: done}
    })
    await edit()
    const result = await page.evaluate(async () => {
      const result = await window.__caretTrace.promise
      delete window.__caretTrace
      return result
    })
    const round = value => Number.isFinite(value) ? +value.toFixed(3) : null
    const visible = result.samples.filter(sample => sample.visible), first = visible[0], last = visible.at(-1)
    const moved = first && visible.find(sample => Math.abs(sample.x - first.x) > .15)
    const settled = first && result.samples.find(sample => sample.t > Math.max(first.t, result.values.at(-1)?.t ?? 0) && sample.native)
    const summary = {
      edits: result.values.length, inputSpanMs: round(result.values.at(-1)?.t),
      firstActiveMs: round(first?.t), firstMovementMs: round(moved?.t), settledMs: round(settled?.t),
      settleAfterLastEditMs: round(settled ? settled.t - result.values.at(-1).t : null),
      originX: round(result.origin), nativeTargetX: round(result.target), lastVisibleX: round(last?.x), lastVisibleMs: round(last?.t),
      visibleArrivalError: round(last && result.target !== null ? last.x - result.target : null),
      handoffFrameGapMs: round(settled && last ? settled.t - last.t : null), inlineFinalX: round(result.inlineFinalX),
      finalNative: result.samples.at(-1)?.native === true,
    }
    result.evidence = {name, summary,
      edits: result.values.map(({t, x, target, active, visible, native, inputType, value, start, end}) => ({t: round(t), x: round(x),
        target: round(target), active, visible, native, inputType, valueLength: value.length, start, end})),
      frames: result.samples.map(({t, x, y, height, target, active, visible, native}) => ({t: round(t), x: round(x), y: round(y),
        height: round(height), target: round(target), active, visible, native}))}
    evidence.push(result.evidence)
    assert.ok(result.values.length, 'editing must dispatch native input immediately')
    for (const value of result.values) {
      assert.equal(value.opacity, '1', 'typed text must not fade')
      assert.ok(!value.color.startsWith('rgba('), 'typed text must remain fully opaque')
    }
    await noHighlights()
    return result
  }
  // Keep the cadence independent of WebView protocol round trips. Waiting for
  // each key-up reply can stretch a 28 ms burst past the entire 176 ms glide.
  // Deliver ordered native key pairs to this disposable page only; retain the
  // observed edit times so interruptions cannot be mistaken for retargeting.
  const burst = async (keys, interval) => {
    const cdp = await page.context().newCDPSession(page)
    try {
      await Promise.all(keys.map(async (key, i) => {
        await new Promise(resolve => setTimeout(resolve, i * interval))
        const letter = key.length === 1
        const code = letter ? 'Key' + key.toUpperCase() : key
        const windowsVirtualKeyCode = letter ? key.toUpperCase().charCodeAt(0) : key === 'Backspace' ? 8 : 46
        const base = {key, code, windowsVirtualKeyCode}
        await Promise.all([
          cdp.send('Input.dispatchKeyEvent', {...base, type:letter ? 'keyDown' : 'rawKeyDown', text:letter ? key : ''}),
          cdp.send('Input.dispatchKeyEvent', {...base, type:'keyUp'}),
        ])
      }))
    } finally { await cdp.detach() }
  }
  const trace = async (text, delay = 0, name = 'typing') => {
    const result = await traceInput(() => delay ? burst([...text], delay) : input.pressSequentially(text), name)
    if (delay) result.evidence.summary.fixture = {driver:'Input.dispatchKeyEvent', requestedIntervalMs:delay,
      observedInputGapsMs:result.values.slice(1).map((item,i)=>+(item.t-result.values[i].t).toFixed(3))}
    assert.equal(result.value.endsWith(text), true)
    return result
  }
  const erase = async (key, count = 1, delay = 0, name = `${key}-${count}`) => {
    // Settle fill()/navigation and any resulting selection restoration before
    // capturing the baseline used to verify every native deletion below.
    await input.focus()
    await settle()
    await native()
    let {value, start, end} = await input.evaluate(el => ({value: el.value, start: el.selectionStart, end: el.selectionEnd}))
    assert.equal(start, end, 'single-step deletion fixture must have a collapsed native selection')
    const result = await traceInput(() => count > 1 ? burst(Array(count).fill(key), delay) : page.keyboard.press(key), name)
    result.evidence.summary.fixture = {driver: count > 1 ? 'Input.dispatchKeyEvent' : 'page.keyboard.press', key, expectedEdits: count, requestedIntervalMs: delay,
      observedInputGapsMs: result.values.slice(1).map((item, i) => +(item.t - result.values[i].t).toFixed(3))}
    assert.equal(result.values.length, count)
    // These ASCII fixtures remove one character per native edit, at the native
    // backward/forward position. Observe both immediate and settled selection.
    for (const item of result.values) {
      const at = key === 'Backspace' ? end - 1 : end
      value = value.slice(0, at) + value.slice(at + 1)
      end = at
      assert.equal(item.inputType, key === 'Backspace' ? 'deleteContentBackward' : 'deleteContentForward')
      assert.equal(item.value, value)
      assert.equal(item.start, end)
      assert.equal(item.end, end)
    }
    assert.equal(result.value, value)
    assert.equal(result.start, end)
    assert.equal(result.end, end)
    return result
  }
  const glides = (result, direction = 1) => {
    const moving = result.samples.filter(sample => sample.visible)
    assert.ok(moving.length, 'ordinary position-changing edits must activate the decorative caret')
    assert.ok(moving.every(sample => sample.active), 'a visible decorative caret must always own the active motion state')
    assert.notEqual(result.target, null, 'motion fixtures need an independent native destination')
    const destination = result.target
    if (result.origin !== null) assert.ok(Math.abs(moving[0].x - result.origin) < 1.2,
      `a clean burst must begin at the native origin, not an earlier fill() animation: ${JSON.stringify(result.evidence.summary)}`)
    assert.ok(moving.some(sample => direction * (sample.x - moving[0].x) > .15 && direction * (destination - sample.x) > .15),
      `expected an actual intermediate position: ${JSON.stringify(moving)}`)
    for (let i = 1; i < moving.length; i++) {
      assert.ok(direction * (moving[i].x - moving[i - 1].x) >= -.25, 'rapid edits must retarget without reversing')
    }
    assert.ok(moving.every(sample => sample.target === null || direction * (sample.target - sample.x) >= -1.2),
      'the visual caret must never overshoot the current native destination')
    assert.equal(result.samples.at(-1).native, true, 'the overlay must hide and native blink must resume after the bounded motion')
    assert.ok(Math.abs(moving.at(-1).x - destination) < 1.2,
      `the last visible frame must approach the independent native destination: ${JSON.stringify(result.evidence.summary)}`)
    const settled = result.samples.find(sample => sample.t > Math.max(result.values.at(-1).t, moving[0].t) && sample.native)
    assert.ok(settled && settled.t - result.values.at(-1).t <= 224,
      `motion must finish after the final edit, not wait for a queue or watchdog: ${JSON.stringify(result.samples)}`)
    assert.ok(settled.t - moving.at(-1).t > 0 && settled.t - moving.at(-1).t <= 50,
      'the observed near-destination visible frame must directly precede native handoff')
  }
  const xAt = (samples, t) => {
    const visible = samples.filter(sample => sample.visible)
    const after = visible.findIndex(sample => sample.t >= t)
    assert.ok(after > 0, `frame trace must cover ${t} ms`)
    const a = visible[after - 1], b = visible[after]
    assert.ok(b.t - a.t <= 50, `frame gap is too large to verify the speed curve: ${b.t - a.t} ms`)
    return a.x + (b.x - a.x) * (t - a.t) / (b.t - a.t)
  }
  const eased = (result, direction = 1) => {
    glides(result, direction)
    const first = result.samples.find(sample => sample.visible)
    const samples = result.samples.filter(sample => sample.t >= first.t).map(sample => ({...sample, t: sample.t - first.t}))
    const visible = samples.filter(sample => sample.visible)
    const destination = result.target, distance = destination - first.x
    assert.ok(direction * distance > 3, 'curve fixture needs enough visible travel to measure')
    assert.ok(visible.some(sample => sample.t >= 16 && sample.t <= 33.6 && Math.abs(sample.x - first.x) < .15),
      `the initial hold must be visible in actual frames: ${JSON.stringify(samples)}`)
    assert.ok(visible.filter(sample => sample.t <= 24).every(sample => Math.abs(sample.x - first.x) < .15),
      'the caret must not kick forward immediately')
    const progress = t => (xAt(samples, t) - first.x) / distance
    assert.ok(Math.abs(progress(24)) < .02, 'the initial hold must precede travel')
    assert.ok(progress(60) > .025 && progress(60) < .20, 'early movement must accelerate gently, not jump near the destination')
    assert.ok(progress(104) > .37 && progress(104) < .66, 'the S curve must show visible mid-travel')
    assert.ok(progress(156) > .90 && progress(156) < .997, 'late frames must approach the destination softly, without an early snap')
    const earlySpeed = (progress(68) - progress(40)) / 28
    const middleSpeed = (progress(120) - progress(88)) / 32
    const lateSpeed = (progress(160) - progress(144)) / 16
    assert.ok(middleSpeed > earlySpeed * 1.3 && middleSpeed > lateSpeed * 1.3,
      `actual speed must ramp up and down: ${JSON.stringify({earlySpeed, middleSpeed, lateSpeed})}`)
    const settled = samples.find(sample => sample.native)
    assert.ok(settled && settled.t >= 164 && settled.t <= 212, 'isolated hold + travel must last approximately 176 ms')
    const curve = {progress24: progress(24), progress60: progress(60), progress104: progress(104), progress156: progress(156),
      earlySpeed, middleSpeed, lateSpeed}
    result.evidence.summary.curve = curve
    return curve
  }
  const retargeted = (result, direction, sustained = false) => {
    glides(result, direction)
    assert.ok(result.values.slice(1).some(item => item.visible && direction * (item.target - item.x) > .15),
      'a later native edit must arrive while the prior displayed movement is still in flight')
    assert.ok(new Set(result.samples.filter(sample => sample.visible).map(sample => sample.target)).size > 1,
      'rapid edits must update the native destination during actual movement')
    assert.ok(result.values.slice(1).every(item => item.active && item.visible), 'retargeting must not hand off and jump to a fresh native origin')
    const last = result.values.at(-1), first = result.samples.find(sample => sample.visible)
    const movingStart = result.samples.find(sample => sample.visible && direction * (sample.x - first.x) > .35)
    assert.ok(movingStart && movingStart.t <= 100, 'new keystrokes must not restart the initial hold or starve travel')
    const postEdit = result.samples.filter(sample => sample.visible && sample.t >= last.t)
    assert.ok(postEdit.some(sample => direction * (sample.target - sample.x) > .35 && sample.t >= last.t + 32),
      'the final retarget must catch up visibly instead of jumping to the logical caret')
    const tail = postEdit.at(-1).t - last.t
    assert.ok(tail >= 100, 'the final retarget must have enough observed visible travel to verify soft catch-up')
    // Both speed windows lie strictly inside observed visible travel. Do not
    // fill missing/hidden frames with either x=0 or the logical destination.
    const mid = direction * (xAt(postEdit, last.t + tail * .5) - xAt(postEdit, last.t + tail * .25)) / (tail * .25)
    const late = direction * (xAt(postEdit, last.t + tail * .95) - xAt(postEdit, last.t + tail * .75)) / (tail * .20)
    assert.ok(mid > .001 && late >= -.001 && late < mid * .85, `catch-up must decelerate softly: ${JSON.stringify({mid, late})}`)
    if (sustained) {
      assert.ok(last.t >= 288, 'sustained fixture must outlast an entire isolated motion')
      assert.ok(result.samples.filter(sample => sample.t > first.t && sample.t <= last.t).every(sample => sample.active && sample.visible),
        'continuous edits must preserve a single uninterrupted visual burst')
      for (let t = 80; t + 80 <= last.t; t += 80) {
        assert.ok(direction * (xAt(result.samples, t + 80) - xAt(result.samples, t)) > .5,
          `the caret must keep making progress while edits continue (${t}–${t + 80} ms)`)
      }
    }
    const catchUp = {sustained, visibleTailMs: tail, midSpeed: mid, lateSpeed: late}
    result.evidence.summary.catchUp = catchUp
    return catchUp
  }

  try {
    await page.emulateMedia({reducedMotion: 'no-preference', forcedColors: 'none'})
    await animations(true)
    if (!await input.isVisible()) await page.getByRole('button', {name: 'Open AI chat', exact: true}).click()
    await expect(input).toBeVisible()
    await settle()
    await expect(overlay).toHaveAttribute('aria-hidden', 'true')
    await expect(overlay).toHaveCSS('pointer-events', 'none')
    await input.fill('Wi')
    const single = await trace('M', 0, 'isolated-typing')
    const singleTiming = eased(single)
    const alignment = await input.evaluate(el => {
      const style = getComputedStyle(el), canvas = document.createElement('canvas'), ctx = canvas.getContext('2d')
      ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      if ('letterSpacing' in ctx) ctx.letterSpacing = style.letterSpacing
      if ('wordSpacing' in ctx) ctx.wordSpacing = style.wordSpacing
      return {expected: parseFloat(style.paddingLeft) + ctx.measureText(el.value).width - el.scrollLeft}
    })
    alignment.x = single.samples.filter(sample => sample.visible).at(-1).x
    assert.ok(Math.abs(alignment.x - alignment.expected) < 1.2, `caret alignment: ${JSON.stringify(alignment)}`)
    await native() // Native blink resumes after the 32 ms hold + 144 ms travel.
    await input.fill('Wi')
    const rapid = await trace('miWiM', 12, 'rapid-typing')
    const rapidTiming = retargeted(rapid, 1)
    assert.equal(rapid.value, 'WimiWiM')
    assert.equal(rapid.values.map(item => item.data).join(''), 'miWiM')
    let immediate = 'Wi'
    for (const item of rapid.values) {
      immediate += item.data
      assert.equal(item.value, immediate, 'each input event must already expose the complete native value')
    }
    await input.fill('Wi')
    const sustained = await trace('i'.repeat(18), 28, 'sustained-typing')
    const sustainedTypingTiming = retargeted(sustained, 1, true)
    immediate = 'Wi'
    for (const item of sustained.values) {
      immediate += item.data
      assert.equal(item.value, immediate, 'sustained typing must still expose every native edit immediately')
    }
    await native()
    await input.fill('Wi ')
    assert.equal((await trace('😺')).value, 'Wi 😺')
    await native()
    await shot('Meowtion-caret-composer')

    await input.fill('WiM')
    eased(await erase('Backspace'), -1)
    await native()
    await input.fill('WiMiWiM')
    retargeted(await erase('Backspace', 4, 12), -1)
    await native()
    await input.fill(`Wi${'i'.repeat(24)}`)
    const sustainedDeletionTiming = retargeted(await erase('Backspace', 18, 28, 'sustained-backward-deletion'), -1, true)
    await native()

    // Forward deletion normally leaves a left-aligned caret stationary: do not
    // invent motion. Right alignment gives a native, same-line position change
    // without changing the logical caret, and exercises forward retargeting.
    await input.fill('Wi  M')
    await input.press('Home')
    for (let i = 0; i < 3; i++) await input.press('ArrowRight')
    assert.ok((await erase('Delete')).samples.every(sample => !sample.active))
    await native()
    const align = await input.evaluate(el => ({value: el.style.getPropertyValue('text-align'), priority: el.style.getPropertyPriority('text-align')}))
    try {
      await input.evaluate(el => el.style.setProperty('text-align', 'right'))
      await input.fill('WiM')
      await input.press('Home')
      eased(await erase('Delete'))
      await native()
      await input.fill('MiWiMiW')
      await input.press('Home')
      const forward = await erase('Delete', 4, 12)
      retargeted(forward, 1)
      const forwardAlignment = await input.evaluate(el => {
        const style = getComputedStyle(el), ctx = document.createElement('canvas').getContext('2d')
        ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
        if ('letterSpacing' in ctx) ctx.letterSpacing = style.letterSpacing
        if ('wordSpacing' in ctx) ctx.wordSpacing = style.wordSpacing
        return {expected: el.clientWidth - parseFloat(style.paddingRight) - ctx.measureText(el.value).width - el.scrollLeft}
      })
      forwardAlignment.x = forward.samples.filter(sample => sample.visible).at(-1).x
      assert.ok(Math.abs(forwardAlignment.x - forwardAlignment.expected) < 1.2, `forward caret alignment: ${JSON.stringify(forwardAlignment)}`)
      await native()
      await input.fill('i'.repeat(24))
      await input.press('Home')
      retargeted(await erase('Delete', 18, 28, 'sustained-forward-deletion'), 1, true)
      await native()
    } finally {
      await input.evaluate((el, align) => {
        if (align.value) el.style.setProperty('text-align', align.value, align.priority)
        else el.style.removeProperty('text-align')
      }, align)
    }

    // Deleting a range, joining lines, deleting the last character and boundary
    // no-ops must retain the native caret, even though they use deletion keys.
    await input.fill('WiM')
    await input.press('Shift+ArrowLeft')
    const selectionDelete = await traceInput(() => input.press('Backspace'))
    assert.equal(selectionDelete.value, 'Wi')
    assert.ok(selectionDelete.samples.every(sample => !sample.active))
    await native()
    await input.fill('Wi\nM')
    await input.press('Home')
    assert.ok((await erase('Backspace')).samples.every(sample => !sample.active))
    await native()
    await input.fill('M')
    assert.ok((await erase('Backspace')).samples.every(sample => !sample.active))
    await native()
    await input.fill('Wi')
    await input.press('Home')
    await input.press('Backspace')
    await native()
    await input.press('End')
    await input.press('Delete')
    await native()

    // Native selection, navigation, blur, undo and redo are never rewritten.
    await input.press('x')
    await input.press('Shift+ArrowLeft')
    assert.equal(await input.evaluate(el => el.selectionEnd - el.selectionStart), 1)
    await native()
    await input.press('ArrowRight')
    await native()
    await input.press('y')
    await input.evaluate(el => el.blur())
    await native()
    await input.fill('und')
    // Native undo grouping can vary by WebView/timing. A navigation boundary
    // followed by one character gives this check a deterministic edit unit.
    await input.press('Home')
    await input.press('End')
    await input.press('o')
    await input.press('Control+z')
    await expect(input).toHaveValue('und')
    await native()
    await input.press('Control+y')
    await expect(input).toHaveValue('undo')
    await native()

    // A paste input event without reading/writing the operating-system clipboard.
    await input.evaluate(el => {
      const data = ' pasted 😺'
      el.dispatchEvent(new InputEvent('beforeinput', {bubbles: true, inputType: 'insertFromPaste', data}))
      const next = el.value + data
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, next)
      el.setSelectionRange(next.length, next.length)
      el.dispatchEvent(new InputEvent('input', {bubbles: true, inputType: 'insertFromPaste', data}))
    })
    await expect(input).toHaveValue('undo pasted 😺')
    await native()

    const cdp = await page.context().newCDPSession(page)
    try {
      await input.fill('')
      await cdp.send('Input.imeSetComposition', {text: 'に', selectionStart: 1, selectionEnd: 1})
      await expect(input).toHaveValue('に')
      await native()
      await cdp.send('Input.insertText', {text: '日本語'})
      await expect(input).toHaveValue('日本語')
      await native()
    } finally { await cdp.detach() }

    for (const media of [{reducedMotion: 'reduce'}, {reducedMotion: 'no-preference', forcedColors: 'active'}]) {
      await page.emulateMedia(media)
      await input.fill('Native ')
      assert.ok((await trace('M')).samples.every(sample => !sample.active))
      await native()
    }
    await page.emulateMedia({reducedMotion: 'no-preference', forcedColors: 'none'})
    await animations(false)
    await expect(page.locator('.ncc-caret-measure')).toHaveCount(0)
    await input.fill('Motion off ')
    assert.ok((await trace('M')).samples.every(sample => !sample.active))
    await native()
    await animations(true)

    // Same textarea and geometry in full-screen, floating and narrow drawer modes.
    await size(1440, 940)
    for (const mode of ['Full screen', 'Floating', 'Sidebar']) {
      await display(mode)
      await input.fill('Mode ')
      glides(await trace('W'))
      await native()
    }
    await size(510, 640)
    // Entering drawer layout intentionally closes the chat; reopen it through
    // the normal launcher before checking its narrow text viewport.
    if (!await input.isVisible()) await page.getByRole('button', {name: 'Open AI chat', exact: true}).click()
    await expect(input).toBeVisible()
    await settle()
    await input.fill(Array.from({length: 18}, (_, i) => `Proportional Wi 😺 line ${i}: ${'word '.repeat(8)}`).join('\n') + '\nLast line ')
    await input.press('Control+End')
    await settle()
    const wrapped = await trace('W')
    glides(wrapped)
    const lastLine = await input.evaluate(el => {
      const style = getComputedStyle(el), ctx = document.createElement('canvas').getContext('2d')
      ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      return {expected: parseFloat(style.paddingLeft) + ctx.measureText(el.value.split('\n').at(-1)).width,
        viewport: el.clientHeight}
    })
    const lastWrappedFrame = wrapped.samples.filter(sample => sample.visible).at(-1)
    Object.assign(lastLine, {x: lastWrappedFrame.x, y: lastWrappedFrame.y, height: lastWrappedFrame.height})
    assert.ok(Math.abs(lastLine.x - lastLine.expected) < 1.2, `wrapped/emoji caret alignment: ${JSON.stringify(lastLine)}`)
    assert.ok(lastLine.y >= -.5 && lastLine.y + lastLine.height <= lastLine.viewport + .5)
    await native()
    assert.ok(await input.evaluate(el => el.scrollHeight > el.clientHeight), 'fixture must exercise internal scrolling')
    await input.evaluate(el => { el.scrollTop = 0; el.dispatchEvent(new Event('scroll')) })
    await native()
    await shot('Meowtion-caret-narrow')
    await input.press('Control+End')
    await input.press('Shift+Enter')
    await native()
    await input.press('W')
    await size(1440, 940)
    await native()

    // Deliberately unsafe or expensive positions always retain the native caret.
    for (const text of ['שלום ', 'x'.repeat(20_001)]) {
      await input.fill(text)
      await input.press('Control+End')
      assert.ok((await trace('W')).samples.every(sample => !sample.active))
      await native()
    }
    await input.fill('Caret send handoff')
    await input.press('x')
    await input.press('Enter')
    await expect(input).toHaveValue('')
    await expect(overlay).toBeHidden()
    await expect(page.locator('.nc-log')).toHaveAttribute('aria-busy', 'false', {timeout: 30_000})
    await input.fill('Switch chat')
    await input.press('x')
    const newChat = page.getByRole('button', {name: 'Start new chat', exact: true})
    if (!await newChat.isVisible()) await page.getByRole('button', {name: 'Chat actions', exact: true}).click()
    await newChat.click()
    await expect(input).toHaveValue('')
    await native()
    await noHighlights()
    assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter(key => /caret|typing/i.test(key))), original.keys)
    passed = true
    console.log('Caret timing summary:', JSON.stringify({single: singleTiming, rapid: rapidTiming,
      sustainedTyping: sustainedTypingTiming, sustainedDeletion: sustainedDeletionTiming}))
    console.log('Instant native text, measured hold/S-curve/soft catch-up, fast and sustained typing/deletion retargeting, alignment, selection/IME/undo, motion fallbacks, modes, resize/wrap/scroll and clean handoff passed')
  } finally {
    try {
      if (process.env.NF_CARET_TRACE) writeFileSync(process.env.NF_CARET_TRACE, JSON.stringify({passed,
        design: {initialHoldMs: 32, travelMs: 144, isolatedCurve: 'smoothstep: 3t² - 2t³', retarget: 'displayed position + bounded inherited velocity'},
        traces: evidence}))
    } finally {
      await page.evaluate(() => { window.__caretTrace?.cancel(); delete window.__caretTrace })
      await page.emulateMedia({reducedMotion: null, forcedColors: null})
      if (originalMotion !== undefined) await animations(originalMotion)
      await size(original.width, original.height)
      if (await input.isVisible()) await display(original.display)
    }
  }
}
