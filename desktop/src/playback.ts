import { Channel, convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import type Hls from 'hls.js'
import type { MediaKeyFunc } from 'hls.js'
import type { WebPlaybackView } from './types'
import { licenseChallenge, licenseResponse } from './webDrm'

type ActiveSession = {
  generation: number
  apply: (view: WebPlaybackView) => void
  dispose: () => void
}

const windows = /Windows/i.test(navigator.userAgent)
const aac = 'audio/mp4; codecs="mp4a.40.2"'

// Hls.js assumes AVC video for a media playlist without a CODECS attribute.
// This player only handles audio. Keep the CDM's session and license settings.
const requestAudioAccess: MediaKeyFunc = async (system, configurations) =>
  navigator.requestMediaKeySystemAccess(system, configurations.map(config => ({
    ...config,
    videoCapabilities: [],
    audioCapabilities: config.audioCapabilities?.length ? config.audioCapabilities : [{ contentType: aac }],
  })))

let active: ActiveSession | null = null

// Reuse a healthy audio-only renderer across adjacent Windows tracks.
// Hls.loadSource resets per-track sessions and requests a fresh licence.
type Renderer = { audio: HTMLAudioElement; hls: Hls; systems: string }
let idle: Renderer | null = null
let release: number | undefined
function releaseIdle() {
  window.clearTimeout(release)
  const previous = idle
  idle = null
  previous?.hls.destroy()
  previous?.audio.removeAttribute('src')
  previous?.audio.load()
}

function createSession(initial: WebPlaybackView): ActiveSession {
  const generation = initial.generation
  // Keep the audio element alive through the session without a rendered surface.
  const systems = Object.keys(initial.source.license_paths).sort().join(',')
  const cached = idle?.systems === systems && !idle.audio.error ? idle : null
  if (cached) idle = null
  releaseIdle()
  const audio = cached?.audio ?? new Audio()
  const controller = new AbortController()
  const { signal } = controller
  let failed = false
  let removeHandlers = () => {}
  audio.preload = 'auto'

  let hls: Hls | null = cached?.hls ?? null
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
    failed = terminal = true
    audio.pause()
    report(event)
  }
  const applyVolume = (view: WebPlaybackView) => {
    latestView = view
    if (disposed || terminal || view.generation !== generation) return
    audio.volume = Math.max(0, Math.min(1, view.volume))
    audio.preservesPitch = false
    audio.playbackRate = Math.max(.5, Math.min(2, view.speed))
    if (canPlay && audio.readyState >= 1 && seekRevision !== view.seekRevision) {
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

  audio.addEventListener('loadedmetadata', () => applyVolume(latestView), { signal })
  audio.addEventListener('canplay', () => canPlay && report('ready'), { signal })
  audio.addEventListener('playing', () => canPlay && report('playing'), { signal })
  audio.addEventListener('timeupdate', () => {
    if (canPlay && audio.readyState >= 3 && performance.now() - lastReport >= 250) {
      lastReport = performance.now()
      report('progress')
    }
  }, { signal })
  audio.addEventListener('ended', () => {
    if (!canPlay || terminal) return
    terminal = true
    report('ended')
  }, { signal })
  audio.addEventListener('error', () => fail(), { signal })

  void import('hls.js').then(({ default: HlsPlayer }) => {
    if (disposed || latestView.generation !== generation) return
    if (windows ? !HlsPlayer.isMSESupported() || !MediaSource.isTypeSupported(aac) : !HlsPlayer.isSupported()) {
      fail()
      return
    }
    const licenses = latestView.source.license_paths
    const drmSystems = Object.fromEntries(Object.entries(licenses).map(([system, path]) => [system, {
      licenseUrl: url(path),
      ...(system === 'com.apple.fps' ? { serverCertificateUrl: url(path) } : {}),
    }]))
    hls ??= new HlsPlayer({
      enableWorker: false,
      emeEnabled: Object.keys(licenses).length > 0,
      ...(windows ? { requestMediaKeySystemAccessFunc: requestAudioAccess, useMediaCapabilities: false, defaultAudioCodec: 'mp4a.40.2', lowLatencyMode: false, startFragPrefetch: true } : {}),
      drmSystems,
      maxBufferLength: 20,
      maxMaxBufferLength: 30,
      backBufferLength: 10,
      licenseXhrSetup: (xhr, _url, context, challenge) => {
        if (xhr.readyState === 0) xhr.open('POST', _url, true)
        xhr.setRequestHeader('Content-Type', context.keySystem === 'com.apple.fps' ? 'application/json' : 'application/octet-stream')
        return licenseChallenge(context.keySystem, challenge, context.decryptdata.uri)
      },
      licenseResponseCallback: (xhr, _url, context) => licenseResponse(context.keySystem, xhr.response),
    })
    hls.config.drmSystems = drmSystems
    const onError = (_event: unknown, details: import('hls.js').ErrorData) => {
      if (!details.fatal || disposed) return
      fail(details.response?.code === 429 || details.networkDetails?.status === 429 ? 'rate_limited' : 'failed')
    }
    const onParsed = () => {
      canPlay = true
      desiredPlaying = null
      applyVolume(latestView)
    }
    hls.on(HlsPlayer.Events.ERROR, onError)
    hls.on(HlsPlayer.Events.MANIFEST_PARSED, onParsed)
    removeHandlers = () => {
      hls?.off(HlsPlayer.Events.ERROR, onError)
      hls?.off(HlsPlayer.Events.MANIFEST_PARSED, onParsed)
    }
    if (!cached) hls.attachMedia(audio)
    hls.loadSource(url(latestView.source.playlist_path))
    applyVolume(latestView)
  }).catch(() => fail())

  return {
    generation,
    apply: applyVolume,
    dispose: () => {
      disposed = true
      controller.abort()
      removeHandlers()
      audio.pause()
      if (windows && systems && hls && canPlay && audio.mediaKeys && !audio.error && !failed) {
        hls.stopLoad()
        idle = { audio, hls, systems }
        release = window.setTimeout(releaseIdle, 15000)
        return
      }
      hls?.destroy()
      audio.removeAttribute('src')
      audio.load()
    },
  }
}

function applyPlayback(view: WebPlaybackView | null) {
  if (active && active.generation !== view?.generation) {
    active.dispose()
    active = null
  }
  if (!view) return
  active ??= createSession(view)
  active.apply(view)
}

// Start once outside React so StrictMode, navigation and mini-player changes
// cannot create a second audio session.
export function startWebPlayback() {
  if (!isTauri()) return
  const updates = new Channel<WebPlaybackView | null>(applyPlayback)
  void invoke('watch_web_playback', { updates }).catch(() => {
    console.error('Could not subscribe to the native audio player')
  })
  window.addEventListener('pagehide', () => { applyPlayback(null); releaseIdle() }, { once: true })
}
