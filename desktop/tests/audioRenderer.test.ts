import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

test('Windows uses one audio renderer, replaces callbacks and drops failed sessions', async () => {
  const events: {generation:number; event:string}[] = []
  const players: FakeHls[] = []
  const audios: FakeAudio[] = []
  let updates: (value:unknown)=>void
  let hide:()=>void
  class FakeAudio extends EventTarget {
    mediaKeys = {}
    readyState = 4
    currentTime = 0
    constructor(){super();audios.push(this)}
    pause() {}
    play() {return Promise.resolve()}
    removeAttribute(){}
    load(){}
  }
  class FakeHls {
    static isMSESupported(){return true}
    static Events={ERROR:'error',MANIFEST_PARSED:'parsed'}
    handlers=new Map()
    config:any
    destroyed=false
    constructor(config:any){this.config=config;players.push(this)}
    on(event:string,handler:Function){this.handlers.set(event,handler)}
    off(event:string){this.handlers.delete(event)}
    stopLoad(){}
    attachMedia(){}
    loadSource(){this.handlers.get('parsed')()}
    destroy(){this.destroyed=true}
  }
  const api={
    Channel:class {constructor(callback:typeof updates){updates=callback}},
    isTauri:()=>true,
    convertFileSrc:()=> 'https://test.invalid/',
    invoke:async (name:string,request:any)=>{ if(name==='web_playback_report')events.push(request) },
  }
  const output=ts.transpileModule(readFileSync(new URL('../src/playback.ts', import.meta.url),'utf8'),{
    compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS},
  }).outputText
  const exports:any={}
  runInNewContext(output,{
    exports, URL, AbortController, Audio:FakeAudio, navigator:{userAgent:'Windows'},
    MediaSource:{isTypeSupported:()=>true},
    window:{addEventListener:(_:string,cb:()=>void)=>{hide=cb},setTimeout:()=>1,clearTimeout(){}},
    require:(name:string)=>name==='hls.js'?{default:FakeHls}:api,
  })
  exports.startWebPlayback()
  const load=async(generation:number)=>{
    updates({generation,playing:true,volume:0.2,speed:1,seekRevision:0,seekMs:0,source:{
      license_paths:{'com.widevine.alpha':'/session-'+generation}, playlist_path:'/playlist-'+generation,
    }})
    await new Promise(resolve=>setImmediate(resolve))
  }
  await load(1)
  updates!(null)
  assert.equal(players[0].handlers.size,0)
  await load(2)
  assert.equal(audios.length,1)
  assert.equal(players.length,1)
  assert.equal(players[0].config.drmSystems['com.widevine.alpha'].licenseUrl,'https://test.invalid/session-2')
  audios[0].dispatchEvent(new Event('playing'))
  assert.deepEqual(events.map(v=>v.generation),[2])
  audios[0].dispatchEvent(new Event('error'))
  await load(3)
  assert.equal(players.length,2)
  assert.equal(players[0].destroyed,true)
  hide!()
  assert.equal(players[1].destroyed,true)
})
