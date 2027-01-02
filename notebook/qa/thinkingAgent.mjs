// Offline Agent interoperability: execute the actual TypeScript with only IPC/storage mocked.
// No browser, child runtime, network, provider profile or build output is used.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import vm from 'node:vm'
const require=createRequire(import.meta.url)
const ts=require('typescript')
const source=readFileSync(new URL('../ui/agent.ts',import.meta.url),'utf8')
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const plain=value=>JSON.parse(JSON.stringify(value))
const manual={levels:[['low','Low'],['medium','Middle'],['high','High'],['xhigh','XHigh'],['max','Max']],currentValue:null,source:'manual',warning:'Manual setting. The provider may ignore or reject unsupported levels.',models:[]}

function fixture(controls,initial={}){
  const storage={history:[{id:7,title:'Test',renamed:true,messages:[],draft:'draft',model:'fixture/first',updated:1}],access:'read',...initial}
  const asks=[],notices=[],decisions=[]
   const state={controls,error:null,events:null,levelRequests:0}
  const bridge={
    readSetting:(key,fallback)=>plain(storage[key]??fallback),
    persist:(key,value)=>{storage[key]=plain(value)},
    rpc:async(op,args)=>{
       if(op==='levels'){
         state.levelRequests++
        if(state.controls instanceof Error)throw state.controls
        return plain(state.controls)
      }
      if(op==='ask'){asks.push(args);return 1}
      if(op==='decide'){decisions.push(args);return}
       if(op==='events')return typeof state.events==='function'?state.events(args):state.events ?? [{type:'TurnDone',data:{chat_id:7,session_id:'',error:state.error,stop_reason:state.error?null:'end_turn'}}]
      throw Error(`Unexpected IPC: ${op}`)
    },
  }
  const module={exports:{}}
  vm.runInNewContext(compiled,{exports:module.exports,module,require:name=>{
    if(name==='./bridge')return bridge
    if(name==='./Mentions')return {plainMentions:text=>text}
    if(name==='@tauri-apps/api/core')return {invoke:async()=>{}}
    throw Error(`Unexpected import: ${name}`)
  },setTimeout:()=>1,clearTimeout:()=>{},window:{setTimeout:()=>1}}, {filename:'agent.ts'})
  const make=()=>new module.exports.Agent(()=>{},()=>{},text=>notices.push(text),()=>[])
  return {agent:make(),make,state,storage,asks,notices,decisions}
}

test('a newer draft survives delayed model discovery',async()=>{
  const f=fixture(manual)
  const sending=f.agent.send('draft',undefined,false)
  f.agent.draft('draft plus more')
  await sending
  assert.equal(f.agent.current.draft,'draft plus more')
  assert.equal(f.asks.length,0)
})

test('/compact uses the existing engine session without thinking discovery or deleting history',async()=>{
  const f=fixture(manual)
  f.agent.current.session='existing-session'
  f.agent.current.messages=[{role:'user',text:'Keep my earlier message'}]
  f.state.events=[{type:'Compaction',data:{session_id:'existing-session',compaction_id:'old',status:'failed',error:'Stale failed compaction'}},{type:'Compaction',data:{session_id:'existing-session',compaction_id:'old',status:'completed'}},{type:'Compaction',data:{session_id:'existing-session',compaction_id:'new',status:'started'}},{type:'Compaction',data:{session_id:'existing-session',compaction_id:'new',status:'completed'}},{type:'TurnDone',data:{chat_id:7,session_id:'existing-session',stop_reason:'end_turn'}}]
  await f.agent.send(' /CoMPACT  ',undefined,true)
  assert.equal(f.state.levelRequests,0)
  assert.equal(f.asks.length,1)
  assert.equal(f.asks[0].text,'/compact')
  assert.equal(f.asks[0].session,'existing-session')
  assert.equal(f.asks[0].review,false)
  assert.equal(f.agent.current.messages[0].text,'Keep my earlier message')
  assert.match(f.agent.current.messages.at(-1).text,/context compacted/)
  assert.equal(f.agent.current.messages.at(-1).error,undefined)
})

test('/compact refuses an empty chat and never claims unconfirmed or failed compaction succeeded',async()=>{
  const empty=fixture(manual)
  await empty.agent.send('/compact')
  assert.equal(empty.asks.length,0)
  assert.match(empty.notices[0],/before compacting/)
  for(const fail of [false,true]){
    const f=fixture(manual);f.agent.current.session='existing-session'
    f.state.events=[{type:'Compaction',data:{session_id:'existing-session',compaction_id:'old',status:'completed'}},{type:'MessageDelta',data:{session_id:'existing-session',text:'Not a confirmed compaction'}},{type:'TurnDone',data:{chat_id:7,session_id:'existing-session',stop_reason:'end_turn'}}]
    if(fail)f.state.events=[{type:'Compaction',data:{session_id:'existing-session',compaction_id:'new',status:'started'}},{type:'Compaction',data:{session_id:'existing-session',compaction_id:'new',status:'failed',error:'Fixture compaction failure'}},{type:'TurnDone',data:{chat_id:7,session_id:'existing-session',stop_reason:'end_turn'}}]
    await f.agent.send('/compact')
    assert.equal(f.agent.current.messages.at(-1).text,'')
    assert.match(f.agent.current.messages.at(-1).error,fail?/Fixture compaction failure/:/did not confirm/)
    assert.equal(f.agent.busyId,null)
  }
})

