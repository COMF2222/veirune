import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AudioLines, Check, Gift, Pause, Play, UsersRound, X } from 'lucide-react'
import { api } from './api'
import { Artwork } from './Artwork'
import { artist, type PlayerState, type Track } from './types'
import { useApp } from './store'
import {
  sampleListen,
  basicStyle,
  type NameStyle,
  type ListenState,
  type PublicStyle,
  type StudioState,
} from './studioTypes'
import './studio.css'

export const studio = <T,>(op: string, fields: Record<string, unknown> = {}) =>
  api.community<T>('studio', { ...fields, op })
type Context = { profile?: StudioState; name: string; refresh: (data: StudioState) => void; failed: boolean }
const Studio = createContext<Context>({ name: '', refresh: () => {}, failed: false })
export const useStudio = () => useContext(Studio)

export function StudioProvider({ children, id, name }: { children: ReactNode; id: number; name: string }) {
  const client = useQueryClient()
  const profile = useQuery({
    queryKey: ['studio', id],
    queryFn: () => studio<StudioState>('profile', { owner: id }),
    retry: false,
    enabled: !!id,
    staleTime: 45_000,
    refetchInterval: 90_000,
    refetchOnWindowFocus: true,
  })
  const value = useMemo(
    () => ({
      profile: profile.data?.id === id ? profile.data : undefined,
      name,
      failed: !id || profile.isError || (!!profile.data && profile.data.id !== id),
      refresh: (data: StudioState) => {
        if (data.id !== id) return
        client.setQueryData(['studio', id], data)
        if (profile.data?.visible !== data.visible) void client.invalidateQueries({ queryKey: ['listening-now', id] })
      },
    }),
    [profile.data, profile.isError, id, client, name],
  )
  return (
    <Studio.Provider value={value}>
      {value.profile && <ListenReporter key={id} owner={id} visible={value.profile.visible} />}
      {children}
    </Studio.Provider>
  )
}

function ListenReporter({ visible, owner }: { visible: boolean; owner: number }) {
  const client = useQueryClient()
  const progress = useRef<ListenState>({})
  useEffect(() => {
    let lastId = 0,
      lastBeat = 0
    let sending = false,
      disposed = false
    let pending: number | undefined
    // Keep pause and track changes ordered if the first metadata lookup is slow.
    const report = async (id: number) => {
      pending = id
      if (sending) return
      sending = true
      try {
        while (!disposed && pending !== undefined) {
          const trackId = pending
          pending = undefined
          await studio('presence', { owner, trackId }).catch(() => {})
        }
      } finally {
        sending = false
      }
    }
    const read = () => {
      const player = client.getQueryData<PlayerState>(['player'])
      const track = player && player.current != null ? player.queue[player.current] : null
      const playing = !!(track && player?.isPlaying && !player.loading)
      const now = performance.now()
      const id = playing ? track.id : 0
      if (visible && (id !== lastId || (id && now - lastBeat > 25000))) {
        lastId = id
        lastBeat = now
        void report(id)
      }
      if (!track || !player || player.previewFallback) {
        progress.current = {}
        return
      }
      if (!playing) {
        const last = progress.current.current
        if (last) last.stamp = now
        return
      }
      const duration = Math.max(player.durationMs, track.full_duration_ms || track.duration || 0)
      const completed = sampleListen(progress.current, {
        key: `${player.current}:${id}`,
        id,
        position: player.positionMs,
        duration,
        stamp: now,
        speed: player.playbackSpeed || 1,
        handoff: player.handoff,
      })
      for (const entry of completed) void studio('finish', { owner, ...entry }).catch(() => {})
    }
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'success' && event.query.queryKey[0] === 'player') read()
    })
    read()
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [client, visible, owner])
  return null
}

