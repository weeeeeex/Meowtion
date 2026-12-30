// Read exported HTML in an inert template. Only Markdown strings leave this
// module; no imported DOM or remote embed is mounted in the application.
export function parseExport(html:string) {
  const template=document.createElement('template')
  template.innerHTML=html
  const doc=template.content
  doc.querySelectorAll('style,script,noscript,iframe,object,embed,svg,link,base,meta').forEach(el=>el.remove())
  return doc
}

export const label=(s:string)=>s.replace(/\s+/g,' ').trim().replace(/[\\[\]]/g,'\\$&')
export const safeUrl=(s:string)=>s.replace(/[\s()<>\\]/gu,c=>c==='('?'%28':c===')'?'%29':encodeURIComponent(c))
export const bookmark=(name:string,href:string)=>`[${label(name)||label(href)}](${safeUrl(href)})`

export function grid(rows:string[][]) {
  if (!rows.length) return ''
  const n=rows.reduce((m,r)=>Math.max(m,r.length),0)
  const format=(cells:string[])=>'| '+Array.from({length:n},(_,i)=>(cells[i]??'').trim().replace(/\r?\n/g,' ').replace(/\|/g,'\\|')).join(' | ')+' |'
  const lines=rows.map(format)
  lines.splice(1,0,format(Array(n).fill('---')))
  return lines.join('\n')
}

export function csv(text:string) {
  const rows:string[][]=[]
  let quoted=false, cell='', row:string[]=[], started=false
  for(let i=0;i<text.length;i++) {
    const c=text[i]
    if(c==='"' && quoted && text[i+1]==='"') {cell+='"';i++}
    else if(c==='"' && (quoted || !started)) {quoted=!quoted;started=true}
    else if(!quoted && (c===',' || c==='\r' || c==='\n')) {
      row.push(cell);cell='';started=false
      if(c!==',') {rows.push(row);row=[];if(c==='\r'&&text[i+1]==='\n')i++}
    } else {cell+=c;started=true}
  }
  if(started || row.length) rows.push([...row,cell])
  return rows
}

export function htmlBody(doc:DocumentFragment) {
  const article=doc.querySelector('article')
  const root=article ?? doc
  root.querySelectorAll('header h1,header .page-header-icon,header .page-cover-image,title').forEach(n=>n.remove())
  function render(node:Node):string {
    if(node.nodeType===Node.TEXT_NODE) return node.textContent?.replace(/\s+/g,' ') ?? ''
    if(!(node instanceof Element)) return ''
    const attr=(key:string)=>node.getAttribute(key)?.trim() ?? ''
    const wrap=(s:string)=>s ? `\n\n${s}\n\n` : ''
    if(node.tagName==='PRE') {
      const code=node.textContent ?? ''
      let width=3
      for(const run of code.matchAll(/`+/g))width=Math.max(width,run[0].length+1)
      const fence='`'.repeat(width)
      return wrap(`${fence}\n${code}\n${fence}`)
    }
    if(node.tagName==='TABLE') return wrap(grid(Array.from((node as HTMLTableElement).rows,r=>Array.from(r.cells,c=>render(c)))))
    const inner=Array.from(node.childNodes,render).join(''), body=inner.trim()
    switch(node.tagName) {
      case 'A': {
        const href=attr('href')
        // A Notion figure wraps the image in a link to the same file. Keep the
        // image markup intact instead of escaping it as a text link label.
        if(!href || (node.querySelector(':scope > img:only-child')?.getAttribute('src')===href && !node.textContent?.trim()))return inner
        return bookmark(node.classList.contains('bookmark') ? node.querySelector('.bookmark-title')?.textContent || body : body,href)
      }
      case 'IMG': return attr('src') ? `!${bookmark(attr('alt') || 'Image',attr('src'))}` : ''
      case 'BR': return '  \n'
      case 'HR': return wrap('---')
      case 'B':case 'STRONG':return body?`**${body}**`:''
      case 'I':case 'EM':return body?`*${body}*`:''
      case 'DEL':case 'S': return `~~${body}~~`
      case 'U':return `<u>${body}</u>`
      case 'CODE':return '`'+inner+'`'
      case 'H1':case 'H2':case 'H3':case 'H4':case 'H5':case 'H6':return wrap('#'.repeat(Number(node.tagName[1]))+' '+body)
      case 'BLOCKQUOTE':return wrap(body.replace(/^/gm,'> '))
      case 'LI': return '\n'+(node.parentElement?.tagName==='OL'?'1. ':'- ')+body.replace(/\n/g,'\n  ')
      case 'DL':case 'DT':case 'P':case 'DIV':case 'UL':case 'OL':case 'FIGURE':case 'FIGCAPTION':case 'SUMMARY':case 'ASIDE':return wrap(body)
      default: return inner
    }
  }
  return Array.from(root.childNodes,render).join('').trim().replace(/\n{3,}/g,'\n\n')
}
