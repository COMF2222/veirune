import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Info, MessageCircle, Pencil } from 'lucide-react'
import { api } from './api'
import { parseLrc } from './lyrics'
import { artist, type Settings } from './types'
import { useLyricsLine, useTrackLyrics } from './useTrackLyrics'

type ShowMode = Settings['discord_show']
type StatusLine = Settings['discord_status_line']

export function DiscordPresenceSettings({ settings, update, showDeveloperSettings }: {
  settings: Settings
  update: (key: string, value: unknown) => Promise<void>
  showDeveloperSettings: boolean
}) {
  const english = settings.language === 'English'
  const t = (ru: string, en: string) => english ? en : ru
  const enabled = settings.discord_presence
  const configured = !!settings.discord_client_id.trim()
  const [discordId, setDiscordId] = useState(settings.discord_client_id)
  useEffect(() => setDiscordId(settings.discord_client_id), [settings.discord_client_id])

  const { data: status } = useQuery({
    queryKey: ['discord-presence-status'],
    queryFn: api.discordPresenceStatus,
    enabled: enabled && configured,
    refetchInterval: enabled && configured ? 1500 : false,
    refetchIntervalInBackground: true,
    retry: false,
  })
  const { data: player } = useQuery({
    queryKey: ['player'],
    queryFn: api.player,
    refetchInterval: 1500,
    retry: false,
  })
  const track = player && player.current != null ? player.queue[player.current] ?? null : null
  const show: ShowMode = settings.discord_show || 'track'
  const statusLine: StatusLine = settings.discord_status_line || 'track'
  const title = track?.title?.trim() || t('Название трека', 'Track title')
  const author = track ? artist(track).trim() || t('Исполнитель', 'Artist') : t('Исполнитель', 'Artist')
  const lyric = status?.lyric?.trim() || ''

  let preview = 'Veirune'
  if (show !== 'activity' && statusLine !== 'app') {
    preview = statusLine === 'artist' || show === 'artist' ? author : title
  }
  if (settings.discord_lyrics && lyric) preview = lyric

  const connected = !!status?.connected
  const connectionLabel = !enabled
    ? t('Rich Presence выключен', 'Rich Presence is off')
    : !configured
      ? t('Не настроено подключение к Discord', 'Discord is not configured')
      : connected
        ? t('Подключено к Discord', 'Connected to Discord')
        : status?.error
          ? t('Discord не запущен или не отвечает', 'Discord is not running or not responding')
          : t('Подключение к Discord…', 'Connecting to Discord…')
  const connectionState = !enabled || !configured ? 'off' : connected ? 'online' : status?.error ? 'offline' : 'pending'

  const showOptions: [ShowMode, string][] = [
    ['track', t('Трек', 'Track')],
    ['artist', t('Только автор', 'Artist only')],
    ['activity', t('Только активность', 'Activity only')],
  ]
  const statusOptions: [StatusLine, string][] = [
    ['app', 'Veirune'],
    ['track', t('Название трека', 'Track title')],
    ['artist', t('Автор', 'Artist')],
  ]

  return <div className="settings-card discord-presence">
    <label className="setting-row discord-presence-head">
      <span className="discord-presence-head-copy">
        <span className="discord-presence-icon"><MessageCircle size={19} /></span>
        <span>
          <strong>Discord Rich Presence</strong>
          <small>{t('Показывать текущий статус прослушивания в Discord', 'Show your current listening status in Discord')}</small>
        </span>
      </span>
      <input type="checkbox" disabled={!configured} checked={enabled} onChange={event => void update('discord_presence', event.target.checked)} />
    </label>

    <div className={`discord-presence-connection is-${connectionState}`} role="status">
      <span className={`discord-presence-dot ${connectionState}`} />
      <span>{connectionLabel}</span>
      <span className="discord-presence-info" title={t('Discord должен быть запущен, а в его настройках «Конфиденциальность активности» должно быть разрешено показывать текущую активность.', 'Discord must be running and its Activity Privacy settings must allow displaying your current activity.')}><Info size={14} /></span>
    </div>
    {enabled && configured && status?.error && <p className="discord-presence-error" role="alert">Discord: {status.error}</p>}
    {enabled && configured && connected && !status?.error && <p className="discord-presence-hint">{t('Если статус не виден в Discord, включите показ активности в Настройках Discord → Конфиденциальность активности.', 'If the status is not visible in Discord, allow activity sharing in Discord Settings → Activity Privacy.')}</p>}

    <div className={`discord-presence-body ${!enabled ? 'is-paused' : ''}`}>
      <div className="discord-presence-split">
        <span className="discord-presence-label">{t('Что отображать', 'What to show')}</span>
        <div className="settings-segmented discord-presence-segment" role="group" aria-label={t('Что отображать', 'What to show')}>
          {showOptions.map(([value, label]) => <button key={value} type="button" className={show === value ? 'active' : ''} aria-pressed={show === value} onClick={() => void update('discord_show', value)}>{label}</button>)}
        </div>
      </div>

      <div className="discord-presence-block">
        <span className="discord-presence-label">{t('Строка статуса', 'Status line')} <span className="discord-presence-info" title={t('Что показывать рядом со словом «Слушает» в профиле Discord.', 'What appears next to “Listening to” in your Discord profile.')}><Info size={14} /></span></span>
        <div className="settings-segmented discord-presence-segment" role="group" aria-label={t('Строка статуса', 'Status line')}>
          {statusOptions.map(([value, label]) => <button key={value} type="button" className={statusLine === value ? 'active' : ''} aria-pressed={statusLine === value} onClick={() => void update('discord_status_line', value)}>{label}</button>)}
        </div>
        <div className="discord-presence-preview" aria-live="polite">
          <span className={`discord-presence-dot ${enabled ? 'online' : ''}`} />
          <span className="discord-presence-verb">{t('Слушает', 'Listening to')}</span>
          <strong>{preview}</strong>
        </div>
      </div>

      <div className="discord-presence-block discord-presence-lyrics">
        <label className="setting-row discord-presence-option-row">
          <span><strong>{t('Текст песни в статусе', 'Lyrics in status')}</strong></span>
          <input type="checkbox" checked={settings.discord_lyrics} onChange={event => void update('discord_lyrics', event.target.checked)} />
        </label>
        <div className={`discord-presence-lyric-preview ${settings.discord_lyrics && lyric ? 'has-text' : ''}`} aria-live="polite">
          <Pencil size={14} />
          <span>{settings.discord_lyrics ? (lyric || t('Здесь появится текущая строка песни', 'The current lyric line will appear here')) : t('Текст песни не показывается в статусе', 'Lyrics are hidden from the status')}</span>
        </div>
      </div>

      <div className="discord-presence-options">
        <label className="setting-row">
          <span>
            <strong>{t('Скрывать на паузе', 'Hide while paused')}</strong>
            <small>{t('Статус пропадает, пока музыка на паузе, и возвращается при воспроизведении.', 'The status disappears while paused and returns when playback resumes.')}</small>
          </span>
          <input type="checkbox" checked={settings.discord_hide_on_pause} onChange={event => void update('discord_hide_on_pause', event.target.checked)} />
        </label>
        <label className="setting-row">
          <span>
            <strong>{t('Кнопка SoundCloud', 'SoundCloud button')}</strong>
            <small>{t('Показывать кнопку перехода к треку в SoundCloud.', 'Show a button to open the track on SoundCloud.')}</small>
          </span>
          <input type="checkbox" checked={settings.discord_button} onChange={event => void update('discord_button', event.target.checked)} />
        </label>
      </div>
    </div>

    {!configured && <p className="muted discord-presence-note">{t('В этой сборке не настроено подключение к Discord.', 'Discord is not configured in this build.')}</p>}
    {showDeveloperSettings && <details className="advanced-setting discord-presence-developer">
      <summary>{t('Настройка для разработчика', 'Developer setting')}</summary>
      <label className="field-label">Application ID
        <div className="inline-form">
          <input value={discordId} onChange={event => setDiscordId(event.target.value)} placeholder="Application ID" />
          <button className="secondary-button" onClick={() => void update('discord_client_id', discordId.trim())}>{t('Сохранить', 'Save')}</button>
        </div>
      </label>
    </details>}
  </div>
}

/** Keeps the worker supplied with the current synchronized lyric line. */
export function DiscordPresenceSync({ settings }: { settings?: Settings }) {
  const enabled = !!settings?.discord_presence && !!settings.discord_lyrics
  const { data: player } = useQuery({
    queryKey: ['player'],
    queryFn: api.player,
    enabled,
    refetchInterval: enabled ? 1000 : false,
    retry: false,
  })
  const track = player && player.current != null ? player.queue[player.current] ?? null : null
  const length = track ? Math.max(1, player?.durationMs || track.full_duration_ms || track.duration || 1) : 1
  const lyrics = useTrackLyrics(track, length, enabled && !!track)
  const lines = useMemo(() => lyrics.data?.syncedLyrics ? parseLrc(lyrics.data.syncedLyrics) : [], [lyrics.data?.syncedLyrics])
  const lineIndex = useLyricsLine(enabled ? lines : [], player)
  const text = enabled && lineIndex >= 0 ? lines[lineIndex]?.text?.trim() || '' : ''
  const trackId = enabled && track ? track.id : null

  useEffect(() => {
    if (api.preview) return
    void api.setDiscordLyric(trackId, text || null).catch(() => {})
  }, [trackId, text])

  return null
}
