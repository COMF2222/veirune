import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { create } from 'zustand'
import {
  Ban, Search, Copy, Disc3, Download, Heart, ImageDown, Link2, ListChecks,
  ListEnd, ListPlus, ListVideo, MoreHorizontal, Music2, Plus, Repeat2,
  Send, Sparkles, ThumbsDown, UserRound,
} from 'lucide-react'
import { api } from './api'
import { useChat } from './chatStore'
import { useApp } from './store'
import { useSuperlikes } from './superlikes'
import { artist, cover, soundcloudImageAt, type Track } from './types'
import { RemoteImage } from './RemoteImage'

type ContextMenuRequest = { track: Track; x: number; y: number; nonce: number }

const contextMenuStore = create<{
  request: ContextMenuRequest | null
  open: (track: Track, x: number, y: number) => void
  close: () => void
}>((set) => ({
  request: null,
  open: (track, x, y) => set({ request: { track, x, y, nonce: Date.now() + Math.random() } }),
  close: () => set({ request: null }),
}))

export function openTrackContextMenu(track: Track, event: ReactMouseEvent) {
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
  event.preventDefault()
  event.stopPropagation()
  contextMenuStore.getState().open(track, event.clientX, event.clientY)
}

export function TrackContextMenuHost() {
  const request = contextMenuStore((state) => state.request)
  const close = contextMenuStore((state) => state.close)
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: api.settings })
  if (!request) return null
  return (
    <TrackActionMenu
      key={request.nonce}
      track={request.track}
      english={settings?.language === 'English'}
      openAt={{ x: request.x, y: request.y }}
      onExternalClose={close}
      hideTrigger
    />
  )
}

