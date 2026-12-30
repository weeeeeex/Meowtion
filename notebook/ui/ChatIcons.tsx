import type { SVGProps } from 'react'
import type { Access } from './types'

const iconProps: SVGProps<SVGSVGElement> = {
  width:18, height:18, viewBox:'0 0 20 20', fill:'none', stroke:'currentColor',
  strokeWidth:1.35, strokeLinecap:'round', strokeLinejoin:'round', 'aria-hidden':true,
  focusable:false,
}

export function ThoughtIcon() {
  // Squeeze the supplied outline toward x=60 without changing its height or slot.
  return <svg {...iconProps} viewBox="16 -3 88 88" strokeWidth={6} className="nc-control-icon nc-thought-icon" data-icon="thought">
    <path data-part="cloud" transform="translate(60 0) scale(0.9 1) translate(-60 0)" d="M33.9 61.6 A12.6 12.6 0 1 1 37.5 36.94 A18 18 0 0 1 72.51 30.46 A11.7 11.7 0 0 1 86.46 38.2 A11.7 11.7 0 1 1 87 61.6 Z"/>
  </svg>
}

export function AccessIcon({ access }: { access: Access }) {
  return <svg {...iconProps} className="nc-control-icon nc-access-icon" data-access-icon={access}
    data-icon={{ask:'shield',review:'edit-note',allow:'lightning',read:'eye'}[access]}>
    {access==='ask' && <path d="m10 2.3 6.2 2.2v5.1c0 3.6-2.8 5.9-6.2 8.1-3.4-2.2-6.2-4.5-6.2-8.1V4.5L10 2.3Z"/>}
    {access==='review' && <>
      <path d="M10.8 3H4v14h8.2v-2.2M7 6.5h3"/>
      <path d="m8.8 13.9.6-2.7 5.2-5.2 2.1 2.1-5.2 5.2-2.7.6Z"/>
    </>}
    {access==='allow' && <path d="M11.8 2.5 4.3 11h5l-1.1 6.5L15.7 9h-5l1.1-6.5Z"/>}
    {access==='read' && <>
      <path d="M2 10s2.8-5.4 8-5.4 8 5.4 8 5.4-2.8 5.4-8 5.4S2 10 2 10Z"/>
      <circle cx="10" cy="10" r="2.2"/>
    </>}
  </svg>
}
