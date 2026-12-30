// Inspect real, visible rectangles in the disposable release WebView only.
// --composer-controls automatically uses provider.mjs, never a live provider.
import {expect} from '@playwright/test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'

export async function composerControlsTest(page,shot,size,{local,tmp}) {
  assert.ok(local?.env?.NOTIONIFY_TEST_PROFILE,'Composer controls require the isolated loopback fixture')
  const profile=resolve(local.env.NOTIONIFY_TEST_PROFILE)
  assert.equal(profile,resolve(tmp,'test-user'),'Never modify a non-fixture profile')
  const configPath=join(profile,'.config','opencode','opencode.json')
  const originalConfig=readFileSync(configPath,'utf8')
  const input=page.getByRole('textbox',{name:'AI message',exact:true})
  const picker=name=>page.locator(`.nc-${name}`)
  const trigger=name=>picker(name).locator(':scope > button')
  const rows=name=>picker(name).locator('.nc-options button')
  const escape=()=>page.keyboard.press('Escape')
  const evidence=[]
  let passed=false
  const settle=()=>page.evaluate(async()=>{
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    await Promise.allSettled(document.querySelector('.shell').getAnimations({subtree:true})
      .filter(a=>a.effect?.getComputedTiming().endTime<1000).map(a=>a.finished))
  })
  const ready=async(thinking=true)=>{
    await expect(input).toBeVisible()
    await expect(trigger('model')).toBeEnabled({timeout:30000})
    await expect(page.locator('.nc-level-loading')).toHaveCount(0,{timeout:30000})
    if(thinking)await expect(trigger('effort')).toBeVisible({timeout:30000})
    await settle()
  }
  const viewport=async(width,height=800)=>{
    await size(width,height)
    // Crossing the drawer breakpoint intentionally closes regular chat.
    // Reopen it rather than testing a clipped/inert off-screen panel.
    if(await page.locator('.shell[data-chat=false]').count())await page.keyboard.press('Control+j')
    await ready()
  }
  const open=async name=>{
    await trigger(name).click()
    await expect(picker(name).locator('.nc-popup')).toBeVisible()
    await settle()
  }
  const choose=async(name,label)=>{
    await open(name)
    await rows(name).filter({has:page.locator('.nc-option-label')}).and(picker(name).locator(`button[data-tooltip=${JSON.stringify(label)}]`)).click()
    await ready()
  }
  const close=async name=>{
    await escape()
    await expect(picker(name).locator('.nc-popup')).toHaveCount(0)
    await expect(trigger(name)).toBeFocused()
  }
  const near=(actual,expected,message,tolerance=.55)=>assert.ok(Math.abs(actual-expected)<=tolerance,`${message}: ${actual} vs ${expected}`)
  const center=box=>box.y+box.height/2
  const inside=(box,bounds,message)=>{
    assert.ok(box.x>=bounds.x-.6 && box.y>=bounds.y-.6 && box.right<=bounds.right+.6 && box.bottom<=bounds.bottom+.6,message)
  }
  const rects=()=>page.locator('.nc-tools, .nc-tools > .nc-picker > button, .nc-tools > .nc-send')
    .evaluateAll(nodes=>nodes.map(el=>{
      const {x,y,width,height}=el.getBoundingClientRect()
      return [x,y,width,height]
    }))

  // Observe the genuine Web Animation calls from the first render onward. The
  // wrapper returns the original Animation untouched; no clock is advanced or
  // animation manufactured. A session flag disables this init script after QA.
  const installMotionProbe=()=>{
    if(sessionStorage.getItem('nf:qaComposerAccessMotion')!=='on')return
    const descriptor=Object.getOwnPropertyDescriptor(Element.prototype,'animate')
    const original=Element.prototype.animate,entries=[],cssEvents=[]
    const isArtwork=el=>!!el.closest('.nc-approval > button .nc-access-slot')
    function observe(...args){
      const animation=Reflect.apply(original,this,args)
      if(isArtwork(this))entries.push({animation,target:this})
      return animation
    }
    const cssStart=event=>{
      if(isArtwork(event.target) && (event.type==='animationstart' || /^(opacity|transform|scale|rotate|translate)$/.test(event.propertyName)))
        cssEvents.push({type:event.type,name:event.animationName??event.propertyName})
    }
    document.addEventListener('animationstart',cssStart,true)
    document.addEventListener('transitionrun',cssStart,true)
    Object.defineProperty(Element.prototype,'animate',{...descriptor,value:observe})
    window.__controlsAccessProbe={entries,cssEvents,restore(){
      document.removeEventListener('animationstart',cssStart,true)
      document.removeEventListener('transitionrun',cssStart,true)
      if(Element.prototype.animate===observe)Object.defineProperty(Element.prototype,'animate',descriptor)
      return Element.prototype.animate===original
    }}
  }
  const animationCount=()=>page.evaluate(()=>{
    if(!window.__controlsAccessProbe)throw Error('The first-render access animation probe is missing')
    return window.__controlsAccessProbe.entries.length+window.__controlsAccessProbe.cssEvents.length
  })
  const fixedRects=()=>page.locator('.nc-tools, .nc-tools > .nc-picker > button, .nc-tools > .nc-send, .nc-approval > button .nc-access-slot, .nc-approval > button .nc-access-label, .nc-approval > button .nc-control-label')
    .evaluateAll(nodes=>nodes.map(el=>{
      const {x,y,width,height}=el.getBoundingClientRect()
      return [x,y,width,height]
    }))
  const checkAccessChange=async(label,{animate=true,tag=label}={})=>{
    const count=await animationCount()
    const before=await fixedRects()
    await open('approval')
    assert.equal(await animationCount(),count,`${tag}: opening the menu never animates the access glyph`)
    assert.equal(await picker('approval').locator('.nc-popup svg').evaluateAll(nodes=>nodes.flatMap(el=>el.getAnimations({subtree:true})).length),0,'Popup access icons stay static')
    const sample=await page.evaluate(async label=>{
      const target=[...document.querySelectorAll('.nc-approval .nc-options button')].find(el=>el.dataset.tooltip===label)
      if(!target)throw Error(`Missing real access choice ${label}`)
      const frames=[],start=performance.now()
      target.click()
      do {
        await new Promise(resolve=>requestAnimationFrame(resolve))
        const glyph=document.querySelector('.nc-approval > button .nc-access-motion')
        const style=getComputedStyle(glyph)
        const animations=glyph.getAnimations({subtree:true})
        frames.push({time:performance.now()-start,opacity:Number(style.opacity),transform:style.transform,
          progress:animations[0]?.effect?.getComputedTiming().progress??null,
          rects:[...document.querySelectorAll('.nc-tools, .nc-tools > .nc-picker > button, .nc-tools > .nc-send, .nc-approval > button .nc-access-slot, .nc-approval > button .nc-access-label, .nc-approval > button .nc-control-label')].map(el=>{
            const {x,y,width,height}=el.getBoundingClientRect();return [x,y,width,height]
          })})
      } while(performance.now()-start<260 || frames.length<3)
      return {frames,cssEvents:window.__controlsAccessProbe.cssEvents,entries:window.__controlsAccessProbe.entries.map(({animation})=>({
        duration:animation.effect.getTiming().duration,playState:animation.playState,
      }))}
    },label)
    evidence.push({tag:`access-motion-${tag}`,...sample})
    assert.equal(sample.entries.length+sample.cssEvents.length,count+(animate?1:0),`${tag}: only an enabled, actual access change starts one animation`)
    for(const frame of sample.frames)assert.deepEqual(frame.rects,before,`${tag}: all control, label and slot rectangles stay fixed during the animation`)
    const changed=sample.frames.filter(frame=>frame.opacity<.999 && frame.transform!=='none')
    if(animate){
      assert.ok(changed.length>=2,`${tag}: real rendered animation progresses over multiple frames`)
      assert.ok(new Set(changed.map(frame=>frame.opacity.toFixed(4))).size>=2,`${tag}: opacity actually progresses`)
      assert.ok(new Set(changed.map(frame=>frame.transform)).size>=2,`${tag}: the restrained scale/rotation actually progresses`)
      assert.ok(changed.every(frame=>frame.opacity>=.6 && frame.opacity<=1),`${tag}: subtle opacity range`)
      assert.ok(changed.every(frame=>frame.progress!==null && frame.progress>=0 && frame.progress<1),`${tag}: animation is genuinely active`)
      const duration=sample.entries.at(-1).duration
      assert.ok(duration>=160 && duration<=200,`${tag}: restrained 160–200ms duration`)
    } else assert.equal(changed.length,0,`${tag}: no hidden or reduced-motion animation`)
    const last=sample.frames.at(-1)
    near(last.opacity,1,`${tag}: final opacity`,.001)
    assert.equal(last.transform,'none',`${tag}: settles without a retained transform`)
    await expect(trigger('approval')).toBeFocused()
    await expect(trigger('approval')).toHaveAttribute('data-tooltip',label)
    await ready()
  }

  // This function executes in the WebView. Text ranges and SVG ink bounds are
  // measured independently of the slot dimensions; no transform is disabled.
  const geometry=async(name=null)=>page.evaluate(name=>{
    const rect=el=>{
      if(!el || !el.getClientRects().length)return null
      const r=el.getBoundingClientRect()
      return r.width && r.height ? {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom} : null
    }
    const ink=el=>{
      const text=[...(el?.childNodes??[])].find(n=>n.nodeType===Node.TEXT_NODE && n.textContent.trim())
      if(!text || !rect(el))return null
      const range=document.createRange();range.selectNodeContents(text)
      const r=range.getBoundingClientRect()
      return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom}
    }
    const glyph=svg=>{
      const box=svg.getBBox(), view=svg.viewBox.baseVal
      const matrix=svg.getScreenCTM()
      const shapes=[...svg.querySelectorAll('path,circle,ellipse,line,polyline,polygon,rect')].map(el=>{
        const style=getComputedStyle(el),bounds=el.getBBox()
        return {el,style,inverse:el.getScreenCTM().inverse(),part:el.dataset.part??null,
          tag:el.tagName,box:{x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height}}
      }).filter(({style})=>style.fill!=='none' || style.stroke!=='none')
      const points=shapes.flatMap(({el,style,box})=>{
        const stroke=style.stroke==='none'?0:(Number.parseFloat(style.strokeWidth)||0)/2
        return [[box.x-stroke,box.y-stroke],[box.x+box.width+stroke,box.y-stroke],
          [box.x-stroke,box.y+box.height+stroke],[box.x+box.width+stroke,box.y+box.height+stroke]]
          .map(([x,y])=>new DOMPoint(x,y).matrixTransform(el.getScreenCTM()))
      })
      const x=Math.min(...points.map(p=>p.x)),y=Math.min(...points.map(p=>p.y))
      const right=Math.max(...points.map(p=>p.x)),bottom=Math.max(...points.map(p=>p.y))
      // Sample the actual SVG geometry (including strokes), not the element's
      // equal slot. A broad eye and a narrow bolt must not be treated as boxes.
      let painted=0,sumX=0,sumY=0
      const grid=48
      for(let row=0;row<grid;row++)for(let col=0;col<grid;col++){
        const point=new DOMPoint(view.x+(col+.5)*view.width/grid,view.y+(row+.5)*view.height/grid).matrixTransform(matrix)
        if(shapes.some(({el,style,inverse})=>{
          const local=point.matrixTransform(inverse)
          return (style.fill!=='none' && el.isPointInFill(local)) || (style.stroke!=='none' && el.isPointInStroke(local))
        })){painted++;sumX+=point.x;sumY+=point.y}
      }
      return {box:rect(svg),kind:svg.dataset.icon??null,access:svg.dataset.accessIcon??null,
        ink:{x:box.x,y:box.y,width:box.width,height:box.height},view:[view.x,view.y,view.width,view.height],
        painted:{area:painted*rect(svg).width*rect(svg).height/(grid*grid),x:sumX/painted,y:sumY/painted},
        visible:{x,y,right,bottom,width:right-x,height:bottom-y},
        shapes:shapes.map(({part,tag,box})=>({part,tag,box})),
        stroke:svg.getAttribute('stroke-width'),drawing:svg.innerHTML}
    }
    const hit=el=>{
      const r=el.getBoundingClientRect()
      return [[r.x+r.width/2,r.y+r.height/2],[r.x+4,r.y+r.height/2],[r.right-4,r.y+r.height/2]]
        .every(([x,y])=>el.contains(document.elementFromPoint(x,y)))
    }
    const chat=rect(document.querySelector('.nc-chat'))
    const tools=document.querySelector('.nc-tools')
    const buttons=[...tools.querySelectorAll(':scope > .nc-picker > button, :scope > .nc-send')].map(el=>({
      label:el.getAttribute('aria-label'),box:rect(el),hit:hit(el),
      text:rect(el.querySelector('.nc-control-label')),ink:ink(el.querySelector('.nc-control-label')),
      icons:[...el.querySelectorAll('svg')].map(glyph),
      slot:rect(el.querySelector('.nc-access-slot')),
    }))
    if(!name)return {chat,tools:rect(tools),buttons,viewport:{x:0,y:0,right:innerWidth,bottom:innerHeight},
      overflow:tools.scrollWidth>tools.clientWidth+1,drawer:!!document.querySelector('.shell-chat.shell-drawer')}
    const popup=document.querySelector(`.nc-${name} .nc-popup`)
    return {chat,popup:rect(popup),heading:rect(popup.querySelector('.nc-menu-title')),headingInk:ink(popup.querySelector('.nc-menu-title')),
      triggerTitle:document.querySelector(`.nc-${name} > button`).dataset.tooltip,
      svgs:popup.querySelectorAll('svg').length,leadingSlots:popup.querySelectorAll('.nc-option-icon,.nc-option-check').length,
      warning:popup.querySelector('.nc-level-warning')?.textContent??null,
      warningBox:rect(popup.querySelector('.nc-level-warning')),
      warningClipped:!![...popup.querySelectorAll('.nc-level-warning')].find(el=>el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1),
      warningDescribed:!!popup.querySelector('.nc-level-warning') && document.querySelector(`.nc-${name} > button`).getAttribute('aria-describedby')===popup.querySelector('.nc-level-warning').id,
      viewport:{x:0,y:0,right:innerWidth,bottom:innerHeight},
      rows:[...popup.querySelectorAll('.nc-options button')].map(el=>({
        title:el.dataset.tooltip,selected:el.getAttribute('aria-current'),box:rect(el),hit:hit(el),
        background:getComputedStyle(el).backgroundColor,fontWeight:getComputedStyle(el).fontWeight,
        icon:rect(el.querySelector('.nc-option-icon')),check:rect(el.querySelector('.nc-option-check')),
        copy:rect(el.querySelector('.nc-option-copy')),label:rect(el.querySelector('.nc-option-label')),
        text:el.querySelector('.nc-option-label').textContent,labelTitle:el.querySelector('.nc-option-label').dataset.tooltip??'',ink:ink(el.querySelector('.nc-option-label')),
        hint:el.querySelector('.nc-option-label small')?.textContent??null,
        clippedHint:!![...el.querySelectorAll('.nc-option-label small')].find(el=>el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1),
        clippedLabel:el.querySelector('.nc-option-label').scrollWidth>el.querySelector('.nc-option-label').clientWidth+1,
        labelOverflow:getComputedStyle(el.querySelector('.nc-option-label')).textOverflow,
        glyphs:[...el.querySelectorAll('.nc-option-icon svg')].map(glyph),
        checks:[...el.querySelectorAll('.nc-option-check svg')].map(svg=>rect(svg)),
        overflow:el.scrollWidth>el.clientWidth+1,
      }))}
  },name)

  const checkToolbar=async tag=>{
    const data=await geometry()
    evidence.push({tag,...data})
    assert.equal(data.overflow,false,`${tag}: toolbar must not overflow`)
    inside(data.tools,data.chat,`${tag}: toolbar stays in chat`)
    inside(data.chat,data.viewport,`${tag}: chat must be on screen`)
    for(const button of data.buttons){
      const label=`${tag}: ${button.label}`
      assert.ok(button.box && button.box.width>=27.9,`${label}: minimum hit width`)
      near(button.box.height,28,`${label}: shared hit height`,.05)
      near(center(button.box),center(data.tools),`${label}: shared centerline`,.05)
      assert.ok(button.hit,`${label}: visible hit target`)
      inside(button.box,data.tools,`${label}: contained hit target`)
      if(button.text){
        near(center(button.text),center(button.box),`${label}: text line box`,.05)
        near(button.text.height,18,`${label}: text line height`,.05)
        near(center(button.ink),center(button.box),`${label}: actual text centerline`,1.5)
      }
      for(const icon of button.icons){
        assert.ok(icon.box.width>=10 && icon.box.width<=19 && icon.box.height>=10 && icon.box.height<=19,`${label}: compact shape-specific artwork size`)
        near(center(icon.visible),center(button.box),`${label}: rendered ink centerline`,1)
        near(icon.painted.y,center(button.box),`${label}: actual painted mass centerline`,2)
        near(icon.visible.x+icon.visible.width/2,icon.box.x+icon.box.width/2,`${label}: horizontal ink center`,.8)
        assert.ok(icon.painted.area>=4,`${label}: genuinely painted artwork`)
        inside(icon.visible,button.box,`${label}: strokes contained in hit target`)
        if(icon.access){
          assert.deepEqual(icon.view,[0,0,20,20])
          assert.ok(icon.visible.width>=10 && icon.visible.height>=9,`${label}: legible custom glyph extent`)
        }
        if(icon.kind==='thought'){
          assert.deepEqual(icon.view,[16,-3,88,88],`${label}: optical viewport for the supplied wide cloud`)
          near(icon.box.width,18,`${label}: unchanged cloud slot width`,.05)
          near(icon.box.height,18,`${label}: unchanged cloud slot height`,.05)
          assert.ok(icon.visible.width>=16.5*.9 && icon.visible.width<=17.5*.9,`${label}: cloud is compressed horizontally by ten percent`)
          assert.ok(icon.visible.height>=9.5 && icon.visible.height<=10.5,`${label}: original cloud height stays unchanged`)
          assert.ok(icon.painted.area>=42*.9 && icon.painted.area<=58*.9,`${label}: horizontal-only compression retains legible painted cloud weight`)
          inside(icon.visible,icon.box,`${label}: cloud strokes remain inside the SVG viewport`)
        }
      }
    }
    return data
  }
  const checkMenu=async(name,tag)=>{
    const data=await geometry(name)
    evidence.push({tag,name,...data})
    inside(data.popup,data.chat,`${tag}: popup in chat`)
    inside(data.popup,data.viewport,`${tag}: popup on screen`)
    const neutral=name==='effort' && data.triggerTitle==='Thinking level'
    assert.equal(data.rows.filter(row=>row.selected==='true').length,neutral?0:1,`${tag}: semantic selection reflects a real current value`)
    if(name==='effort'){
      assert.equal(data.svgs,0,`${tag}: the entire thinking popup is icon-free`)
      assert.equal(data.leadingSlots,0,`${tag}: no blank icon/check columns`)
      const selected=data.rows.find(row=>row.selected==='true')
      if(selected){
        assert.ok(data.rows.filter(row=>row!==selected).every(row=>row.background!==selected.background),`${tag}: selection remains visibly distinct without a check`)
        assert.equal(data.triggerTitle,`Thinking level · ${selected.title}`,`${tag}: exact selected name in trigger tooltip`)
      } else await expect(trigger('effort').locator('.nc-control-label')).toHaveText('Thinking')
      if(data.warning){
        inside(data.warningBox,data.popup,`${tag}: warning stays within the popup`)
        assert.equal(data.warningClipped,false,`${tag}: short warning wraps without clipping`)
        assert.equal(data.warningDescribed,true,`${tag}: visible warning describes the thinking trigger`)
      }
    }
    const first=data.rows[0]
    for(const row of data.rows){
      const label=`${tag}: ${row.title}`
      assert.ok(row.box && row.box.height>=31.9,`${label}: row hit height`)
      assert.ok(row.hit,`${label}: visible row hit target`)
      assert.equal(row.overflow,false,`${label}: no row overflow`)
      assert.equal(row.clippedHint,false,`${label}: full access hint`)
      inside(row.box,data.popup,`${label}: row contained`)
      for(const slot of name==='effort'?[]:['icon','check']){
        near(row[slot].width,18,`${label}: ${slot} width`,.05)
        near(row[slot].height,18,`${label}: ${slot} height`,.05)
        near(center(row[slot]),center(row.box),`${label}: ${slot} centerline`,.05)
        near(row[slot].x,first[slot].x,`${label}: consistent ${slot} column`,.05)
      }
      near(row.label.x,first.label.x,`${label}: consistent text column`,.05)
      if(name==='effort'){
        assert.equal(row.icon,null,`${label}: no leading icon slot`)
        assert.equal(row.check,null,`${label}: no trailing check slot`)
        near(row.ink.x,data.headingInk.x,`${label}: text starts directly under heading text`,.05)
      } else near(center(row.copy),center(row.box),`${label}: copy block centerline`,.05)
      near(center(row.label),center(row.box),`${label}: label block centerline`,.05)
      if(!row.hint)near(center(row.ink),center(row.box),`${label}: actual text centerline`,1.5)
      if(row.clippedLabel)assert.equal(row.labelOverflow,'ellipsis',`${label}: deliberate long-name truncation`)
      for(const icon of row.glyphs){
        assert.ok(icon.box.width>=16 && icon.box.width<=19 && icon.box.height>=16 && icon.box.height<=19,`${label}: shape-specific compact glyph size`)
        near(center(icon.visible),center(row.box),`${label}: actual ink centerline`,.9)
        near(icon.painted.y,center(row.box),`${label}: painted mass centerline`,1.5)
        assert.ok(icon.painted.area>10,`${label}: nonempty visible glyph`)
      }
      assert.equal(row.checks.length,name!=='effort' && row.selected==='true'?1:0,`${label}: selected check is painted only in access/model menus`)
      for(const check of row.checks){
        near(center(check),center(row.box),`${label}: selected check centerline`,.05)
        near(check.x+check.width/2,row.check.x+9,`${label}: selected check centered in reserved slot`,.05)
      }
    }
    return data
  }
  const unchangedRows=(before,after)=>{
    for(const row of before.rows){
      const next=after.rows.find(value=>value.title===row.title)
      assert.ok(next,`Missing row ${row.title}`)
      for(const part of ['box','icon','check','label']){
        if(!row[part]){assert.equal(next[part],null);continue}
        for(const axis of ['x','y','width','height'])near(next[part][axis],row[part][axis],`${row.title}: ${part}.${axis} does not move with selection`,.05)
      }
    }
  }
  const compact=async enabled=>{
    const count=await animationCount()
    await page.keyboard.press('Control+,')
    const settings=page.getByRole('dialog',{name:'Settings',exact:true})
    await settings.getByRole('tab',{name:'AI',exact:true}).click()
    const toggle=settings.getByRole('switch',{name:'Show only the access icon',exact:true})
    if((await toggle.getAttribute('aria-checked')==='true')!==enabled)await toggle.click()
    await escape()
    await expect(settings).toHaveCount(0)
    await settle()
    await expect(trigger('approval').locator('.nc-access-label')).toHaveCount(enabled?0:1)
    assert.equal(await animationCount(),count,'Changing compact-label settings never animates permission artwork')
  }
  const motion=async enabled=>{
    const count=await animationCount()
    await page.keyboard.press('Control+,')
    const settings=page.getByRole('dialog',{name:'Settings',exact:true})
    await settings.getByRole('tab',{name:'Appearance',exact:true}).click()
    const toggle=settings.getByRole('switch',{name:'Interface animations',exact:true})
    if((await toggle.getAttribute('aria-checked')==='true')!==enabled)await toggle.click()
    await escape()
    await expect(settings).toHaveCount(0)
    await expect(page.locator('html')).toHaveAttribute('data-motion',enabled?'on':'off')
    await settle()
    assert.equal(await animationCount(),count,'Changing the app motion preference alone never animates permission artwork')
  }
  const levelContract=async model=>{
    const contract=await page.evaluate(model=>window.__TAURI_INTERNALS__.invoke('notebook',{op:'levels',args:{model}}),model)
    assert.ok(Array.isArray(contract.levels),'Compare against an actual native levels response, not invented UI vocabulary')
    evidence.push({tag:'runtime-level-contract',model,levels:contract.levels,currentValue:contract.currentValue,source:contract.source,warning:contract.warning})
    return contract
  }
  const checkNames=(menu,contract,tag)=>{
    assert.deepEqual(menu.rows.map(row=>row.title),contract.levels.map(([,name])=>name),`${tag}: exact provider/runtime names and order`)
    assert.deepEqual(menu.rows.map(row=>row.text),contract.levels.map(([,name])=>name),`${tag}: exact text, including punctuation/casing/spacing`)
    assert.equal(menu.warning,contract.warning??null,`${tag}: only the backend's real manual warning`)
    const current=contract.levels.find(([key])=>key===contract.currentValue)
    assert.deepEqual(menu.rows.filter(row=>row.selected==='true').map(row=>row.title),current?[current[1]]:[],`${tag}: selected state reflects valid advertised currentValue, not an invented default`)
    if(!contract.levels.some(([,name])=>name==='Default'))assert.ok(menu.rows.every(row=>row.text!=='Default'),`${tag}: no unadvertised Default`)
  }
  const checkCloud=async()=>{
    const cloud=await page.locator('.nc-effort > button .nc-thought-icon').evaluate(svg=>{
      const outline=svg.querySelector('[data-part=cloud]')
      if(!outline)return {parts:false}
      const style=getComputedStyle(outline),bounds=outline.getBBox(),view=svg.viewBox.baseVal
      const stroke=Number.parseFloat(style.strokeWidth)
      const matrix=svg.getScreenCTM().inverse().multiply(outline.getScreenCTM())
      const sourceInk={x:bounds.x-stroke/2,y:bounds.y-stroke/2,
        right:bounds.x+bounds.width+stroke/2,bottom:bounds.y+bounds.height+stroke/2,
        width:bounds.width+stroke,height:bounds.height+stroke}
      const corners=[[sourceInk.x,sourceInk.y],[sourceInk.right,sourceInk.y],
        [sourceInk.x,sourceInk.bottom],[sourceInk.right,sourceInk.bottom]]
        .map(([x,y])=>new DOMPoint(x,y).matrixTransform(matrix))
      const x=Math.min(...corners.map(point=>point.x)),y=Math.min(...corners.map(point=>point.y))
      const right=Math.max(...corners.map(point=>point.x)),bottom=Math.max(...corners.map(point=>point.y))
      const compressedInk={x,y,right,bottom,width:right-x,height:bottom-y}
      return {parts:true,tags:[...svg.children].map(el=>el.tagName),path:outline.getAttribute('d'),
        oldParts:svg.querySelectorAll('[data-part=question],[data-part=question-dot],circle').length,
        shapes:svg.querySelectorAll('path,circle,ellipse,line,polyline,polygon,rect,use,image,text').length,
        transforms:svg.querySelectorAll('[transform]').length,cssTransform:getComputedStyle(svg).transform,
        pathTransform:outline.getAttribute('transform'),svgTransform:svg.getAttribute('transform'),
        matrix:[matrix.a,matrix.b,matrix.c,matrix.d,matrix.e,matrix.f],sourceInk,compressedInk,
        fill:style.fill,stroke:svg.getAttribute('stroke'),strokeWidth:stroke,
        strokeMatchesColor:style.stroke===getComputedStyle(svg).color,cap:style.strokeLinecap,join:style.strokeLinejoin,
        unclipped:x>=view.x && y>=view.y && right<=view.x+view.width && bottom<=view.y+view.height,
        drawing:svg.innerHTML}
    })
    evidence.push({tag:'supplied-cloud-outline',...cloud})
    assert.equal(cloud.parts,true,'The supplied cloud outline must exist')
    assert.equal(cloud.path,'M33.9 61.6 A12.6 12.6 0 1 1 37.5 36.94 A18 18 0 0 1 72.51 30.46 A11.7 11.7 0 0 1 86.46 38.2 A11.7 11.7 0 1 1 87 61.6 Z','Preserve the exact user-supplied path, not a redrawn approximation')
    assert.deepEqual(cloud.tags,['path'],'Exactly one outline, with no symbols or decorations')
    assert.equal(cloud.shapes,1,'No extra visible or nested shapes')
    assert.equal(cloud.oldParts,0,'Remove both the old question hook and dot entirely')
    assert.equal(cloud.transforms,1,'Only the approved horizontal cloud transform is present')
    assert.equal(cloud.pathTransform,'translate(60 0) scale(0.9 1) translate(-60 0)','Compress only x about the unchanged viewBox center')
    assert.equal(cloud.svgTransform,null,'No SVG transform changes the cloud slot')
    for(const [index,value] of [.9,0,0,1,6,0].entries())near(cloud.matrix[index],value,`Cloud effective matrix component ${index} preserves the centered x-only squeeze`,.0001)
    near(cloud.compressedInk.width,cloud.sourceInk.width*.9,'Cloud ink is exactly ten percent narrower',.0001)
    near(cloud.compressedInk.x,60+(cloud.sourceInk.x-60)*.9,'Cloud left side moves toward x=60',.0001)
    near(cloud.compressedInk.right,60+(cloud.sourceInk.right-60)*.9,'Cloud right side moves toward x=60',.0001)
    for(const axis of ['y','bottom','height'])near(cloud.compressedInk[axis],cloud.sourceInk[axis],`Cloud ${axis} is unchanged, not proportionally reduced`,.0001)
    assert.equal(cloud.cssTransform,'none','No CSS transform changes the stable cloud slot')
    assert.equal(cloud.fill,'none','The supplied cloud remains an unfilled outline')
    assert.equal(cloud.stroke,'currentColor','Inherit toolbar color instead of asset black')
    assert.equal(cloud.strokeMatchesColor,true,'Rendered stroke follows the current toolbar state color')
    near(cloud.strokeWidth,6,'Cloud keeps the original source-space stroke width',.001)
    assert.equal(cloud.cap,'round','Preserve rounded stroke caps')
    assert.equal(cloud.join,'round','Preserve rounded stroke joins')
    assert.equal(cloud.unclipped,true,'The full rounded stroke fits the optical viewBox without clipping')
    return cloud.drawing
  }

  try {
    await page.emulateMedia({reducedMotion:'no-preference'})
    await size(1600,960)
    await expect(trigger('model')).toBeEnabled({timeout:30000})
    await expect(page.locator('.nc-level-loading')).toHaveCount(0,{timeout:30000})
    // Let the initial disposable workspace's debounced persistence finish
    // before replacing its synthetic settings and reloading.
    await page.waitForTimeout(350)
    await page.evaluate(()=>{
      sessionStorage.setItem('nf:qaComposerAccessMotion','on')
      const view=JSON.parse(localStorage.getItem('nf:view')||'{}')
      localStorage.setItem('nf:view',JSON.stringify({...view,ai:true,sidebar:false,mica:false,softGrey:true,
        tabs:['pages/Uni/Uni.md'],current:'pages/Uni/Uni.md',favorites:[],recent:[]}))
      localStorage.setItem('nf:chatWidth','640')
      localStorage.setItem('nf:model',JSON.stringify('fixture/second'))
      localStorage.setItem('nf:access',JSON.stringify('review'))
      localStorage.setItem('nf:thinking',JSON.stringify({}))
      localStorage.setItem('nf:thinkingSources',JSON.stringify({}))
      localStorage.setItem('nf:settings',JSON.stringify({...JSON.parse(localStorage.getItem('nf:settings')||'{}'),compactApproval:false,motion:true}))
      localStorage.setItem('nf:history',JSON.stringify([{id:177,title:'Composer controls',renamed:true,updated:177,messages:[],draft:'',model:'fixture/second'}]))
      localStorage.setItem('nf:selected','177')
    })
    await page.addInitScript(installMotionProbe)
    await page.reload()
    await ready()
    assert.equal(await animationCount(),0,'Initial render must not animate the permission glyph')
    await expect(trigger('model')).toContainText('Second')
    await checkToolbar('desktop')
    await shot('composer-controls-desktop')
    const silentCount=await animationCount()
    await input.fill('Typing does not animate access')
    await settle()
    assert.equal(await animationCount(),silentCount,'Unrelated composer typing never animates access')
    await input.fill('')

    await open('approval')
    assert.equal(await animationCount(),silentCount,'The first menu opening does not animate permission artwork')
    const access=await checkMenu('approval','access-before')
    assert.deepEqual(access.rows.map(row=>row.title),['Ask first','Only Safe','Auto approve','Read only'])
    assert.deepEqual(access.rows.map(row=>row.glyphs[0].kind),['shield','edit-note','lightning','eye'])
    assert.deepEqual(access.rows.map(row=>row.glyphs[0].access),['ask','review','allow','read'])
    assert.equal(new Set(access.rows.map(row=>row.glyphs[0].drawing)).size,4,'Four genuinely distinct SVG drawings')
    const byAccess=Object.fromEntries(access.rows.map(row=>[row.glyphs[0].access,row.glyphs[0]]))
    assert.ok(byAccess.allow.visible.width<byAccess.ask.visible.width,'Narrow bolt is not enlarged to shield width')
    assert.ok(byAccess.allow.visible.height>byAccess.read.visible.height+3,'Tall bolt and broad eye retain distinct optical proportions')
    assert.ok(byAccess.read.painted.area<byAccess.ask.painted.area*1.25,'Wide eye does not overpower the shield in actual painted area')
    assert.ok(byAccess.review.painted.area<byAccess.ask.painted.area*1.3,'Simplified note-pencil stays optically light')
    for(const row of access.rows){
      assert.ok(!row.text.includes('/'),'Access labels and hints must be slash-free')
      assert.equal(row.clippedLabel,false,'Access label and full hint remain readable')
      assert.equal(row.glyphs[0].stroke,'1.35','Shared thin access stroke')
    }
    assert.deepEqual(access.rows.map(row=>row.hint),[
      'Confirm each edit','Auto-save notes; ask for other edits','Edit without asking','Never change notes',
    ])
    await shot('composer-controls-access')
    await expect(rows('approval').locator('[data-access-icon=review]')).toHaveCount(1)
    await expect(rows('approval').filter({has:page.locator('[data-access-icon=review]')})).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(rows('approval').filter({has:page.locator('[data-access-icon=ask]')})).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(trigger('approval')).toBeFocused()
    await expect(trigger('approval')).toHaveAttribute('data-tooltip','Ask first')
    await open('approval')
    unchangedRows(access,await checkMenu('approval','access-after-keyboard-selection'))
    await close('approval')
    for(const [key,label] of [['review','Only Safe'],['allow','Auto approve'],['read','Read only']]){
      await checkAccessChange(label)
      await expect(trigger('approval').locator('svg')).toHaveAttribute('data-access-icon',key)
      await expect(trigger('approval')).toHaveAttribute('data-tooltip',label)
      await checkToolbar(`desktop-access-${key}`)
    }
    await checkAccessChange('Only Safe')
    await checkAccessChange('Only Safe',{animate:false,tag:'same-mode'})
    await motion(false)
    await checkAccessChange('Ask first',{animate:false,tag:'app-motion-off'})
    await motion(true)
    await page.emulateMedia({reducedMotion:'reduce'})
    await checkAccessChange('Read only',{animate:false,tag:'os-reduced-motion'})
    await page.emulateMedia({reducedMotion:'no-preference'})
    await checkAccessChange('Only Safe',{tag:'motion-restored'})

    const providerLevels=await levelContract('fixture/second')
    assert.equal(providerLevels.source,'provider','The configured model advertises genuine provider choices')
    const beforeThinking=await rects()
    await open('effort')
    assert.deepEqual(await rects(),beforeThinking,'Opening the thinking menu keeps the cloud and neighboring control rectangles stable')
    const effort=await checkMenu('effort','thinking-before')
    checkNames(effort,providerLevels,'thinking-before')
    const thought=await checkCloud()
    await shot('composer-controls-thinking')
    // Read actual order rather than assuming provider variants are alphabetic.
    const selectedIndex=Math.max(0,effort.rows.findIndex(row=>row.selected==='true'))
    const nextIndex=(selectedIndex+1)%effort.rows.length
    await expect(rows('effort').nth(selectedIndex)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(rows('effort').nth(nextIndex)).toBeFocused()
    await page.keyboard.press('Space')
    await expect(trigger('effort')).toBeFocused()
    await open('effort')
    unchangedRows(effort,await checkMenu('effort','thinking-after-keyboard-selection'))
    await close('effort')
    assert.deepEqual(await rects(),beforeThinking,'Thinking selection and close leave all toolbar rectangles unchanged')
    const deliberateName=providerLevels.levels.find(([key])=>key==='deliberate')?.[1]
    assert.ok(deliberateName,'The actual provider must advertise the configured deliberate variant')
    await choose('effort',deliberateName)
    await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('nf:thinking'))['fixture/second'])).toBe('deliberate')

    await open('model')
    const model=await checkMenu('model','model-before')
    await shot('composer-controls-model')
    const filter=picker('model').getByRole('textbox')
    await expect(filter).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(rows('model').first()).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(filter).toBeFocused()
    await close('model')
    for(const name of ['approval','model','effort']){
      await trigger(name).focus()
      await page.keyboard.press('Enter')
      await expect(picker(name).locator('.nc-popup')).toBeVisible()
      await close(name)
    }

    // @tauri-apps/api/core.js forwards to __TAURI_INTERNALS__.invoke, but the
    // native Tauri core.js defines invoke as non-writable/non-configurable.
    // Observe its real IPC fetch envelope instead and hold only the matching
    // response's callbacks in Tauri's exposed callback Map. Native work, data,
    // UI state, geometry and all other requests remain unchanged.
    await page.evaluate(()=>{
      if(window.__controlsLevelsGate)throw Error('A previous levels gate was not cleaned up')
      const tauri=window.__TAURI_INTERNALS__,invoke=tauri.invoke,callbacks=tauri.callbacks
      if(!(callbacks instanceof Map))throw Error('Tauri callback registry is not the expected Map')
      const fetchDescriptor=Object.getOwnPropertyDescriptor(window,'fetch'),fetch=window.fetch
      const invokeDescriptor=Object.getOwnPropertyDescriptor(tauri,'invoke')
      const endpoint=tauri.convertFileSrc('notebook','ipc'),requests=[]
      const state={intercepted:0,received:0,delivered:0,duplicateResponses:0,released:false,
        releaseReason:null,timedOut:false,callbackConflict:false,request:null,response:null}
      let timer
      const snapshot=()=>({...state,
        invokeDescriptor:{writable:invokeDescriptor?.writable??null,configurable:invokeDescriptor?.configurable??null},
        invokeUnchanged:tauri.invoke===invoke,fetchHookInstalled:window.fetch===intercept,
        fetchRestored:window.fetch===fetch,
        callbacksWrapped:requests.every(request=>request.handlers.every(handler=>callbacks.get(handler.id)===handler.hold)),
        callbacksRestored:requests.every(request=>request.handlers.every(handler=>!callbacks.has(handler.id) || callbacks.get(handler.id)===handler.original)),
        pending:requests.filter(request=>request.pending).length,
      })
      const release=reason=>{
        if(!state.released){
          state.released=true
          state.releaseReason=reason
          state.timedOut=reason==='timeout'
          clearTimeout(timer)
          if(window.fetch===intercept){
            if(fetchDescriptor)Object.defineProperty(window,'fetch',fetchDescriptor)
            else delete window.fetch
          }
          for(const request of requests){
            for(const handler of request.handlers){
              if(callbacks.get(handler.id)===handler.hold)callbacks.set(handler.id,handler.original)
              else if(callbacks.has(handler.id) && callbacks.get(handler.id)!==handler.original)state.callbackConflict=true
            }
            if(request.pending){
              const {handler,data}=request.pending
              request.pending=null
              state.delivered++
              handler.original(data)
            }
          }
        }
        return snapshot()
      }
      function intercept(resource,options){
        const url=typeof resource==='string'?resource:resource instanceof URL?resource.href:resource?.url
        if(url===endpoint && options?.method==='POST' && typeof options.body==='string'){
          const payload=JSON.parse(options.body)
          // bridge.rpc('levels', {model}) becomes {op:'levels',args:{model}}.
          if(payload.op==='levels' && payload.args?.model==='fixture/first'){
            const headers=new Headers(options.headers)
            const request={handlers:[],pending:null}
            for(const [kind,header] of [['success','Tauri-Callback'],['error','Tauri-Error']]){
              const value=headers.get(header),id=Number(value),original=callbacks.get(id)
              if(value===null || typeof original!=='function')throw Error(`Missing real Tauri ${kind} callback`)
              const handler={id,original,hold:data=>{
                state.received++
                if(request.pending){state.duplicateResponses++;return}
                state.response={kind,levels:Array.isArray(data?.levels),models:Array.isArray(data?.models)}
                request.pending={handler,data}
              }}
              request.handlers.push(handler)
            }
            requests.push(request)
            // Validate both real callbacks before modifying either entry, so
            // even an unexpected envelope cannot leave a half-installed gate.
            for(const handler of request.handlers)callbacks.set(handler.id,handler.hold)
            state.intercepted++
            state.request={command:'notebook',op:payload.op,model:payload.args.model}
          }
        }
        return Reflect.apply(fetch,this,arguments)
      }
      window.__controlsLevelsGate={snapshot,release}
      if(!Reflect.set(window,'fetch',intercept) || window.fetch!==intercept)throw Error('IPC fetch observer was not installed')
      // A failed assertion must never leave the disposable app's result held.
      timer=setTimeout(()=>release('timeout'),30000)
    })
    let loadingVerified=false
    try {
      await open('model')
      await rows('model').filter({hasText:'First'}).first().click()
      await page.waitForFunction(()=>window.__controlsLevelsGate?.snapshot().intercepted>0)
      const intercepted=await page.evaluate(()=>window.__controlsLevelsGate.snapshot())
      evidence.push({tag:'levels-gate-intercepted',...intercepted})
      assert.equal(intercepted.intercepted,1,'Exactly one real levels request must reach the gate')
      assert.deepEqual(intercepted.request,{command:'notebook',op:'levels',model:'fixture/first'})
      // Wait for the actual native result, not an invented fixture response.
      await page.waitForFunction(()=>window.__controlsLevelsGate?.snapshot().received>0,null,{timeout:20000})
      const loading=page.getByRole('status',{name:'Loading thinking levels',exact:true})
      await expect(loading).toBeVisible()
      // Capture visibility, artwork and both real rectangles in one synchronous
      // task while the native result is still held, not across locator races.
      const sample=await page.evaluate(()=>{
        const gate=window.__controlsLevelsGate.snapshot()
        const el=document.querySelector('.nc-level-loading[role=status][aria-label="Loading thinking levels"]')
        const svg=el?.querySelector('svg')
        if(!el || !svg)throw Error('The real loading glyph disappeared while its result was gated')
        const rect=element=>{
          const {x,y,width,height,right,bottom}=element.getBoundingClientRect()
          return {x,y,width,height,right,bottom}
        }
        const visible=element=>{
          if(!element.getClientRects().length || element.closest('[inert]'))return false
          for(let node=element;node;node=node.parentElement){
            const style=getComputedStyle(node)
            if(style.display==='none' || style.visibility!=='visible' || Number(style.opacity)===0)return false
          }
          const box=rect(element)
          return box.width>0 && box.height>0
        }
        return {gate,visible:visible(el)&&visible(svg),drawing:svg.innerHTML,
          view:svg.getAttribute('viewBox'),stroke:svg.getAttribute('stroke-width'),
          box:rect(el),icon:rect(svg),tools:rect(el.closest('.nc-tools')),chat:rect(el.closest('.nc-chat'))}
      })
      evidence.push({tag:'loading',...sample})
      assert.equal(sample.gate.intercepted,1,'Only the intended real request was intercepted')
      assert.equal(sample.gate.received,1,'The real result arrived before measurement')
      assert.equal(sample.gate.delivered,0,'The real result remains undelivered until explicit release')
      assert.equal(sample.gate.pending,1,'One genuine native response remains held')
      assert.equal(sample.gate.released,false,'No early gate release')
      assert.equal(sample.gate.timedOut,false,'The safety bound must not substitute for explicit release')
      assert.equal(sample.gate.duplicateResponses,0)
      assert.equal(sample.gate.invokeUnchanged,true)
      assert.equal(sample.gate.fetchHookInstalled,true)
      assert.equal(sample.gate.callbacksWrapped,true)
      assert.deepEqual(sample.gate.response,{kind:'success',levels:true,models:true})
      assert.equal(sample.visible,true,'Loading slot and glyph must both be actually visible')
      assert.equal(sample.drawing,thought,'Loading uses the same thought-cloud artwork')
      assert.equal(sample.view,'16 -3 88 88','Loading uses the same optically framed cloud')
      assert.equal(sample.stroke,'6','Loading uses the same cloud stroke weight')
      near(sample.box.width,28,'Loading slot width',.05)
      near(sample.box.height,28,'Loading slot height',.05)
      near(sample.icon.width,18,'Loading glyph width',.05)
      near(sample.icon.height,18,'Loading glyph height',.05)
      near(center(sample.box),center(sample.icon),'Loading glyph centerline',.05)
      near(sample.box.x+14,sample.icon.x+9,'Loading glyph horizontal center',.05)
      inside(sample.icon,sample.box,'Loading glyph remains inside its actual slot')
      inside(sample.box,sample.tools,'Loading slot remains inside the actual toolbar')
      inside(sample.box,sample.chat,'Loading slot remains on screen in chat')
      await shot('composer-controls-thinking-loading')
      const released=await page.evaluate(()=>window.__controlsLevelsGate.release('explicit'))
      evidence.push({tag:'levels-gate-released',...released})
      assert.equal(released.intercepted,1)
      assert.equal(released.received,1)
      assert.equal(released.delivered,1,'Release forwards the original native result exactly once')
      assert.equal(released.pending,0)
      assert.equal(released.releaseReason,'explicit')
      assert.equal(released.timedOut,false)
      assert.equal(released.fetchRestored,true)
      assert.equal(released.callbacksRestored,true)
      assert.equal(released.callbackConflict,false)
      assert.equal(released.invokeUnchanged,true)
      loadingVerified=true
    } finally {
      const cleanup=await page.evaluate(()=>{
        const gate=window.__controlsLevelsGate
        if(!gate)return null
        const snapshot=gate.release('finally')
        delete window.__controlsLevelsGate
        return {...snapshot,removed:!window.__controlsLevelsGate}
      }).catch(error=>({cleanupError:String(error)}))
      if(cleanup)evidence.push({tag:'levels-gate-cleanup',...cleanup})
      if(loadingVerified){
        assert.equal(cleanup?.removed,true,'Remove the fixture gate after measurement')
        assert.equal(cleanup.fetchRestored,true,'Restore the real IPC fetch')
        assert.equal(cleanup.callbacksRestored,true,'Restore or complete both real callbacks')
      }
    }
    await ready(false)
    // Lack of configured variants does not mean lack of provider controls:
    // this runtime advertises genuine built-in reasoning levels for First.
    const firstLevels=await levelContract('fixture/first')
    assert.equal(firstLevels.source,'provider','Runtime-generated built-in choices remain real provider controls')
    assert.equal(firstLevels.warning,null,'Real provider controls never acquire the manual warning')
    await open('effort')
    checkNames(await checkMenu('effort','thinking-runtime-builtins'),firstLevels,'thinking-runtime-builtins')
    await shot('composer-controls-thinking-runtime-builtins')
    await close('effort')

    // Only the dedicated no-controls fixture exercises manual fallback. Keep
    // this a strict native source assertion: never relabel real built-ins.
    await open('model')
    await rows('model').filter({hasText:'Manual fallback'}).first().click()
    await ready()
    await expect(trigger('model')).toContainText('Manual fallback')
    const manualLevels=await levelContract('manual-fixture/no-controls')
    assert.equal(manualLevels.source,'manual','The dedicated no-controls fixture uses the explicit manual fallback')
    assert.deepEqual(manualLevels.levels,[['low','Low'],['medium','Middle'],['high','High'],['xhigh','XHigh'],['max','Max']])
    assert.equal(manualLevels.currentValue,null,'Manual controls have no implied choice before explicit selection')
    assert.equal(manualLevels.warning,'Manual setting. The provider may ignore or reject unsupported levels.')
    await open('effort')
    const manualMenu=await checkMenu('effort','manual-thinking-neutral')
    checkNames(manualMenu,manualLevels,'manual-thinking-neutral')
    await shot('composer-controls-thinking-manual')
    await close('effort')
    await viewport(320)
    await checkToolbar('manual-narrow-320')
    await open('effort')
    checkNames(await checkMenu('effort','manual-thinking-narrow-320'),manualLevels,'manual-thinking-narrow-320')
    await shot('composer-controls-thinking-manual-narrow-320')
    await close('effort')
    await viewport(1600,960)
    const beforeManual=await rects()
    await choose('effort','Middle')
    assert.deepEqual(await rects(),beforeManual,'Explicit manual level selection does not move neighboring controls')
    await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('nf:thinking'))['manual-fixture/no-controls'])).toBe('medium')
    await open('effort')
    unchangedRows(manualMenu,await checkMenu('effort','manual-thinking-selected'))
    await close('effort')
    // Return to First before the runtime-variant refresh below; selection and
    // dimensions can then be compared to the original model menu honestly.
    await open('model')
    await rows('model').filter({hasText:'First'}).first().click()
    await ready()
    await open('model')
    unchangedRows(model,await checkMenu('model','model-after-selection'))
    await close('model')

    // Refresh the local fixture, as the provider suite does, to cover arbitrary
    // model display names and a newly discovered runtime thinking key.
    const config=JSON.parse(originalConfig)
    const longName='Second with a deliberately long notebook model name for precise reading and careful writing'
    const exactVariant='eXact:  careful / deep + notes (v2) — a deliberately long runtime choice'
    config.provider.fixture.models.second.name=longName
    config.provider.fixture.models.first.variants={[exactVariant]:{reasoningEffort:'medium'},'Brief + QUICK':{reasoningEffort:'low'}}
    writeFileSync(configPath,JSON.stringify(config))
    await open('model')
    await rows('model').filter({hasText:'Refresh models'}).click()
    await ready()
    await expect(trigger('model')).toContainText('First')
    const exactLevels=await levelContract('fixture/first')
    assert.equal(exactLevels.source,'provider','New configured variants remain provider controls, never fallback levels')
    await open('effort')
    const exactMenu=await checkMenu('effort','exact-runtime-names')
    checkNames(exactMenu,exactLevels,'exact-runtime-names')
    const exactName=exactLevels.levels.find(([key])=>key===exactVariant)?.[1]
    assert.ok(exactName,'The unusual configured key is genuinely advertised by the runtime')
    assert.ok(exactMenu.rows.find(row=>row.title===exactName).clippedLabel,'A real long thinking name exercises deliberate truncation')
    await shot('composer-controls-thinking-runtime-names')
    await close('effort')
    await choose('effort',exactName)
    await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('nf:thinking'))['fixture/first'])).toBe(exactVariant)
    await expect(trigger('effort')).toHaveAttribute('data-tooltip',`Thinking level · ${exactName}`)
    await expect(trigger('effort').locator('.nc-control-label')).toHaveAttribute('data-tooltip',exactName)
    await open('effort')
    unchangedRows(exactMenu,await checkMenu('effort','exact-runtime-after-selection'))
    await close('effort')
    await open('model')
    await picker('model').getByRole('textbox').fill('deliberately long')
    await expect(rows('model')).toHaveCount(1)
    await picker('model').getByRole('textbox').press('Enter')
    await ready()
    await expect(trigger('model')).toContainText(longName)
    await expect(trigger('effort')).toContainText(deliberateName)
    await checkToolbar('desktop-long-model')
    await open('model')
    const longMenu=await checkMenu('model','long-model-menu')
    assert.ok(longMenu.rows.find(row=>row.title.startsWith(longName)).clippedLabel,'Long names exercise genuine truncation')
    await shot('composer-controls-long-model')
    await close('model')

    await compact(true)
    await checkToolbar('desktop-compact-access')
    await shot('composer-controls-compact')
    await compact(false)
    for(const width of [530,506,394,385,380,320]){
      await viewport(width)
      const data=await checkToolbar(`narrow-${width}`)
      assert.equal(data.drawer,true,'Responsive checks exercise the regular chat drawer')
      const approval=data.buttons.find(button=>button.label==='Notebook access')
      const thinking=data.buttons.find(button=>button.label==='Thinking level')
      assert.equal(approval.text!==null,data.chat.width>509,'Access label follows the container breakpoint')
      assert.equal(thinking.text!==null,data.chat.width>394,'Thinking label follows the container breakpoint')
      await shot(`composer-controls-narrow-${width}`)
      for(const name of ['approval','model','effort']){
        const beforeCloudMenu=name==='effort'?await rects():null
        await open(name)
        await checkMenu(name,`${name}-narrow-${width}`)
        if(name==='effort'){
          await checkCloud()
          assert.deepEqual(await rects(),beforeCloudMenu,`Opening thinking at ${width}px does not move the cloud or adjacent controls`)
        }
        if(width===320)await shot(`composer-controls-narrow-${name}`)
        await close(name)
        if(name==='effort')assert.deepEqual(await rects(),beforeCloudMenu,`Closing thinking at ${width}px preserves toolbar rectangles`)
      }
    }
    await compact(true)
    await checkToolbar('narrow-compact-access')
    await shot('composer-controls-narrow-compact')
    await compact(false)
    await checkAccessChange('Read only',{tag:'narrow-320'})
    await checkAccessChange('Only Safe',{tag:'narrow-320-restored'})

    await viewport(1600,960)
    await input.fill('Streaming check - composer controls')
    const beforeSend=await rects()
    await input.press('Enter')
    await expect(page.locator('.nc-log[aria-busy=true]')).toBeVisible({timeout:30000})
    await expect(trigger('approval')).toBeDisabled()
    await expect(trigger('model')).toBeDisabled()
    await expect(trigger('effort')).toBeDisabled()
    for(let frame=0;frame<5;frame++){
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)))
      assert.deepEqual(await rects(),beforeSend,'Sending does not move toolbar geometry')
    }
    await page.getByRole('button',{name:'Stop response',exact:true}).click()
    await expect(page.locator('.nc-log[aria-busy=false]')).toBeVisible({timeout:30000})
    await ready()
    passed=true
    console.log('Composer controls: shape-specific painted ink, exact supplied single-outline cloud without clipping, icon-free thinking menu, exact runtime names/order, real access animation progression/quiet states, loading IPC gate, keyboard, compact/narrow layouts and stable send controls passed')
  } finally {
    const cleanup=await page.evaluate(()=>{
      const gate=window.__controlsLevelsGate
      if(!gate)return null
      const snapshot=gate.release('outer-finally')
      delete window.__controlsLevelsGate
      return snapshot
    }).catch(error=>({cleanupError:String(error)}))
    if(cleanup)evidence.push({tag:'levels-gate-emergency-cleanup',...cleanup})
    const motionCleanup=await page.evaluate(()=>{
      sessionStorage.removeItem('nf:qaComposerAccessMotion')
      const restored=window.__controlsAccessProbe?.restore()??true
      delete window.__controlsAccessProbe
      return {restored,removed:!window.__controlsAccessProbe}
    }).catch(error=>({cleanupError:String(error)}))
    evidence.push({tag:'access-motion-probe-cleanup',...motionCleanup})
    writeFileSync(configPath,originalConfig)
    await page.emulateMedia({reducedMotion:null})
    if(passed){
      assert.equal(motionCleanup.restored,true,'Restore the unmodified native Element.animate')
      assert.equal(motionCleanup.removed,true,'Remove the access animation observer')
    }
    if(process.env.NF_CONTROLS_TRACE){
      const trace=resolve(process.env.NF_CONTROLS_TRACE)
      mkdirSync(dirname(trace),{recursive:true})
      // Synthetic labels and numerical geometry only; never capture provider secrets.
      writeFileSync(trace,JSON.stringify({passed,evidence},(key,value)=>key==='drawing'?undefined:value))
    }
  }
}
