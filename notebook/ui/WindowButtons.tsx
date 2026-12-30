import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import type { Workspace } from './types'

// One SVG unit per physical pixel. A one-pixel stroke is centered on a half
// pixel, a two-pixel stroke on a whole pixel. Only the corners and X need AA.
function CaptionIcon({ kind, dpi }: { kind: 'minimize' | 'maximize' | 'restore' | 'close'; dpi: number }) {
  const n = Math.round(10 * dpi)
  const thickness = dpi <= 1.5 ? 1 : Math.round(dpi)
  const inset = thickness / 2
  const end = n - inset
  const offset = Math.round(2 * dpi)
  const radius = Math.max(1, Math.round(1.2 * dpi))
  // Centering a correctly sized SVG can still split strokes over two rows.
  // Align both edges from the window's right side at fractional display scales.
  const pitch = 46 * dpi, height = 40 * dpi
  const right = pitch * (kind === 'close' ? 1 : kind === 'minimize' ? 3 : 2)
  const x = right - Math.round(right - pitch / 2 + n / 2)
  const y = Math.floor((height - n) / 2)
  return <svg aria-hidden width="46" height="40" viewBox={`${-x} ${-y} ${pitch} ${height}`} fill="none"
    stroke="currentColor" strokeWidth={thickness}>
    {kind === 'minimize' && <rect fill="currentColor" stroke="none" width={n} height={thickness}
      y={Math.floor((n - thickness) / 2)} />}
    {kind === 'maximize' && <rect x={inset} y={inset} width={n-thickness} height={n-thickness} rx={radius} />}
    {kind === 'restore' && <>
      <path d={`M${offset+inset} ${offset} Q${offset+inset} ${inset} ${offset+inset+radius} ${inset}
        H${end-radius} Q${end} ${inset} ${end} ${inset+radius}
        V${end-offset-radius} Q${end} ${end-offset} ${n-offset} ${end-offset}`} />
      <rect x={inset} y={offset+inset} width={n-offset-thickness} height={n-offset-thickness} rx={radius} />
    </>}
    {kind === 'close' && <path strokeLinecap="round" d={`M${inset} ${inset}L${end} ${end}M${end} ${inset}L${inset} ${end}`} />}
  </svg>
}

export default function WindowButtons({ action }: { action: Workspace['windowAction'] }) {
  const [dpi, setDpi] = useState(window.devicePixelRatio)
  const [active, setActive] = useState(document.hasFocus())
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    // Moving across monitors can change DPI without changing the window size.
    const resolution = matchMedia(`(resolution: ${dpi}dppx)`)
    const scale = () => setDpi(window.devicePixelRatio)
    resolution.addEventListener('change', scale)
    return () => resolution.removeEventListener('change', scale)
  }, [dpi])
  useEffect(() => {
    let pending = 0, generation = 0
    function update() {
      setActive(document.hasFocus())
      setDpi(window.devicePixelRatio)
      cancelAnimationFrame(pending)
      const id = ++generation
      pending = requestAnimationFrame(() => {
        // Also track double-click, Win+Up, system menu and taskbar restore.
        void invoke<boolean>('is_maximized').then(value => {
          if (id === generation) setMaximized(value)
        }).catch(() => {})
      })
    }
    update()
    window.addEventListener('resize', update)
    window.addEventListener('focus', update)
    window.addEventListener('blur', update)
    return () => {
      generation++
      cancelAnimationFrame(pending)
      window.removeEventListener('resize', update)
      window.removeEventListener('focus', update)
      window.removeEventListener('blur', update)
    }
  }, [])
  const middle = maximized ? 'Restore down' : 'Maximize'
  return <div className="shell-windows" data-active={active} data-maximized={maximized}>
    <button aria-label="Minimize" title="Minimize" onClick={() => action('minimize')}><CaptionIcon kind="minimize" dpi={dpi} /></button>
    <button aria-label={middle} title={middle} onClick={() => action('maximize')}><CaptionIcon kind={maximized ? 'restore' : 'maximize'} dpi={dpi} /></button>
    <button aria-label="Close window" title="Close window" onClick={() => action('close')}><CaptionIcon kind="close" dpi={dpi} /></button>
  </div>
}
