import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { History, MessagesSquare, Send, Volume2, VolumeX, X } from 'lucide-react'
import { bindActions, recordAction, useActions, writeActions, type ActionEntry } from './actions'
import { StyledName, studio, useStudio } from './Studio'
import { mergePublic, type PublicMessage, type PublicPage } from './studioTypes'
import { useApp } from './store'
import type { ChatInbox } from './chatTypes'
import type { PlayerState } from './types'

let context: AudioContext | undefined
function chime() {
  try {
    const audio = (context ??= new AudioContext())
    if (audio.state === 'suspended') void audio.resume().catch(() => {})
    const t = audio.currentTime
    const osc = audio.createOscillator(),
      level = audio.createGain()
    osc.frequency.setValueAtTime(740, t)
    osc.frequency.exponentialRampToValueAtTime(980, t + 0.082)
    level.gain.setValueAtTime(0.0001, t)
    level.gain.exponentialRampToValueAtTime(0.058, t + 0.008)
    level.gain.exponentialRampToValueAtTime(0.0001, t + 0.19)
    osc.connect(level).connect(audio.destination)
    osc.start(t)
    osc.stop(t + 0.2)
  } catch {
    /* The visual toast remains available without an audio device. */
  }
}

function PublicChat({ english, owner }: { english: boolean; owner: number }) {
  const t = (ru: string, en: string) => (english ? en : ru)
  const client = useQueryClient()
  const key = ['studio-chat', owner]
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [issue, setIssue] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const stick = useRef(true)
  const nonce = useRef('')
  const page = useQuery({
    queryKey: key,
    refetchOnWindowFocus: 'always',
    retry: 1,
    refetchInterval: 3000,
    queryFn: async ({ signal }) => {
      let rows = client.getQueryData<PublicMessage[]>(key) || []
      for (let i = 0; i < 20 && !signal.aborted; i++) {
        const result = await studio<PublicPage>('chat', { owner, after: rows.at(-1)?.id || 0 })
        rows = mergePublic(rows, result.messages)
        if (!result.more || !result.messages.length) break
      }
      return rows
    },
  })
  useEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [page.data])
  const send = async () => {
    if (sending || !text.trim()) return
    setSending(true)
    setIssue(false)
    nonce.current ||= crypto.randomUUID()
    try {
      await studio('chat', { owner, text: text.trim(), nonce: nonce.current, after: page.data?.at(-1)?.id || 0 })
      nonce.current = ''
      setText('')
      stick.current = true
      await page.refetch()
    } catch {
      setIssue(true)
    } finally {
      setSending(false)
      requestAnimationFrame(() => input.current?.focus())
    }
  }
  return (
    <>
      <div
        ref={box}
        className="vr-public-feed"
        role="log"
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 45
        }}
      >
        {page.data?.map((row) => (
          <article key={row.id}>
            <div className="vr-split">
              <button onClick={() => useApp.getState().openArtist(row.userId, row.username)}>
                <StyledName id={row.userId} name={row.username} />
              </button>
              <time>
                {new Date(row.at * 1000).toLocaleTimeString(english ? 'en' : 'ru', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </time>
            </div>
            <p>{row.text}</p>
          </article>
        ))}
        {!page.data?.length && !page.isError && (
          <p className="muted">{page.isPending ? '…' : t('Начни разговор', 'Start a conversation')}</p>
        )}
      </div>
      {(issue || page.isError) && <p role="alert">{t('Не удалось обновить чат', 'Chat unavailable')}</p>}
      <form
        className="vr-chat-compose"
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <input
          autoFocus
          ref={input}
          disabled={sending}
          value={text}
          placeholder={t('В общий чат…', 'Message everyone…')}
          maxLength={500}
          onChange={(event) => {
            setText(event.target.value)
            nonce.current = ''
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') e.stopPropagation()
          }}
        />
        <button className="icon-button" disabled={!text.trim() || sending} aria-label={t('Отправить', 'Send')}>
          <Send size={17} />
        </button>
      </form>
    </>
  )
}

function RecentActions({ english, close, query }: { english: boolean; close: () => void; query: string }) {
  const [search, setSearch] = useState(query)
  const rows = useActions((s) => s.rows)
  const client = useQueryClient()
  const t = (ru: string, en: string) => (english ? en : ru)
  const open = (row: ActionEntry) => {
    close()
    const nav = useApp.getState()
    if (row.target === 'artist') nav.openArtist(row.id, row.title)
    if (row.target === 'playlist') nav.openPlaylist(row.id, row.title)
    if (row.target === 'track') nav.openTrack(row.id, row.title)
  }
  const name = (row: ActionEntry) => {
    if (row.title !== String(row.id)) return row.title
    for (const [, result] of client.getQueriesData<{ data?: { title?: string; username?: string; id: number }[] }>({
      predicate: (q) =>
        String(q.queryKey[0]) === { track: 'tracks', playlist: 'playlists', artist: 'users' }[row.target],
    })) {
      if (!Array.isArray(result?.data)) continue
      const found = result.data.find((item) => item?.id === row.id)
      if (found) return found.title || found.username || row.title
    }
    return row.title
  }
  const filtered = rows
    .map((row) => ({ ...row, title: name(row) }))
    .filter((row) => (row.title + ' ' + row.label.join(' ')).toLowerCase().includes(search.trim().toLowerCase()))
  return (
    <>
      <input
        autoFocus
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={t('Поиск в истории', 'Search actions')}
      />
      <div className="vr-public-feed">
        {filtered.map((row, i) => (
          <button className="vr-action" key={i} onClick={() => open(row)}>
            <span>
              <small>{row.label[english ? 1 : 0]}</small>
              <b>{row.title}</b>
            </span>
            <time>
              {new Date(row.at).toLocaleString(english ? 'en' : 'ru', {
                day: 'numeric',
                month: 'short',
                hour: '2-digit',
                minute: '2-digit',
              })}
            </time>
          </button>
        ))}
        {!filtered.length && (
          <p className="muted">
            {rows.length ? t('Ничего не найдено', 'No results') : t('История пуста', 'No recent actions')}
          </p>
        )}
      </div>
      {!!rows.length && (
        <button className="text-button" onClick={() => writeActions([])}>
          {t('Очистить историю', 'Clear history')}
        </button>
      )}
    </>
  )
}

