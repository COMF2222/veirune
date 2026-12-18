import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, AudioLines, BookmarkPlus, Music2, RotateCcw, Search, Trash2, X } from 'lucide-react'
import { RemoteImage } from './RemoteImage'
import { api } from './api'
import { artist, cover, duration, soundcloudImageAt, type PlayerState } from './types'
import { queuePlaylistIds, queueRows } from './queue'
import { openTrackContextMenu } from './TrackMenu'
import { useApp } from './store'

export function QueuePanel({
  state,
  english,
  action,
  onClose,
}: {
  state?: PlayerState
  english: boolean
  action: (action: string, value?: number, index?: number, target?: number) => Promise<void>
  onClose: () => void
}) {
  const t = (ru: string, en: string) => (english ? en : ru)
  const client = useQueryClient()
  const [searchOpen, setSearchOpen] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const queue = state?.queue || []
  const currentIndex = state?.current ?? null
  const currentTrack = currentIndex != null ? queue[currentIndex] : null
  const totalMs = queue.reduce((sum, item) => sum + (item.full_duration_ms || item.duration || 0), 0)
  const rows = queueRows(queue, search)
  const upcomingRows = search.trim()
    ? rows
    : rows.filter(row => currentIndex == null || row.index > currentIndex)

  const currentLength = Math.max(
    1,
    state?.durationMs || currentTrack?.full_duration_ms || currentTrack?.duration || 1,
  )
  const progressPct = Math.min(100, Math.max(0, ((state?.positionMs || 0) / currentLength) * 100))

  const save = async () => {
    const ids = queuePlaylistIds(queue)
    if (!name.trim() || !ids.length) return
    setBusy(true)
    setMessage('')
    try {
      await api.saveQueuePlaylist(name.trim(), ids)
      await client.invalidateQueries({ queryKey: ['playlists'] })
      setName('')
      setSaveOpen(false)
      setMessage(t('Очередь сохранена в плейлист.', 'Queue saved as a playlist.'))
    } catch (e) {
      setMessage(String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="v-queue-drawer" aria-label={t('Очередь воспроизведения', 'Playback queue')}>
      <header className="v-queue-head">
        <div className="v-queue-head-meta">
          <h2>{t('Очередь', 'Queue')}</h2>
          <span>
            {queue.length} {t('треков', 'tracks')}
            {totalMs > 0 ? ` · ${duration(totalMs)}` : ''}
          </span>
        </div>
        <div className="v-queue-head-actions">
          <button
            type="button"
            className={`icon-button ${searchOpen ? 'on' : ''}`}
            title={t('Поиск в очереди', 'Search queue')}
            aria-label={t('Поиск в очереди', 'Search queue')}
            onClick={() => setSearchOpen(value => !value)}
          >
            <Search size={15} />
          </button>
          <button
            type="button"
            className={`icon-button ${saveOpen ? 'on' : ''}`}
            disabled={!queue.length}
            title={t('Сохранить очередь как плейлист', 'Save queue as playlist')}
            aria-label={t('Сохранить очередь как плейлист', 'Save queue as playlist')}
            onClick={() => setSaveOpen(value => !value)}
          >
            <BookmarkPlus size={15} />
          </button>
          {state?.canUndoQueue && (
            <button
              type="button"
              className="icon-button"
              title={t('Отменить изменение очереди', 'Undo queue change')}
              aria-label={t('Отменить изменение очереди', 'Undo queue change')}
              onClick={() => void action('undo_queue')}
            >
              <RotateCcw size={15} />
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            disabled={!queue.length}
            title={t('Очистить очередь', 'Clear queue')}
            aria-label={t('Очистить очередь', 'Clear queue')}
            onClick={() => void action('clear_upcoming')}
          >
            <Trash2 size={15} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label={t('Закрыть очередь', 'Close queue')}
            title={t('Закрыть', 'Close')}
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </div>
      </header>

      {searchOpen && (
        <div className="v-queue-tool">
          <input
            className="v-queue-input"
            aria-label={t('Поиск в очереди', 'Search queue')}
            placeholder={t('Трек или исполнитель…', 'Track or artist…')}
            value={search}
            onChange={e => setSearch(e.target.value)}
          />
        </div>
      )}

      {saveOpen && (
        <form
          className="v-queue-tool v-queue-save-form"
          onSubmit={e => {
            e.preventDefault()
            void save()
          }}
        >
          <input
            className="v-queue-input"
            value={name}
            maxLength={128}
            aria-label={t('Название плейлиста очереди', 'Queue playlist name')}
            placeholder={t('Название плейлиста…', 'Playlist name…')}
            onChange={e => setName(e.target.value)}
          />
          <button
            type="submit"
            className="v-queue-save-btn"
            disabled={busy || !name.trim() || !queue.length}
          >
            {t('Сохранить', 'Save')}
          </button>
        </form>
      )}

      {message && (
        <p className="v-queue-status" role="status">
          {message}
        </p>
      )}

      <div className="v-queue-scroll">
        {currentTrack && !search.trim() && (
          <div className="v-queue-now" onContextMenu={event => openTrackContextMenu(currentTrack, event)}>
            <button
              type="button"
              className="v-queue-now-cover"
              onClick={() => useApp.getState().openTrack(currentTrack.id, currentTrack.title)}
            >
              {cover(currentTrack) ? (
                <RemoteImage src={soundcloudImageAt(cover(currentTrack)!, 500)} pixels={500} alt="" />
              ) : (
                <Music2 size={42} />
              )}
            </button>
            <div className="v-queue-now-meta">
              <button
                type="button"
                className="v-queue-now-title"
                onClick={() => useApp.getState().openTrack(currentTrack.id, currentTrack.title)}
              >
                {currentTrack.title}
              </button>
              <button
                type="button"
                className="v-queue-now-artist"
                onClick={() =>
                  currentTrack.user?.id && useApp.getState().openArtist(currentTrack.user.id, artist(currentTrack))
                }
              >
                {artist(currentTrack)}
              </button>
            </div>
            <div className="v-queue-now-progress">
              <div className="v-queue-now-bar">
                <span style={{ width: `${progressPct}%` }} />
              </div>
              <div>
                <span>{duration(state?.positionMs || 0)}</span>
                <span>{duration(currentLength)}</span>
              </div>
            </div>
          </div>
        )}

        <div className="v-queue-section-head">
          <span>
            {state?.waveActive
              ? t('Из твоей волны', 'From your wave')
              : t('Далее в очереди', 'Up next')}{' '}
            <small>{upcomingRows.length}</small>
          </span>
          {queue.length > 0 && (
            <button type="button" className="text-button" onClick={() => void action('clear_queue')}>
              {t('Очистить всё', 'Clear all')}
            </button>
          )}
        </div>

        <div className="v-queue-list">
          {upcomingRows.map(({ track, index }) => {
            const isPlaying = index === currentIndex
            const artUrl = cover(track) ? soundcloudImageAt(cover(track)!, 200) : undefined
            return (
              <div
                key={`${track.id}-${index}`}
                className={`v-queue-row ${isPlaying ? 'is-playing' : ''}`}
                onContextMenu={event => openTrackContextMenu(track, event)}
              >
                <button
                  type="button"
                  className="v-queue-row-main"
                  onClick={() => void action('skip_to', undefined, index)}
                >
                  <span className="v-queue-row-art">
                    {artUrl ? <RemoteImage src={artUrl} pixels={200} alt="" /> : <Music2 size={16} />}
                  </span>
                  <span className="v-queue-row-copy">
                    <strong>{track.title}</strong>
                    <small>{artist(track)}</small>
                  </span>
                </button>
                <span className="v-queue-row-time">
                  {duration(track.full_duration_ms || track.duration)}
                </span>
                <div className="v-queue-row-actions">
                  <button
                    type="button"
                    className="icon-button"
                    disabled={index === 0}
                    aria-label={t('Поднять', 'Move up')}
                    onClick={() => void action('move', undefined, index, index - 1)}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={index === queue.length - 1}
                    aria-label={t('Опустить', 'Move down')}
                    onClick={() => void action('move', undefined, index, index + 1)}
                  >
                    <ArrowDown size={13} />
                  </button>
                  {isPlaying ? (
                    <AudioLines size={15} className="v-queue-playing-icon" />
                  ) : (
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={t('Удалить', 'Remove')}
                      onClick={() => void action('remove', undefined, index)}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
          {!upcomingRows.length && (
            <p className="v-queue-empty">
              {search
                ? t('Ничего не найдено', 'No matches')
                : queue.length
                  ? t('Больше нет треков в очереди', 'No more tracks up next')
                  : t('Очередь пуста', 'Queue is empty')}
            </p>
          )}
        </div>
      </div>
    </aside>
  )
}
