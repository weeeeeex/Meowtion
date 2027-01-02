import { invoke } from '@tauri-apps/api/core'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { rpc } from './bridge'
import { relativePageHref } from './editorMarkdown'
import { bookmark, csv, grid, htmlBody, label, parseExport, safeUrl } from './importText'

type Entry = {path:string; text?:string; index:number; size:number; crc:number; batch:number;sourceArchive?:boolean}
type Output = {path:string; text:string} | {path:string; index:number}
type Item = {
  id:string; title:string; md?:Entry; html?:Entry; data?:Entry; icon?:string; children:Item[];
  records?: Map<string,Item>;
  order:string[]; output:string; position:number; external?:Map<string,string>; extras?:string[]
}
export type Plan = {
  name:string; session:string; files:Output[]; roots:Pick<Item,'title'|'icon'|'output'>[]; count:number; attachments:number;
  suggestions:Map<string,string>;
  matches:number; missing:number; remote:number; bookmarks:number
}

// Only use the title and the page's structure. These symbols are available
// offline in both the sidebar and the editor, even without a personal pack.
const subjects:[RegExp,string][]=[
  [/^(books?|reading|literature|книг|чтени|литератур)/,'📚'],
  [/^(law|legal|court|прав[оауы]|юрид|закон|мчп|судеб|нотари)/,'⚖️'],
  [/^(uni$|university|college|course|study|class|thesis|универ|курс|уч[её]б|лекци|вкр|диплом)/,'🎓'],
  [/^(tasks?|todo|checklist|задач|дела$)/,'✅'],
  [/^(goals?|projects?|цел[ьи]|проект)/,'🎯'],
  [/^(research|science|исследован|наук)/,'🔬'],
  [/^(travel|trip|japan|путешеств|поездк|япони)/,'🗺️'],
  [/^(music|songs?|музык|песн)/,'🎵'],
  [/^(films?|movies?|video|кино|фильм|видео)/,'🎬'],
  [/^(ideas?|brainstorm|иде[яий])/,'💡'],
  [/^(design|art$|дизайн|искусств)/,'🎨'],
  [/^(code|coding|software|programming|vpn$|программ|разработ)/,'💻'],
  [/^(links?|bookmarks?|ссылк|закладк)/,'🔖'],
  [/^(budget|finance|бюджет|финанс)/,'📒'],
  [/^(meetings?|plans?|встреч|план)/,'📋'],
]
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'})
function leadingEmoji(text?:string) {
  if(!text || !/^(?:\p{Extended_Pictographic}|\p{Regional_Indicator})/u.test(text))return
  const glyph=graphemes.segment(text).containing(0)?.segment
  return glyph && glyph.length<=32 ? glyph : undefined
}
function suggestIcon(page:Item) {
  const words=page.title.toLowerCase().split(/[^\p{L}\p{N}]+/u)
  return leadingEmoji(page.title) ?? subjects.find(([pattern])=>words.some(word=>pattern.test(word)))?.[1]
    ?? (page.data?'🗂️':page.children.length?'📁':'📝')
}

