import { BlockNoteEditor, type Block } from '@blocknote/core'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import { importSettingsHref } from './appLinks'

// Page IDs use vault-relative paths. Encode only the destination segments so
// Markdown punctuation in a filename can't close the link or start a fragment.
export function relativePageHref(source: string, target: string) {
  const directory = source.split('/').slice(0, -1)
  const parts = target.split('/')
  let common = 0
  while (common < directory.length && directory[common] === parts[common]) common++
  const relative = '../'.repeat(directory.length - common) + parts.slice(common).map(part =>
    encodeURIComponent(part).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  ).join('/')
  // A leading ./ keeps nested relative links unambiguous in the visual editor.
  return relative.includes('/') && !relative.startsWith('../') ? './' + relative : relative
}

// Frontmatter normally lives outside doc.body. Keep it opaque if a complete
// file is passed, and never synthesize a missing heading on a body-only edit.
export function splitPage(source: string, fallback: string) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n'
  // A pair of horizontal rules surrounding ordinary prose is not metadata.
  const header = source.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
  const metadata = header && /^(?!#).*:/m.test(header[1]) &&
    header[1].split(/\r?\n/).every(line => !line || /^[# \t-]/.test(line) || line.includes(':'))
    ? header[0] : ''
  const prefix = metadata + (source.slice(metadata.length).match(/^\uFEFF?(?:[ \t]*\r?\n)*/)?.[0] ?? '')
  const rest = source.slice(prefix.length)
  const heading = rest.match(/^(#[ \t]+)([^\r\n]*)(?:\r?\n|$)/)
  const title = heading ? heading[2].trim() : fallback
  const body = rest.slice(heading?.[0].length ?? 0)
  return {
    title, body, eol,
    join(value: string, content: string) {
      if (!heading && value === title) return prefix + content
      const line = heading && value === title ? heading[0] :
        (heading?.[1] ?? '# ') + value + (heading ? (heading[0].endsWith('\n') ? eol : '') : eol + eol)
      const separator = !body.trim() && content.trim() && !content.startsWith(eol) && heading
        ? line.endsWith('\n') ? eol : eol + eol
        : ''
      return prefix + line + separator + content
    },
  }
}

type Source = { plain: string; text: string; gap: string; previous?: string; type: Block['type'] }
let parser: BlockNoteEditor | undefined

// BlockNote's Markdown exporter normalizes *every* list, link and separator.
// Index the original ranges so an edit only rewrites the blocks that changed.
// Use BlockNote's parser for source offsets too. In particular, its rules for
// adjacent ordered and unordered lists differ from CodeMirror's rules.
const syntax = unified().use(remarkParse).use(remarkGfm)
// Source mode has no rendered Markdown anchors. Offer the same local action
// only for a real link, not a code sample, image, or a similar-looking URL.
export function hasImportLink(markdown: string) {
  if (!markdown.includes(importSettingsHref)) return false
  function visit(node: Node): boolean {
    return node.type === 'link' && node.url === importSettingsHref || !!node.children?.some(visit)
  }
  return visit(syntax.parse(markdown) as Node)
}
const breaks = '\ue000', startUnderline = '\ue001', endUnderline = '\ue002'
// A suffix stays attached to its paragraph, including in nested Markdown lists.
// Only recognize our exact comment at the end of a paragraph or heading. Code,
// links and user HTML never get searched/replaced as unstructured strings.
const paint = /^(?:outline-)?(?:gray|grey|brown|red|orange|yellow|green|blue|purple|pink)$/
const marker = /^<!--meowtion:([a-z-]+)-->$/
type Node = {type:string; value?:string; url?:string; title?:string|null; children?:Node[]; position?:{start:{offset?:number};end:{offset?:number}}}
function textBlocks(node:Node, result:Node[]=[]):Node[] {
  if(node.type==='paragraph'||node.type==='heading')result.push(node)
  else if(node.type==='listItem'||node.type==='list'||node.type==='root')node.children?.forEach(n=>textBlocks(n,result))
  return result
}
function paintBlocks(block:Block, result:Block[]=[]):Block[] {
  if(block.type==='paragraph'||block.type==='heading'||block.type.endsWith('ListItem')) {
    result.push(block)
    block.children.forEach(child=>paintBlocks(child,result))
  }
  return result
}
function plainBlock(block:Block):string {
  if(block.type!=='paragraph' && block.type!=='heading' && !block.type.endsWith('ListItem'))return JSON.stringify(block)
  return JSON.stringify(block,(k,v)=>k==='backgroundColor' && paint.test(v) ? 'default' : v)
}
function decorate(text:string,block:Block) {
  const colors=paintBlocks(block).map(b=>'backgroundColor' in b.props && paint.test(b.props.backgroundColor) ? b.props.backgroundColor : '')
  if(!text || !colors.some(Boolean))return text
  const nodes=textBlocks(syntax.parse(text))
  for(let i=nodes.length-1;i>=0;i--){
    if(!colors[i])continue
    const node=nodes[i]
    const at=node.children?.at(-1)?.position?.end.offset ?? node.position!.end.offset!
    text=text.slice(0,at)+`<!--meowtion:${colors[i]}-->`+text.slice(at)
  }
  return text
}
function ranges(markdown: string) {
  const tree = syntax.parse(markdown)
  const spans: {from:number;to:number; colors:Map<number,string>; remove:[number,number][]}[] = []
  const tags = new Map<number,{end:number;token:string}>()
  let inlineCount=0
  function visit(node:Node) {
    // The editor can turn bare folder/file.md links into plain text. Disambiguate
    // only the parser input, preserving the original link in unchanged Markdown.
    if(node.type==='link' && node.url && /^[a-z][^:?#\\]*\/[^:?#\\]*\.md(?:[?#].*)?$/i.test(node.url)){
      const start=node.children?.at(-1)?.position?.end.offset
      if(start!==undefined){
        const prefix=markdown.slice(start,node.position?.end.offset).match(/^\]\(\s*<?/)
        if(prefix){
          const at=start+prefix[0].length
          tags.set(at,{end:at,token:node.url.startsWith('pages/')?'/':'./'})
        }
      }
    }
    if (node.type==='html') {
      if(tags.has(node.position?.start.offset ?? -1))return
      inlineCount++
      const token = node.value==='<br>' ? breaks : node.value==='<u>' ? startUnderline : node.value==='</u>' ? endUnderline : ''
      const from=node.position?.start.offset, end=node.position?.end.offset
      if (!token || from===undefined || end===undefined) throw Error('Embedded markup')
      tags.set(from,{end,token})
    }
    if (node.type==='definition'||node.type.endsWith('Reference')||node.type.startsWith('footnote')||node.title) throw Error('Reference links or titles')
    node.children?.forEach(visit)
  }
  for (const node of tree.children) {
    for (const item of node.type==='list'?node.children:[node]) {
      const from=item.position?.start.offset,to=item.position?.end.offset
      if(from===undefined||to===undefined)throw Error('Missing source position')
      const colors=new Map<number,string>(), remove:[number,number][]=[]
      textBlocks(item).forEach((part,index)=>{
        const tail=part.children?.at(-1)
        if(tail?.type!=='html')return
        const color=tail.value?.match(marker)?.[1]
        if(!color || !paint.test(color))return
        const start=tail.position!.start.offset!,end=tail.position!.end.offset!
        tags.set(start,{end,token:''})
        colors.set(index,color)
        remove.push([start-from,end-from])
      })
      visit(item)
      spans.push({from,to,colors,remove})
    }
  }
  if(inlineCount && /[\ue000-\ue002]/.test(markdown))throw Error('Reserved inline character')
  // Replace inline formatting with text tokens and remove the color metadata.
  let input=markdown
  for(const [from,{end,token}] of [...tags].sort(([a],[b])=>b-a))input=input.slice(0,from)+token+input.slice(end)
  return {spans,input,tagCount:inlineCount}
}

function restoreInline(blocks: Block[], expected: number) {
  let seen=0
  function walk(content:unknown):unknown {
    if (Array.isArray(content)) {
      let underline=false
      const result=content.flatMap(item=>{
        if(item?.type!=='text')return [walk(item)]
        const parts=[]
        for(const text of item.text.split(/([\ue001\ue002])/)) {
          if(text===startUnderline||text===endUnderline) {underline=text===startUnderline;seen++;continue}
          if(!text)continue
          const value=text.replaceAll(breaks,()=>{seen++;return '\n'})
          parts.push({...item,text:value,styles:underline?{...item.styles,underline:true}:item.styles})
        }
        return parts
      })
      if(underline)throw Error('Unclosed underline')
      return result
    }
    if (content && typeof content==='object') {
      for(const key of ['content','children','rows','cells'])if(Object.hasOwn(content,key)) {
        const node=content as Record<string,unknown>
        node[key]=walk(node[key])
      }
    }
    return content
  }
  walk(blocks)
  if(seen!==expected)throw Error('Unresolved inline formatting')
}

// A loose list item containing both nested lists and separate paragraphs can
// become several siblings during BlockNote's HTML conversion. Keep one block
// per original source range, with those paragraphs and lists as children.
function looseLists(reader:BlockNoteEditor, input:string) {
  const out:Block[]=[]
  const read=(text:string)=>reader.tryParseMarkdownToBlocks(text)
  let cursor=0
  for(const list of syntax.parse(input).children){
    if(list.type!=='list')continue
    for(const item of list.children){
      const [head,...tail]=item.children
      if(!head||(!tail.length && head.type!=='list'))continue
      const start=item.position!.start.offset!
      const chunk=input.slice(cursor,start)
      if(chunk.trim())out.push(...read(chunk))
      const initial=head.type==='paragraph'
      const marker=input.slice(start,head.position!.start.offset!).match(/^(?:[-+*]|\d+[.)])\s+/)?.[0]
      if(!marker)throw Error('Unrecognized list marker')
      const [parent,...rest]=read(initial?input.slice(start,head.position!.end.offset!):marker+'item')
      if(rest.length||!parent||!parent.type.endsWith('ListItem'))throw Error('Ambiguous list item')
      if(!initial)parent.content=[]
      for(const part of initial?tail:item.children){
        const {start:from,end}=part.position!
        const raw=input.slice(from.offset,end.offset)
        const leading=new RegExp(`^ {0,${from.column-1}}`)
        const body=raw.split('\n').map((line,i)=>i?line.replace(leading,''):line).join('\n')
        const children=read(body)
        if(!children.length)throw Error('Missing list content')
        parent.children.push(...children)
      }
      out.push(parent)
      cursor=item.position!.end.offset!
    }
  }
  if(input.slice(cursor).trim())out.push(...read(input.slice(cursor)))
  return out
}

// A standard BlockNote quote has inline content only. Model the following
// paragraphs and lists as children, so they stay editable and move together.
function unpackQuote(block: Block, text: string, reader: BlockNoteEditor) {
  const inner = text.replace(/^ {0,3}> ?/gm, '')
  const red = /^🔴[ \t]/.test(inner)
  // Numeric clauses exported individually in quotes keep their literal number.
  const clause = inner.replace(/^🔴[ \t]/, '').replace(/^(\d{1,9})([.)])(?=\s)/,'$1\\$2')
  const [first, ...children] = reader.tryParseMarkdownToBlocks(clause)
  if (block.type !== 'quote' || first?.type !== 'paragraph' || first.children.length ||
      children.some(child => child.type === 'quote')) throw Error('Complex block quote')
  if (red) block.props = { ...block.props, backgroundColor: 'red' }
  block.content = first.content
  block.children = children
}

function encode(block: Block, editor: BlockNoteEditor) {
  if ('url' in block.props && !block.props.url) return '' // pending file upload
  if (block.type === 'quote') {
    const head = editor.blocksToMarkdownLossy([{ type: 'paragraph', content: block.content }]).trimEnd()
    const children = block.children.length ? '\n\n' + editor.blocksToMarkdownLossy(block.children).trimEnd() : ''
    const mark = block.props.backgroundColor === 'red' ? '🔴 ' : ''
    return (mark + head + children).replace(/^/gm, '> ').replace(/^> $/gm, '>')
  }
  let result = editor.blocksToMarkdownLossy([block]).replace(/\n$/, '')
  if (block.type === 'checkListItem' && !block.content.length && !block.children.length) {
    return block.props.checked ? '- [x] ' : '- [ ] '
  }
  if (block.type === 'paragraph' && !block.children.length) {
    const last = block.content.at(-1)
    if (last?.type === 'text') result += last.text.match(/[ \t]+$/)?.[0] ?? ''
  }
  // The first Markdown heading belongs to the title, above the editor.
  if (block.type === 'heading' && block.props.level < 6) return '#' + result
  return result
}

export function readMarkdown(markdown: string, eol: string) {
  const reader = parser ??= BlockNoteEditor.create()
  const {spans,input,tagCount} = ranges(markdown)
  let blocks = spans.length ? reader.tryParseMarkdownToBlocks(input) : []
  if(blocks.length>spans.length)blocks=looseLists(reader,input)
  if(tagCount)restoreInline(blocks,tagCount)
  if (spans.length !== blocks.length || /^(?: {0,3})\[\^[^\]]+\]:/m.test(markdown)) {
    throw Error('Unsupported Markdown structure')
  }
  const sources = new Map<string, Source>()
  const cache = new WeakMap<Block, string>()
  let end = 0
  blocks.forEach((block, i) => {
    const { from } = spans[i]
    // Keep line separators outside their preceding source blocks.
    const to = spans[i].to - Number(markdown[spans[i].to - 1] === '\r')
    let text = markdown.slice(from, to)
    const {colors,remove}=spans[i]
    if(colors.size){
      const targets=paintBlocks(block)
      for(const [index,value] of colors){
        const target=targets[index]
        if(!target || !('backgroundColor' in target.props))throw Error('Unresolved block color')
        target.props={...target.props,backgroundColor:value}
      }
      for(const [a,b] of remove.reverse())text=text.slice(0,a)+text.slice(b)
    }
    const gap = markdown.slice(end, from)
    if (gap.trim()) throw Error('Unparsed Markdown')
    if (block.type === 'quote') unpackQuote(block, text, reader)
    if (block.type === 'heading' && block.props.level > 1) block.props = { ...block.props, level: block.props.level - 1 }
    sources.set(block.id, { text, gap, previous: blocks[i - 1]?.id, plain: plainBlock(block), type: block.type })
    end = to
  })
  const suffix = markdown.slice(end)
  if (suffix.trim()) throw Error('Unparsed Markdown')

  function serialize(block: Block, editor: BlockNoteEditor) {
    const cached = cache.get(block)
    if (cached !== undefined) return cached
    const source = sources.get(block.id)
    const unchanged=source && source.plain===plainBlock(block)
    let text = unchanged ? source.text :
      encode(block, editor).replace(/\r?\n/g, eol)
    if (source && source.type === block.type && block.type.endsWith('ListItem')) {
      const marker = source.text.match(/^(?:\d+[.)]|[-+*])[ \t]+/)?.[0]
      if (marker) text = text.replace(/^(?:\d+[.)]|[-+*])[ \t]+/, marker)
    }
    text = decorate(text,block)
    cache.set(block, text)
    return text
  }

  function write(editor: BlockNoteEditor) {
    const doc = editor.document
    let result = ''
    let previous: Block | undefined
    for (const block of doc) {
      const text = serialize(block, editor)
      if (!text) continue // includes BlockNote's automatic trailing paragraph
      const source = sources.get(block.id)
      const adjacent = source && source.previous === previous?.id && source.type === block.type &&
        (!previous || sources.get(previous.id)?.type === previous.type)
      const sameList = block.type.endsWith('ListItem') && previous?.type === block.type
      const gap = adjacent ? source.gap : previous ? (sameList ? eol : eol + eol) : sources.get(blocks[0]?.id)?.gap ?? ''
      result += gap + text
      previous = block
    }
    return result + suffix
  }

  return { blocks, write }
}
