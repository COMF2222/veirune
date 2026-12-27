import {Transport} from './Transport'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CheckCheck, Disc3, Heart, ListMusic,
  LoaderCircle, MicVocal, Music2, Pause, Play, RefreshCw, Repeat2, Shuffle,
  SkipBack, SkipForward, SlidersHorizontal, Sparkles,
} from 'lucide-react'
import { api } from './api'
import { ArtistCredits } from './ArtistCredits'
import { Artwork } from './Artwork'
import { musicGenres } from './GenreCarousel'
import { WaveGreeting } from './HomeGreeting'
import { RemoteImage } from './RemoteImage'
import { TrackActionMenu, openTrackContextMenu } from './TrackMenu'
import { VolumeControl } from './VolumeControl'
import { LiveShelf } from './Studio'
import { CollectionPlay } from './CollectionPlay'
import { WaveformBar } from './WaveformBar'
import { Rail } from './Rail'
import { KaraokeLine } from './KaraokeLine'
import { parseLrc } from './lyrics'
import { useLyricsLine, useTrackLyrics } from './useTrackLyrics'
import { freshReleasesForDisplay } from './freshReleases'
import { useRecentPlays } from './recentPlays'
import { useApp } from './store'
import { useSuperlikes } from './superlikes'
import {
  artist, artworkForSize, duration, soundcloudImageAt,
  type Data, type Playlist,
  type Settings, type Track, type User,
} from './types'

type VibeTab = 'same' | 'deeper' | 'nearby'
type ShelfTab = 'live' | 'liked' | 'superliked' | 'releases' | 'artists' | 'playlists' | 'albums' | 'history'
type WaveLanguage = 'all' | 'ru' | 'en' | 'other'

function trackLanguage(track: Track): WaveLanguage {
  const sample = `${track.title} ${artist(track)}`
  if (/[\u0400-\u04FF]/u.test(sample)) return 'ru'
  if (/[A-Za-z]/u.test(sample)) return 'en'
  return 'other'
}

const WAVE_MOODS: { id: Settings['wave_mood']; ru: string; en: string }[] = [
  { id: 'Calm', ru: 'Спокойный', en: 'Calm' },
  { id: 'Sad', ru: 'Грустный', en: 'Sad' },
  { id: 'Happy', ru: 'Весёлый', en: 'Happy' },
  { id: 'Workout', ru: 'Тренировка', en: 'Workout' },
  { id: 'Road', ru: 'В дороге', en: 'Road trip' },
]