test('provider currentValue and exact labels win over stale unadvertised default',async()=>{
  const data={levels:[['careful','  Careful / v2!  '],['swift','FAST']],currentValue:'careful',source:'provider',warning:null,models:[]}
  const f=fixture(data,{thinking:{'fixture/first':'default'}})
  await f.agent.loadLevels()
  assert.equal(f.agent.level,'careful')
  assert.equal(f.agent.levelName,'  Careful / v2!  ')
  assert.deepEqual(plain(f.agent.levels),data.levels)
  f.agent.persist()
  assert.equal(f.storage.thinking['fixture/first'],undefined)
  await f.agent.send('No tools',undefined,false)
  assert.equal(f.asks[0].effort,'careful')
  assert.equal(f.asks[0].manualEffort,false)
})

test('missing currentValue invents neither Default nor a first selection',async()=>{
  const f=fixture({levels:[['careful','Careful']],currentValue:null,source:'provider',warning:null,models:[]},{thinking:{'fixture/first':'default'}})
  await f.agent.loadLevels()
  assert.equal(f.agent.level,null)
  assert.equal(f.agent.levelName,null)
  await f.agent.send('No tools',undefined,false)
  assert.equal(f.asks[0].effort,undefined)
  assert.equal(f.asks[0].manualEffort,false)
})

test('genuine runtime builtins keep Medium and advertised Default verbatim',async()=>{
  const levels=[['low','Low'],['medium','Medium'],['high','High'],['default','Default']]
  const f=fixture({levels,currentValue:'default',source:'provider',warning:null,models:[]})
  await f.agent.loadLevels()
  assert.deepEqual(plain(f.agent.levels),levels)
  assert.equal(f.agent.levelName,'Default')
  assert.equal(f.agent.levelWarning,null)
  f.agent.setLevel('high')
  await f.agent.send('Select high',undefined,false)
  f.agent.setLevel('default')
  await f.agent.send('Explicit Default reset',undefined,false)
  assert.deepEqual(f.asks.map(({effort,manualEffort})=>[effort,manualEffort]),[['high',false],['default',false]])
})

test('manual levels are opt-in; all five values and provenance reach ask',async()=>{
  for(const [id,label] of manual.levels){
    const f=fixture(manual)
    await f.agent.loadLevels()
    assert.equal(f.agent.level,null)
    assert.equal(f.agent.levelWarning,manual.warning)
    f.agent.setLevel(id)
    assert.equal(f.agent.levelName,label)
    await f.agent.send('No tools',undefined,false)
    assert.equal(f.asks[0].effort,id)
    assert.equal(f.asks[0].manualEffort,true)
  }
  const f=fixture(manual)
  await f.agent.loadLevels()
  await f.agent.send('No automatic override',undefined,false)
  assert.equal(f.asks[0].effort,undefined)
  assert.equal(f.asks[0].manualEffort,false)
})

test('manual choice persists, but refresh to real options clears manual provenance',async()=>{
  const f=fixture(manual)
  await f.agent.loadLevels()
  f.agent.setLevel('medium')
  f.agent.persist()
  const reopened=f.make()
  await reopened.loadLevels()
  assert.equal(reopened.level,'medium')
  f.state.controls={levels:[['medium','Provider Medium!'],['swift','Speed']],currentValue:'swift',source:'provider',warning:null,models:[]}
  await reopened.loadLevels()
  assert.equal(reopened.level,'swift')
  assert.equal(reopened.levelName,'Speed')
  assert.equal(reopened.levelWarning,null)
  reopened.persist()
  assert.equal(f.storage.thinking['fixture/first'],undefined)
})

test('discovery errors never synthesize manual controls or submit a prompt',async()=>{
  const f=fixture(new Error('invalid metadata'))
  assert.equal(await f.agent.loadLevels(),false)
  assert.deepEqual(plain(f.agent.levels),[])
  assert.equal(f.agent.levelSource,null)
  await f.agent.send('Do not bill a default',undefined,false)
  assert.equal(f.asks.length,0)
  assert.ok(f.notices.some(text=>text.includes('invalid metadata')))
})

test('unsupported manual value stays an error without an automatic default retry',async()=>{
  const f=fixture(manual)
  await f.agent.loadLevels()
  f.agent.setLevel('max')
  f.state.error='Provider rejected unsupported effort max'
  await f.agent.send('No tools',undefined,false)
  assert.equal(f.asks.length,1)
  assert.equal(f.asks[0].effort,'max')
  assert.match(f.agent.current.messages.at(-1).error,/unsupported effort max/)
})

test('model, thinking and access changes during a reply affect the next request while approvals use the active access',async()=>{
  const f=fixture(manual)
  await f.agent.loadLevels()
  f.agent.setLevel('high')
  let release,entered
  const waiting=new Promise(resolve=>{release=resolve})
  const collecting=new Promise(resolve=>{entered=resolve})
  f.state.events=args=>{assert.equal(args.access,'read');entered();return waiting}
  const running=f.agent.send('active turn',undefined,false)
  await collecting
  f.agent.setAccess('allow')
  f.agent.setLevel('max')
  f.agent.setModel('fixture/second')
  assert.equal(f.agent.current.model,'fixture/second')
  assert.equal(f.asks[0].model,'fixture/first')
  assert.equal(f.asks[0].effort,'high')
  assert.equal(f.asks[0].access,'read')
  f.agent.permissions.push({request:4,title:'Fixture tool'})
  await f.agent.decide(true)
  assert.equal(f.decisions[0].access,'read')
  release([{type:'TurnDone',data:{chat_id:7,session_id:'',stop_reason:'end_turn'}}])
  await running
  assert.equal(f.agent.access,'allow')
  assert.ok(f.agent.current.messages.at(-1).elapsedMs>=0)
})
