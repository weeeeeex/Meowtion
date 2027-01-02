import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import {unified} from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

function load(name,imports={}){
  const source=readFileSync(new URL(`../ui/${name}.ts`,import.meta.url),'utf8')
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const exports={}
  vm.runInNewContext(code,{exports,performance,setTimeout,require:id=>{assert.ok(id in imports,`Unexpected import ${id}`);return imports[id]}})
  return exports
}

test('Notion archives attach only to the import index and an exported standalone emoji becomes the page icon',async()=>{
  const parent='Parent 11111111111111111111111111111111'
  const entries=[
    {path:`${parent}.md`,text:'# Parent\n\n✅\n\nKeep the first paragraph.',index:0,size:60,crc:1},
    {path:`${parent}/Child 22222222222222222222222222222222.md`,text:'# Child\n\n🕰️ Keep this sentence.',index:1,size:40,crc:2},
    {path:'__source__/export.zip',sourceArchive:true,index:2,size:100,crc:0},
  ]
  const {planImport,importFiles}=load('importPlan',{
    '@tauri-apps/api/core':{invoke:async()=>entries},
    './bridge':{rpc:async()=>({taken:[],ids:[]})},
    './editorMarkdown':{relativePageHref:(_from,to)=>to},
    './importText':load('importText'),
    unified:{unified},'remark-parse':{default:remarkParse},'remark-gfm':{default:remarkGfm},
  })
  const plan=await planImport([{name:'notion.zip',size:100,arrayBuffer:async()=>new ArrayBuffer(1)}],'fixture',new AbortController().signal)
  assert.equal(plan.count,2)
  const pages=importFiles(plan,true).filter(file=>'text' in file)
  const index=pages.find(file=>file.path==='pages/Notion.md')
  assert.match(index.text,/Original exports/)
  assert.match(index.text,/notion\.zip/)
  const imported=pages.filter(file=>file!==index)
  assert.ok(imported.every(file=>!file.text.includes('notion.zip')))
  const root=imported.find(file=>file.text.includes('# Parent'))
  assert.match(root.text,/icon: ✅/)
  assert.doesNotMatch(root.text,/\n\n✅\n/)
  assert.match(root.text,/Keep the first paragraph/)
  assert.match(imported.find(file=>file.text.includes('# Child')).text,/🕰️ Keep this sentence/)
  assert.equal(plan.suggestions.has(root.path),false)
})