export function HomePage({
  english,
  onOpenSound,
  lyricsOpen,
  onToggleLyrics,
  onOpenNowPlaying,
}: {
  english: boolean
  onOpenSound: () => void
  lyricsOpen: boolean
  onToggleLyrics: () => void
  onOpenNowPlaying: () => void
}) {
  const t = (ru: string, en: string) => (english ? en : ru)
  const queryClient = useQueryClient()
  const queueOpen = useApp(s => s.queueOpen)
  const setQueueOpen = useApp(s => s.setQueueOpen)

  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: api.settings })
  const { data: player, refetch: refetchPlayer } = useQuery({
    queryKey: ['player'],
    queryFn: api.player,
    refetchInterval: query => query.state.data?.isPlaying && !query.state.data?.loading ? 150 : 500,
    retry: false,
  })
  const { data: likes } = useQuery({
    queryKey: ['tracks', 'likes', undefined, undefined],
    queryFn: () => api.tracks('likes'),
    staleTime: 60_000,
    refetchInterval: result => result.state.data?.status === 'loading' ? 450 : false,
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
  const { data: history } = useQuery({
    queryKey: ['tracks', 'history'],
    queryFn: () => api.tracks('history'),
    staleTime: 30_000,
  })
  const { data: playlists } = useQuery({
    queryKey: ['playlists', 'liked'],
    queryFn: () => api.playlists('liked'),
    staleTime: 60_000,
  })
  const { data: ownPlaylists } = useQuery({
    queryKey: ['playlists', 'mine'],
    queryFn: () => api.playlists('mine'),
    staleTime: 60_000,
  })
  const { data: following } = useQuery({
    queryKey: ['following'],
    queryFn: api.following,
    staleTime: 60_000,
  })
  const recentPlays = useRecentPlays()

  const currentTrack = player?.current != null ? player.queue[player.current] || null : null
  const lyrics = useTrackLyrics(currentTrack, player?.durationMs || currentTrack?.full_duration_ms || currentTrack?.duration || 0, !!currentTrack)
  const lyricLines = useMemo(() => lyrics.data?.syncedLyrics ? parseLrc(lyrics.data.syncedLyrics) : [], [lyrics.data?.syncedLyrics])
  const lyricIndex = useLyricsLine(lyricLines, player)
  const vibeTab: VibeTab = settings?.wave_mode === 'Discover' ? 'deeper' : settings?.wave_mode === 'Mood' ? 'nearby' : 'same'

  const [shelfTab, setShelfTab] = useState<ShelfTab>(() => {
    const saved = localStorage.getItem('veirune:home-shelf-tab') as ShelfTab | null
    return saved && ['live', 'liked', 'superliked', 'releases', 'artists', 'playlists', 'albums', 'history'].includes(saved)
      ? saved
      : 'liked'
  })
  const [hideLiked, setHideLiked] = useState(() => localStorage.getItem('veirune:wave-hide-liked') === 'true')
  const [selectedGenre, setSelectedGenre] = useState<string>(() => localStorage.getItem('veirune:wave-genre') || '')
  const [genrePopover, setGenrePopover] = useState(false)
  const [moodPopover, setMoodPopover] = useState(false)
  const [languagePopover, setLanguagePopover] = useState(false)
  const [selectedLanguage, setSelectedLanguage] = useState<WaveLanguage>(() => {
    const saved = localStorage.getItem('veirune:wave-language')
    return saved === 'ru' || saved === 'en' || saved === 'other' ? saved : 'all'
  })
  const lastAudibleVolume = useRef(0.8)
  const lastReadyLikes = useRef<Track[]>([])
  const likesLoaded = useRef(false)

  const [waveBusy, setWaveBusy] = useState(false)
  const [waveError, setWaveError] = useState('')
  const [previewTracks, setPreviewTracks] = useState<Track[]>([])
  const waveVariation = useRef(Math.floor(Date.now() / 60_000))
  const lastWaveMode = useRef<Settings['wave_mode']>('Balanced')

  const superlikes = useSuperlikes(s => s.items)
  const mutedArtists = useSuperlikes(s => s.mutedArtists)
  const seenReleaseIds = useSuperlikes(s => s.seenReleaseIds)

  useEffect(() => {
    if (player?.volume && player.volume > 0) lastAudibleVolume.current = player.volume
  }, [player?.volume])

  useEffect(() => {
    if (likes?.status !== 'ready') return
    lastReadyLikes.current = likes.data
    likesLoaded.current = true
  }, [likes])

  const likedTracks = likes?.status === 'ready' ? likes.data : lastReadyLikes.current
  const likedIdSet = useMemo(
    () => new Set(likedTracks.length || likesLoaded.current ? likedTracks.map(item => item.id) : settings?.liked_ids || []),
    [likedTracks, likes?.status, settings?.liked_ids],
  )
  const likedLoading = likes?.status === 'loading' || (!likes && !likesLoaded.current)
  const discoverTracks = discover?.status === 'ready' ? discover.data : []
  const followedIds = useMemo(
    () => following?.status === 'ready' && following.data.length ? new Set(following.data.map(user => user.id)) : null,
    [following],
  )
  const freshTracks = useMemo(
    () => fresh?.status === 'ready' ? freshReleasesForDisplay(fresh.data, followedIds, api.preview) : [],
    [fresh, followedIds],
  )
  const backendHistory = history?.status === 'ready' ? history.data : []
  const historyTracks = useMemo(
    () => [...new Map([...recentPlays.map(entry => entry.track), ...backendHistory].map(track => [track.id, track])).values()],
    [recentPlays, backendHistory],
  )
  const collectionLists = playlists?.status === 'ready' ? playlists.data : []
  const ownCollectionLists = ownPlaylists?.status === 'ready' ? ownPlaylists.data : []
  const isAlbum = (item: Playlist) =>
    !!(item.is_album || item.playlist_type?.toLowerCase() === 'album' || item.set_type?.toLowerCase() === 'album')
  const likedPlaylists = collectionLists.filter(item => !isAlbum(item))
  const albumLists = [...new Map([...collectionLists, ...ownCollectionLists].filter(isAlbum).map(item => [item.id, item])).values()]
  const followedArtists = following?.status === 'ready' ? following.data : []

  const unheardReleases = useMemo(
    () => freshTracks.filter(item => !seenReleaseIds.includes(item.id)),
    [freshTracks, seenReleaseIds],
  )

  // Filter muted artists out of wave suggestions.
  const keepCandidate = (track: Track) => {
    if (hideLiked && likedIdSet.has(track.id)) return false
    if (selectedGenre && !(track.genre || '').toLocaleLowerCase().includes(selectedGenre.toLocaleLowerCase())) {
      return false
    }
    if (selectedLanguage !== 'all' && trackLanguage(track) !== selectedLanguage) return false
    if (mutedArtists.length && useSuperlikes.getState().isArtistMuted(track)) return false
    return true
  }

  // Show the real queue while My Wave is active, otherwise keep real wave
  // recommendations visible even when playback came from a like, playlist or album.
  const waveEntries = useMemo(() => {
    const queueEntries = (() => {
      if (!player?.waveActive || !player.queue.length) return []
      const start = Math.max(0, player.current ?? 0)
      const entries = player.queue.slice(start).map((track, offset) => ({
        track,
        queueIndex: start + offset,
        previewIndex: -1,
        key: `queue-${start + offset}-${track.id}`,
      }))
      return entries.filter((entry, index) => entries.findIndex(other => other.track.id === entry.track.id) === index)
    })()
    const pool = queueEntries.length
      ? queueEntries
      : previewTracks.map((track, index) => ({
          track,
          queueIndex: -1,
          previewIndex: index,
          key: `preview-${track.id}`,
        }))
    if (!pool.length) return []
    const filtersActive = hideLiked || !!selectedGenre || selectedLanguage !== 'all'
    const filtered = pool.filter((entry, index) => index === 0 || keepCandidate(entry.track))
    return (filtersActive ? filtered : (filtered.length ? filtered : pool)).slice(0, 5)
  }, [
    player?.waveActive, player?.queue, player?.current, previewTracks,
    likedIdSet, hideLiked, selectedGenre, selectedLanguage, mutedArtists,
  ])
  const waveList = useMemo(() => waveEntries.map(entry => entry.track), [waveEntries])

  const upNextTracks = useMemo(() => {
    if (!player?.queue.length) return []
    const after = player.current != null ? player.queue.slice(player.current + 1) : player.queue
    if (after.length >= 3) return after.slice(0, 3)
    const fallback = waveList.filter(item => item.id !== currentTrack?.id && !after.some(q => q.id === item.id))
    return [...after, ...fallback].slice(0, 3)
  }, [player?.queue, player?.current, waveList, currentTrack?.id])

  const action = async (name: string, value?: number, index?: number, target?: number) => {
    await api.transport(name, value, index, target)
    await refetchPlayer()
  }

  const waveSeeds = () => superlikes.length
    ? [...superlikes.map(s => s.track), ...superlikes.map(s => s.track), ...likedTracks]
    : likedTracks.length
      ? likedTracks
      : discoverTracks
  const waveFilters = useMemo(() => ({
    genre: selectedGenre || undefined,
    language: selectedLanguage,
    hideLiked,
  }), [selectedGenre, selectedLanguage, hideLiked])

  const refreshWave = async () => {
    const seeds = waveSeeds()
    if (waveBusy) return
    if (!seeds.length) {
      setWaveError(t('Лайкни несколько треков, чтобы собрать волну.', 'Like a few tracks to start My Wave.'))
      return
    }
    setWaveBusy(true)
    setWaveError('')
    try {
      await api.myWave(seeds, waveVariation.current++, waveFilters)
      await queryClient.invalidateQueries({ queryKey: ['player'] })
    } catch (cause) {
      setWaveError(String(cause))
    } finally {
      setWaveBusy(false)
    }
  }

  const loadWavePreview = async () => {
    const seeds = waveSeeds()
    if (waveBusy) return
    if (!seeds.length) return
    setWaveBusy(true)
    setWaveError('')
    try {
      const tracks = await api.wavePreview(seeds, waveVariation.current++, waveFilters)
      setPreviewTracks(tracks)
    } catch (cause) {
      setWaveError(String(cause))
    } finally {
      setWaveBusy(false)
    }
  }

  const refreshVisibleWave = () => {
    if (player?.waveActive) void refreshWave()
    else void loadWavePreview()
  }

  useEffect(() => {
    if (player?.waveActive || previewTracks.length || waveBusy) return
    if (likedTracks.length || discoverTracks.length || freshTracks.length) void loadWavePreview()
  }, [player?.waveActive, previewTracks.length, waveBusy, likedTracks.length, discoverTracks.length, freshTracks.length])

  useEffect(() => {
    if (!settings?.wave_mode || settings.wave_mode === 'NoRepeats') return
    lastWaveMode.current = settings.wave_mode
  }, [settings?.wave_mode])

  const switchVibe = async (next: VibeTab) => {
    const modeMap: Record<VibeTab, Settings['wave_mode']> = {
      same: 'Balanced',
      deeper: 'Discover',
      nearby: 'Mood',
    }
    try {
      await api.setSetting('wave_mode', modeMap[next])
      await queryClient.invalidateQueries({ queryKey: ['settings'] })
    } catch (cause) {
      setWaveError(String(cause))
    }
  }

  const toggleFreshMode = async () => {
    const isFresh = settings?.wave_mode === 'NoRepeats'
    try {
      await api.setSetting('wave_mode', isFresh ? lastWaveMode.current : 'NoRepeats')
      await queryClient.invalidateQueries({ queryKey: ['settings'] })
    } catch (cause) {
      setWaveError(String(cause))
    }
  }

  const toggleHideLiked = () => {
    const next = !hideLiked
    setHideLiked(next)
    localStorage.setItem('veirune:wave-hide-liked', String(next))
  }

  const chooseGenre = (genre: string) => {
    setSelectedGenre(genre)
    localStorage.setItem('veirune:wave-genre', genre)
    setGenrePopover(false)
  }

  const chooseLanguage = (language: WaveLanguage) => {
    setSelectedLanguage(language)
    localStorage.setItem('veirune:wave-language', language)
    setLanguagePopover(false)
  }

  const chooseMood = async (mood: Settings['wave_mood']) => {
    setMoodPopover(false)
    try {
      await api.setSetting('wave_mode', 'Mood')
      await api.setSetting('wave_mood', mood)
      await queryClient.invalidateQueries({ queryKey: ['settings'] })
    } catch (cause) {
      setWaveError(String(cause))
    }
  }

  const applyLikedLocally = (track: Track, liked: boolean) => {
    const next = liked
      ? [track, ...lastReadyLikes.current.filter(item => item.id !== track.id)]
      : lastReadyLikes.current.filter(item => item.id !== track.id)
    lastReadyLikes.current = next
    likesLoaded.current = true
    queryClient.setQueryData<Data<Track[]>>(['tracks', 'likes', undefined, undefined], () => ({ status: 'ready', data: next }))
  }

  const toggleLikeCurrent = async () => {
    if (!currentTrack) return
    const liked = !likedIdSet.has(currentTrack.id)
    try {
      await api.setLiked(currentTrack.id, liked, currentTrack.title)
      applyLikedLocally(currentTrack, liked)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['settings'] }),
        queryClient.invalidateQueries({ queryKey: ['tracks', 'likes'] }),
      ])
    } catch (cause) {
      setWaveError(String(cause))
    }
  }

  const toggleSuperlikeCurrent = async () => {
    if (!currentTrack) return
    const added = useSuperlikes.getState().toggleSuperlike(currentTrack)
    if (added && !likedIdSet.has(currentTrack.id)) {
      try {
        await api.setLiked(currentTrack.id, true, currentTrack.title)
        applyLikedLocally(currentTrack, true)
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['settings'] }),
          queryClient.invalidateQueries({ queryKey: ['tracks', 'likes'] }),
        ])
      } catch {
        /* Local superlike remains saved. */
      }
    }
  }

  const chooseShelfTab = (next: ShelfTab) => {
    setShelfTab(next)
    localStorage.setItem('veirune:home-shelf-tab', next)
  }

  const toggleMute = () => {
    const current = player?.volume ?? 0.8
    const next = current > 0 ? 0 : (lastAudibleVolume.current || 0.8)
    void action('volume', next)
  }

  const profile = settings?.memory_profile || 'Balanced'
  const heroArt = currentTrack ? artworkForSize(currentTrack, 'hero', profile) : undefined
  const totalMs = Math.max(
    1,
    player?.durationMs || currentTrack?.full_duration_ms || currentTrack?.duration || 1,
  )
  const volumePercent = Math.round((player?.volume ?? 0.8) * 100)
  const isCurrentLiked = !!currentTrack && likedIdSet.has(currentTrack.id)
  const isCurrentSuperliked = !!currentTrack && superlikes.some(entry => entry.track.id === currentTrack.id)
  const hue = currentTrack ? (currentTrack.id * 47) % 360 : 18

  return (
    <div className="v-home">
      {/* Subtle reactive aura — disabled when the user has a custom wallpaper. */}
      {!settings?.background_image && (
        <div
          className="v-home-aura"
          aria-hidden="true"
          style={{ '--home-hue': hue } as React.CSSProperties}
        >
          {heroArt && profile !== 'Eco' && <RemoteImage src={heroArt} pixels={200} alt="" />}
        </div>
      )}

      {/* Main 3-Column Wave & Player Stage */}
      <section className="v-home-stage">
        {/* Left: Wave column */}
        <div className="v-wave-pane">
          <div className="v-wave-head">
            <h2>{t('Волна', 'Wave')}</h2>
            <div className="v-wave-tabs" role="tablist" aria-label={t('Режим волны', 'Wave mode')}>
              {(
                [
                  ['same', t('Тот же вайб', 'Same vibe')],
                  ['deeper', t('Глубже', 'Deeper')],
                  ['nearby', t('Близкие миры', 'Nearby')],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={vibeTab === id}
                  className={vibeTab === id ? 'active' : ''}
                  onClick={() => void switchVibe(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="v-wave-refresh"
              disabled={waveBusy}
              title={t('Обновить волну', 'Refresh wave')}
              aria-label={t('Обновить волну', 'Refresh wave')}
              onClick={refreshVisibleWave}
            >
              <RefreshCw size={13} className={waveBusy ? 'spin' : ''} />
            </button>
          </div>

          <div className="v-wave-list">
            {waveEntries.map(entry => {
              const track = entry.track
              const active = currentTrack?.id === track.id
              const artUrl = artworkForSize(track, 'row', profile)
              return (
                <div
                  key={entry.key}
                  className={`v-mini-track ${active ? 'is-active' : ''}`}
                  onClick={() => {
                    if (entry.queueIndex >= 0) void action('skip_to', undefined, entry.queueIndex)
                    else void api.play(previewTracks, entry.previewIndex, true).then(() => queryClient.invalidateQueries({ queryKey: ['player'] }))
                  }}
                  onContextMenu={event => openTrackContextMenu(track, event)}
                >
                  <span className="v-mini-track-art">
                    {artUrl ? <RemoteImage src={artUrl} pixels={200} alt="" /> : <Music2 size={15} />}
                  </span>
                  <span className="v-mini-track-meta">
                    <strong>{track.title}</strong>
                    <small>{artist(track)}</small>
                  </span>
                  <span className="v-mini-track-time">
                    {duration(track.full_duration_ms || track.duration)}
                  </span>
                  <TrackActionMenu track={track} english={english} size={15} />
                </div>
              )
            })}
            {!waveList.length && (
              <div className="v-wave-empty">
                <Disc3 size={22} />
                <p>{t('Лайкни треки или запусти волну, чтобы подобрать поток.', 'Like a few tracks or start Wave to build your stream.')}</p>
              </div>
            )}
          </div>
          {lyricLines.length > 0 && lyricIndex >= 0 && (
            <div className="v-deck-lyric-side">
              <span className="v-deck-lyric-label">{t('Сейчас', 'Now')}</span>
              <KaraokeLine
                text={lyricLines[lyricIndex].text}
                progress={((player?.positionMs || 0) - lyricLines[lyricIndex].time) / Math.max(1, (lyricLines[lyricIndex + 1]?.time ?? lyricLines[lyricIndex].time + 4000) - lyricLines[lyricIndex].time)}
              />
            </div>
          )}
        </div>

        {/* Center: Hero Player */}
        <div className="v-center-deck">
          {currentTrack ? (
            <>
              <span className="v-deck-status">
                {player?.loading
                  ? t('Загрузка…', 'Loading…')
                  : player?.isPlaying
                    ? t('Сейчас играет', 'Now playing')
                    : t('На паузе', 'Paused')}
                {player?.waveActive ? ` · ${t('Моя волна', 'My Wave')}` : ''}
              </span>

              <div className="v-deck-artists">
                <ArtistCredits track={currentTrack} className="v-deck-artist-link" english={english} />
              </div>

              <button
                type="button"
                className="v-deck-cover"
                aria-label={player?.isPlaying ? t('Пауза', 'Pause') : t('Слушать', 'Play')}
                onClick={() => void action('toggle')}
                onContextMenu={event => openTrackContextMenu(currentTrack, event)}
              >
                {heroArt ? (
                  <RemoteImage src={heroArt} pixels={500} alt={currentTrack.title} loading="eager" />
                ) : (
                  <Music2 size={64} strokeWidth={1.3} />
                )}
                <span className="v-deck-cover-overlay" aria-hidden="true">
                  {player?.isPlaying ? <Pause size={30} fill="currentColor" /> : <Play size={30} fill="currentColor" />}
                </span>
              </button>

              <div
                className="v-deck-title-row"
                onContextMenu={event => openTrackContextMenu(currentTrack, event)}
              >
                <button
                  type="button"
                  className="v-deck-title"
                  onClick={() => useApp.getState().openTrack(currentTrack.id, currentTrack.title)}
                >
                  {currentTrack.title}
                </button>
                <TrackActionMenu track={currentTrack} english={english} size={18} />
                <button
                  type="button"
                  className={`icon-button v-deck-queue-btn ${queueOpen ? 'on' : ''}`}
                  aria-label={t('Очередь', 'Queue')}
                  title={t('Очередь', 'Queue')}
                  onClick={() => setQueueOpen(!queueOpen)}
                >
                  <ListMusic size={17} />
                </button>
              </div>

              <div className="v-deck-wave-row">
                <div className="v-deck-flank">
                  <button
                    type="button"
                    className={`v-round-btn ${isCurrentLiked ? 'is-liked' : ''}`}
                    title={isCurrentLiked ? t('Убрать лайк', 'Unlike') : t('Лайкнуть', 'Like')}
                    aria-label={isCurrentLiked ? t('Убрать лайк', 'Unlike') : t('Лайкнуть', 'Like')}
                    onClick={() => void toggleLikeCurrent()}
                  >
                    <Heart size={16} fill={isCurrentLiked ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    type="button"
                    className="v-round-btn"
                    title={t('Звук и эквалайзер', 'Sound & Equalizer')}
                    aria-label={t('Звук и эквалайзер', 'Sound & Equalizer')}
                    onClick={onOpenSound}
                  >
                    <SlidersHorizontal size={16} />
                  </button>
                </div>

                <WaveformBar
                  track={currentTrack}
                  plain={settings?.seek_style === 'line'}
                  positionMs={player?.positionMs || 0}
                  durationMs={totalMs}
                  showCenterTime
                  barCount={64}
                  label={t('Перемотать трек', 'Seek track')}
                  onSeek={ms => void action('seek', ms)}
                />

                <div className="v-deck-flank">
                  <button
                    type="button"
                    className={`v-round-btn ${isCurrentSuperliked ? 'is-superliked' : ''}`}
                    title={isCurrentSuperliked ? t('Убрать суперлайк', 'Remove superlike') : t('Суперлайк', 'Superlike')}
                    aria-label={t('Суперлайк', 'Superlike')}
                    onClick={() => void toggleSuperlikeCurrent()}
                  >
                    <Sparkles size={16} />
                  </button>
                  <button
                    type="button"
                    className={`v-round-btn ${lyricsOpen ? 'is-active' : ''}`}
                    title={t('Текст песни', 'Lyrics')}
                    aria-label={t('Текст песни', 'Lyrics')}
                    onClick={onOpenNowPlaying}
                  >
                    <MicVocal size={16} />
                  </button>
                  <VolumeControl
                    percent={volumePercent}
                    english={english}
                    onPreview={percent => { void api.transport('volume', percent / 100) }}
                    onCommit={percent => { void action('volume', percent / 100) }}
                    onToggleMute={toggleMute}
                  />
                </div>
              </div>

              <Transport layout="deck">
                <button
                  type="button"
                  className={`icon-button ${player?.shuffle ? 'on' : ''}`}
                  aria-label={t('Перемешать', 'Shuffle')}
                  onClick={() => void action('shuffle')}
                >
                  <Shuffle size={17} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('Предыдущий трек', 'Previous')}
                  onClick={() => void action('previous')}
                >
                  <SkipBack size={20} fill="currentColor" />
                </button>
                <button
                  type="button"
                  className="v-deck-play"
                  aria-label={player?.isPlaying ? t('Пауза', 'Pause') : t('Играть', 'Play')}
                  onClick={() => void action('toggle')}
                >
                  {player?.loading ? (
                    <LoaderCircle className="spin" size={24} />
                  ) : player?.isPlaying ? (
                    <Pause size={24} fill="currentColor" />
                  ) : (
                    <Play size={24} fill="currentColor" style={{ marginLeft: 2 }} />
                  )}
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('Следующий трек', 'Next')}
                  onClick={() => void action('next')}
                >
                  <SkipForward size={20} fill="currentColor" />
                </button>
                <button
                  type="button"
                  className={`icon-button ${player?.repeat !== 'Off' ? 'on' : ''}`}
                  aria-label={t('Повтор', 'Repeat')}
                  onClick={() => void action('repeat')}
                >
                  <Repeat2 size={17} />
                  {player?.repeat === 'One' && <span className="v-repeat-dot">1</span>}
                </button>
              </Transport>
            </>
          ) : (
            <div className="v-deck-idle">
              <span className="page-kicker">VEIRUNE / {t('МОЯ ВОЛНА', 'MY WAVE')}</span>
              <WaveGreeting english={english} />
              <p>
                {t(
                  'Подбирает музыку по твоим лайкам, суперлайкам и настроению. Нажми, чтобы запустить поток.',
                  'Tuned to your likes, superlikes and mood. Press play to launch your flow.',
                )}
              </p>
              <button
                type="button"
                className="v-idle-play"
                disabled={waveBusy}
                onClick={() => void refreshWave()}
              >
                {waveBusy ? <LoaderCircle className="spin" size={18} /> : <Play size={18} fill="currentColor" />}
                <span>{waveBusy ? t('Собираем волну…', 'Tuning wave…') : t('Включить мою волну', 'Start My Wave')}</span>
              </button>
              {waveError && <p className="error-text">{waveError}</p>}
            </div>
          )}
        </div>

        {/* Right: Up next + Wave settings */}
        <aside className="v-aside-pane">
          <div className="v-aside-section">
            <div className="v-wave-head">
              <h2>{t('Далее', 'Up next')}</h2>
              {player && player.queue.length > 0 && (
                <button type="button" className="text-button" onClick={() => setQueueOpen(true)}>
                  {t('Очередь', 'Queue')}
                </button>
              )}
            </div>
            <div className="v-wave-list">
              {upNextTracks.map((track, idx) => {
                const queueIdx = player?.queue.findIndex(item => item.id === track.id) ?? -1
                const artUrl = artworkForSize(track, 'row', profile)
                return (
                  <div
                    key={`${track.id}-${idx}`}
                    className="v-mini-track"
                    onContextMenu={event => openTrackContextMenu(track, event)}
                    onClick={() => {
                      if (queueIdx >= 0) void action('skip_to', undefined, queueIdx)
                      else void api.play(upNextTracks, idx, true).then(() => queryClient.invalidateQueries({ queryKey: ['player'] }))
                    }}
                  >
                    <span className="v-mini-track-art">
                      {artUrl ? <RemoteImage src={artUrl} pixels={200} alt="" /> : <Music2 size={15} />}
                    </span>
                    <span className="v-mini-track-meta">
                      <strong>{track.title}</strong>
                      <small>{artist(track)}</small>
                    </span>
                    <span className="v-mini-track-time">
                      {duration(track.full_duration_ms || track.duration)}
                    </span>
                    <TrackActionMenu track={track} english={english} size={15} />
                  </div>
                )
              })}
            </div>
          </div>

          {/* Wave Settings Card */}
          <div className="v-wave-settings">
            <div className="v-wave-settings-head">
              <span className="v-wave-settings-icon">
                <SlidersHorizontal size={13} />
              </span>
              <strong>{t('Настройки волны', 'Wave settings')}</strong>
              <button
                type="button"
                className="v-wave-settings-refresh"
                disabled={waveBusy}
                title={t('Обновить волну', 'Refresh wave')}
                aria-label={t('Обновить волну', 'Refresh wave')}
                onClick={refreshVisibleWave}
              >
                <RefreshCw size={13} className={waveBusy ? 'spin' : ''} />
              </button>
            </div>
            <div className="v-wave-pills">
              <button
                type="button"
                className={`v-wave-pill ${settings?.wave_mode === 'NoRepeats' ? 'is-on' : ''}`}
                onClick={() => void toggleFreshMode()}
              >
                <span className="v-pill-dot" />
                <span>{t('Свежак', 'Fresh')}</span>
                <span className={`v-switch ${settings?.wave_mode === 'NoRepeats' ? 'on' : ''}`} />
              </button>

              <button
                type="button"
                className={`v-wave-pill ${hideLiked ? 'is-on' : ''}`}
                onClick={toggleHideLiked}
              >
                <Heart size={12} />
                <span>{t('Скрыть лайки', 'Hide likes')}</span>
                <span className={`v-switch ${hideLiked ? 'on' : ''}`} />
              </button>

              <div className="v-pill-menu-wrap">
                <button
                  type="button"
                  className={`v-wave-pill ${selectedGenre ? 'is-on' : ''}`}
                  onClick={() => {
                    setGenrePopover(v => !v)
                    setMoodPopover(false)
                    setLanguagePopover(false)
                  }}
                >
                  <Disc3 size={12} />
                  <span>{selectedGenre || t('Все жанры', 'All genres')}</span>
                </button>
                {genrePopover && (
                  <div className="v-pill-popover">
                    <button
                      type="button"
                      className={!selectedGenre ? 'active' : ''}
                      onClick={() => chooseGenre('')}
                    >
                      {t('Все жанры', 'All genres')}
                    </button>
                    {musicGenres.map(g => (
                      <button
                        key={g}
                        type="button"
                        className={selectedGenre === g ? 'active' : ''}
                        onClick={() => chooseGenre(g)}
                      >
                        {g}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="v-pill-menu-wrap">
                <button
                  type="button"
                  className={`v-wave-pill ${selectedLanguage !== 'all' ? 'is-on' : ''}`}
                  onClick={() => {
                    setLanguagePopover(v => !v)
                    setGenrePopover(false)
                    setMoodPopover(false)
                  }}
                >
                  <span className="v-pill-lang">文</span>
                  <span>
                    {selectedLanguage === 'all'
                      ? t('Все языки', 'All languages')
                      : selectedLanguage === 'ru'
                        ? t('Русский', 'Russian')
                        : selectedLanguage === 'en'
                          ? t('Английский', 'English')
                          : t('Другие', 'Other')}
                  </span>
                </button>
                {languagePopover && (
                  <div className="v-pill-popover">
                    {(
                      [
                        ['all', t('Все языки', 'All languages')],
                        ['ru', t('Русский', 'Russian')],
                        ['en', t('Английский', 'English')],
                        ['other', t('Другие', 'Other')],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={selectedLanguage === id ? 'active' : ''}
                        onClick={() => chooseLanguage(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="v-pill-menu-wrap">
                <button
                  type="button"
                  className={`v-wave-pill ${settings?.wave_mode === 'Mood' ? 'is-on' : ''}`}
                  onClick={() => {
                    setMoodPopover(v => !v)
                    setGenrePopover(false)
                    setLanguagePopover(false)
                  }}
                >
                  <Sparkles size={12} />
                  <span>
                    {settings?.wave_mode === 'Mood'
                      ? WAVE_MOODS.find(m => m.id === settings.wave_mood)?.[english ? 'en' : 'ru'] || t('Вайб', 'Vibe')
                      : t('Вайб', 'Vibe')}
                  </span>
                </button>
                {moodPopover && (
                  <div className="v-pill-popover">
                    {WAVE_MOODS.map(m => (
                      <button
                        key={m.id}
                        type="button"
                        className={settings?.wave_mode === 'Mood' && settings?.wave_mood === m.id ? 'active' : ''}
                        onClick={() => void chooseMood(m.id)}
                      >
                        {english ? m.en : m.ru}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
          {lyricLines.length > 0 && lyricLines[lyricIndex + 1] && (
            <div className="v-deck-lyric-side v-deck-lyric-next">
              <span className="v-deck-lyric-label">{t('Дальше', 'Next')}</span>
              <KaraokeLine text={lyricLines[lyricIndex + 1].text} progress={0} />
            </div>
          )}
        </aside>
      </section>

      {/* Bottom Shelf */}
      <section className="v-home-shelf" aria-label={t('Быстрая коллекция', 'Quick collection')}>
        <div className="v-shelf-bar">
          <div className="v-shelf-tabs" role="tablist">
            {(
              [
                ['liked', t('Любимые треки', 'Liked tracks'), 0],
                ['superliked', t('Суперлайки', 'Superlikes'), superlikes.length],
                ['releases', t('Новые релизы', 'New releases'), unheardReleases.length],
                ['live', t('Сейчас слушают', 'Listening now'), 0],
                ['artists', t('Артисты', 'Artists'), 0],
                ['playlists', t('Любимые плейлисты', 'Liked playlists'), 0],
                ['albums', t('Альбомы', 'Albums'), albumLists.length],
                ['history', t('История', 'History'), 0],
              ] as const
            ).map(([id, label, count]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={shelfTab === id}
                className={`v-shelf-tab ${shelfTab === id ? 'active' : ''}`}
                onClick={() => chooseShelfTab(id)}
              >
                <span>{label}</span>
                {id === 'releases' && count > 0 && <b className="v-tab-badge">{count > 99 ? '99+' : count}</b>}
                {id === 'superliked' && count > 0 && <small className="v-tab-count">{count}</small>}
                {id === 'albums' && count > 0 && <small className="v-tab-count">{count}</small>}
              </button>
            ))}
          </div>

          {shelfTab === 'releases' && freshTracks.length > 0 && (
            <div className="v-shelf-actions">
              <button
                type="button"
                className="v-shelf-action-btn"
                onClick={() =>
                  void api.play(freshTracks, 0).then(() => queryClient.invalidateQueries({ queryKey: ['player'] }))
                }
              >
                <Play size={13} fill="currentColor" />
                <span>{t('Слушать все', 'Play all')}</span>
              </button>
              {unheardReleases.length > 0 && (
                <button
                  type="button"
                  className="v-shelf-action-btn"
                  onClick={() => useSuperlikes.getState().markReleasesHeard(freshTracks.map(item => item.id))}
                >
                  <CheckCheck size={14} />
                </button>
              )}
            </div>
          )}
        </div>

        <ShelfStrip
          tab={shelfTab}
          english={english}
          likedTracks={likedTracks}
          superlikedTracks={superlikes.map(s => s.track)}
          freshTracks={freshTracks}
          artists={followedArtists}
          playlists={likedPlaylists}
          albums={albumLists}
          historyTracks={historyTracks}
          likedIdSet={likedIdSet}
          superlikedIdSet={new Set(superlikes.map(s => s.track.id))}
          likedLoading={likedLoading}
        />
      </section>

    </div>
  )
}

function ShelfStrip({
  tab,
  english,
  likedTracks,
  superlikedTracks,
  freshTracks,
  artists,
  playlists,
  albums,
  historyTracks,
  likedIdSet,
  superlikedIdSet,
  likedLoading,
}: {
  tab: ShelfTab
  english: boolean
  likedTracks: Track[]
  superlikedTracks: Track[]
  freshTracks: Track[]
  artists: User[]
  playlists: Playlist[]
  albums: Playlist[]
  historyTracks: Track[]
  likedIdSet: Set<number>
  superlikedIdSet: Set<number>
  likedLoading: boolean
}) {
  const t = (ru: string, en: string) => (english ? en : ru)
  const queryClient = useQueryClient()

  const renderTrackStrip = (items: Track[], emptyText: string) => {
    if (!items.length) return <p className="v-shelf-empty">{emptyText}</p>
    return (
      <Rail className="v-shelf-strip" english={english}>
        {items.map((track, idx) => {
          const isLiked = likedIdSet.has(track.id)
          const isSuper = superlikedIdSet.has(track.id)
          return (
            <article
              key={track.id}
              className="v-shelf-card"
              onContextMenu={event => openTrackContextMenu(track, event)}
            >
              <div
                className="v-shelf-card-art"
                onClick={() =>
                  void api.play(items, idx).then(() => queryClient.invalidateQueries({ queryKey: ['player'] }))
                }
              >
                <Artwork item={track} size="card" />
                {(isSuper || isLiked) && (
                  <span className={`v-card-heart ${isSuper ? 'is-super' : ''}`}>
                    {isSuper ? <Sparkles size={11} /> : <Heart size={11} fill="currentColor" />}
                  </span>
                )}
                <span className="v-card-play">
                  <Play size={16} fill="currentColor" />
                </span>
              </div>
              <div className="v-shelf-card-foot">
                <button
                  type="button"
                  className="v-shelf-card-title"
                  onClick={() => useApp.getState().openTrack(track.id, track.title)}
                >
                  {track.title}
                </button>
                <TrackActionMenu track={track} english={english} size={14} />
              </div>
              {track.user?.id ? (
                <button
                  type="button"
                  className="v-shelf-card-artist"
                  onClick={event => {
                    event.stopPropagation()
                    useApp.getState().openArtist(track.user!.id, track.user!.username)
                  }}
                >
                  {artist(track)}
                </button>
              ) : (
                <small>{artist(track)}</small>
              )}
            </article>
          )
        })}
      </Rail>
    )
  }

  if (tab === 'live') return <LiveShelf english={english}/>
  if (tab === 'liked') {
    if (likedLoading && !likedTracks.length) return <p className="v-shelf-empty"><LoaderCircle size={15} className="spin" /> {t('Загружаем любимые треки…', 'Loading liked tracks…')}</p>
    return renderTrackStrip(likedTracks, t('Лайкнутых треков пока нет', 'No liked tracks yet'))
  }
  if (tab === 'superliked') {
    return renderTrackStrip(
      superlikedTracks,
      t('Поставь суперлайк треку — он появится здесь и будет чаще звучать в Волне.', 'Superlike a track to see it here and hear it more often in Wave.'),
    )
  }
  if (tab === 'releases') {
    return renderTrackStrip(freshTracks, t('Свежих релизов от подписок пока нет', 'No fresh releases from artists you follow yet'))
  }
  if (tab === 'history') {
    return renderTrackStrip(historyTracks, t('История прослушиваний пуста', 'Listening history is empty'))
  }
  if (tab === 'artists') {
    if (!artists.length) return <p className="v-shelf-empty">{t('Подписок пока нет', 'No followed artists yet')}</p>
    return (
      <Rail className="v-shelf-strip" english={english}>
        {artists.map(user => (
          <button
            key={user.id}
            type="button"
            className="v-shelf-artist"
            onClick={() => useApp.getState().openArtist(user.id, user.username)}
          >
            <span className="v-shelf-artist-avatar">
              {user.avatar_url ? (
                <RemoteImage src={soundcloudImageAt(user.avatar_url, 200)} pixels={200} alt="" loading="lazy" />
              ) : (
                user.username.slice(0, 1).toUpperCase()
              )}
            </span>
            <strong>{user.username}</strong>
          </button>
        ))}
      </Rail>
    )
  }

  const renderCollectionStrip = (items: Playlist[], emptyText: string, kindLabel: string) => {
    if (!items.length) return <p className="v-shelf-empty">{emptyText}</p>
    return (
      <Rail className="v-shelf-strip" english={english}>
        {items.map(list => (
          <article key={list.id} className="v-shelf-card">
            <button
              type="button"
              className="v-shelf-card-open"
              onClick={() => useApp.getState().openPlaylist(list.id, list.title)}
            >
              <div className="v-shelf-card-art">
                <Artwork item={list} size="card" />
                {list.track_count != null && <span className="v-card-count">{list.track_count}</span>}
              </div>
              <strong className="v-shelf-card-title">{list.title}</strong>
            </button>
            <CollectionPlay list={list} english={english}/>
            {list.user?.id ? (
              <button
                type="button"
                className="v-shelf-card-artist"
                onClick={() => useApp.getState().openArtist(list.user!.id, list.user!.username)}
              >
                {list.user.username}
              </button>
            ) : (
              <small>{kindLabel}</small>
            )}
          </article>
        ))}
      </Rail>
    )
  }

  if (tab === 'albums') {
    return renderCollectionStrip(albums, t('Альбомов пока нет', 'No albums yet'), t('Альбом', 'Album'))
  }

  return renderCollectionStrip(playlists, t('Любимых плейлистов пока нет', 'No liked playlists yet'), t('Плейлист', 'Playlist'))
}
