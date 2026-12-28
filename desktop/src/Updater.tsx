import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { getVersion } from '@tauri-apps/api/app'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { relaunch } from '@tauri-apps/plugin-process'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { useQuery } from '@tanstack/react-query'
import * as Dialog from '@radix-ui/react-dialog'
import './releaseDialog.css'
import { ArrowRight, Download, RefreshCw, Sparkles, X } from 'lucide-react'
import { api } from './api'
import { displayReleaseVersion, releaseIsNewer, startUpdatePolling } from './updatePolling'
import { FASTCLOUD_SERVER_URL } from './server'

type UpdateState = {
  version: string
  available: Update | null
  checking: boolean
  installing: boolean
  progress: number | null
  error: string
  checked: boolean
  dismissedVersion: string
  checkNow: () => Promise<void>
  install: () => Promise<void>
  show: () => void
  dismiss: () => void
}

const Context = createContext<UpdateState | null>(null)

export function UpdateProvider({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState('')
  const [available, setAvailable] = useState<Update | null>(null)
  const [checking, setChecking] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [checked, setChecked] = useState(false)
  const [dismissedVersion, setDismissedVersion] = useState('')
  const busy = useRef(false)
  const availableRef = useRef<Update | null>(null)
  const mounted = useRef(false)
  const pendingCheck = useRef(false)
  const installedVersion = useRef('')
  const announcedVersion = useRef('')
  const retryAttempts = useRef(0)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const checkNow = async () => {
    if (api.preview) return
    if (busy.current) { pendingCheck.current = true; return }
    if (retryTimer.current) clearTimeout(retryTimer.current)
    retryTimer.current = null
    busy.current = true
    setChecking(true)
    setError('')
    try {
      installedVersion.current = await getVersion()
      setVersion(installedVersion.current)
      const next = await check({ timeout: 15_000, headers: { 'Cache-Control': 'no-cache' } })
      if (!mounted.current) {
        if (next) void next.close().catch(() => {})
        return
      }
      const previous = availableRef.current
      availableRef.current = next
      setAvailable(next)
      if (previous) void previous.close().catch(() => {})
      setChecked(true)
    } catch (cause) {
      setError(String(cause))
    } finally {
      setChecking(false)
      busy.current = false
      if (mounted.current && pendingCheck.current) {
        pendingCheck.current = false
        void checkNow()
      } else if (mounted.current && retryAttempts.current > 0
        && releaseIsNewer(announcedVersion.current, installedVersion.current)
        && releaseIsNewer(announcedVersion.current, availableRef.current?.version || installedVersion.current)) {
        // Release assets can take a moment to reach GitHub's download endpoint.
        retryAttempts.current--
        retryTimer.current = setTimeout(() => void checkNow(), 10_000)
      }
    }
  }

  const install = async () => {
    const update = availableRef.current
    if (!update || busy.current) return
    busy.current = true
    setInstalling(true)
    setError('')
    let downloaded = 0
    let total = 0
    try {
      // Preserve bundled files before NSIS replaces the installation. A failed
      // optional model setup must not prevent updating a broken client.
      try { await invoke('preserve_components') } catch { /* The next client can retry setup. */ }
      await update.downloadAndInstall(event => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
          setProgress(0)
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength
          if (total) setProgress(Math.min(100, Math.round(downloaded / total * 100)))
        } else if (event.event === 'Finished') {
          setProgress(100)
        }
      })
      await relaunch()
    } catch (cause) {
      setError(String(cause))
      setInstalling(false)
      busy.current = false
    }
  }

  useEffect(() => {
    if (api.preview) return
    mounted.current = true
    const polling = startUpdatePolling(() => void checkNow())
    let disposed = false
    let unlisten: (() => void) | undefined
    let unlistenRelease: (() => void) | undefined
    if (FASTCLOUD_SERVER_URL) {
      void listen<string>('release-published', ({ payload }) => {
        if (disposed || (installedVersion.current && !releaseIsNewer(payload, installedVersion.current))) return
        if (announcedVersion.current && !releaseIsNewer(payload, announcedVersion.current)) return
        announcedVersion.current = payload
        retryAttempts.current = 6
        polling.published()
      }).then(stop => {
        if (disposed) { stop(); return }
        unlistenRelease = stop
        return invoke<void>('subscribe_updates', { serverUrl: FASTCLOUD_SERVER_URL })
      }).catch(() => {})
    }
    void getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (!disposed && focused) polling.resume()
    }).then(stop => {
      if (disposed) stop()
      else unlisten = stop
    }).catch(() => {})
    return () => {
      mounted.current = false
      disposed = true
      polling.stop()
      unlisten?.()
      unlistenRelease?.()
      if (retryTimer.current) clearTimeout(retryTimer.current)
      pendingCheck.current = false
      const previous = availableRef.current
      availableRef.current = null
      if (previous) void previous.close().catch(() => {})
    }
  }, [])

  return <Context.Provider value={{ version, available, checking, installing, progress, error, checked, dismissedVersion, checkNow, install, show: () => setDismissedVersion(''), dismiss: () => setDismissedVersion(available?.version || '') }}>{children}</Context.Provider>
}

