import { useEffect, useState } from 'react'
import { FileText } from '@phosphor-icons/react'
import { pageIcons, personalIcons, largeIcon, offered } from './pageIcons'
import { rpc } from './bridge'
import { Mascot } from './Mascot'

export const meowtionLogo = 'meowtion-logo'

// Presentation selectors are optional in Markdown. Only normalize the lookup key.
export function pageIconKey(icon: string) {
  return icon.replaceAll('\ufe0f', '')
}

function CustomGlyph({icon,size}:{icon:string;size:number}) {
  const [src,setSrc]=useState('')
  useEffect(()=>{
    let active=true
    rpc<string>('iconAsset',{url:icon}).then(data=>{if(active)setSrc(data)}).catch(()=>{})
    return ()=>{active=false}
  },[icon])
  return src ? <img className="nb-page-glyph" src={src} alt="" draggable={false} width={size} height={size}
    onError={()=>setSrc('')} style={{objectFit:'contain',borderRadius:'16%'}}/> : <FileText size={size} aria-hidden/>
}

function HeaderGlyph({id,preview,size}:{id:string;preview:string;size:number}) {
  const [full,setFull]=useState<string>()
  useEffect(()=>{
    let active=true
    largeIcon(id).then(src=>{if(active)setFull(src)})
    return ()=>{active=false}
  },[id])
  return <img className="nb-page-glyph" src={full ?? preview} width={size} height={size} alt="" draggable={false} />
}

export function PageGlyph({ icon, size }: { icon: string; size: number }) {
  if (icon === meowtionLogo) return <Mascot size={size} />
  if(icon.startsWith('assets/'))return <CustomGlyph key={icon} icon={icon} size={size}/>
  const key=pageIconKey(icon)
  const preview = personalIcons.get(key)
  if (preview && size > 32) return <HeaderGlyph key={key} id={key} preview={preview} size={size} />
  if (!offered(key)) return <FileText size={size} aria-hidden/>
  const src = preview ?? pageIcons[key]
  if (typeof src === 'string') {
    return <img className="nb-page-glyph" src={src} width={size} height={size} alt="" draggable={false} loading="lazy" decoding="async" />
  }
  return <span className="nb-page-glyph" aria-hidden="true"
    style={{ width: size, height: size, fontSize: Math.round(size * .875) }}>{icon}</span>
}
