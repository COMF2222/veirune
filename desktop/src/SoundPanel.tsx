import { useEffect, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { Bookmark, Check, Gauge, ListEnd, Moon, Music2, Repeat, X } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import { duration, type PlayerState, type Settings } from './types'
import './sound.css'

type Mix = { speed:number; pitch:number|null; spatial:boolean; gains:number[]; enabled:boolean; preamp:number }
type Props = {open:boolean; setOpen:(on:boolean)=>void; state?:PlayerState; settings:Settings; update:(key:string,value:unknown)=>Promise<void>; action:(name:string,value?:number)=>Promise<void>}
const flat = [0,0,0,0,0,0,0,0,0,0]
const bass = [6,4,2,0,0,0,0,0,0,0]
const bands = ['60','170','310','600','1K','3K','6K','12K','14K','16K']
const paths = ['M5 26H79','M5 26C17 3 28 3 40 26S65 49 79 26','M5 26Q11 3 17 26T29 26T41 26T53 26T65 26T77 26','M6 26C6 -5 76 57 76 26S6 57 6 26Z','M6 8C32 8 24 42 78 42','M8 21H76M8 34H76M23 15V27M58 28V40']
export function SoundPanel({open,setOpen,state,settings,action,update}:Props) {
  const t=(ru:string,en:string)=>settings.language==='English'?en:ru
  const client=useQueryClient()
  const [spatial,pan]=useState(false)
  const [pitch,tune]=useState<number|null>(null)
  const [gains,draw]=useState(settings.eq_gains_db)
  const [error,setError]=useState(false)
  const [custom,edit]=useState(false)
  const track=state?.current==null ? undefined : state.queue[state.current]
  const speed=state?.playbackSpeed??1
  const web=!!state?.webPlayback
  const key=track ? 'vr.mix.'+track.id : ''
  const [saved,mark]=useState(false)
  const mix:Mix={speed,pitch,spatial,gains,enabled:settings.eq_enabled,preamp:settings.eq_preamp_db}
  const previous=useRef<Mix|null>(null)
  const run=(task:Promise<unknown>)=>{setError(false);void task.catch(()=>setError(true))}
  const changePitch=(p:number|null)=>{tune(p); return action('pitch',p??undefined)}
  const changeSpatial=(s:boolean)=>{pan(s);return action('spatial',Number(s))}
  const apply=(m:Mix)=>Promise.all([action('speed',m.speed),changePitch(m.pitch),changeSpatial(m.spatial),
    update('eq_gains_db',m.gains),update('eq_enabled',m.enabled),update('eq_preamp_db',m.preamp)])
  useEffect(()=>draw(settings.eq_gains_db),[settings.eq_gains_db])
  useEffect(()=>{
    let preset:Mix|null=null
    try { if(key) preset=JSON.parse(localStorage.getItem(key)||'null') } catch {setError(true)}
    mark(!!preset)
    if(preset){
      previous.current??=mix
      run(apply(preset))
    }else if(previous.current){
      run(apply(previous.current))
      previous.current=null
    }else if(settings.eq_auto && key) void client.invalidateQueries({queryKey:['settings']})
  },[key])
  const remember=()=>{
    if(!key)return
    try {
      if(saved) localStorage.removeItem(key)
      else {
        const keys=Object.keys(localStorage).filter(k=>k.startsWith('vr.mix.'))
        if(keys.length>=500)localStorage.removeItem(keys[0])
        localStorage.setItem(key,JSON.stringify(mix))
      }
      mark(!saved)
    }catch{setError(true)}
  }
  const eq=(values:number[])=>{
    draw(values)
    run(Promise.all([update('eq_gains_db',values),update('eq_enabled',true)]))
  }
  const select=(index:number)=>{
    edit(index===5)
    if(index===5)return
    if(index===0){
      run(apply({speed:1,pitch:null,spatial:false,enabled:false,preamp:0,gains:flat}))
    }else if(index===1||index===2){
      run(Promise.all([action('speed',index===1?0.85:1.2),changePitch(null)]))
    }else if(index===3)run(changeSpatial(!spatial))
    else eq(bass)
  }
  const presets:[string,number[]][]=[
    [t('Ровный','Flat'),flat],[t('Бас+','Bass+'),bass],[t('Сабвуфер','Subwoofer'),[9,3,0,-1,-1,0,0,0,0,0]],
    [t('Верха+','Treble+'),[0,0,0,0,1,2,3,4,4,3]],[t('Вокал','Vocal'),[-2,-2,0,2,4,4,2,0,-1,-2]],
    [t('Рок','Rock'),[4,3,1,-1,-2,1,3,4,4,2]],[t('Электро','Electronic'),[5,3,1,0,-2,0,2,4,4,3]],
  ]
  const sleep=(min:number|null,after=false)=>run(api.sleepTimer(min?min*60:null,after).then(()=>client.invalidateQueries({queryKey:['player']})))
  const sleeping=state?.sleepAfterTrack||state?.sleepRemainingMs!=null
  const active=[!settings.eq_enabled&&!spatial&&speed===1&&pitch==null&&!custom,Math.abs(speed-0.85)<0.001,Math.abs(speed-1.2)<0.001,spatial,settings.eq_enabled&&gains.join()===bass.join(),custom]
  const points=gains.map((g,i)=>[i*10+5,50-g*3.7])
  const curve='M'+points.map(pair=>pair.join(',')).join(' L')
  return <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Portal>
    <Dialog.Overlay className="vr-modal-shade"/>
    <Dialog.Content className="vr-sound" aria-describedby={undefined}>
      <header><Dialog.Title>{t('Звук','Sound')}</Dialog.Title>
        {!!state?.bitrateKbps && <span>{state.bitrateKbps} kbps</span>}
        <button disabled={!track} aria-pressed={saved} onClick={remember}>{saved?<Check size={14}/>:<Bookmark size={14}/>}{saved?t('Сохранено','Saved'):t('Запомнить для трека','Save for track')}</button>
        <Dialog.Close aria-label={t('Закрыть','Close')}><X size={16}/></Dialog.Close>
      </header>
      {web && <p>{t('Для защищённого потока недоступны эквалайзер, 8D и ручная высота звука.','EQ, 8D and manual pitch are unavailable on protected streams.')}</p>}
      {error && <p role="alert">{t('Не удалось применить настройки','Could not apply settings')}</p>}
      <div className="vr-s-top"><section><h3>{t('Эффекты','Effects')}</h3>
        <div className="vr-s-tiles">{[t('Выкл','Off'),t('Медленно','Slow'),t('Быстро','Fast'),'8D',t('Бас','Bass'),t('Свои','Custom')].map((label,i)=>
          <button key={i} disabled={web&&i>=3} aria-pressed={active[i]} onClick={()=>select(i)}>
            <svg viewBox="0 0 84 52" aria-hidden="true"><path d={paths[i]} stroke="currentColor" fill="none" strokeWidth="2" strokeLinecap="round"/></svg>{label}
          </button>)}</div></section>
        <section><h3>{t('Эквалайзер','Equalizer')}<button className="vr-switch" role="switch" aria-label={t('Эквалайзер','Equalizer')} aria-checked={settings.eq_enabled} disabled={web} onClick={()=>run(update('eq_enabled',!settings.eq_enabled))}><i/></button></h3>
          <div className="vr-s-eq">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none"><defs><linearGradient id="vr-fill" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#ff692e" stopOpacity=".24"/><stop offset="1" stopColor="#ff692e" stopOpacity=".015"/></linearGradient></defs>
              <path d={curve+' L100,'+points[9][1]+' V100 H0 V'+points[0][1]+'Z'} fill="url(#vr-fill)"/>
              <path d={'M0,'+points[0][1]+' L'+curve.slice(1)+' L100,'+points[9][1]} fill="none" stroke="#ff733c" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>
            </svg>
            {bands.map((band,i)=><label key={band}><input aria-label={band+' Hz'} type="range" min={-12} max={12} step={0.5} value={gains[i]} disabled={web} title={gains[i]+' dB'}
              onChange={e=>{const values=[...gains];values[i]=+e.target.value;draw(values);edit(true);if(!e.target.matches(':active'))eq(values)}}
              onPointerUp={e=>{const values=[...gains];values[i]=+e.currentTarget.value;eq(values)}} onPointerCancel={()=>draw(settings.eq_gains_db)}/><small>{band}</small></label>)}
          </div>
          <div className="vr-s-pills">{presets.map(([label,values])=><button key={label} disabled={web} aria-pressed={settings.eq_enabled&&gains.join()===values.join()} onClick={()=>{edit(true);eq(values)}}>{label}</button>)}</div>
        </section>
      </div>
      {custom && !web && <label className="vr-s-pre">{t('Предусиление','Preamp')}<input type="range" min={-12} max={12} step={0.5} value={settings.eq_preamp_db} onChange={e=>run(update('eq_preamp_db',+e.target.value))}/>{settings.eq_preamp_db} dB</label>}
      <div className="vr-s-bottom">
        <section><h3><Gauge size={15}/>{t('Скорость','Speed')}<b>{+speed.toFixed(2)}×</b></h3>
          <input type="range" aria-label={t('Скорость','Speed')} min={0.5} max={2} step={0.05} value={speed} onChange={e=>run(action('speed',+e.target.value))}/>
          <div className="vr-s-pills">{[.75,.9,1,1.1,1.25,1.5].map(v=><button aria-pressed={Math.abs(speed-v)<0.001} key={v} onClick={()=>run(action('speed',v))}>{v}×</button>)}</div>
        </section>
        <section><h3><Music2 size={15}/>{t('Питч','Pitch')}<button disabled={web} aria-pressed={pitch===null} onClick={()=>run(changePitch(pitch===null?0:null))}>{t('Авто','Auto')}</button><b>{pitch??0}</b></h3>
          <input type="range" aria-label={t('Питч','Pitch')} min={-12} max={12} value={pitch??0} disabled={web} onChange={e=>run(changePitch(+e.target.value))}/>
          <div className="vr-s-pills">{[-12,-7,-3,0,3,7,12].map(v=><button disabled={web} aria-pressed={pitch===v} key={v} onClick={()=>run(changePitch(v))}>{v>0?'+':''}{v}</button>)}</div>
        </section>
        <section><h3><Moon size={15}/>{t('Таймер сна','Sleep timer')}{sleeping && <button onClick={()=>sleep(null)}>{state?.sleepAfterTrack?t('До конца','Until end'):duration(state?.sleepRemainingMs)} ×</button>}</h3>
          <div className="vr-s-pills">{[15,30,45,60].map(min=><button key={min} onClick={()=>sleep(min)}>{min}</button>)}<button aria-label={t('До конца трека','End of track')} title={t('До конца трека','End of track')} onClick={()=>sleep(null,true)}><ListEnd size={15}/></button></div>
        </section>
        <section><h3><Repeat size={15}/>{t('Цикл A–B','A–B loop')}</h3>
          <div className="vr-s-pills"><button disabled={!track} aria-pressed={state?.abStartMs!=null} onClick={()=>run((async()=>{if(state?.abStartMs!=null)await action('ab_clear');await action('ab_loop')})())}>A {state?.abStartMs!=null&&duration(state.abStartMs)}</button>
          <button disabled={state?.abStartMs==null||state.abEndMs!=null} aria-pressed={state?.abEndMs!=null} onClick={()=>run(action('ab_loop'))}>B {state?.abEndMs!=null&&duration(state.abEndMs)}</button>
          {state?.abStartMs!=null&&<button aria-label={t('Сбросить','Reset')} onClick={()=>run(action('ab_clear'))}><X size={14}/></button>}</div>
        </section>
      </div>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>
}