export function importFiles(plan:Plan,autoIcons:boolean):Output[] {
  if(!autoIcons || !plan.suggestions.size)return plan.files
  return plan.files.map(file=>{
    const icon=plan.suggestions.get(file.path)
    // Only generated page headers can have suggestions. Keep original icons,
    // the generated index, attachment bytes and Markdown bodies unchanged.
    return icon && 'text' in file ? {...file,text:file.text.replace(/^---\n/,`---\nicon: ${icon}\n`)} : file
  })
}
const md=unified().use(remarkParse).use(remarkGfm)
const notion=/(?:^|[ /])([a-f\d]{32})(?:_all)?\.(?:md|html?|csv)$/i
const basename=(s:string)=>s.split('/').at(-1)!
const dir=(s:string)=>s.slice(0,Math.max(s.lastIndexOf('/'),0))
const stem=(s:string)=>s.replace(/\.[^.\/]+$/,'').replace(/(?:\s+|^)[a-f0-9]{32}(?:_all)?$/i,'').trim()
const key=(f:Entry,path=f.path)=>`${f.batch}:${path.normalize('NFC')}`
const urlId=(s:string)=>s.replaceAll('-','').match(/([a-f0-9]{32})(?:_all)?(?:\.(?:md|html?|csv))?$/i)?.[1].toLowerCase()
const ext=(s:string)=>s.split('.').pop()?.toLowerCase()
function clean(s:string) {
  const name=Array.from(s.normalize('NFC').replace(/[\\/:*?"<>|\p{Cc}]/gu,' ').trim().replace(/^[. ]+/,'')).slice(0,80).join('').replace(/[. ]+$/,'') || 'Untitled'
  return /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³])\s*(?:\.|$)/i.test(name)?'_'+name:name
}
function allocate(title:string,taken:Set<string>) {
  const base=clean(title)
  for(let n=1;;n++) {
    const name=n===1 ? base : `${base} ${n}`
    const id=name.toLowerCase()
    if(!taken.has(id) && !taken.has(id+'.md')) { taken.add(id);taken.add(id+'.md');return name }
  }
}

async function entries(files:File[],session:string,signal:AbortSignal) {
  const all:Entry[]=[]
  let loose=0
  for(const [batch,file] of files.entries()) {
    signal.throwIfAborted()
    if(file.size>128*1024*1024) throw Error('Select an export up to 128 MB per ZIP.')
    if(/\.zip$/i.test(file.name)) {
      const bytes=new Uint8Array(await file.arrayBuffer())
      signal.throwIfAborted()
      const list=await invoke<Entry[]>('inspect_export',bytes,{headers:{'x-import-id':session}})
      for(const f of list) all.push({...f,batch,...(f.sourceArchive?{path:`__source__/${batch}/${file.name}`}:{})})
    } else {
      loose+=file.size
      if(loose>32*1024*1024 || !/\.(md|html?|csv|url)$/i.test(file.name)) throw Error('Choose a Notion ZIP or up to 32 MB of Markdown, HTML, CSV or URL files.')
      all.push({path:file.name,index:-1,batch:-1,text:await file.text(),size:file.size,crc:0})
    }
  }
  return all
}

function resolve(f:Entry,href:string) {
  const parts=href.startsWith('/') ? [] : f.path.split('/').slice(0,-1)
  for(const part of href.split(/[?#]/)[0].split('/')) {
    if(!part || part==='.')continue
    if(part==='..')parts.pop()
    else {try {parts.push(decodeURIComponent(part))} catch {parts.push(part)}}
  }
  return key(f,parts.join('/'))
}

// Replace only parsed destinations. A link example in a code fence, a URL in
// prose and unrelated table cells retain the original spelling and spacing.
// Parse the complete list context. Four spaces can start a nested item or
// a code sample; parsing a single line in isolation cannot distinguish them.
function relink(source:string,notionPage:boolean,translate:(url:string,image:boolean)=>string) {
  if(!source.includes('](') && !source.includes(']:') && !(notionPage && source.includes('<')))return source
  type Token={type:string;url?:string;children?:Token[];position?:{start:{offset?:number};end:{offset?:number}}}
  const changes:{from:number;to:number;text:string}[]=[]
  function visit(n:Token) {
    const from=n.position?.start.offset, to=n.position?.end.offset
    if(from===undefined || to===undefined)return
    // Standalone Notion exports can contain links nested inside the label of
    // another link. Repair the exported paragraphs without touching code blocks.
    if(notionPage && n.type==='paragraph') {
      const raw=source.slice(from,to)
      if(raw.startsWith('[') && !raw.includes('\n')) {
        const image=raw.match(/^\[!\[([^\]]*)\]\((https?:\/\/\S+?)\)\]\(\[([^\]]+)\]\((https?:\/\/\S+)\)\)$/i)
        if(image) {
          changes.push({from,to,text:bookmark(image[1],image[2])+' '+bookmark(image[3],image[4])})
          return
        }
        const nested=raw.match(/^\[([^\[\]]*)\[([^\]]+)\]\(https?:\/\/\S+?\)([^\[\]]*)\]\(([^\s]+[a-f\d]{32}\.md)\)$/i)
        if(nested) {
          const next=translate(nested[4],false)
          if(next!==nested[4]) {
            changes.push({from,to,text:bookmark(nested[1]+nested[2]+nested[3],next)})
            return
          }
        }
      }
    }
    n.children?.forEach(visit)
    if(notionPage && n.type==='html') {
      // Notion exports literal tag examples as raw markup. Escape the actual
      // markup nodes only; leave code blocks and supported inline tags alone.
      const raw=source.slice(from,to)
      if(!['<u>','</u>','<br>'].includes(raw))changes.push({from,to,text:raw.replaceAll('<','&lt;')})
      return
    }
    if(!n.url || !['link','image','definition'].includes(n.type))return
    const raw=source.slice(from,to), at=raw.lastIndexOf(n.url)
    if(at<0)return
    // A truncated Notion filename can leave an unmatched '(' in the URL.
    // CommonMark then includes the closing parenthesis of the surrounding prose.
    const url=notionPage && /[a-f\d]{32}\.md\)+$/i.test(n.url) && !/^[a-z]+:/i.test(n.url)
      ? n.url.replace(/\)+$/,'') : n.url
    const next=translate(url,n.type==='image')
    if(n.type==='image' && /^https?:/i.test(n.url)) {
      changes.push(raw.startsWith('![]') ? {from,to:from+3,text:'[Remote image]'} : {from,to:from+1,text:''})
    }
    if(next!==url)changes.push({from:from+at,to:from+at+url.length,text:next})
  }
  visit(md.parse(source))
  let pos=0, out=''
  for(const change of changes.sort((a,b)=>a.from-b.from)) {
    out+=source.slice(pos,change.from)+change.text;pos=change.to
  }
  return out+source.slice(pos)
}

