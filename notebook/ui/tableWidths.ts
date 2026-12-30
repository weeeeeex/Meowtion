import { useLayoutEffect, type RefObject } from 'react'
import { persist, readSetting } from './bridge'

// A column drag is a layout preference. Letting ProseMirror set colwidth on
// the table cells would reserialize the whole Markdown table on every resize.
type Layout = Record<string, number[][]>
const storage = 'tableWidths'
const columns = (table: HTMLTableElement) => Array.from(table.querySelectorAll<HTMLTableColElement>(':scope > colgroup > col'))

export function moveTableWidths(paths: Record<string,string>) {
  const layout = readSetting<Layout>(storage,{})
  let changed = false
  for (const [from,to] of Object.entries(paths)) if (layout[from]) {
    layout[to] = layout[from]; delete layout[from]; changed = true
  }
  if (changed) persist(storage,layout)
}

function setWidths(table: HTMLTableElement, widths: number[], fit: boolean) {
  const cols = columns(table)
  if (widths.length !== cols.length || !widths.every(n => Number.isFinite(n) && n > 0)) return
  const sum = widths.reduce((a,b)=>a+b,0)
  table.style.setProperty('--nf-total', `${sum}px`)
  cols.forEach((col,i) => col.style.setProperty('--nf-width', fit ? `${widths[i]*100/sum}%` : `${widths[i]}px`))
}

function divider(event: MouseEvent, fit: boolean) {
  if (!(event.target instanceof Element)) return
  const cell = event.target.closest<HTMLTableCellElement>('td,th')
  const table = cell?.closest('table')
  if (!cell || !table || cell.colSpan !== 1) return
  const bounds = cell.getBoundingClientRect()
  const index = cell.cellIndex - Number(event.clientX - bounds.left <= 5)
  if (index < 0 || (index === cell.cellIndex && bounds.right - event.clientX > 5)) return
  if (index >= table.rows[0].cells.length - Number(fit)) return
  return { table, index }
}

export function useTableWidths(root: RefObject<HTMLElement | null>, file: string, fit: boolean, notify: (message:string)=>void, readOnly=false) {
  useLayoutEffect(() => {
    const host = root.current
    if (!host) return
    const tables = () => Array.from(host.querySelectorAll<HTMLTableElement>('.bn-editor .tableWrapper table'))
    const saved = readSetting<Layout>(storage,{})[file] ?? []
    let active: AbortController | undefined, clear: (()=>void) | undefined
    function apply() {
      if (!active) tables().forEach((t,i) => { if (saved[i]) setWidths(t,saved[i],fit) })
    }
    apply()
    const observer = new MutationObserver(records => {
      if (records.some(r=>r.target instanceof HTMLTableColElement || Array.from(r.addedNodes).some(node=>node instanceof Element &&
          (node.matches('table,col,colgroup') || node.querySelector('table'))))) apply()
    })
    observer.observe(host,{childList:true,subtree:true})
    function start(e: PointerEvent) {
      if (active || e.button || !e.isPrimary || e.pointerType === 'touch') return
      const line = divider(e,fit)
      if (!line) return
      const {table,index} = line, slot = tables().indexOf(table)
      const sizes = Array.from(table.rows[0].cells,c=>c.getBoundingClientRect().width)
      if (slot<0 || sizes.length !== columns(table).length) return
      e.preventDefault(); e.stopPropagation()
      active = new AbortController()
      const options = {capture:true,signal:active.signal}
      const last = index === sizes.length-1
      const floor = Math.min(44,sizes[index],sizes[index+1] ?? Infinity)
      let next = sizes
      table.dataset.resizing = ''
      table.setPointerCapture(e.pointerId)
      const move = (event:PointerEvent) => {
        if (event.pointerId !== e.pointerId) return
        const dx = Math.max(floor-sizes[index],Math.min(event.clientX-e.clientX,fit ? sizes[index+1]-floor : 2400-sizes[index]))
        next = sizes.slice(); next[index]+=dx
        if (fit && !last) next[index+1]-=dx
        setWidths(table,next,fit)
        event.stopPropagation()
      }
      clear = () => {
        active?.abort(); active=undefined; clear=undefined
        delete table.dataset.resizing
        if (table.hasPointerCapture(e.pointerId)) table.releasePointerCapture(e.pointerId)
      }
      const cancel = () => { clear?.(); setWidths(table,sizes,fit) }
      window.addEventListener('pointermove',move,options)
      window.addEventListener('pointerup',ev=>{
        if (ev.pointerId!==e.pointerId) return
        move(ev); clear?.()
        saved[slot]=next
        try { persist(storage,{...readSetting<Layout>(storage,{}),[file]:saved}) }
        catch { notify('Column widths could not be saved.') }
      },options)
      window.addEventListener('keydown',ev=>{ if (ev.key==='Escape') {ev.preventDefault();cancel()} },options)
      window.addEventListener('blur',cancel,options)
      table.addEventListener('lostpointercapture',cancel,options)
      table.addEventListener('pointercancel',cancel,options)
    }
    if(!readOnly)host.addEventListener('pointerdown',start,true)
    return () => { clear?.(); observer.disconnect(); host.removeEventListener('pointerdown',start,true) }
  },[root,file,fit,notify,readOnly])
}