export function TrackActionMenu({
  track,
  english = false,
  onSelect,
  onAfterAction,
  className = '',
  size = 18,
  extraActions,
  openAt = null,
  onExternalClose,
  hideTrigger = false,
}: {
  track: Track
  english?: boolean
  onSelect?: () => void
  onAfterAction?: () => void
  className?: string
  size?: number
  extraActions?: React.ReactNode
  openAt?: { x: number; y: number } | null
  onExternalClose?: () => void
  hideTrigger?: boolean
}) {
  const t = (ru: string, en: string) => (english ? en : ru)
  const queryClient = useQueryClient()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(() => !!openAt)
  const [playlistOpen, setPlaylistOpen] = useState(false)
  const [newPlaylist, setNewPlaylist] = useState('')
  const [busy, setBusy] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: 0, left: 0 })

  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: api.settings })
  const { data: connection } = useQuery({ queryKey: ['connection'], queryFn: api.connection, enabled: open })
  const { data: likedTracks } = useQuery({
    queryKey: ['tracks', 'likes', undefined, undefined],
    queryFn: () => api.tracks('likes'),
    enabled: open && connection?.status === 'signed_in',
  })
  const { data: repostedTracks } = useQuery({
    queryKey: ['tracks', 'reposts'],
    queryFn: () => api.tracks('reposts'),
    enabled: open,
  })
  const { data: ownPlaylists, isError: playlistError } = useQuery({
    queryKey: ['playlists', 'mine'],
    queryFn: () => api.playlists('mine'),
    enabled: open && playlistOpen,
    refetchInterval: query => query.state.data?.status === 'loading' ? 500 : false,
  })
  const playlistFilter = newPlaylist.trim().toLowerCase()
  const matchingLists = ownPlaylists?.status === 'ready'
    ? ownPlaylists.data.filter(list => list.title.toLowerCase().includes(playlistFilter)) : []
  const exactList = matchingLists.find(list => list.title.trim().toLowerCase() === playlistFilter)
  useEffect(() => {
    if (!playlistOpen || !open) setNewPlaylist('')
  }, [open, playlistOpen])
  const { data: offlineTracks = [] } = useQuery({
    queryKey: ['offline-tracks'],
    queryFn: api.offlineTracks,
    enabled: open,
  })
  const { data: waveDisliked } = useQuery({
    queryKey: ['wave-disliked', track.id],
    queryFn: () => api.waveDisliked(track.id),
    enabled: open,
  })

  const isLiked = likedTracks?.status === 'ready'
    ? likedTracks.data.some(item => item.id === track.id)
    : !!settings?.liked_ids.includes(track.id)
  const isReposted = repostedTracks?.status === 'ready' && repostedTracks.data.some(item => item.id === track.id)
  const isOffline = offlineTracks.some(entry => entry.track.id === track.id)
  const isSuperliked = useSuperlikes(s => s.items.some(entry => entry.track.id === track.id))
  const isArtistMuted = useSuperlikes(s => s.isArtistMuted(track))
  const artistName = artist(track)

  const close = () => {
    setOpen(false)
    setPlaylistOpen(false)
    setStatusMessage('')
    onExternalClose?.()
  }

  useEffect(() => {
    setOpen(!!openAt)
  }, [openAt])

  useLayoutEffect(() => {
    if (!open || (!openAt && !triggerRef.current)) return
    const updatePosition = () => {
      const menuWidth = 264
      const menuHeight = menuRef.current?.offsetHeight || 440
      const margin = 10
      let left: number
      let top: number
      if (openAt) {
        left = Math.max(margin, Math.min(window.innerWidth - menuWidth - margin, openAt.x))
        const preferBelow = openAt.y + 6 + menuHeight <= window.innerHeight - margin
        top = preferBelow
          ? Math.min(openAt.y + 6, window.innerHeight - menuHeight - margin)
          : Math.max(margin, Math.min(window.innerHeight - menuHeight - margin, openAt.y - menuHeight - 6))
      } else {
        const rect = triggerRef.current?.getBoundingClientRect()
        if (!rect) return
        left = Math.max(
          margin,
          Math.min(window.innerWidth - menuWidth - margin, rect.right - menuWidth),
        )
        const preferBelow = rect.bottom + 6 + menuHeight <= window.innerHeight - margin
        top = preferBelow
          ? rect.bottom + 6
          : Math.max(margin, rect.top - menuHeight - 6)
      }
      setCoords({ top, left })
    }
    updatePosition()
    const frame = requestAnimationFrame(updatePosition)
    return () => cancelAnimationFrame(frame)
  }, [open, playlistOpen, openAt?.x, openAt?.y])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
      setPlaylistOpen(false)
      setStatusMessage('')
      onExternalClose?.()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      setPlaylistOpen(false)
      setStatusMessage('')
      onExternalClose?.()
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, onExternalClose])

  const run = async (fn: () => Promise<void>, keepOpen = false) => {
    if (busy) return
    setBusy(true)
    setStatusMessage('')
    try {
      await fn()
      onAfterAction?.()
      if (!keepOpen) close()
    } catch (cause) {
      setStatusMessage(String(cause))
    } finally {
      setBusy(false)
    }
  }

  const toggleLike = () =>
    run(async () => {
      await api.setLiked(track.id, !isLiked, track.title)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['settings'] }),
        queryClient.invalidateQueries({ queryKey: ['tracks', 'likes'] }),
        queryClient.invalidateQueries({ queryKey: ['wave-disliked'] }),
      ])
    })

  const toggleSuperlike = () =>
    run(async () => {
      const added = useSuperlikes.getState().toggleSuperlike(track)
      if (added && !isLiked) {
        try {
          await api.setLiked(track.id, true, track.title)
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['settings'] }),
            queryClient.invalidateQueries({ queryKey: ['tracks', 'likes'] }),
          ])
        } catch {
          /* Local superlike still persists if SoundCloud like fails offline. */
        }
      }
    })

  const addToPlaylist = (playlistId?: number) =>
    run(async () => {
      if (playlistId) {
        await api.addToPlaylist(playlistId, track.id)
      } else if (newPlaylist.trim()) {
        const created = await api.createPlaylist(newPlaylist.trim(), track.id)
        useApp.getState().openPlaylist(created.id, created.title)
      }
      setNewPlaylist('')
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['playlists'] }),
        queryClient.invalidateQueries({ queryKey: ['tracks', 'playlist'] }),
      ])
    })

  const downloadArtwork = () =>
    run(async () => {
      const raw = cover(track)
      if (!raw) throw new Error(t('У трека нет обложки', 'No artwork available'))
      const url = soundcloudImageAt(raw, 1080)
      let extension = '.jpg'
      try {
        const match = new URL(url).pathname.match(/\.(jpe?g|png|webp)$/i)
        if (match) extension = match[0].toLowerCase()
      } catch {
        /* Keep the default extension for non-standard artwork URLs. */
      }
      const filename = `${artistName} - ${track.title}${extension}`.replace(/[\\/:*?"<>|]+/g, '_')
      await api.downloadArtwork(url, filename)
    })

  const copyText = (value: string, feedback: string) =>
    run(async () => {
      await navigator.clipboard.writeText(value)
      setStatusMessage(feedback)
    }, true)

  const copyLink = () =>
    run(async () => {
      let url = track.permalink_url
      if (!url) {
        const detail = await api.track(track.id)
        if (detail.status === 'ready') url = detail.data.permalink_url
      }
      if (!url) url = `https://soundcloud.com/tracks/${track.id}`
      await navigator.clipboard.writeText(url)
      setStatusMessage(t('Ссылка скопирована', 'Link copied'))
    }, true)

  const artUrl = cover(track) ? soundcloudImageAt(cover(track)!, 200) : undefined

  return (
    <>
      {!hideTrigger && (
        <button
          ref={triggerRef}
          type="button"
          className={`icon-button track-menu-trigger ${className}`}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={`${t('Действия с', 'Actions for')} ${track.title}`}
          title={t('Ещё', 'More')}
          onClick={event => {
            event.stopPropagation()
            setOpen(value => !value)
          }}
        >
          <MoreHorizontal size={size} />
        </button>
      )}
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            className="v-track-menu"
            style={{ top: `${coords.top}px`, left: `${coords.left}px` }}
            onClick={event => event.stopPropagation()}
          >
            <div className="v-track-menu-head">
              <div className="v-track-menu-art">
                {artUrl ? <RemoteImage src={artUrl} pixels={200} alt="" /> : <Music2 size={16} />}
              </div>
              <div className="v-track-menu-meta">
                <strong>{track.title}</strong>
                <small>{artistName}</small>
              </div>
            </div>

            <div className="v-track-menu-group">
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  void run(async () => {
                    await api.enqueue(track, true)
                    await queryClient.invalidateQueries({ queryKey: ['player'] })
                  })
                }
              >
                <ListVideo size={15} />
                <span>{t('Играть следующим', 'Play next')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  void run(async () => {
                    await api.enqueue(track)
                    await queryClient.invalidateQueries({ queryKey: ['player'] })
                  })
                }
              >
                <ListEnd size={15} />
                <span>{t('Добавить в конец очереди', 'Add to queue')}</span>
              </button>
              {onSelect && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onSelect()
                    close()
                  }}
                >
                  <ListChecks size={15} />
                  <span>{t('Выбрать', 'Select')}</span>
                </button>
              )}
            </div>

            <div className="v-track-menu-sep" />

            <div className="v-track-menu-group">
              <button type="button" role="menuitem" onClick={() => void toggleLike()}>
                <Heart size={15} fill={isLiked ? 'currentColor' : 'none'} className={isLiked ? 'is-accent' : ''} />
                <span>{isLiked ? t('Убрать лайк', 'Unlike') : t('Лайкнуть', 'Like')}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => void toggleSuperlike()}>
                <Sparkles size={15} className={isSuperliked ? 'is-superlike' : ''} />
                <span>{isSuperliked ? t('Убрать суперлайк', 'Remove superlike') : t('Суперлайк', 'Superlike')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => setPlaylistOpen(value => !value)}
              >
                <ListPlus size={15} />
                <span>{t('Добавить в плейлист…', 'Add to playlist…')}</span>
              </button>
              {playlistOpen && (
                <div className="v-track-menu-sub">
                  <label className="v-list-search">
                    <Search size={14} />
                    <input type="search" autoFocus maxLength={100}
                      value={newPlaylist}
                      aria-label={t('Найти или создать плейлист', 'Find or create a playlist')}
                      placeholder={t('Найти или создать…', 'Find or create…')}
                      onChange={event => setNewPlaylist(event.target.value)}
                      onKeyDown={event => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing && playlistFilter && exactList && !busy) {
                          event.preventDefault()
                          void addToPlaylist(exactList.id)
                        }
                      }}
                    />
                  </label>
                  <div className="v-list-results">
                    {playlistError || ownPlaylists?.status === 'failed' || ownPlaylists?.status === 'unavailable'
                      ? <small role="alert">{t('Плейлисты недоступны', 'Playlists unavailable')}</small>
                      : ownPlaylists?.status !== 'ready' ? <small role="status">{t('Загрузка…', 'Loading…')}</small>
                      : matchingLists.map(list => (
                        <button key={list.id} type="button" disabled={busy} title={list.title} onClick={() => void addToPlaylist(list.id)}>
                          <Plus size={13} /><span>{list.title}</span>
                        </button>
                      ))}
                  </div>
                  {playlistFilter && !exactList && ownPlaylists?.status === 'ready' &&
                    <button className="v-list-create" type="button" disabled={busy} onClick={() => void addToPlaylist()}>
                      <ListPlus size={15} /><span>{t('Создать', 'Create')} «{newPlaylist.trim()}»</span>
                    </button>}
                </div>
              )}
              <button
                type="button"
                role="menuitem"
                disabled={isOffline}
                onClick={() =>
                  void run(async () => {
                    await api.downloadOfflineTrack(track)
                    await queryClient.invalidateQueries({ queryKey: ['offline-tracks'] })
                  })
                }
              >
                <Download size={15} />
                <span>{isOffline ? t('Сохранено офлайн', 'Saved offline') : t('Скачать', 'Download')}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => void downloadArtwork()}>
                <ImageDown size={15} />
                <span>{t('Скачать обложку', 'Download artwork')}</span>
              </button>
            </div>

            <div className="v-track-menu-sep" />

            <div className="v-track-menu-group">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  useApp.getState().openTrack(track.id, track.title)
                  close()
                }}
              >
                <Music2 size={15} />
                <span>{t('Открыть трек', 'Open track')}</span>
              </button>
              {track.user?.id && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    useApp.getState().openArtist(track.user!.id, track.user!.username)
                    close()
                  }}
                >
                  <UserRound size={15} />
                  <span>{t('Перейти к артисту', 'Go to artist')}</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  void run(async () => {
                    await api.station([track], 'track')
                    await queryClient.invalidateQueries({ queryKey: ['player'] })
                  })
                }
              >
                <Disc3 size={15} />
                <span>{t('Волна по треку', 'Track radio')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={repostedTracks?.status !== 'ready'}
                onClick={() =>
                  void run(async () => {
                    await api.repost('track', track.id, !isReposted, track.title)
                    await queryClient.invalidateQueries({ queryKey: ['tracks', 'reposts'] })
                  })
                }
              >
                <Repeat2 size={15} />
                <span>{isReposted ? t('Убрать репост', 'Remove repost') : t('Репост', 'Repost')}</span>
              </button>
            </div>

            <div className="v-track-menu-sep" />

            <div className="v-track-menu-group">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  useChat.getState().sharing({ id: track.id, kind: 'track', title: track.title })
                  close()
                }}
              >
                <Send size={15} />
                <span>{t('Отправить', 'Share')}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => void copyLink()}>
                <Link2 size={15} />
                <span>{t('Копировать ссылку', 'Copy link')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  void copyText(
                    `${artistName} — ${track.title}`,
                    t('Название скопировано', 'Copied title'),
                  )
                }
              >
                <Copy size={15} />
                <span>{t('Копировать «Артист — Название»', 'Copy “Artist — Title”')}</span>
              </button>
            </div>

            <div className="v-track-menu-sep" />

            <div className="v-track-menu-group">
              <button
                type="button"
                role="menuitem"
                onClick={() =>
                  void run(async () => {
                    await api.waveDislike(track, !waveDisliked)
                    await Promise.all([
                      queryClient.invalidateQueries({ queryKey: ['wave-disliked'] }),
                      queryClient.invalidateQueries({ queryKey: ['wave-dislikes'] }),
                      queryClient.invalidateQueries({ queryKey: ['player'] }),
                    ])
                  })
                }
              >
                <ThumbsDown size={15} />
                <span>
                  {waveDisliked ? t('Вернуть в рекомендации', 'Allow in wave') : t('Не рекомендовать', 'Do not recommend')}
                </span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (isArtistMuted) useSuperlikes.getState().unmuteArtist(artistName)
                  else useSuperlikes.getState().muteArtist(artistName)
                  close()
                }}
              >
                <Ban size={15} />
                <span>
                  {isArtistMuted
                    ? `${t('Вернуть', 'Unmute')} ${artistName}`
                    : `${t('Больше не слушать', 'Never play')} ${artistName}`}
                </span>
              </button>
              {extraActions}
            </div>

            {statusMessage && <p className="v-track-menu-status">{statusMessage}</p>}
          </div>,
          document.body,
        )}
    </>
  )
}
