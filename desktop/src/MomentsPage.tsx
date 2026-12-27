import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronDown, ChevronUp, Clock3, Disc3, Globe, Headphones, Heart, ListPlus,
  LoaderCircle, Music2, Pause, Play, RefreshCw, Sparkles,
} from 'lucide-react'
import { api } from './api'
import { ArtistCredits } from './ArtistCredits'
import { musicGenres } from './GenreCarousel'
import { RemoteImage } from './RemoteImage'
import { TrackActionMenu, openTrackContextMenu } from './TrackMenu'
import { WaveformBar } from './WaveformBar'
import { useApp } from './store'
import { useSuperlikes } from './superlikes'
import { artist, artworkForSize, duration, type PlayerState, type Track } from './types'

const MOMENT_LENGTH_MS = 5000
const MOMENTS_REFRESH_MS = 3 * 60 * 60 * 1000
const MOMENTS_CACHE_KEY = 'veirune:moments-wave-cache-v1'
type MomentsCache = { at: number; tracks: Track[] }
type MomentLanguage = 'all' | 'ru' | 'en' | 'other'

function readMomentsCache(): MomentsCache | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(MOMENTS_CACHE_KEY) || 'null') as MomentsCache | null
    if (!parsed || !Number.isFinite(parsed.at) || !Array.isArray(parsed.tracks)) return null
    const tracks = parsed.tracks.filter(track => track && typeof track.id === 'number' && typeof track.title === 'string')
    return tracks.length ? { at: parsed.at, tracks } : null
  } catch {
    return null
  }
}

function trackLanguage(track: Track): MomentLanguage {
  const sample = `${track.title} ${artist(track)}`
  if (/[\u0400-\u04FF]/u.test(sample)) return 'ru'
  if (/[A-Za-z]/u.test(sample)) return 'en'
  return 'other'
}

function computeMomentWindow(track: Track) {
  const total = Math.max(1000, track.full_duration_ms || track.duration || 180_000)
  if (total <= MOMENT_LENGTH_MS + 1500) {
    return { startMs: 0, endMs: Math.max(500, total - 250), totalMs: total }
  }
  const offsetRatio = 0.28 + ((track.id % 19) / 19) * 0.22
  const startMs = Math.min(Math.max(0, Math.round(total * offsetRatio)), total - MOMENT_LENGTH_MS)
  return { startMs, endMs: startMs + MOMENT_LENGTH_MS, totalMs: total }
}