function enrich(p:Item,doc:DocumentFragment) {
  if(!p.md?.text)return
  const external=new Map<string,string>()
  for(const a of doc.querySelectorAll('a[href]')) {
    const href=a.getAttribute('href')!,title=a.textContent?.trim()??''
    if(/^https?:\/\//i.test(href) && title)external.set(title,external.has(title)?'':href)
  }
  p.external=external
  // Some Notion exports nest Markdown links or leave a literal parenthesis in
  // the destination. Use an exact known target from the matching HTML page.
  let text=p.md.text
  for(const a of doc.querySelectorAll('article a[href]')) {
    const href=a.getAttribute('href')!.replace(/\.html$/,'.md')
    if(/^[a-z]+:/i.test(href))continue
    if(a.closest('figure.link-to-page')) {
      const token=`](${href})`
      if(text.includes(token))text=text.split('\n').map(line=>line.startsWith('[') && line.endsWith(token) && line.slice(0,-token.length).includes('](')
        ? bookmark(a.textContent??'',href) : line).join('\n')
    }
    if(/[()]/.test(href))text=text.replaceAll(`](${href})`,`](${safeUrl(href)})`)
  }
  for(const tr of doc.querySelectorAll('table.simple-table tr:has(br)')){
    const copy=tr.cloneNode(true) as HTMLTableRowElement
    copy.querySelectorAll('br').forEach(br=>br.replaceWith('\n'))
    const old='| '+Array.from(copy.cells,c=>c.textContent).join(' | ')+' |'
    text=text.replace(old,()=>old.replaceAll('\n','<br>'))
  }
  const extras:string[]=[]
  if(p.data) {
    const description=doc.querySelector('article header p')?.textContent?.trim()
    if(description && !text.includes(description))text=text.replace(/^(# [^\n]+)\n/,(_,title:string)=>`${title}\n\n${label(description)}\n`)
    const table=doc.querySelector<HTMLTableElement>('article div table:not([class])')
    if(table){
      const heading=table.parentElement?.querySelector(':scope > b')?.textContent || 'View settings'
      extras.push(`## ${label(heading)}\n\n`+grid(Array.from(table.rows,r=>Array.from(r.cells,c=>c.textContent??''))))
    }
  }
  p.md.text=text
  p.extras=extras
}

function addComments(p:Item,doc:DocumentFragment) {
  if(!doc.querySelector('article'))return
  for(const details of doc.querySelectorAll('span > details')){
    if(details.closest('article'))continue
    const comments=document.createDocumentFragment()
    for(const li of details.querySelectorAll('li'))comments.append(...Array.from(li.childNodes,n=>n.cloneNode(true)))
    p.extras??=[]
    p.extras.push('## '+label(details.querySelector('summary')?.textContent||'Comments')+'\n\n'+htmlBody(comments))
  }
}

export async function planImport(files:File[],session:string,signal:AbortSignal):Promise<Plan> {
  const [all,info]=await Promise.all([entries(files,session,signal),rpc<{taken:string[];ids:string[]}>('importInfo')])
  let last=performance.now()
  const yieldUI=async()=>{
    if(performance.now()-last>42){await new Promise(r=>setTimeout(r,0));last=performance.now()}
    signal.throwIfAborted()
  }
  const name=allocate('Notion',new Set(info.taken.map(n=>n.toLowerCase())))
  const plan:Plan={session,name,files:[],roots:[],suggestions:new Map(),count:0,matches:0,missing:0,remote:0,attachments:0,bookmarks:0}
  const known=new Set(info.ids), byId=new Map<string,Item>(), byPath=new Map<string,Item>(), byFolder=new Map<string,Item>()
  const byStem=new Map<string,Item|null>()
  const assets=new Map<string,string>(), blobs=new Map<string,string>(), names=new Set<string>()
  const notionBatches=new Set(all.filter(f=>notion.test(f.path)).map(f=>f.batch))
  const pages:Item[]=[], roots:Item[]=[]
  const destination=(kind:string,path:string)=>`${kind}/${name}/${path}`
  const output=(path:string)=>path.replace(/^(pages|assets)\//,`$1/${name}/`)
  const local=(from:string,to:string)=>relativePageHref(output(from),output(to))
  const asset=(f:Entry)=>{
    if(f.index<0)return
    const identity=`${f.path.split('/').slice(1).join('/') || f.path}:${f.size}:${f.crc}`
    let path=blobs.get(identity)
    if(!path){
      const base=basename(f.path), suffix=base.match(/\.[a-z0-9]{1,12}$/i)?.[0]??''
      const safe=clean(base.slice(0,base.length-suffix.length))
      let candidate=safe+suffix
      for(let n=2;names.has(candidate.toLowerCase());n++)candidate=`${safe} ${n}${suffix}`
      names.add(candidate.toLowerCase());path='assets/'+candidate
      blobs.set(identity,path);plan.files.push({path,index:f.index});plan.attachments++
    }
    assets.set(key(f),path)
  }
  // HTML provides sidebar order and icons when both Notion formats are present.
  const order=(f:Entry)=>/\.html?$/i.test(f.path)?0:ext(f.path)==='csv'?2:1
  for(const f of all.toSorted((a,b)=>order(a)-order(b))) {
    if(f.sourceArchive){asset(f);continue}
    const id=f.path.match(notion)?.[1].toLowerCase() ?? ''
    const type=ext(f.path), data=type==='csv'
    if(!id && f.batch>=0 && notionBatches.has(f.batch)) {
      if(!/(?:^|\/)index\.html?$/i.test(f.path))asset(f)
      continue
    }
    if(!/\.(?:md|html?|csv|url)$/i.test(f.path)){asset(f);continue}
    if(f.text===undefined)throw Error('A page is not readable as UTF-8. Please export again.')
    let p=id?byId.get(id):undefined
    if(!p) {
      p={id,title:stem(basename(f.path))||'Untitled',children:[],order:[],output:'',position:0}
      pages.push(p)
      if(id){byId.set(id,p);if(known.has(id))plan.matches++}
    }
    byPath.set(key(f),p)
    if(id && type==='md') {
      const alias=key(f,stem(f.path))
      byStem.set(alias,byStem.has(alias)?null:p)
    }
    const dirName=f.path.replace(/\.[^.]+$/,'').replace(/_all$/i,'')
    for(const folder of [dirName,stem(f.path)])if(!byFolder.has(key(f,folder)))byFolder.set(key(f,folder),p)
    if(data){
      asset(f);p.data=f
      continue
    }
    if(type==='url') {
      const href=f.text.match(/^URL=(https?:\/\/[^\r\n]+)$/im)?.[1]
      if(!href) throw Error('This shortcut has no web address.')
      f.text=bookmark(p.title,href);plan.bookmarks++
    }
    const format=type==='md'||type==='url'?'md':'html'
    if(p[format] && p[format].text!==f.text)throw Error('Two versions of the same page were selected. Import those exports separately.')
    p[format]=f
    if(format==='md')p.title=f.text.match(/^#\s+([^\r\n]+)/)?.[1].trim() || p.title
  }
  if(!pages.length)throw Error('No pages found. Select the Notion ZIP containing Markdown & CSV or HTML.')
  for(const p of pages) {
    await yieldUI()
    const f=p.html ?? p.md ?? p.data!
    const parent=byFolder.get(key(f,dir(f.path)))
    if(parent && parent!==p)parent.children.push(p);else roots.push(p)
    if(p.html){
      const doc=parseExport(p.html.text!)
      p.title=doc.querySelector('header h1')?.textContent?.trim() || doc.querySelector('title')?.textContent?.trim() || p.title
      const header=doc.querySelector('header .page-header-icon')
      const icon=header?.getAttribute('data-emoji') || header?.querySelector('[data-emoji]')?.getAttribute('data-emoji')
        || header?.textContent?.trim() || leadingEmoji(header?.querySelector('img')?.alt)
      if(icon && icon.length<=32 && !/[\p{Cc}]/u.test(icon))p.icon=icon
      const image=header?.querySelector('img')?.getAttribute('src')
      if(image) {
        const path=assets.get(resolve(p.html,image))
        if(path)p.icon=destination('assets',basename(path)).split('/').map(encodeURIComponent).join('/')
        else plan.remote++
      }
      p.order=Array.from(doc.querySelectorAll('figure.link-to-page a[href]'),a=>resolve(p.html!,a.getAttribute('href')!))
      if(p.md)enrich(p,doc)
      addComments(p,doc)
      if(!p.md){
        const bookmarks=doc.querySelectorAll('dt a[href]')
        if(bookmarks.length && !doc.querySelector('article')){
          const links=Array.from(bookmarks).filter(a=>/^https?:\/\//i.test(a.getAttribute('href')!))
          p.html.text=links.map(a=>'- '+bookmark(a.textContent??'',a.getAttribute('href')!)).join('\n');plan.bookmarks+=links.length
        } else p.html.text=htmlBody(doc)
      }
    }
  }
  const index=`pages/${name}.md`
  function layout(nodes:Item[],folder:string,reserved:string,depth:number) {
    if(depth>44)throw Error('This export is nested too deeply. Export a smaller branch.')
    const taken=new Set([reserved.toLowerCase(),reserved.toLowerCase()+'.md'])
    nodes.forEach((p,i)=>{
      const title=allocate(p.title,taken)
      const dir=p.children.length ? `${folder}/${title}` : folder
      p.output=`${dir}/${title}.md`;p.position=i+1
      if(p.children.length){
        const order=new Map<Item,number>()
        const add=(item?:Item)=>{if(item && !order.has(item))order.set(item,order.size)}
        for(const path of p.order)add(byPath.get(path))
        if(p.data){
          // Preserve the first matching title, including when two records share a name.
          const records=p.records=new Map<string,Item>()
          for(const child of p.children)if(!records.has(child.title))records.set(child.title,child)
          for(const row of csv(p.data.text!).slice(1))add(records.get(row[0]?.trim()))
        }
        const rank=(item:Item)=>order.get(item)??Infinity
        p.children.sort((a,b)=>rank(a)-rank(b));layout(p.children,dir,title,depth+1)
      }
    })
  }
  layout(roots,'pages',name,1)
  const link=(from:string,p:Item)=>bookmark(p.title,local(from,p.output))
  for(const p of pages) {
    await yieldUI()
    if(!p.output)throw Error('Could not identify the page hierarchy. Import each export separately.')
    const f=p.md ?? p.html ?? p.data!
    if(!p.icon && p.md){
      const header=p.md.text?.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
      p.icon=leadingEmoji(header?.match(/^(?:icon|emoji):[ \t]*["']?([^\r\n]+)/m)?.[1])
    }
    const linked=new Set<Item>()
    let body=f===p.data ? grid(csv(f.text!)) : f.text!
    if(p.id && p.md){
      // Markdown exports can carry the original icon as a standalone first
      // paragraph immediately below the title, rather than YAML metadata.
      const marker=body.match(/^(# [^\r\n]+\r?\n)(\s*\r?\n)([^\r\n]+)(?:\r?\n|$)/)
      const line=marker?.[3].trim(), emoji=leadingEmoji(line)
      if(marker && line && emoji===line){p.icon??=emoji;body=marker[1]+'\n'+body.slice(marker[0].length).replace(/^\s*\n/,'')}
    }
    if(!p.icon && (p.id || f.batch>=0))plan.suggestions.set(p.output,suggestIcon(p))
    if(p.id && p.md)body=body.replace(/^<aside>\r?\n([\s\S]*?)^<\/aside>\r?$/gm,(_,inner:string)=>inner.trim().replace(/^/gm,'> '))
    const referenced=new Set<string>()
    const translate=(entry:Entry)=>(url:string,image:boolean)=>{
      const remote=/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//')
      if(remote && image)plan.remote++
      if(url.startsWith('#') || remote && !/^https?:\/\/(?:[\w-]+\.)*notion\.(?:so|site)\//i.test(url))return url
      const path=resolve(entry,url)
      const attachment=assets.get(path)
      if(attachment){referenced.add(attachment);return local(p.output,attachment)}
      const target=byPath.get(path) ?? byId.get(urlId(url.split(/[?#]/)[0]) ?? '')
      if(target){linked.add(target);return local(p.output,target.output)}
      const repaired=p.external?.get(url)
      if(repaired)return safeUrl(repaired)
      // Markdown-only exports sometimes refer to a sibling by its bare name.
      // Match only a unique file in the same archive and directory.
      const sibling=p.id && !remote && !url.includes('/') && byStem.get(path)
      if(sibling && sibling!==p){linked.add(sibling);return local(p.output,sibling.output)}
      if(!remote)plan.missing++
      return url
    }
    let text=relink(body,!!p.id,translate(f))
    if(!text.startsWith('# '))text=`# ${p.title.replace(/\s+/g,' ')}\n\n`+text
    if(p.data && p.data!==f) {
      const rows=csv(p.data.text!)
      for(const row of rows.slice(1)) {
        const child=p.records?.get(row[0]?.trim())
        if(child){row[0]=link(p.output,child);linked.add(child)}
      }
      if(rows.length && (p.md || !p.html?.text?.includes('| ')))text+='\n\n## All records\n\n'+grid(rows)
      const file=assets.get(key(p.data))
      if(file && !referenced.has(file))text+=`\n\n[Original CSV](${local(p.output,file)})`
    }
    for(const extra of p.extras??[])text+='\n\n'+relink(extra,!!p.id,translate(p.html!))
    const children=p.children.filter(c=>!linked.has(c))
    if(children.length)text+='\n\n'+children.map(c=>'- '+link(p.output,c)).join('\n')
    const metadata=[p.id && `notion_id: ${p.id}`,`notion_position: ${p.position}`,p.icon && `icon: ${p.icon}`].filter(Boolean).join('\n')
    plan.files.push({path:p.output,text:`---\n${metadata}\n---\n${text}`})
  }
  const originals=all.filter(f=>f.sourceArchive).map(f=>{const path=assets.get(key(f));return path?`- [${label(basename(f.path))}](${local(index,path)})`:''}).filter(Boolean)
  plan.files.push({path:index,text:`# ${label(name)}\n\n${roots.map(p=>'- '+link(index,p)).join('\n')}\n${originals.length?'\n## Original exports\n\n'+originals.join('\n')+'\n':''}`})
  plan.roots=roots.map(({title,icon,output})=>({title,icon,output}));plan.count=pages.length
  return plan
}