function useUpdater() {
  const state = useContext(Context)
  if (!state) throw new Error('UpdateProvider is missing')
  return state
}

export function UpdateSidebarButton({ english, openSettings }: { english: boolean; openSettings: () => void }) {
  const { available, show } = useUpdater()
  if (!available) return null
  const label = displayReleaseVersion(available.version)
  return <button className="nav-item update-sidebar-button" onClick={()=>{openSettings();show()}} title={english ? `Update to ${label}` : `Обновить до ${label}`}>
    <span aria-hidden="true">↑</span><span>{english ? `Update available: ${label}` : `Доступно обновление ${label}`}</span>
  </button>
}

export function UpdateNotice({ english }: { english: boolean }) {
  const { version, available, dismissedVersion, installing, progress, error, install, dismiss } = useUpdater()
  if (!available || dismissedVersion === available.version) return null
  const label = displayReleaseVersion(available.version)
  const t = (ru:string,en:string) => english ? en : ru
  const body = available.body || ''
  let title = 'Veirune ' + label
  let changes: string[] = []
  try {
    const notes = JSON.parse(body)[english ? 'en' : 'ru']
    if (typeof notes.title === 'string') title = notes.title
    if (Array.isArray(notes.changes)) changes = notes.changes.filter((line:unknown)=>typeof line==='string')
  } catch {
    changes = body.split('\n').map(line=>line.replace(/^[-*# ]+/, '').trim()).filter(Boolean)
  }
  return <Dialog.Root open onOpenChange={open=>{if(!open && !installing)dismiss()}}>
    <Dialog.Portal>
      <Dialog.Overlay className="vr-modal-shade"/>
      <Dialog.Content className="vr-release" onEscapeKeyDown={e=>{if(installing)e.preventDefault()}}>
        <header><span><Sparkles size={20}/></span><div>
          <Dialog.Title>{t('Доступно обновление','Update available')}</Dialog.Title>
          <Dialog.Description>{displayReleaseVersion(version)} <ArrowRight size={13}/> {label}</Dialog.Description>
        </div><Dialog.Close disabled={installing} aria-label={t('Закрыть','Close')}><X size={17}/></Dialog.Close></header>
        <section><h3>{title}</h3>
          {changes.length ? <ul>{changes.map((line,i)=><li key={i}>{line}</li>)}</ul> : <ReleaseNotesButton version={available.version} english={english}/>}
        </section>
        {error && <p role="alert">{error}</p>}
        {installing && <progress max={100} value={progress??undefined}/>}
        <footer>
          <Dialog.Close disabled={installing}>{t('Позже','Later')}</Dialog.Close>
          <button disabled={installing} onClick={()=>void install()}><Download size={16}/>
            {installing ? t('Установка','Installing')+(progress==null?'…':' '+progress+'%') : t('Установить и перезапустить','Install and restart')}</button>
        </footer>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

function ReleaseNotesButton({ version, english }: { version: string; english: boolean }) {
  const [opening, setOpening] = useState(false)
  const [failed, setFailed] = useState(false)
  const open = async () => {
    setOpening(true)
    setFailed(false)
    try { await api.openReleaseNotes(version, english) }
    catch { setFailed(true) }
    finally { setOpening(false) }
  }
  return <div className="release-notes-action">
    <button className="secondary-button" disabled={opening} onClick={() => void open()} title={english ? 'Open release notes in your browser' : 'Открыть описание обновления в браузере'}>
      {english ? 'Read changes' : 'Прочитать изменения'}
    </button>
    {failed && <small className="error-text" role="alert">{english ? 'Could not open the browser. Try again.' : 'Не удалось открыть браузер. Попробуй ещё раз.'}</small>}
  </div>
}

export function UpdateSettingsCard({ english }: { english: boolean }) {
  const { version, available, checking, installing, progress, error, checked, checkNow, install } = useUpdater()
  const displayVersion = displayReleaseVersion(version)
  return <div className="settings-card update-settings-card">
    <div className="settings-update-head">
      <div>
        <h3>{english ? 'App updates' : 'Обновления приложения'}</h3>
        <p className="muted">{english ? 'Veirune desktop app' : 'Приложение Veirune для компьютера'}</p>
      </div>
      <span className="settings-version-pill">{displayVersion ? `v${displayVersion}` : '…'}</span>
    </div>
    {available ? <div className="settings-update-banner">
      <span className="settings-update-icon"><Sparkles size={17} /></span>
      <div>
        <strong>{english ? `Version ${displayReleaseVersion(available.version)} is available` : `Доступна версия ${displayReleaseVersion(available.version)}`}</strong>
        <p className="muted">{english ? 'Install the update to get the latest fixes and features.' : 'Установи обновление, чтобы получить свежие исправления и функции.'}</p>
      </div>
      <div className="update-actions">
        <button className="primary-button" disabled={installing} onClick={() => void install()}>
          {installing ? english ? `Installing… ${progress == null ? '' : `${progress}%`}` : `Устанавливаем… ${progress == null ? '' : `${progress}%`}` : english ? 'Update now' : 'Обновить сейчас'}
        </button>
        <ReleaseNotesButton version={available.version} english={english} />
      </div>
    </div> : <div className="settings-update-row">
      <span className={`settings-update-status ${checked ? 'is-ready' : ''}`}>{checked ? english ? 'You have the latest version' : 'У тебя последняя версия' : english ? 'Check for the latest version' : 'Проверь наличие новой версии'}</span>
      <button className="secondary-button" disabled={checking || installing} onClick={() => void checkNow()}>
        <RefreshCw size={15} className={checking ? 'spin' : ''} />
        {checking ? english ? 'Checking…' : 'Проверяем…' : english ? 'Check for updates' : 'Проверить обновления'}
      </button>
    </div>}
    {error && <p className="error-text" role="alert">{english ? 'Update failed' : 'Не удалось обновить'}: {error}</p>}
    <ComponentStatusCard english={english} />
  </div>
}

type ComponentStatus = { state: 'unavailable' | 'checking' | 'downloading' | 'ready' | 'error';
  completedFiles: number; totalFiles: number; downloadedBytes: number; error: string | null }

function ComponentStatusCard({ english }: { english: boolean }) {
  const { data, refetch } = useQuery({ queryKey: ['component-status'],
    queryFn: () => invoke<ComponentStatus>('component_status'), enabled: !api.preview,
    refetchInterval: query => ['checking', 'downloading'].includes(query.state.data?.state || '') ? 1000 : 10_000,
    retry: false })
  const [retrying, setRetrying] = useState(false)
  if (!data || data.state === 'unavailable' || data.state === 'ready') return null
  const preparing = data.state === 'checking' || data.state === 'downloading'
  const retry = async () => {
    setRetrying(true)
    try { await invoke('prepare_components') } catch { /* The status response contains the error. */ }
    finally { setRetrying(false); void refetch() }
  }
  const progress = data.totalFiles > 0 ? Math.min(100, Math.round(data.completedFiles / data.totalFiles * 100)) : 0
  return <div className="component-status settings-update-banner is-muted" role="status">
    <span className="settings-update-icon"><RefreshCw size={16} className={preparing ? 'spin' : ''} /></span>
    <div>
      <p>{preparing
        ? `${english ? 'Preparing recommendation model' : 'Подготовка модели рекомендаций'}: ${data.completedFiles}/${data.totalFiles}`
        : english ? 'Could not prepare the recommendation model. Music playback remains available.' : 'Не удалось подготовить модель рекомендаций. Музыку по-прежнему можно слушать.'}</p>
      {preparing && <div className="settings-update-progress" aria-hidden="true"><span style={{ width: `${progress}%` }} /></div>}
      {data.state === 'error' && <button className="secondary-button" disabled={retrying} onClick={() => void retry()}>
        {english ? 'Retry' : 'Повторить'}</button>}
    </div>
  </div>
}