export function MomentsPage({ english }: { english: boolean }) {
  const t = (ru: string, en: string) => (english ? en : ru)
  const queryClient = useQueryClient()
  const setPage = useApp(s => s.setPage)

  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: api.settings })
  const { data: player, refetch: refetchPlayer } = useQuery({
    queryKey: ['player'],
    queryFn: api.player,
    refetchInterval: 300,
    retry: false,
  })
  const { data: likes } = useQuery({
    queryKey: ['tracks', 'likes', undefined, undefined],
    queryFn: () => api.tracks('likes'),
    staleTime: 60_000,
  })
  const { data: discover } = useQuery({
    queryKey: ['tracks', 'discover', undefined, undefined],
    queryFn: () => api.tracks('discover'),
    staleTime: 60_000,
  })
  const { data: fresh } = useQuery({
    queryKey: ['tracks', 'following'],
    queryFn: () => api.tracks('following'),
    staleTime: 60_000,
  })
  const { data: ownPlaylists } = useQuery({
    queryKey: ['playlists', 'mine'],
    queryFn: () => api.playlists('mine'),
    staleTime: 60_000,
  })

  const cachedMoments = useMemo(() => readMomentsCache(), [])
  const [waveSeed, setWaveSeed] = useState<Track[]>(() => cachedMoments?.tracks ?? [])
  const momentsUpdatedRef = useRef(cachedMoments?.at ?? 0)
  const lastMomentsAttemptRef = useRef(0)
  const momentsBusyRef = useRef(false)
  const waveSeedRef = useRef(waveSeed)
  waveSeedRef.current = waveSeed
  const [index, setIndex] = useState(0)
  const [loadingWave, setLoadingWave] = useState(false)
  const [playlistOpen, setPlaylistOpen] = useState(false)
  const [handedOff, setHandedOff] = useState(false)
  const [freshOnly, setFreshOnly] = useState(() => localStorage.getItem('veirune:moments-fresh') === 'true')
  const [genre, setGenre] = useState<string>(() => localStorage.getItem('veirune:moments-genre') || '')
  const [language, setLanguage] = useState<MomentLanguage>(() => {
    const saved = localStorage.getItem('veirune:moments-language')
    return saved === 'ru' || saved === 'en' || saved === 'other' ? saved : 'all'
  })
  const [genreOpen, setGenreOpen] = useState(false)
  const [languageOpen, setLanguageOpen] = useState(false)

  const wheelLockRef = useRef(0)
  const seekedTrackRef = useRef<number | null>(null)
  const autoAdvancedRef = useRef<number | null>(null)
  const initialPlayerRef = useRef<PlayerState | null>(null)
  const capturedRef = useRef(false)
  const startedRef = useRef(false)
  const handedOffRef = useRef(false)
  const aliveRef = useRef(true)
  const superlikes = useSuperlikes(s => s.items)
  const mutedArtists = useSuperlikes(s => s.mutedArtists)

  const likedTracks = useMemo(() => likes?.status === 'ready' ? likes.data : [], [likes])
  const likedIds = useMemo(
    () => new Set(likedTracks.length ? likedTracks.map(item => item.id) : settings?.liked_ids || []),
    [likedTracks, settings?.liked_ids],
  )

  const baseFeed = useMemo(() => {
    const pool = [
      ...waveSeed,
      ...(fresh?.status === 'ready' ? fresh.data : []),
      ...(discover?.status === 'ready' ? discover.data : []),
      ...likedTracks,
    ]
    const seen = new Set<number>()
    const out: Track[] = []
    for (const track of pool) {
      if (seen.has(track.id)) continue
      if (mutedArtists.length && useSuperlikes.getState().isArtistMuted(track)) continue
      seen.add(track.id)
      out.push(track)
    }
    return out
  }, [waveSeed, fresh, discover, likedTracks, mutedArtists])

  const feed = useMemo(() => {
    const freshBase = freshOnly
      ? [...baseFeed].filter(track => {
        const date = track.created_at ? Date.parse(track.created_at) : NaN
        return Number.isFinite(date) && date >= Date.now() - 30 * 86_400_000
      }).sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))
      : baseFeed
    const base = freshBase.length ? freshBase : baseFeed
    const filtered = base.filter(track => {
      if (genre && !(track.genre || '').toLocaleLowerCase().includes(genre.toLocaleLowerCase())) return false
      if (language !== 'all' && trackLanguage(track) !== language) return false
      return true
    })
    return filtered.length ? filtered : base
  }, [baseFeed, freshOnly, genre, language])

  const loadMoreWave = useCallback(async (append = true) => {
    if (momentsBusyRef.current) return
    const seeds = likedTracks.length ? likedTracks : discover?.status === 'ready' ? discover.data : fresh?.status === 'ready' ? fresh.data : []
    if (!seeds.length) return
    momentsBusyRef.current = true
    lastMomentsAttemptRef.current = Date.now()
    setLoadingWave(true)
    try {
      const next = await api.wavePreview(seeds, Math.floor(Date.now() / 10_000))
      if (!next.length) return
      const previous = waveSeedRef.current
      const merged = append
        ? [...previous, ...next.filter(track => !previous.some(item => item.id === track.id))]
        : next
      momentsUpdatedRef.current = Date.now()
      try { localStorage.setItem(MOMENTS_CACHE_KEY, JSON.stringify({ at: momentsUpdatedRef.current, tracks: merged })) } catch { /* Storage is optional. */ }
      setWaveSeed(merged)
    } catch {
      /* Fallback pool from discover/following remains usable. */
    } finally {
      momentsBusyRef.current = false
      setLoadingWave(false)
    }
  }, [likedTracks, discover, fresh])

  // Moments are refreshed from My Wave automatically once every three hours.
  useEffect(() => {
    const refreshIfStale = () => {
      if (momentsBusyRef.current) return
      if (Date.now() - momentsUpdatedRef.current < MOMENTS_REFRESH_MS) return
      if (Date.now() - lastMomentsAttemptRef.current < 5 * 60_000) return
      void loadMoreWave(false)
    }
    refreshIfStale()
    const timer = window.setInterval(refreshIfStale, 60_000)
    return () => window.clearInterval(timer)
  }, [loadMoreWave])

  useEffect(() => {
    if (feed.length > 0 && index >= feed.length) setIndex(feed.length - 1)
  }, [feed.length, index])

  const current = feed[Math.min(index, Math.max(0, feed.length - 1))] || null
  const windowInfo = useMemo(() => (current ? computeMomentWindow(current) : null), [current])

  // Restore whatever was playing before Moments when leaving the screen, unless
  // the user explicitly chose "Listen full".
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      const previous = initialPlayerRef.current
      if (handedOffRef.current || !capturedRef.current) return
      void (async () => {
        try {
          if (previous && previous.current != null && previous.queue[previous.current]) {
            await api.play(previous.queue, previous.current)
            if (previous.positionMs > 0) await api.transport('seek', previous.positionMs)
            if (!previous.isPlaying) await api.transport('toggle')
          } else {
            await api.transport('clear_queue')
          }
        } catch {
          /* Best-effort restore. */
        }
        await queryClient.invalidateQueries({ queryKey: ['player'] })
      })()
    }
  }, [queryClient])

  const playMomentAt = useCallback(
    async (targetIndex: number) => {
      const track = feed[targetIndex]
      if (!track) return
      startedRef.current = true
      if (!capturedRef.current) {
        try { initialPlayerRef.current = await api.player(); capturedRef.current = true } catch { initialPlayerRef.current = null }
      }
      if (!aliveRef.current) return
      const win = computeMomentWindow(track)
      seekedTrackRef.current = null
      autoAdvancedRef.current = null
      handedOffRef.current = false
      setHandedOff(false)
      setPlaylistOpen(false)
      setIndex(targetIndex)
      try {
        await api.play(feed, targetIndex, true)
        if (!aliveRef.current) return
        seekedTrackRef.current = track.id
        if (win.startMs > 0) await api.transport('seek', win.startMs)
        await refetchPlayer()
      } catch {
        /* Playback errors surface in player state. */
      }
    },
    [feed, refetchPlayer],
  )

  const go = useCallback(
    (delta: 1 | -1) => {
      if (!feed.length) return
      const next = (index + delta + feed.length) % feed.length
      if (next !== index) void playMomentAt(next)
    },
    [feed.length, index, playMomentAt],
  )

  const applyFilter = (apply: () => void) => {
    apply()
    startedRef.current = false
    autoAdvancedRef.current = null
    setIndex(0)
    setHandedOff(false)
    handedOffRef.current = false
  }

  // Start the first moment once the feed is available.
  useEffect(() => {
    if (!current || !windowInfo || startedRef.current) return
    void playMomentAt(Math.min(index, Math.max(0, feed.length - 1)))
  }, [current?.id, windowInfo, index, feed.length, playMomentAt])

  // Advance to the next moment after the short preview window.
  useEffect(() => {
    if (!current || !windowInfo || handedOff) return
    const activeId = player?.current != null ? player.queue[player.current]?.id : null
    if (activeId !== current.id || !player?.isPlaying) return
    if (player.positionMs >= windowInfo.endMs && autoAdvancedRef.current !== current.id) {
      autoAdvancedRef.current = current.id
      const next = index + 1 < feed.length ? index + 1 : 0
      void playMomentAt(next)
    }
  }, [current, windowInfo, handedOff, player, index, feed.length, playMomentAt])

  // Keyboard navigation for Moments.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
      if (event.key === 'ArrowDown') { event.preventDefault(); go(1) }
      else if (event.key === 'ArrowUp') { event.preventDefault(); go(-1) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go])

  if (!current || !windowInfo) {
    return (
      <div className="v-moments v-moments-empty">
        <Disc3 size={34} />
        <h2>{t('Подбираем моменты…', 'Loading moments…')}</h2>
        <p>{t('Лучшие моменты треков в одной ленте.', 'The best moments of each track in one stream.')}</p>
        <button type="button" className="primary-button" onClick={() => void loadMoreWave(false)}>
          <RefreshCw size={15} className={loadingWave ? 'spin' : ''} />
          <span>{t('Обновить', 'Refresh')}</span>
        </button>
      </div>
    )
  }

  const profile = settings?.memory_profile || 'Balanced'
  const coverUrl = artworkForSize(current, 'hero', profile)
  const activeTrackId = player?.current != null ? player.queue[player.current]?.id : null
  const isPlayingCurrent = activeTrackId === current.id && !!player?.isPlaying
  const isLoadingCurrent = activeTrackId === current.id && !!player?.loading
  const currentPosMs =
    activeTrackId === current.id ? Math.max(windowInfo.startMs, player?.positionMs || windowInfo.startMs) : windowInfo.startMs
  const isLiked = likedIds.has(current.id)
  const isSuperliked = superlikes.some(entry => entry.track.id === current.id)

  const togglePlay = async () => {
    if (activeTrackId === current.id) { await api.transport('toggle'); await refetchPlayer() }
    else await playMomentAt(index)
  }

  const toggleLike = async () => {
    try {
      await api.setLiked(current.id, !isLiked, current.title)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['settings'] }),
        queryClient.invalidateQueries({ queryKey: ['tracks', 'likes'] }),
      ])
    } catch { /* Ignore */ }
  }

  const toggleSuperlike = async () => {
    const added = useSuperlikes.getState().toggleSuperlike(current)
    if (added && !isLiked) {
      try {
        await api.setLiked(current.id, true, current.title)
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['settings'] }),
          queryClient.invalidateQueries({ queryKey: ['tracks', 'likes'] }),
        ])
      } catch { /* Local superlike persisted. */ }
    }
  }

  const listenFull = async () => {
    handedOffRef.current = true
    setHandedOff(true)
    if (activeTrackId !== current.id) {
      await api.play(feed, index, true)
      if (windowInfo.startMs > 0) await api.transport('seek', windowInfo.startMs)
    }
    setPage('home')
  }

  const ticks = Math.min(Math.max(feed.length, 1), 14)

  return (
    <div
      className="v-moments"
      onWheel={event => {
        const now = performance.now()
        if (now - wheelLockRef.current < 360 || Math.abs(event.deltaY) < 20) return
        wheelLockRef.current = now
        go(event.deltaY > 0 ? 1 : -1)
      }}
    >
      <div className="v-moments-backdrop" aria-hidden="true">
        {coverUrl && profile !== 'Eco' && <RemoteImage src={coverUrl} pixels={200} alt="" />}
      </div>

      <header className="v-moments-top">
        <div className="v-moments-brand">
          <span className="v-moments-dot" />
          <span>{t('МОМЕНТЫ', 'MOMENTS')}</span>
          <small>{index + 1} / {feed.length}</small>
        </div>
        <div className="v-moments-filters">
          <button
            type="button"
            className={`v-wave-pill ${freshOnly ? 'is-on' : ''}`}
            onClick={() => applyFilter(() => { const next = !freshOnly; setFreshOnly(next); localStorage.setItem('veirune:moments-fresh', String(next)) })}
          >
            <Clock3 size={12} />
            <span>{t('Свежак', 'Fresh')}</span>
            <span className={`v-switch ${freshOnly ? 'on' : ''}`} />
          </button>
          <div className="v-pill-menu-wrap">
            <button
              type="button"
              className={`v-wave-pill ${genre ? 'is-on' : ''}`}
              onClick={() => { setGenreOpen(v => !v); setLanguageOpen(false) }}
            >
              <Disc3 size={12} />
              <span>{genre || t('Все жанры', 'All genres')}</span>
            </button>
            {genreOpen && (
              <div className="v-pill-popover">
                <button type="button" className={!genre ? 'active' : ''} onClick={() => { applyFilter(() => { setGenre(''); setGenreOpen(false); localStorage.removeItem('veirune:moments-genre') }) }}>{t('Все жанры', 'All genres')}</button>
                {musicGenres.map(item => (
                  <button key={item} type="button" className={genre === item ? 'active' : ''} onClick={() => { applyFilter(() => { setGenre(item); setGenreOpen(false); localStorage.setItem('veirune:moments-genre', item) }) }}>{item}</button>
                ))}
              </div>
            )}
          </div>
          <div className="v-pill-menu-wrap">
            <button
              type="button"
              className={`v-wave-pill ${language !== 'all' ? 'is-on' : ''}`}
              onClick={() => { setLanguageOpen(v => !v); setGenreOpen(false) }}
            >
              <Globe size={12} />
              <span>{language === 'all' ? t('Все языки', 'All languages') : language === 'ru' ? t('Русский', 'Russian') : language === 'en' ? t('Английский', 'English') : t('Другие', 'Other')}</span>
            </button>
            {languageOpen && (
              <div className="v-pill-popover">
                {([['all', t('Все языки', 'All languages')], ['ru', t('Русский', 'Russian')], ['en', t('Английский', 'English')], ['other', t('Другие', 'Other')]] as const).map(([id, label]) => (
                  <button key={id} type="button" className={language === id ? 'active' : ''} onClick={() => { applyFilter(() => { setLanguage(id); setLanguageOpen(false); localStorage.setItem('veirune:moments-language', id) }) }}>{label}</button>
                ))}
              </div>
            )}
          </div>
          <button type="button" className="v-moments-refresh" disabled={loadingWave} onClick={() => void loadMoreWave(true)}>
            <RefreshCw size={14} className={loadingWave ? 'spin' : ''} />
            <span>{t('Ещё треки', 'More tracks')}</span>
          </button>
        </div>
      </header>

      <div className="v-moments-stage" onContextMenu={event => openTrackContextMenu(current, event)}>
        <button
          type="button"
          className="v-moment-cover"
          aria-label={isPlayingCurrent ? t('Пауза', 'Pause') : t('Слушать', 'Play')}
          onClick={() => void togglePlay()}
        >
          {coverUrl ? (
            <RemoteImage src={coverUrl} pixels={500} alt={current.title} loading="eager" />
          ) : (
            <Music2 size={72} strokeWidth={1.2} />
          )}
          <span className={`v-moment-cover-overlay ${isPlayingCurrent ? 'is-playing' : ''}`}>
            <span className="v-moment-play-circle">
              {isLoadingCurrent ? <LoaderCircle size={26} className="spin" /> : isPlayingCurrent ? <Pause size={26} fill="currentColor" /> : <Play size={26} fill="currentColor" style={{ marginLeft: 3 }} />}
            </span>
          </span>
          {isPlayingCurrent && (
            <span className="v-moment-eq" aria-hidden="true"><i /><i /><i /><i /></span>
          )}
        </button>

        <div className="v-moment-info">
          <h1>
            <button type="button" onClick={() => useApp.getState().openTrack(current.id, current.title)}>{current.title}</button>
          </h1>
          <div className="v-moment-artist">
            <ArtistCredits track={current} english={english} />
            {current.genre && <span> · {current.genre}</span>}
          </div>

          <div className="v-moment-wave-box">
            <WaveformBar
              track={current}
              positionMs={currentPosMs}
              durationMs={windowInfo.totalMs}
              windowStartMs={windowInfo.startMs}
              windowEndMs={windowInfo.endMs}
              barCount={60}
              label={t('Перемотать момент', 'Seek moment')}
              onSeek={ms => { void api.transport('seek', ms).then(() => refetchPlayer()) }}
            />
            <div className="v-moment-times">
              <span>
                {duration(Math.max(0, currentPosMs - windowInfo.startMs))} / {duration(windowInfo.endMs - windowInfo.startMs)}
              </span>
              <span>{duration(windowInfo.startMs)} – {duration(windowInfo.endMs)}</span>
            </div>
          </div>

          <div className="v-moment-actions">
            <button
              type="button"
              className={`v-round-btn v-round-btn-lg ${isLiked ? 'is-liked' : ''}`}
              title={isLiked ? t('Убрать лайк', 'Unlike') : t('Лайкнуть', 'Like')}
              onClick={() => void toggleLike()}
            >
              <Heart size={18} fill={isLiked ? 'currentColor' : 'none'} />
            </button>
            <button
              type="button"
              className={`v-round-btn v-round-btn-lg ${isSuperliked ? 'is-superliked' : ''}`}
              title={t('Суперлайк', 'Superlike')}
              onClick={() => void toggleSuperlike()}
            >
              <Sparkles size={18} />
            </button>
            <div className="v-moment-playlist-wrap">
              <button
                type="button"
                className="v-round-btn v-round-btn-lg"
                title={t('Добавить в плейлист', 'Add to playlist')}
                onClick={() => setPlaylistOpen(v => !v)}
              >
                <ListPlus size={18} />
              </button>
              {playlistOpen && (
                <div className="v-pill-popover v-moment-playlist-popover">
                  {ownPlaylists?.status === 'ready' && ownPlaylists.data.length ? (
                    ownPlaylists.data.map(list => (
                      <button
                        key={list.id}
                        type="button"
                        onClick={() => { void api.addToPlaylist(list.id, current.id).then(() => { setPlaylistOpen(false); void queryClient.invalidateQueries({ queryKey: ['playlists'] }) }) }}
                      >
                        {list.title}
                      </button>
                    ))
                  ) : (
                    <span>{t('Нет плейлистов', 'No playlists')}</span>
                  )}
                </div>
              )}
            </div>
            <TrackActionMenu track={current} english={english} size={18} className="v-round-btn v-round-btn-lg" />
            <button type="button" className="v-moment-full-btn" onClick={() => void listenFull()}>
              <Headphones size={16} />
              <span>{handedOff ? t('Уже в плеере', 'In player') : t('Слушать целиком', 'Listen full')}</span>
            </button>
          </div>
        </div>

        <div className="v-moments-rail">
          <button type="button" className="icon-button" aria-label={t('Предыдущий момент', 'Previous moment')} onClick={() => go(-1)}>
            <ChevronUp size={18} />
          </button>
          <div className="v-moments-ticks" aria-hidden="true">
            {Array.from({ length: ticks }, (_, tick) => (
              <span key={tick} className={Math.round((tick / Math.max(1, ticks - 1)) * (feed.length - 1)) === index || (feed.length <= ticks && tick === index) ? 'active' : ''} />
            ))}
          </div>
          <button type="button" className="icon-button" aria-label={t('Следующий момент', 'Next moment')} onClick={() => go(1)}>
            <ChevronDown size={18} />
          </button>
        </div>
      </div>

      <div className="v-moments-source">
        <span className="v-moments-source-icon"><Sparkles size={12} /></span>
        <span>{artist(current)}</span>
        <small>{t('Из твоей волны', 'From your wave')}</small>
      </div>
    </div>
  )
}
