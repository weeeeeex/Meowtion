import assert from 'node:assert/strict'
import {expect} from '@playwright/test'

// Pause the real selection animation at deterministic timestamps without
// changing the workspace clock or synthesizing a different easing curve.
async function checkGlide(page, trigger, index, pauseAt) {
  const bar=page.locator('.shell-tabs')
  const before=await bar.evaluate(el=>{
    const marker=el.querySelector('.shell-selection')
    const rect=marker.getBoundingClientRect()
    const observer=new MutationObserver(()=>{
      const effect=marker.getAnimations().find(a=>a.playState==='running')
      if(!effect)return
      effect.pause()
      observer.disconnect()
    })
    observer.observe(el,{subtree:true,attributes:true,attributeFilter:['data-current']})
    return {x:rect.left-el.getBoundingClientRect().left+el.scrollLeft,width:rect.width,height:rect.height}
  })
  await trigger.click()
  await expect(bar.locator('.shell-tab-page').nth(index)).toHaveAttribute('aria-current','page')
  const result=await bar.evaluate(async(el,pauseAt)=>{
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve))
    await frame();await frame()
    const marker=el.querySelector('.shell-selection')
    const target=el.querySelector('.shell-tab[data-current=true]')
    const box=node=>{
      const rect=node.getBoundingClientRect()
      return {x:rect.left-el.getBoundingClientRect().left+el.scrollLeft,width:rect.width,height:rect.height}
    }
    const [a]=marker.getAnimations()
    if(!a||a.playState!=='paused')throw Error('The tab glide did not survive layout')
    const duration=a.effect.getTiming().duration
    const sample=fraction=>{a.currentTime=duration*fraction;return box(marker)}
    const frames=[0,.1,.3,.5,.7,.9,1].map(sample)
    if(pauseAt!==undefined)sample(pauseAt)
    else a.finish()
    return {frames,target:box(target),count:el.querySelectorAll('.shell-tab').length,
      transforms:a.effect.getKeyframes().map(k=>k.transform)}
  },pauseAt)
  for(const transform of result.transforms)assert.match(transform,/^translateX\(/)
  const {frames,target}=result
  assert.ok(Math.abs(frames[0].x-before.x)<.1,'start at the last painted position')
  assert.ok(Math.abs(frames.at(-1).x-target.x)<.1,'land on the selected tab')
  const direction=Math.sign(target.x-before.x)
  for(const [i,sample] of frames.entries()){
    assert.ok(Math.abs(sample.width-before.width)<.03 && sample.height===before.height,'constant marker size')
    if(i)assert.ok((sample.x-frames[i-1].x)*direction>0,'continuous travel in the requested direction')
  }
  assert.ok(Math.abs(target.width-before.width)<.03)
  assert.equal(result.count,3)
}

