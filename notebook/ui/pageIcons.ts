import {rpc} from './bridge'

// Google Noto 3D © 2022 Google Inc., SIL Open Font License 1.1.
// See licenses/Noto-3D-OFL-1.1.txt.
// Local URLs, not inline data or a CDN: decode only the emojis actually shown.
const images = import.meta.glob<string>('./noto3d/emoji_u*.webp', {
  eager: true, query: '?url&no-inline', import: 'default',
})

export const pageIcons: Record<string, string> = Object.fromEntries(Object.entries(images).map(([file, url]) => {
  const points = file.split('/').pop()!.replace(/^emoji_u|\.webp$/g,'').split('_').map(hex => parseInt(hex,16))
  return [String.fromCodePoint(...points).replaceAll('\ufe0f',''), url]
}))

export const personalIcons = new Map<string,string>()
const large = new Map<string,Promise<string | undefined>>()
function valid(src:unknown): src is string {
  return typeof src==='string' && src.length<160000 && /^data:image\/webp;base64,[a-zA-Z0-9+/]+=*$/.test(src)
}
export async function loadIcons() {
  const icons = await rpc<Record<string,unknown>>('pageIcons').catch(()=>({}))
  for (const [key,src] of Object.entries(icons ?? {})) {
    if (key.length<=48 && valid(src)) personalIcons.set(key,src)
  }
}
export function largeIcon(key:string) {
  let pending=large.get(key)
  if (!pending) {
    pending=rpc<unknown>('pageIconLarge',{key}).then(src=>valid(src)?src:undefined).catch(()=>undefined)
    large.set(key,pending)
  }
  return pending
}
// An expanded private collection is authoritative. Keep the original behavior
// for installations without the collection or with the older 74-icon overlay.
export function offered(key:string) {
  return personalIcons.size < 1000 || personalIcons.has(key)
}