const tagNames: Record<string, string> = { frost: '❄ Frost', polar: 'Polar Night', xmas26: '✧ Xmas 26', lofi: 'Lo-Fi' }
const colors = ['#7dd3fc', '#c4b5fd', '#fda4af', '#5eead4', '#fbbf24', '#a3e635']
const fonts = {
  system: 'inherit',
  mono: 'ui-monospace, monospace',
  serif: 'Georgia, serif',
  rounded: '"Arial Rounded MT Bold", "Trebuchet MS", sans-serif',
}
function paint(style: NameStyle): CSSProperties {
  const color = style.from || style.to
  return {
    fontFamily: fonts[style.font],
    color: color || 'inherit',
    ...(style.from && style.to && style.from !== style.to
      ? {
          backgroundImage: `linear-gradient(110deg,${style.from},${style.to})`,
          backgroundClip: 'text',
          WebkitTextFillColor: 'transparent',
        }
      : {}),
    filter: style.neon ? `drop-shadow(0 0 5px ${color || 'currentColor'})` : undefined,
  }
}
function Tag({ id, custom }: { id: string; custom?: PublicStyle['custom'] }) {
  const color = colors[Array.from(id).reduce((n, c) => n + c.charCodeAt(0), 0) % colors.length]
  return (
    <span className={`vr-tag tag-${id}`} style={{ '--tag-color': custom?.from || color } as CSSProperties}>
      <span style={custom ? paint(custom) : undefined}>{custom?.label || tagNames[id] || id}</span>
    </span>
  )
}
function Painted({ style, name }: { style?: PublicStyle; name: string }) {
  if (!style) return <>{name}</>
  return (
    <span className="vr-nick">
      <span style={paint(style)}>{name}</span>
      {style.tag && <Tag id={style.tag} custom={style.tag === 'custom' ? style.custom : null} />}
    </span>
  )
}
export function StyledName({ id, name }: { id?: number; name: string }) {
  const { profile } = useStudio()
  return <Painted name={name} style={id ? profile?.people[id] : undefined} />
}

