import {useLayoutEffect, useRef, useState} from 'react'

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
function* runs(word: string) {
  if (word.length <= 8) { yield word; return }
  let start = 0, count = 0
  for (const { index } of graphemes.segment(word)) {
    if (count++ % 8 === 0 && index) {
      yield word.slice(start, index)
      start = index
    }
  }
  yield word.slice(start)
}

// Give each incoming word a stable DOM node for the duration of the stream.
// Earlier paragraphs retain their nodes while new text paints in. Code is verbatim.
type Node = { type:string; tagName?:string; value?:string; children?:Node[]; properties?:Record<string,string> }
export function streamWords(){
  return (root:Node)=>{
    let budget=1400
    const walk=(node:Node)=>{
      if(!node.children||node.tagName==='pre'||node.tagName==='code')return
      node.children=node.children.flatMap((child):Node[]=>{
        if(!budget)return [child]
        if(child.type!=='text'||!child.value?.trim()){walk(child);return [child]}
        const pieces:Node[]=[]
        let end=0
        // Give long, unspaced text its own reveal points. Splitting at
        // grapheme boundaries keeps emoji and combining marks intact.
        for (const match of child.value.matchAll(/\s*\S+\s*/gu)) {
          for (const value of runs(match[0])) {
            pieces.push({type:'element',tagName:'span',properties:{className:'nc-word'},children:[{type:'text',value}]})
            end+=value.length
            if (!--budget) break
          }
          if (!budget) break
        }
        if(end<child.value.length)pieces.push({type:'text',value:child.value.slice(end)})
        return pieces
      })
    }
    walk(root)
  }
}

// During a send the message and the old conversation share a vertical clock.
// Releasing the clock resumes ordinary scroll following for streamed replies.
export type BeginSendScroll = (interrupt:()=>void) => { move:(progress:number)=>void; release:()=>void }

export function useChatScroll(id:number, open:boolean, populated:boolean, motion:boolean){
  const scroll=useRef<HTMLDivElement>(null)
  const pinned=useRef(true)
  const [showJump,setShowJump]=useState(false)
  const follow=useRef(()=>{})
  const beginSend=useRef<BeginSendScroll|null>(null)
  useLayoutEffect(()=>{
    const el=scroll.current!
    const log=el.querySelector('.nc-log')
    pinned.current=true
    setShowJump(false)
    if(!open||!log)return
    const reduced=matchMedia('(prefers-reduced-motion: reduce)')
    let frame=0,previous=0,target=0,expected=-1
    let interrupt:(()=>void)|undefined
    const stop=()=>{cancelAnimationFrame(frame);frame=0;expected=-1}
    const step=(now:number)=>{
      frame=0
      if(!pinned.current || interrupt)return
      const delta=target-el.scrollTop
      const weight=1-Math.exp(-Math.max(5,now-previous)/40)
      previous=now
      const done=Math.abs(delta)<2||!motion||reduced.matches
      expected=done?target:el.scrollTop+Math.sign(delta)*Math.max(1,Math.abs(delta)*weight)
      el.scrollTop=expected
      if(!done)frame=requestAnimationFrame(step)
    }
    const adjust=()=>{
      if(!pinned.current || interrupt)return
      target=el.scrollHeight-el.clientHeight
      if(!frame && Math.abs(target-el.scrollTop)>0.5){previous=performance.now();frame=requestAnimationFrame(step)}
    }
    const onScroll=()=>{
      if(expected!==-1&&Math.abs(expected-el.scrollTop)<1)return
      stop()
      const near=el.scrollHeight-el.scrollTop-el.clientHeight<=3
      if(pinned.current!==near){pinned.current=near;setShowJump(!near)}
      interrupt?.()
    }
    const onWheel=(e:WheelEvent)=>{if(e.deltaY<0)stop()}
    follow.current=adjust
    beginSend.current=cancel=>{
      stop()
      interrupt=cancel
      const start=el.scrollTop, travel=el.scrollHeight-el.clientHeight-start
      return {
        move(progress){
          if(travel<=0)return
          expected=start+travel*progress
          el.scrollTop=expected
        },
        release(){
          if(interrupt!==cancel)return
          interrupt=undefined
          adjust()
        }
      }
    }
    el.scrollTop=el.scrollHeight
    const observer=new ResizeObserver(adjust)
    observer.observe(el)
    observer.observe(log)
    el.addEventListener('scroll',onScroll,{passive:true})
    el.addEventListener('wheel',onWheel,{passive:true})
    return ()=>{
      beginSend.current=null;interrupt=undefined
      stop();observer.disconnect()
      el.removeEventListener('scroll',onScroll)
      el.removeEventListener('wheel',onWheel)
    }
  },[id,open,populated,motion])
  function jump(){pinned.current=true;setShowJump(false);follow.current()}
  return {scroll,showJump,jump,beginSend}
}
