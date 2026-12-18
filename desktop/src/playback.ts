import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import type Hls from 'hls.js'
import type { WebPlaybackView } from './types'
import { licenseChallenge, licenseResponse } from './webDrm'

type ActiveSession = {
  generation: number
  apply: (view: WebPlaybackView) => void
  dispose: () => void
}

let active: ActiveSession | null = null

function createSession(initial: WebPlaybackView): ActiveSession {
  const generation = initial.generation
  const audio = document.createElement('audio')
  audio.preload = 'auto'
  audio.style.cssText = 'position:fixed;width:1px;height:1px;left:-9999px;top:-9999px;opacity:0;pointer-events:none;'
  document.body.append(audio)

  let hls: Hls | null = null
  let disposed = false
  let terminal = false
  let seekRevision = -1
  let lastReport = 0
  let desiredPlaying: boolean | null = null
  let canPlay = false
  let latestView = initial

  const base = new URL('/', convertFileSrc('playback', 'veirune-media'))
  const url = (path: string) => new URL(path, base).href
  const report = (event: string) => {
    if (disposed || active?.generation !== generation) return
    void invoke('web_playback_report', {
      generation,
      event,
      seekRevision: Math.max(0, seekRevision),
      positionMs: Number.isFinite(audio.currentTime) ? Math.max(0, Math.round(audio.currentTime * 1000)) : 0,
    }).catch(() => {})
  }
  const fail = (event = 'failed') => {
    if (terminal || disposed) return
    terminal = true
    audio.pause()
    report(event)
  }
  const applyVolume = (view: WebPlaybackView) => {
    latestView = view
    if (disposed || view.generation !== generation) return
    audio.volume = Math.max(0, Math.min(1, view.volume))
    audio.playbackRate = Math.max(.5, Math.min(2, view.speed))
    if (audio.readyState >= 1 && seekRevision !== view.seekRevision) {
      seekRevision = view.seekRevision
      if (Math.abs(audio.currentTime * 1000 - view.seekMs) > 200) {
        audio.currentTime = Math.max(0, Math.min(view.seekMs / 1000, (audio.duration || Infinity) - .001))
      }
    }
    if (canPlay && view.playing !== desiredPlaying) {
      desiredPlaying = view.playing
      if (view.playing) {
        void audio.play().catch(error => {
          if (disposed || latestView.generation !== generation || error?.name === 'AbortError') return
          if (error?.name === 'NotAllowedError') {
            desiredPlaying = false
            report('blocked')
          } else fail()
        })
      } else audio.pause()
    }
  }

  audio.addEventListener('loadedmetadata', () => applyVolume(latestView))
  audio.addEventListener('canplay', () => report('ready'))
  audio.addEventListener('playing', () => report('playing'))
  audio.addEventListener('timeupdate', () => {
    if (audio.readyState >= 3 && performance.now() - lastReport >= 250) {
      lastReport = performance.now()
      report('progress')
    }
  })
  audio.addEventListener('ended', () => {
    if (terminal) return
    terminal = true
    report('ended')
  })
  audio.addEventListener('error', () => fail())

  void import('hls.js').then(({ default: HlsPlayer }) => {
    if (disposed || latestView.generation !== generation) return
    if (!HlsPlayer.isSupported()) {
      fail()
      return
    }
    const licenses = latestView.source.license_paths
    const drmSystems = Object.fromEntries(Object.entries(licenses).map(([system, path]) => [system, {
      licenseUrl: url(path),
      ...(system === 'com.apple.fps' ? { serverCertificateUrl: url(path) } : {}),
    }]))
    hls = new HlsPlayer({
      enableWorker: false,
      emeEnabled: Object.keys(licenses).length > 0,
      drmSystems,
      maxBufferLength: 20,
      maxMaxBufferLength: 30,
      backBufferLength: 10,
      licenseXhrSetup: (xhr, _url, context, challenge) => {
        xhr.setRequestHeader('Content-Type', context.keySystem === 'com.apple.fps' ? 'application/json' : 'application/octet-stream')
        return licenseChallenge(context.keySystem, challenge, context.decryptdata.uri)
      },
      licenseResponseCallback: (xhr, _url, context) => licenseResponse(context.keySystem, xhr.response),
    })
    hls.on(HlsPlayer.Events.ERROR, (_event, details) => {
      if (!details.fatal || disposed) return
      fail(details.response?.code === 429 || details.networkDetails?.status === 429 ? 'rate_limited' : 'failed')
    })
    hls.on(HlsPlayer.Events.MANIFEST_PARSED, () => {
      canPlay = true
      desiredPlaying = null
      applyVolume(latestView)
    })
    hls.attachMedia(audio)
    hls.loadSource(url(latestView.source.playlist_path))
    applyVolume(latestView)
  }).catch(() => fail())

  return {
    generation,
    apply: applyVolume,
    dispose: () => {
      disposed = true
      audio.pause()
      hls?.destroy()
      audio.removeAttribute('src')
      audio.load()
      audio.remove()
    },
  }
}

async function poll() {
  try {
    const view = await invoke<WebPlaybackView | null>('web_playback_state')
    if (!view) {
      if (active) {
        active.dispose()
        active = null
      }
      return
    }
    if (!active || active.generation !== view.generation) {
      active?.dispose()
      active = createSession(view)
    }
    active.apply(view)
  } catch {
    /* The player state is available during normal playback only. */
  } finally {
    window.setTimeout(() => void poll(), 200)
  }
}

void poll()