export function ProfileStudio({ english }: { english: boolean }) {
  const { profile, name, refresh, failed } = useStudio()
  const t = (ru: string, en: string) => (english ? en : ru)
  const [draft, setDraft] = useState<NameStyle>()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [filter, setFilter] = useState('all')
  const [label, setLabel] = useState('')
  if (!profile) return failed ? <p className="muted">{t('Студия временно недоступна', 'Studio unavailable')}</p> : null
  const style = draft || profile.style
  const change = (patch: Partial<NameStyle>) => {
    setDraft({ ...style, ...patch })
    setNote('')
  }
  const run = async (op: string, fields: Record<string, unknown> = {}) => {
    if (busy) return
    setBusy(true)
    setNote('')
    try {
      const next = await studio<StudioState>(op, { ...fields, owner: profile.id })
      refresh(next)
      const unlocked = next.inventory.find((id) => !profile.inventory.includes(id))
      if (op === 'save') setDraft(undefined)
      if (op === 'submit') setLabel('')
      setNote(unlocked ? t('Открыт тег ', 'Unlocked ') + (tagNames[unlocked] || unlocked) : t('Готово', 'Done'))
    } catch {
      setNote(t('Не удалось сохранить', 'Could not save'))
    } finally {
      setBusy(false)
    }
  }
  const tags = [...profile.tags, ...(profile.custom ? ['custom'] : [])]
  const customStyle = { ...style, tag: '' }
  return (
    <section className="settings-card vr-studio">
      <h3>{t('Стиль профиля', 'Profile studio')}</h3>
      <div className="vr-sample">
        <Painted name={name} style={{ ...style, custom: profile.custom }} />
      </div>
      <div className="vr-style-row">
        <select
          aria-label={t('Шрифт ника', 'Name font')}
          value={style.font}
          onChange={(e) => change({ font: e.target.value as NameStyle['font'] })}
        >
          <option value="system">{t('Системный', 'System')}</option>
          <option value="rounded">{t('Мягкий', 'Rounded')}</option>
          <option value="serif">Serif</option>
          <option value="mono">Mono</option>
        </select>
        {(['from', 'to'] as const).map((key, i) => (
          <label key={key}>
            {i ? t('Градиент', 'Gradient') : t('Цвет', 'Colour')}
            <input
              type="color"
              value={style[key] || (i ? '#86ddff' : '#b89bff')}
              onChange={(e) =>
                change({ [key]: e.target.value, ...(key === 'to' && !style.from ? { from: '#b89bff' } : {}) })
              }
            />
          </label>
        ))}
        <label>
          <input type="checkbox" checked={style.neon} onChange={(e) => change({ neon: e.target.checked })} />
          {t('Неон', 'Neon')}
        </label>
        <button className="text-button" onClick={() => setDraft(basicStyle)}>
          {t('Сбросить', 'Reset')}
        </button>
      </div>
      <div className="vr-split">
        <strong>
          {t('Теги', 'Tags')} · {profile.inventory.length}/{profile.tags.length}
        </strong>
        <select aria-label={t('Фильтр тегов', 'Tag filter')} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">{t('Все', 'All')}</option>
          <option value="mine">{t('Мои', 'Owned')}</option>
          <option value="locked">{t('Закрытые', 'Locked')}</option>
          <option value="winter">{t('Зимние', 'Winter')}</option>
        </select>
      </div>
      <div className="vr-tags">
        <button aria-pressed={!style.tag} onClick={() => change({ tag: '' })}>
          {t('Без тега', 'None')}
        </button>
        {tags.map((id) => {
          const mine = id === 'custom' || profile.inventory.includes(id)
          if (
            (filter === 'mine' && !mine) ||
            (filter === 'locked' && mine) ||
            (filter === 'winter' && !['frost', 'polar', 'xmas26'].includes(id))
          )
            return null
          return (
            <button key={id} disabled={!mine} aria-pressed={style.tag === id} onClick={() => change({ tag: id })}>
              <Tag id={id} custom={id === 'custom' ? profile.custom : null} />
            </button>
          )
        })}
      </div>
      <div className="vr-style-row">
        {profile.inventory.length < profile.tags.length && (
          <button className="secondary-button" disabled={busy} onClick={() => void run('case')}>
            <Gift size={15} />
            {t('Открыть кейс', 'Open case')}
          </button>
        )}
        <button className="primary-button" disabled={busy || !draft} onClick={() => void run('save', { style })}>
          {t('Сохранить стиль', 'Save style')}
        </button>
        <small role="status">{note}</small>
      </div>
      <details>
        <summary>
          {t('Свой тег', 'Custom tag')}
          {profile.pending && ' · ' + t('На проверке', 'Pending')}
        </summary>
        <div className="vr-style-row">
          <input
            placeholder={t('Название', 'Tag name')}
            maxLength={18}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
          />
          {label && <Tag id="custom" custom={{ ...customStyle, label }} />}
          <button
            className="secondary-button"
            disabled={busy || !/^[а-яёa-z0-9 _-]{2,18}$/i.test(label.trim())}
            onClick={() => void run('submit', { label, style: customStyle })}
          >
            {t('На модерацию', 'Submit for review')}
          </button>
        </div>
      </details>
      {profile.requests.map((row) => (
        <div key={row.id} className="vr-style-row">
          {row.username}
          <Tag id="custom" custom={row.request} />
          {[true, false].map((approve) => (
            <button
              key={String(approve)}
              className="icon-button"
              disabled={busy}
              aria-label={approve ? t('Одобрить', 'Approve') : t('Отклонить', 'Decline')}
              onClick={() => void run('moderate', { target: row.id, request: row.request, approve })}
            >
              {approve ? <Check size={16} /> : <X size={16} />}
            </button>
          ))}
        </div>
      ))}
      <label className="setting-row">
        <strong>{t('Показывать мою активность', 'Show my activity')}</strong>
        <input
          type="checkbox"
          disabled={busy}
          checked={profile.visible}
          onChange={(e) => void run('privacy', { visible: e.target.checked })}
        />
      </label>
    </section>
  )
}