export async function testTabMotion(page,size){
  await size(1440,820)
  const input=page.getByLabel('AI message',{exact:true})
  const row=name=>page.getByRole('treeitem',{name,exact:true})
  const tabs=page.locator('.shell-tab'), faces=page.locator('.shell-tab-face[aria-hidden]')
  const tab=i=>tabs.nth(i).locator('.shell-tab-page')
  const exits=page.locator('.shell-tab-exit')
  const current=page.locator('.shell-tab[data-current=true]')
  const box=()=>current.locator('.shell-tab-close').boundingBox()
  const key=k=>page.keyboard.press(k)
  const highlights=()=>input.evaluate(()=>Array.from(CSS.highlights?.keys()??[]).filter(k=>k.startsWith('nc-type-')))
  await input.fill('test')
  await key('ArrowLeft')
  await input.pressSequentially('A')
  assert.deepEqual(await highlights(),[])
  assert.deepEqual(await input.evaluate(el=>[el.value,el.selectionStart,el.selectionEnd]),['tesAt',4,4])
  await expect(input).not.toHaveAttribute('data-caret-motion','true')
  await key('Shift+ArrowLeft');await input.pressSequentially('X');await expect(input).toHaveValue('tesXt')
  await key('Backspace');await expect(input).toHaveValue('test');assert.deepEqual(await highlights(),[])
  await input.fill('');await input.pressSequentially('one');await key('Shift+Enter');await input.pressSequentially('two')
  await expect(input).toHaveValue('one\ntwo');await input.blur();assert.deepEqual(await highlights(),[])
  await expect(input).not.toHaveAttribute('data-caret-motion','true')
  console.log('Composer: immediate native text without letter fading; mid-line insert, selection, deletion, multiline and caret cleanup passed')
  // Inspect both labels in the same paint. The close button must stay fixed.
  const before=await box()
  await row('Motion A').click();await faces.first().waitFor({state:'attached',timeout:1600})
  const motion=await current.evaluate(el=>Array.from(el.querySelectorAll('.shell-tab-face'),face=>{
    const a=face.getAnimations()[0]
    return [face.getAttribute('aria-hidden'),a?.effect.getTiming().duration,...(a?.effect.getKeyframes().map(k=>k.transform)??[])]
  }))
  assert.deepEqual(motion,[[null,220,'translateY(100%)','none'],['true',220,'none','translateY(-100%)']])
  assert.deepEqual(await box(),before)
  await row('Motion B').click();await row('Motion A').click();await expect(faces).toHaveCount(0)
  await expect(current).toHaveText('Motion A');assert.deepEqual(await box(),before)
  await row('Motion B').click({button:'middle'});await expect(tabs).toHaveCount(2)
  await tab(0).click();await expect(tab(0)).toHaveAttribute('aria-current','page')
  assert.ok(await page.locator('.shell-selection').evaluate(el=>el.getAnimations().some(a=>a.effect.getKeyframes()[0].transform.includes('translateX'))))
  assert.equal(await faces.count(),0)
  console.log('Tabs: vertical replacement, fixed close position, rapid replacement, horizontal switch passed')
  const done=async count=>{await expect(exits).toHaveCount(0);await expect(tabs).toHaveCount(count)}
  const closing=async count=>{
    await exits.first().waitFor({state:'attached',timeout:1500})
    const frames=await exits.evaluateAll(nodes=>nodes.map(el=>{
      const a=el.getAnimations()[0], keys=a?.effect.getKeyframes()
      return [el.inert,el.getAttribute('aria-hidden'),a?.effect.getTiming().duration,parseFloat(keys?.[0].width)>0,keys?.at(-1).width,keys?.at(-1).opacity]
    }))
    assert.equal(frames.length,count)
    for(const frame of frames)assert.deepEqual(frame,[true,'true',175,true,'0px','0'])
  }
  const second=await tab(1).elementHandle(), x=(await second.boundingBox()).x
  await tabs.first().locator('.shell-tab-close').evaluate(el=>el.click())
  await closing(1);await done(1)
  assert.ok(await second.evaluate(el=>el.isConnected));assert.ok((await second.boundingBox()).x<x-70)
  await key('Control+Shift+t');await expect(tabs).toHaveCount(2)
  await tab(1).click({button:'middle'});await closing(1);await done(1)
  await row('Motion B').click({button:'middle'});await row('Motion C').click({button:'middle'});await expect(tabs).toHaveCount(3)
  const strip=page.locator('.shell-tabs')
  const settled=()=>expect.poll(()=>strip.evaluate(el=>el.querySelector('.shell-selection').getAnimations().length)).toBe(0)
  await settled()
  await checkGlide(page,tab(0),0)
  await checkGlide(page,tab(1),1)
  await checkGlide(page,row('Motion A'),0)
  await checkGlide(page,row('Motion C'),2,.3)
  await checkGlide(page,tab(0),0)
  const resizeStrip=async width=>{
    await strip.evaluate((el,width)=>{el.style.maxWidth=width},width)
    await expect.poll(()=>strip.evaluate(el=>{
      const bg=el.querySelector('.shell-selection').getBoundingClientRect()
      const tab=el.querySelector('.shell-tab[data-current=true]').getBoundingClientRect()
      return Math.max(Math.abs(bg.width-tab.width),Math.abs(bg.left-tab.left))
    })).toBeLessThan(.03)
  }
  await resizeStrip('413px')
  await checkGlide(page,row('Motion C'),2)
  await checkGlide(page,tab(0),0)
  await resizeStrip('150px')
  await checkGlide(page,row('Motion C'),2)
  await expect.poll(()=>strip.evaluate(el=>el.scrollWidth-el.scrollLeft-el.clientWidth)).toBeLessThan(1)
  await checkGlide(page,row('Motion A'),0)
  await expect.poll(()=>strip.evaluate(el=>el.scrollLeft)).toBeLessThan(1)
  await resizeStrip('')
  await expect(tabs).toHaveCount(3)
  assert.equal(await faces.count(),0)
  console.log('Fixed-size selection: adjacent and skipped tabs, sidebar, interrupted reversal, fractional widths and overflow passed')
  await tab(1).click({button:'right'});await page.getByRole('menuitem',{name:'Close other tabs',exact:true}).click()
  await closing(2);await done(1);await expect(current).toContainText('Motion B')
  await key('Control+Shift+t');await expect(tabs).toHaveCount(2)
  await key('Control+w');await closing(1);await key('Control+w');await done(0)
  await key('Control+Shift+t');await expect(tabs).toHaveCount(1)
  await page.emulateMedia({reducedMotion:'reduce'})
  await input.pressSequentially('Z');assert.deepEqual(await highlights(),[])
  await expect(input).not.toHaveAttribute('data-caret-motion','true')
  await row('Motion A').click();await expect(current).toHaveText('Motion A');assert.equal(await faces.count(),0)
  await key('Control+w');await expect(tabs).toHaveCount(0);assert.equal(await exits.count(),0)
  await page.emulateMedia({reducedMotion:'no-preference'})
  await page.evaluate(()=>{
    const settings=JSON.parse(localStorage.getItem('nf:settings')||'{}')
    localStorage.setItem('nf:settings',JSON.stringify({...settings,motion:false}))
  })
  await page.reload();await expect(page.locator('html')).toHaveAttribute('data-motion','off')
  await input.pressSequentially('K');assert.deepEqual(await highlights(),[])
  await expect(input).not.toHaveAttribute('data-caret-motion','true')
  await row('Motion A').click();await expect(current).toHaveText('Motion A')
  await row('Motion B').click();await expect(current).toHaveText('Motion B');assert.equal(await faces.count(),0)
  await key('Control+w');await expect(tabs).toHaveCount(0);assert.equal(await exits.count(),0)
  console.log('Close buttons, middle click, bulk, consecutive Ctrl+W, reopen, surviving DOM and reduced motion passed')
}
