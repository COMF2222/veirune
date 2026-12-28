import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { ChevronRight, Ellipsis, Heart, Maximize2, Minimize2, MousePointer, Music2, Pause, Pin, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, ThumbsDown, Volume2, VolumeX, X } from 'lucide-react'
import { artist, duration, type Settings, type PlayerState, type Track } from './types'
import { api } from './api'
import { Artwork } from './Artwork'
import { TrackActionMenu } from './TrackMenu'
import './mini.css'

type Props = {
  state?:PlayerState; settings:Settings; track?:Track|null; position:number; length:number
  action:(name:string, value?:number)=>Promise<void>; update:(key:string,value:unknown)=>Promise<void>
  restore:()=>void; mute:()=>void; like:()=>void; liked:boolean; dislike:()=>void; disliked:boolean
}
export function MiniPlayer({state, settings, track, position, length, action, update, restore, mute, like, liked, dislike, disliked}:Props) {
  const english = settings.language === 'English'
  const t = (ru:string,en:string) => english ? en : ru
  const [menu, setMenu] = useState(false)
  const [error, setError] = useState(false)
  const [opacity, setOpacity] = useState(() => Math.max(30, Math.min(100, Number(localStorage.getItem('mini.opacity')) || 100)))
  const compact = !!settings.winamp_shade
  const win = /Windows/i.test(navigator.userAgent)
  const next = state?.queue[state.nextIndex ?? (state.current == null || state.nextIndex === null ? -1 : state.current+1)]
  const volume = Math.round((state?.volume ?? 0)*100)
  const setStyle = async (value:number,locked=false) => {
    setError(false)
    try {
      if (!api.preview) await invoke('mini_style',{opacity:value,locked})
      setOpacity(value)
      localStorage.setItem('mini.opacity',String(value))
      if (locked) setMenu(false)
    } catch {setError(true)}
  }
  useEffect(()=>{
    if (api.preview || !win) return
    const unsub=listen('mini-unlocked',()=>void setStyle(Number(localStorage.getItem('mini.opacity'))||100))
    return ()=>{void unsub.then(fn=>fn())}
  },[])
  useEffect(()=>{
    if (win && !api.preview && !menu) void setStyle(opacity)
  },[settings.winamp_on_top,settings.winamp_shade])
  const button = (label:string, icon:React.ReactNode, onClick:()=>void, active=false, cls='') =>
    <button className={cls+(active?' active':'')} type="button" aria-label={label} title={label} onClick={onClick}>{icon}</button>
  const prev = button(t('Предыдущий','Previous'),<SkipBack size={15} fill="currentColor"/>,()=>action('previous'))
  const play = button(state?.isPlaying?t('Пауза','Pause'):t('Играть','Play'),state?.isPlaying?<Pause size={17} fill="currentColor"/>:<Play size={17} fill="currentColor"/>,()=>action('toggle'),false,'vr-m-play')
  const skip = button(t('Следующий','Next'),<SkipForward size={15} fill="currentColor"/>,()=>action('next'))
  return <section className={'vr-mini'+(compact?' compact':'')} onKeyDown={e=>{if(e.key==='Escape')setMenu(false)}}>
    <header data-tauri-drag-region>
      {button(t('Поверх окон','Always on top'),<Pin size={14}/>,()=>update('winamp_on_top',!settings.winamp_on_top),settings.winamp_on_top)}
      {button(compact?t('Обычный вид','Standard'):t('Компактный вид','Compact'),<Minimize2 size={15}/>,()=>update('winamp_shade',!compact),compact)}
      <span data-tauri-drag-region>VEIRUNE</span>
      {win && button(t('Настройки','Settings'),<Ellipsis size={18}/>,()=>setMenu(!menu),menu)}
      {button(t('Развернуть','Restore'),<Maximize2 size={14}/>,restore)}
      {button(t('Свернуть','Minimize'),<X size={15}/>,()=>{if(!api.preview)void getCurrentWindow().minimize()})}
    </header>
    {menu && <aside>
      <label>{t('Непрозрачность','Opacity')}<input type="range" min="30" max="100" value={opacity} onChange={e=>setStyle(+e.target.value)}/>{opacity}%</label>
      <button onClick={()=>setStyle(opacity,true)}><MousePointer size={15}/>{t('Пропускать клики','Click through')}<kbd>Ctrl + Alt + K</kbd></button>
      {error && <small role="alert">{t('Не удалось применить настройку','Could not apply setting')}</small>}
    </aside>}
    <div className="vr-m-info" data-tauri-drag-region>
      {track ? <Artwork item={track}/> : <Music2 size={32}/>}
      <div data-tauri-drag-region><strong data-tauri-drag-region>{track?.title || t('Ничего не играет','Nothing playing')}</strong><small data-tauri-drag-region>{track?artist(track):'Veirune'}</small></div>
      {compact && <>{prev}{play}{skip}</>}
    </div>
    <div className="vr-m-position">
      <input aria-label={t('Перемотка','Seek')} type="range" min={0} max={length} step={100} value={position} onChange={e=>action('seek',+e.target.value)} style={{'--progress':position/length*100+'%'} as React.CSSProperties}/>
      {!compact && <div><time>{duration(position)}</time><time>{duration(length)}</time></div>}
    </div>
    {!compact && <>
      <div className="vr-m-controls">
        {button(t('Перемешать','Shuffle'),<Shuffle size={14}/>,()=>action('shuffle'),!!state?.shuffle)}
        {prev}{play}{skip}
        {button(t('Повтор','Repeat'),state?.repeat==='One'?<Repeat1 size={15}/>:<Repeat size={15}/>,()=>action('repeat'),!!state && state.repeat!=='Off')}
        <div>{button(t('Выключить звук','Mute'),volume?<Volume2 size={15}/>:<VolumeX size={15}/>,mute)}
          <input type="range" min={0} max={100} aria-label={t('Громкость','Volume')} value={volume} onChange={e=>action('volume',+e.target.value/100)} style={{'--progress':volume+'%'} as React.CSSProperties}/><span>{volume}</span>
        </div>
      </div>
      <footer>
        <button className="vr-m-next" disabled={!next} onClick={()=>action('next')}>{next && <Artwork item={next}/>}<div><small>{t('Далее','Up next')}</small><strong>{next?.title || '—'}</strong></div><ChevronRight size={14}/></button>
        {track && <>{button(t('Нравится','Like'),<Heart fill={liked?'currentColor':'none'} size={16}/>,like,liked)}
        {button(t('Не нравится','Dislike'),<ThumbsDown size={16}/>,dislike,disliked)}
        <TrackActionMenu track={track} english={english} size={16}/></>}
      </footer>
    </>}
  </section>
}