type ChartRow = { track: Track; listeners: number; plays: number; isNew: boolean }
export function Chart({ english }: { english: boolean }) {
  const [days, setDays] = useState(1)
  const { profile, failed } = useStudio()
  const t = (ru: string, en: string) => (english ? en : ru)
  const client = useQueryClient()
  const { data, error } = useQuery({
    queryKey: ['top-chart', days, profile?.id],
    queryFn: () => studio<ChartRow[]>('chart', { days, owner: profile?.id }),
    enabled: !!profile,
    retry: false,
    staleTime: 60000,
  })
  const { data: player } = useQuery({
    queryKey: ['player'],
    queryFn: api.player,
    select: (state) => {
      const id = state.queue[state.current ?? -1]?.id || 0
      return state.isPlaying ? id : -id
    },
  })
  const [issue, setIssue] = useState(false)
  const play = async (index: number) => {
    if (!data) return
    setIssue(false)
    try {
      if (Math.abs(player || 0) === data[index].track.id) await api.transport('toggle')
      else
        await api.play(
          data.map((row) => row.track),
          index,
        )
      await client.invalidateQueries({ queryKey: ['player'] })
    } catch {
      setIssue(true)
    }
  }
  return (
    <section className="vr-chart">
      <div className="vr-split">
        <h2>{t('Топ-чарт Veirune', 'Veirune Top Chart')}</h2>
        <div className="settings-segmented">
          {[1, 7, 30].map((day) => (
            <button
              key={day}
              aria-pressed={days === day}
              className={days === day ? 'active' : ''}
              onClick={() => setDays(day)}
            >
              {day === 1 ? t('24 часа', '24 hours') : day + t(' дней', ' days')}
            </button>
          ))}
        </div>
      </div>
      {issue && <p role="alert">{t('Не удалось включить трек', 'Could not play track')}</p>}
      {failed || error ? (
        <p role="alert">{t('Чарт недоступен', 'Chart unavailable')}</p>
      ) : !data ? (
        <p>…</p>
      ) : !data.length ? (
        <p className="muted">{t('Пока нет полных прослушиваний', 'No completed plays yet')}</p>
      ) : (
        data.map(({ track, isNew, listeners, plays }, i) => (
          <div className="vr-chart-row" key={track.id}>
            <span>{i + 1}</span>
            <button
              className="vr-chart-cover"
              aria-label={(player === track.id ? t('Пауза', 'Pause') : t('Слушать', 'Play')) + ' ' + track.title}
              onClick={() => void play(i)}
            >
              <Artwork item={track} />
              {player === track.id ? <Pause size={15} /> : <Play size={15} />}
            </button>
            <div>
              <button onClick={() => useApp.getState().openTrack(track.id, track.title)}>{track.title}</button>
              <button
                disabled={!track.user}
                onClick={() => track.user && useApp.getState().openArtist(track.user.id, track.user.username)}
              >
                {artist(track)}
              </button>
            </div>
            {isNew ? <small>NEW</small> : <span />}
            <span title={t('Слушатели', 'Listeners')}>
              <UsersRound size={14} />
              {listeners}
            </span>
            <span title={t('Прослушивания', 'Plays')}>
              <AudioLines size={14} />
              {plays}
            </span>
          </div>
        ))
      )}
    </section>
  )
}

export function LiveShelf({ english }: { english: boolean }) {
  const { profile } = useStudio()
  const { data } = useQuery({
    queryKey: ['listening-now', profile?.id],
    queryFn: () => studio<{ id: number; username: string; track: Track }[]>('live', { owner: profile?.id }),
    enabled: !!profile,
    retry: false,
    refetchInterval: 25_000,
  })
  if (!data?.length)
    return <p className="muted">{english ? 'Nobody is sharing right now' : 'Сейчас никто не делится музыкой'}</p>
  return (
    <div className="vr-live">
      {data.map(({ id, username, track }) => (
        <article key={id}>
          <button onClick={() => useApp.getState().openTrack(track.id, track.title)}>
            <Artwork item={track} />
            <span>{track.title}</span>
          </button>
          <button onClick={() => useApp.getState().openArtist(id, username)}>
            <StyledName id={id} name={username} />
          </button>
        </article>
      ))}
    </div>
  )
}