export function TopTools({ english, owner }: { english: boolean; owner: number }) {
  const t = (ru: string, en: string) => (english ? en : ru)
  const [query, setQuery] = useState('')
  useEffect(() => {
    const open = (event: Event) => {
      setQuery(String((event as CustomEvent).detail || ''))
      setPanel('history')
    }
    window.addEventListener('veirune:actions', open)
    return () => window.removeEventListener('veirune:actions', open)
  }, [])
  const [panel, setPanel] = useState<'history' | 'public' | null>(null)
  const { profile } = useStudio()
  const root = useRef<HTMLDivElement>(null)
  const [sound, setSound] = useState(() => localStorage.getItem('veirune:toast-sound') !== 'off')
  const [notice, setNotice] = useState(false)
  const previous = useRef<number | undefined>(undefined)
  const client = useQueryClient()
  useEffect(() => {
    bindActions(owner)
    setQuery('')
    setPanel(null)
    previous.current = undefined
    if (!owner) return
    // Observe actual playback, including radio and automatic transitions.
    // Failed starts and a pause/resume on the same track don't add entries.
    let playing = ''
    const read = () => {
      const state = client.getQueryData<PlayerState>(['player'])
      if (!state?.isPlaying || state.loading || state.current == null || state.error) return
      const track = state.queue[state.current]
      if (!track) return
      const key = `${state.current}:${track.id}`
      if (playing === key) return
      playing = key
      recordAction('track', track.id, track.title, ['Воспроизведение', 'Playback'])
    }
    read()
    return client.getQueryCache().subscribe(event => {
      if (event.type === 'updated' && event.action.type === 'success' && event.query.queryKey[0] === 'player') read()
    })
  }, [owner, client])
  useEffect(() => {
    if (!owner) return
    let timer: number
    const stop = client.getQueryCache().subscribe((event) => {
      const key = event.query.queryKey
      if (
        event.type !== 'updated' ||
        event.action.type !== 'success' ||
        key[0] !== 'chat' ||
        key[1] !== owner ||
        key[2] !== 'inbox'
      )
        return
      const count = (event.query.state.data as ChatInbox)?.unread || 0
      if (
        previous.current != null &&
        count > previous.current &&
        (useApp.getState().page !== 'messages' || !document.hasFocus())
      ) {
        if (sound) chime()
        setNotice(true)
        window.clearTimeout(timer)
        timer = window.setTimeout(() => setNotice(false), 5000)
      }
      previous.current = count
    })
    return () => {
      stop()
      window.clearTimeout(timer)
      setNotice(false)
    }
  }, [owner, client, sound])
  useEffect(() => {
    if (!panel) return
    const close = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setPanel(null)
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setPanel(null)
      }
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', key, true)
    }
  }, [panel])
  const history = t('История действий', 'Action history'),
    chat = t('Общий чат', 'Community chat')
  const mute = sound
    ? t('Выключить звук уведомлений', 'Mute notifications')
    : t('Включить звук уведомлений', 'Enable notification sound')
  return (
    <div ref={root} className="vr-tools">
      <button
        className="icon-button"
        aria-label={history}
        title={history}
        aria-expanded={panel === 'history'}
        onClick={() => {
          setQuery('')
          setPanel(panel === 'history' ? null : 'history')
        }}
      >
        <History size={17} />
      </button>
      <button
        className="icon-button"
        aria-label={chat}
        title={chat}
        aria-expanded={panel === 'public'}
        onClick={() => setPanel(panel === 'public' ? null : 'public')}
      >
        <MessagesSquare size={17} />
      </button>
      {panel && (
        <section role="dialog" aria-label={panel === 'history' ? history : chat} className="vr-popover">
          <div className="vr-split">
            <strong>{panel === 'history' ? history : chat}</strong>
            <button
              className="icon-button"
              title={mute}
              aria-label={mute}
              onClick={() => {
                localStorage.setItem('veirune:toast-sound', sound ? 'off' : 'on')
                if (!sound) chime()
                setSound(!sound)
              }}
            >
              {sound ? <Volume2 size={16} /> : <VolumeX size={16} />}
            </button>
            <button className="icon-button" aria-label={t('Закрыть', 'Close')} onClick={() => setPanel(null)}>
              <X size={16} />
            </button>
          </div>
          {panel === 'history' ? (
            <RecentActions key={query} query={query} english={english} close={() => setPanel(null)} />
          ) : profile ? (
            <PublicChat key={owner} english={english} owner={owner} />
          ) : (
            <p>{t('Чат недоступен', 'Chat unavailable')}</p>
          )}
        </section>
      )}
      {notice && (
        <button
          className="vr-notice"
          onClick={() => {
            setNotice(false)
            useApp.getState().setPage('messages')
          }}
        >
          {t('Новое сообщение', 'New message')}
        </button>
      )}
    </div>
  )
}
