import { StyledName } from './Studio'
import './chat.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Dialog from '@radix-ui/react-dialog'
import { Archive, ArrowLeft, ArrowUp, Ban, CheckCheck, ChevronDown, ChevronUp, Crown, Ellipsis, Flag, Headphones, Heart, History, LoaderCircle, Lock, LogOut, MessageCircle, Music2, Pause, Play, Plus, Send, Settings2, SkipForward, Sparkles, Ticket, UserPlus, Users, X } from 'lucide-react'
import { api } from './api'
import { useApp } from './store'
import { useChat } from './chatStore'
import { chatActivationInterval, chatError, chatTextParts, chatThreadKey, mergeChatMessages, messageNonce, type ChatAttachment, type ChatContacts, type ChatGroup, type ChatInbox, type ChatListenReaction, type ChatListenState, type ChatListenTrack, type ChatMessage, type ChatPage, type ChatPerson, type ChatThreadKind, type Conversation } from './chatTypes'
import { SoundCloudShareButton } from './ShareButton'
import { RemoteImage } from './RemoteImage'
import { artist, type Track } from './types'
import { ChatMusicDialog, GroupTasteDialog, InviteRoomDialog, JoinInviteDialog, RoomHistoryDialog, RoomManageDialog, SaveRoomDialog, type ChatMusicPick } from './ChatRoomTools'
import { applyLocalPlayback, applyLocalQueueAdd, applyLocalQueueLike, applyLocalQueueVote, applyLocalReaction, canControlRoom, clearChatRoomStorage, emptyRoom, loadRoomCache, liveRoomPosition, saveRoomCache, sortRoomQueue } from './chatRoomState'
import { queueRoomAction, roomQueryOptions } from './chatRoomSync'

const emptyDraft = { text: '', attachment: null, nonce: null }

function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function useChatSession() {
  const { data: connection } = useQuery({ queryKey: ['connection'], queryFn: api.connection })
  const enabled = api.preview || connection?.status === 'signed_in'
  const { data: me } = useQuery({ queryKey: ['my-profile'], queryFn: api.myProfile, enabled })
  const retainIdentity = enabled || connection?.status === 'error' || connection?.status === 'connecting'
  const id = retainIdentity && me?.status === 'ready' ? me.data.id : 0
  const activation = useQuery({ queryKey: ['chat', id, 'activate'], queryFn: () => api.chat<ChatPerson>('activate'), enabled: enabled && id > 0, staleTime: 10 * 60_000, retry: 1,
    refetchOnWindowFocus: true, refetchOnReconnect: true,
    refetchInterval: query => chatActivationInterval(id, query.state.data?.id, query.state.error) })
  return { id, ready: enabled && id > 0 && activation.data?.id === id, error: activation.error, enabled }
}

function Avatar({ person, group = false }: { person?: ChatPerson | null; group?: boolean }) {
  if (group || !person) return <span className="chat-avatar chat-group-avatar"><Users size={17} /></span>
  return <span className="chat-avatar">{person.avatarUrl ? <RemoteImage src={person.avatarUrl} pixels={100} alt="" /> : person.username.slice(0, 1).toUpperCase()}</span>
}

export function ChatSidebarButton({ english }: { english: boolean }) {
  const session = useChatSession()
  const page = useApp(state => state.page)
  const setPage = useApp(state => state.setPage)
  const queryClient = useQueryClient()
  const previousOwner = useRef(-1)
  useEffect(() => {
    if (previousOwner.current !== session.id) {
      const changedAccount = previousOwner.current > 0 && previousOwner.current !== session.id
      previousOwner.current = session.id; useChat.getState().reset(session.id)
      if (changedAccount) clearChatRoomStorage()
      queryClient.removeQueries({ predicate: query => (query.queryKey[0] === 'chat' || query.queryKey[0] === 'chat-reports') && query.queryKey[1] !== session.id })
    }
  }, [session.id, queryClient])
  const { data } = useQuery({ queryKey: ['chat', session.id, 'inbox'], queryFn: () => api.chat<ChatInbox>('inbox'), enabled: session.ready, retry: 1, refetchOnWindowFocus:'always',refetchOnReconnect:'always',refetchIntervalInBackground:true, refetchInterval: () => document.visibilityState === 'visible' ? page === 'messages' ? false : 15_000 : 30000 })
  return <button className={`nav-item ${page === 'messages' ? 'active' : ''}`} title={english ? 'Chats' : 'Чаты'} onClick={() => setPage('messages')}><MessageCircle size={19} /><span>{english ? 'Chats' : 'Чаты'}</span>{!!data?.unread && <small className="chat-badge">{data.unread > 99 ? '99+' : data.unread}</small>}</button>
}

export function ChatProfileButton({ id, english }: { id: number; english: boolean }) {
  const session = useChatSession()
  const { data } = useQuery({ queryKey: ['chat', session.id, 'contacts'], queryFn: () => api.chat<ChatContacts>('contacts'), enabled: session.ready && id !== session.id, staleTime: 60_000, retry: 1 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!data?.contacts.some(peer => peer.id === id)) return null
  const open = async () => {
    setBusy(true); setError('')
    try {
      const thread = await api.chat<{ id: number }>('open', { peerId: id })
      if (useChat.getState().ownerId !== session.id) return
      useChat.getState().select(thread.id, 'direct'); useApp.getState().setPage('messages')
    } catch (cause) { setError(chatError(cause, english)) } finally { setBusy(false) }
  }
  return <><button className="secondary-button" disabled={busy} onClick={() => void open()}><MessageCircle size={16} />{english ? 'Message' : 'Написать'}</button>{error && <p role="alert" className="error-text">{error}</p>}</>
}

export function FastcloudShareDialog() {
  const item = useChat(state => state.share)
  const session = useChatSession()
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: api.settings })
  const english = settings?.language === 'English'
  const { data, isPending, error, refetch } = useQuery({ queryKey: ['chat', session.id, 'contacts'], queryFn: () => api.chat<ChatContacts>('contacts'), enabled: !!item && session.ready, staleTime: 30_000, retry: 1 })
  const [search, setSearch] = useState(''), [busy, setBusy] = useState(false), [issue, setIssue] = useState('')
  useEffect(() => { setSearch(''); setIssue('') }, [item])
  const choose = async (peer: ChatPerson) => {
    if (!item || busy) return
    setBusy(true); setIssue('')
    try {
      const thread = await api.chat<{ id: number }>('open', { peerId: peer.id })
      if (useChat.getState().ownerId !== session.id || useChat.getState().share !== item) return
      useChat.getState().edit(chatThreadKey('direct', thread.id), { attachment: item, nonce: null })
      useChat.getState().select(thread.id, 'direct'); useChat.getState().sharing(null); useApp.getState().setPage('messages')
    } catch (cause) { setIssue(chatError(cause, !!english)) } finally { setBusy(false) }
  }
  const t = (ru: string, en: string) => english ? en : ru
  const peers = (data?.contacts || []).filter(peer => peer.username.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  return <Dialog.Root open={!!item} onOpenChange={open => { if (!open) useChat.getState().sharing(null) }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="chat-share-dialog">
    <Dialog.Title>{t('Поделиться музыкой', 'Share music')}</Dialog.Title><Dialog.Description>{item?.title}</Dialog.Description>
    <input aria-label={t('Найти собеседника', 'Find recipient')} placeholder={t('Найти собеседника…', 'Find recipient…')} value={search} onChange={event => setSearch(event.target.value)} />
    <div className="chat-share-contacts">{session.ready && !error ? isPending ? <LoaderCircle className="spin" /> : peers.map(peer => <button key={peer.id} disabled={busy} onClick={() => void choose(peer)}><Avatar person={peer} /><strong>{peer.username}</strong><Send size={16} /></button>) : <p>{session.error || error ? chatError(session.error || error, !!english) : t('Войди в Veirune, чтобы отправить музыку другу.', 'Sign in to Veirune to share music with a friend.')}</p>}
      {session.ready && data && !peers.length && <p>{t('Здесь появятся пользователи чатов Veirune, с которыми у тебя взаимная подписка в SoundCloud.', 'Veirune chat users you mutually follow on SoundCloud will appear here.')}</p>}
      {data?.degraded && <button className="text-button" onClick={() => void refetch()}>{t('Подписки проверены не полностью. Повторить', 'Some follows could not be checked. Retry')}</button>}
    </div>{issue && <p className="error-text" role="alert">{issue}</p>}
    {item && <SoundCloudShareButton item={item} kind={item.kind} english={!!english} label />}
    <Dialog.Close className="icon-button chat-dialog-close" aria-label={t('Закрыть', 'Close')}><X size={18} /></Dialog.Close>
  </Dialog.Content></Dialog.Portal></Dialog.Root>
}

function ChatText({ text, english }: { text: string; english: boolean }) {
  const [error, setError] = useState('')
  const open = async (url: string) => {
    try {
      const item = await api.openLink(url)
      if (item.kind === 'track') useApp.getState().openTrack(item.id, item.title)
      else if (item.kind === 'playlist') useApp.getState().openPlaylist(item.id, item.title)
      else useApp.getState().openArtist(item.id, item.title)
    } catch { setError(english ? 'Could not open the link. Try again.' : 'Не удалось открыть ссылку. Попробуй ещё раз.') }
  }
  return <><p>{chatTextParts(text).map((part, index) => part.url ? <button className="chat-url" key={index} onClick={() => void open(part.url!)}>{part.text}</button> : part.text)}</p>{error && <p className="error-text" role="alert">{error}</p>}</>
}

function MusicCard({ item, english }: { item: ChatAttachment; english: boolean }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const queryClient = useQueryClient()
  const open = () => item.kind === 'track' ? useApp.getState().openTrack(item.id, item.title) : useApp.getState().openPlaylist(item.id, item.title)
  const play = async () => {
    setBusy(true); setError('')
    try {
      for (let attempt = 0; attempt < 12; attempt++) {
        const result = item.kind === 'track' ? await api.track(item.id) : await api.tracks('playlist', undefined, item.id)
        if (result.status === 'ready') {
          const tracks = Array.isArray(result.data) ? result.data : [result.data]
          if (!tracks.length) throw Error('empty')
          await api.play(tracks, 0); await queryClient.invalidateQueries({ queryKey: ['player'] }); return
        }
        if (result.status !== 'loading') throw Error('unavailable')
        await new Promise(resolve => setTimeout(resolve, 300))
      }
      throw Error('network')
    } catch { setError(english ? 'Could not play. Open the music page and try again.' : 'Не удалось включить. Открой страницу музыки и попробуй ещё раз.') } finally { setBusy(false) }
  }
  return <div className="chat-music-card"><button className="chat-music-open" onClick={open}>{item.artworkUrl ? <RemoteImage src={item.artworkUrl} pixels={100} alt="" /> : <span className="chat-music-art"><Music2 size={24} /></span>}<span><small>{item.kind === 'track' ? english ? 'TRACK' : 'ТРЕК' : item.album ? english ? 'ALBUM' : 'АЛЬБОМ' : english ? 'PLAYLIST' : 'ПЛЕЙЛИСТ'}</small><strong>{item.title}</strong><small>{item.artist}</small></span></button><button className="icon-button" disabled={busy} aria-label={english ? `Play ${item.title}` : `Слушать ${item.title}`} onClick={() => void play()}>{busy ? <LoaderCircle className="spin" size={18} /> : <Play size={18} />}</button>{error && <p role="alert">{error}</p>}</div>
}

function GroupListenSection({ groupId, group, sessionId, meId, english }: { groupId: number; group: ChatGroup | null; sessionId: number; meId: number; english: boolean }) {
  const t = (ru: string, en: string) => english ? en : ru
  const queryClient = useQueryClient()
  const queryKey = ['chat', sessionId, 'listen', groupId] as const
  const [open, setOpen] = useState(false)
  const autoOpened = useRef(false)
  const [busy, setBusy] = useState(false), [issue, setIssue] = useState('')
  const [itemBusy, setItemBusy] = useState<string | null>(null), [comment, setComment] = useState(''), [reactionBusy, setReactionBusy] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false), [inviteOpen, setInviteOpen] = useState(false), [manageOpen, setManageOpen] = useState(false), [historyOpen, setHistoryOpen] = useState(false), [tasteOpen, setTasteOpen] = useState(false), [saveOpen, setSaveOpen] = useState(false), [menuOpen, setMenuOpen] = useState(false)
  const [saveSessionId, setSaveSessionId] = useState<number | undefined>(undefined)
  const [now, setNow] = useState(() => Date.now()), [seek, setSeek] = useState<number | null>(null)
  const [trackComments, setTrackComments] = useState<ChatListenReaction[]>([])
  const listenGroupId = useChat(state => state.listenGroupId), ignoredGroupId = useChat(state => state.listenIgnoredGroupId), offline = useChat(state => state.listenOffline)
  const listen = useQuery({ ...roomQueryOptions(sessionId, groupId), enabled: sessionId > 0 && groupId > 0 })
  const state = listen.data
  const members = group?.members || []
  const mePerson: ChatPerson = members.find(person => person.id === meId) || { id: meId, username: 'You', avatarUrl: null, permalinkUrl: null }

  const isNetwork = (cause: unknown) => ['network', 'invalid_response', 'upstream'].includes(String(cause instanceof Error ? cause.message : cause))
  const publishRoom = (next: ChatListenState, stillOffline = false) => {
    saveRoomCache(groupId, next)
    queryClient.setQueryData(queryKey, next)
    useChat.getState().setListenOffline(stillOffline)
  }
  const currentRoom = (at = Date.now()) => state ?? loadRoomCache(groupId) ?? emptyRoom(groupId, group?.ownerId || meId, group?.ownerId || meId, at)
  const refresh = () => queryClient.invalidateQueries({ queryKey })

  useEffect(() => { setOpen(false); autoOpened.current = false; setIssue(''); setPickerOpen(false); setInviteOpen(false); setManageOpen(false); setHistoryOpen(false); setTasteOpen(false); setSaveOpen(false); setMenuOpen(false) }, [groupId, sessionId])
  useEffect(() => { if (state?.active && !autoOpened.current) { autoOpened.current = true; setOpen(true) } }, [state?.active])
  useEffect(() => {
    if (state?.active && ignoredGroupId !== groupId && useChat.getState().listenGroupId !== groupId) useChat.getState().setListenGroup(groupId)
  }, [state?.active, ignoredGroupId, groupId])
  useEffect(() => {
    const online = () => { void refresh() }
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [sessionId, groupId])
  useEffect(() => {
    if (!state?.isPlaying && !state?.reactions?.length) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [state?.isPlaying, state?.revision, state?.reactions?.length])
  useEffect(() => {
    const trackId = state?.current?.id
    if (!trackId) { setTrackComments([]); return }
    let alive = true
    const load = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) { setTrackComments((state.reactions || []).filter(row => row.trackId === trackId)); return }
      try { const result = await api.chat<{ reactions: ChatListenReaction[] }>('listen_reactions', { groupId, trackId, limit: 100 }); if (alive) setTrackComments(result.reactions) }
      catch { if (alive) setTrackComments((state?.reactions || []).filter(row => row.trackId === trackId)) }
    }
    void load()
    return () => { alive = false }
  }, [groupId, state?.current?.id, state?.reactions?.length])

  const canControl = state ? canControlRoom(state, meId) : true
  const connected = listenGroupId === groupId
  const current = state?.current || null
  const active = !!state?.active
  const duration = current?.durationMs || 0
  const live = state ? liveRoomPosition(state, now) : 0
  const hostName = state?.controller?.username || members.find(person => person.id === state?.controllerId)?.username || t('Создатель группы', 'Group creator')
  const unavailable = listen.isError && !state

  const action = async (name: 'play' | 'pause' | 'next' | 'seek' | 'jump', extra: Record<string, unknown> = {}) => {
    if (busy) return
    if (state && !canControlRoom(state, meId)) { setIssue(chatError('host_only', english)); return }
    if (state?.seekLocked && name === 'seek') { setIssue(chatError('seek_locked', english)); return }
    setBusy(true); setIssue('')
    const at = Date.now()
    const optimistic = applyLocalPlayback(currentRoom(at), name, at, { positionMs: typeof extra.positionMs === 'number' ? extra.positionMs : undefined, itemId: typeof extra.itemId === 'number' ? extra.itemId : undefined })
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw Error('network')
      const next = await api.chat<ChatListenState>('listen_action', { groupId, action: name, ...extra })
      publishRoom(next); setSeek(null); setNow(Date.now())
    } catch (cause) {
      if (isNetwork(cause)) { queueRoomAction(groupId, 'listen_action', { groupId, action: name, ...extra }); publishRoom(optimistic, true); setSeek(null); setNow(at) }
      else setIssue(chatError(cause, english))
    } finally { setBusy(false) }
  }

  const addToQueue = async (item: ChatMusicPick) => {
    if (item.kind === 'playlist') {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw Error('network')
      const result = await api.tracks('playlist', undefined, item.id)
      if (result.status !== 'ready' || !result.data.length) throw Error('queue_empty')
      const tracks = result.data.slice(0, 30)
      let added = 0, skipped = 0
      for (const track of tracks) {
        try {
          const next = await api.chat<ChatListenState>('listen_add', { groupId, trackId: track.id })
          publishRoom(next); added += 1
        } catch (cause) {
          if (isNetwork(cause)) {
            const trackValue: ChatListenTrack = { id: track.id, kind: 'track', title: track.title, artist: artist(track), url: track.permalink_url || '', artworkUrl: track.artwork_url || track.artwork?.['500x500'] || null, album: false, durationMs: track.full_duration_ms || track.duration || 0 }
            queueRoomAction(groupId, 'listen_add', { groupId, trackId: track.id })
            publishRoom(applyLocalQueueAdd(currentRoom(), trackValue, mePerson), true); added += 1
          } else skipped += 1
        }
      }
      if (!added) throw Error('queue_failed')
      if (skipped) console.info(`Shared queue skipped ${skipped} unavailable tracks`)
      return
    }
    const at = Date.now()
    const track: ChatListenTrack = { id: item.id, kind: 'track', title: item.title, artist: item.artist, url: item.url, artworkUrl: item.artworkUrl, album: false, durationMs: item.durationMs || 0 }
    const optimistic = applyLocalQueueAdd(currentRoom(at), track, mePerson, at)
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw Error('network')
      const next = await api.chat<ChatListenState>('listen_add', { groupId, trackId: item.id })
      publishRoom(next); setNow(Date.now())
    } catch (cause) {
      if (isNetwork(cause)) { queueRoomAction(groupId, 'listen_add', { groupId, trackId: item.id }); publishRoom(optimistic, true); setNow(at); return }
      throw cause
    }
  }

  const toggleQueue = async (item: ChatListenState['queue'][number], kind: 'vote' | 'like') => {
    if (!state || item.id < 0 || itemBusy) return
    const key = `${kind}:${item.id}`
    const activeValue = kind === 'vote' ? !item.voted : !item.liked
    const before = state
    const optimistic = kind === 'vote' ? applyLocalQueueVote(state, item.id, activeValue) : applyLocalQueueLike(state, item.id, activeValue)
    saveRoomCache(groupId, optimistic); queryClient.setQueryData(queryKey, optimistic); setItemBusy(key); setIssue('')
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw Error('network')
      const next = await api.chat<ChatListenState>(kind === 'vote' ? 'listen_vote' : 'listen_like', { groupId, itemId: item.id, active: activeValue })
      publishRoom(next)
    } catch (cause) {
      if (isNetwork(cause)) { queueRoomAction(groupId, kind === 'vote' ? 'listen_vote' : 'listen_like', { groupId, itemId: item.id, active: activeValue }); publishRoom(optimistic, true) }
      else { publishRoom(before); setIssue(chatError(cause, english)) }
    } finally { setItemBusy(null) }
  }

  const sendReaction = async (emoji?: string, text?: string) => {
    if (reactionBusy) return
    const trimmed = text?.trim()
    if (!emoji && !trimmed) return
    const at = Date.now(), base = currentRoom(at)
    const positionMs = !emoji && trimmed && base.current ? Math.round(liveRoomPosition(base, at)) : undefined
    const input: Record<string, unknown> = emoji ? { groupId, emoji } : { groupId, text: trimmed, ...(positionMs !== undefined ? { positionMs } : {}) }
    const optimistic: ChatListenReaction = { id: -at, groupId, userId: meId, user: mePerson, emoji: emoji ?? null, text: emoji ? null : trimmed || null, positionMs: positionMs ?? null, trackId: base.current?.id ?? null, createdAt: at }
    setReactionBusy(true); setIssue('')
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw Error('network')
      const created = await api.chat<ChatListenReaction>('listen_react', input)
      publishRoom(applyLocalReaction(state ?? base, created)); setNow(Date.now()); setComment('')
    } catch (cause) {
      if (isNetwork(cause)) { queueRoomAction(groupId, 'listen_react', input); publishRoom(applyLocalReaction(state ?? base, optimistic), true); setNow(at); setComment('') }
      else setIssue(chatError(cause, english))
    } finally { setReactionBusy(false) }
  }

  const commentMap = new Map<number, ChatListenReaction>()
  for (const row of trackComments) commentMap.set(row.id, row)
  for (const row of state?.reactions || []) if (row.trackId === current?.id) commentMap.set(row.id, row)
  const shownComments = [...commentMap.values()].filter(row => row.positionMs != null || row.text).sort((a, b) => (a.positionMs ?? 0) - (b.positionMs ?? 0) || a.id - b.id).slice(-30)
  const floating = (state?.reactions || []).filter(row => row.createdAt <= now + 4000 && now - row.createdAt < 8000).slice(-5)

  return <>
    <section className={`chat-listen ${open ? 'is-open' : ''} ${offline ? 'is-offline' : ''}`}>
      <button type="button" className="chat-listen-bar" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        <span className={`chat-listen-icon ${active && connected ? 'is-live' : ''}`}><Headphones size={16} /></span>
        <span className="chat-listen-summary">
          <strong>{active ? t('Слушаем вместе', 'Listening together') : t('Слушать вместе', 'Listen together')}</strong>
          <small>{unavailable ? t('Обнови сервер, чтобы включить общий плеер', 'Update the server to enable the shared player') : offline ? t('Нет сети · сохранённая очередь', 'Offline · cached queue') : current ? `${current.title} · ${current.artist}` : state?.queue.length ? t('В очереди уже есть треки', 'Tracks are waiting in the queue') : t('Общая очередь для всей группы', 'Shared queue for the whole group')}</small>
        </span>
        {(active || offline) && <span className={`chat-listen-live ${offline ? 'offline' : ''}`}>{offline ? t('Офлайн', 'Offline') : !connected ? t('Отключено', 'Disconnected') : state?.isPlaying ? t('Играет', 'Playing') : t('Пауза', 'Paused')}</span>}
        {open ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
      </button>
      {open && <div className="chat-listen-panel">
        {unavailable && <div className="chat-listen-error" role="alert">{t('Сервер ещё не поддерживает совместное прослушивание. Обнови backend Veirune.', 'The server does not support listening together yet. Update the Veirune backend.')} <button type="button" className="text-button" onClick={() => void refresh()}>{t('Повторить', 'Retry')}</button></div>}
        {!unavailable && <>
          <div className="chat-listen-room-head">
            <button type="button" className="chat-listen-host" title={t('Ведущий и управление комнатой', 'Host and room controls')} onClick={() => setManageOpen(true)}><Crown size={12} /><span>{t('Ведущий', 'Host')}</span><strong>{hostName}</strong></button>
            <div className="chat-listen-policies">
              {state?.hostOnly && <span className="chat-listen-policy"><Lock size={11} /> {t('Только ведущий', 'Host only')}</span>}
              {state?.seekLocked && <span className="chat-listen-policy"><Lock size={11} /> {t('Без перемотки', 'Seek locked')}</span>}
              {!canControl && !state?.hostOnly && <span className="chat-listen-policy">{t('Управляет ведущий', 'Host controls')}</span>}
            </div>
            {active && (connected
              ? <button type="button" className="chat-listen-connect" title={t('Отключиться от общего плеера', 'Disconnect from shared player')} onClick={() => { useChat.getState().setListenGroup(null); useChat.getState().setListenIgnoredGroup(groupId) }}><LogOut size={13} /> {t('Отключиться', 'Disconnect')}</button>
              : <button type="button" className="chat-listen-connect is-join" title={t('Подключиться к общему плееру', 'Join shared player')} onClick={() => { useChat.getState().setListenIgnoredGroup(null); useChat.getState().setListenGroup(groupId) }}><Headphones size={13} /> {t('Подключиться', 'Join')}</button>)}
          </div>
          {offline && <p className="chat-listen-offline-note" role="status">{t('Нет сети. Очередь сохранена на устройстве — изменения отправятся автоматически после подключения.', 'Offline. The queue is cached on this device — changes will sync automatically when you reconnect.')}</p>}
          <div className="chat-listen-player">
            {current ? <>
              <div className="chat-listen-now">
                <span className="chat-listen-art">{current.artworkUrl ? <RemoteImage src={current.artworkUrl} pixels={160} alt="" /> : <Music2 size={22} />}</span>
                <span className="chat-listen-meta"><strong>{current.title}</strong><small>{current.artist}</small></span>
                <div className="chat-listen-controls">
                  <button type="button" className="icon-button chat-listen-play" disabled={busy || !canControl} aria-label={state?.isPlaying ? t('Пауза', 'Pause') : t('Играть', 'Play')} onClick={() => void action(state?.isPlaying ? 'pause' : 'play')}>{state?.isPlaying ? <Pause size={18} /> : <Play size={18} />}</button>
                  <button type="button" className="icon-button chat-listen-next" disabled={busy || !canControl} aria-label={t('Следующий трек', 'Next track')} onClick={() => void action('next')}><SkipForward size={17} /></button>
                </div>
              </div>
              <label className="chat-listen-seek">
                <time>{formatClock(seek ?? live)}</time>
                <input type="range" min={0} max={Math.max(1, duration)} value={Math.min(Math.max(1, duration), Math.max(0, Math.round(seek ?? live)))} disabled={!duration || !!state?.seekLocked || !canControl} aria-label={t('Позиция в общем плеере', 'Shared playback position')} onChange={event => setSeek(Number(event.target.value))} onPointerUp={() => { if (seek !== null) { void action('seek', { positionMs: Math.round(seek) }); setSeek(null) } }} onKeyUp={() => { if (seek !== null) { void action('seek', { positionMs: Math.round(seek) }); setSeek(null) } }} />
                <time>{duration ? formatClock(duration) : '—'}</time>
              </label>
              {!!shownComments.length && <div className="chat-listen-comments">{shownComments.slice(-8).map(row => <button type="button" key={row.id} className="chat-listen-comment" disabled={row.positionMs == null || !duration || !!state?.seekLocked || !canControl} onClick={() => { if (row.positionMs != null) void action('seek', { positionMs: Math.min(duration, row.positionMs) }) }}>{row.positionMs != null && <span>{formatClock(row.positionMs)}</span>}<strong>{row.user?.username || '—'}</strong><em>{row.emoji || row.text}</em></button>)}</div>}
            </> : <div className="chat-listen-empty">
              <span className="chat-listen-empty-icon"><Headphones size={19} /></span>
              <span>{state?.queue.length ? t('Очередь готова. Запусти воспроизведение, и треки пойдут для всех участников.', 'The queue is ready. Start playback and it will play for everyone.') : t('Добавь первый трек — он включится у всех участников.', 'Add the first track and it will start for everyone.')}</span>
              {!!state?.queue.length && <button type="button" className="primary-button" disabled={busy || !canControl} onClick={() => void action('play')}><Play size={14} />{t('Запустить', 'Start')}</button>}
            </div>}
            <div className="chat-listen-social">
              <div className="chat-listen-reactions-bar">
                <span className="chat-listen-social-label">{t('Реакции', 'Reactions')}</span>
                {['🔥', '❤️', '😂', '🤯', '👏', '🎉'].map(emoji => <button type="button" key={emoji} className="chat-listen-emoji" disabled={reactionBusy} aria-label={t(`Реакция ${emoji}`, `React ${emoji}`)} title={t(`Реакция ${emoji}`, `React ${emoji}`)} onClick={() => void sendReaction(emoji)}>{emoji}</button>)}
              </div>
              <form className="chat-listen-comment-form" onSubmit={event => { event.preventDefault(); void sendReaction(undefined, comment) }}>
                <input value={comment} maxLength={140} placeholder={current ? t(`Комментарий к ${formatClock(live)}…`, `Comment at ${formatClock(live)}…`) : t('Комментарий к комнате…', 'Comment on the room…')} aria-label={t('Комментарий к треку', 'Track comment')} onChange={event => setComment(event.target.value)} />
                <button type="submit" className="icon-button" disabled={reactionBusy || !comment.trim()} aria-label={t('Отправить комментарий', 'Send comment')}>{reactionBusy ? <LoaderCircle className="spin" size={15} /> : <Send size={15} />}</button>
              </form>
            </div>
          </div>
          <div className="chat-listen-queue-section">
            <div className="chat-listen-queue-head">
              <div className="chat-listen-queue-title">
                <strong>{t('Очередь', 'Queue')}</strong>
                <small>{state?.queue.length ? `${state.queue.length} ${t('в очереди', 'in queue')} · ${t('голосуй, чтобы поднять выше', 'vote to move up')}` : t('Пока пусто', 'Empty for now')}</small>
              </div>
              <button type="button" className="primary-button chat-listen-add" disabled={!state || busy} onClick={() => setPickerOpen(true)}><Plus size={15} /> {t('Добавить трек', 'Add track')}</button>
            </div>
            {!!state?.queue.length ? <ol className="chat-listen-queue">
              {sortRoomQueue(state.queue).map((item, index) => <li key={item.id}>
                <button type="button" className="chat-listen-queue-play" disabled={busy || !canControl || item.id < 0} title={t('Включить сейчас', 'Play now')} aria-label={t('Включить сейчас', 'Play now')} onClick={() => void action('jump', { itemId: item.id })}><Play size={13} /></button>
                <span className="chat-listen-queue-art">{item.track.artworkUrl ? <RemoteImage src={item.track.artworkUrl} pixels={100} alt="" /> : <Music2 size={15} />}</span>
                <span className="chat-listen-queue-meta"><strong><span className="chat-listen-queue-index">{index + 1}</span>{item.track.title}{item.id < 0 && <em className="chat-listen-pending"> · {t('ждёт сети', 'pending sync')}</em>}</strong><small>{item.track.artist}{item.addedBy ? ` · ${t('добавил', 'added by')} ${item.addedBy.username}` : ''}</small></span>
                <span className="chat-listen-queue-actions">
                  <button type="button" className={`chat-listen-vote ${item.voted ? 'active' : ''}`} disabled={itemBusy === `vote:${item.id}` || item.id < 0} aria-pressed={item.voted} aria-label={t('Поднять трек в очереди', 'Vote track up')} title={t('Поднять трек выше', 'Move track up')} onClick={() => void toggleQueue(item, 'vote')}>{itemBusy === `vote:${item.id}` ? <LoaderCircle className="spin" size={12} /> : <ArrowUp size={12} />}<span>{item.votes}</span></button>
                  <button type="button" className={`chat-listen-like ${item.liked ? 'active' : ''}`} disabled={itemBusy === `like:${item.id}` || item.id < 0} aria-pressed={item.liked} aria-label={t('Нравится трек в очереди', 'Like queued track')} title={t('Нравится', 'Like')} onClick={() => void toggleQueue(item, 'like')}>{itemBusy === `like:${item.id}` ? <LoaderCircle className="spin" size={12} /> : <Heart size={12} fill={item.liked ? 'currentColor' : 'none'} />}<span>{item.likes}</span></button>
                </span>
              </li>)}
            </ol> : <div className="chat-listen-queue-empty"><Music2 size={17} /><span>{t('Добавь следующие треки — они пойдут после текущего.', 'Add more tracks and they will play next.')}</span></div>}
          </div>
          <div className="chat-listen-tools">
            <button type="button" className="secondary-button" onClick={() => setInviteOpen(true)}><UserPlus size={14} /> {t('Пригласить', 'Invite')}</button>
            <div className="chat-listen-menu-wrap">
              <button type="button" className="secondary-button chat-listen-more-btn" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(value => !value)}><Ellipsis size={16} /> {t('Ещё', 'More')}</button>
              {menuOpen && <>
                <button type="button" className="chat-listen-menu-backdrop" aria-label={t('Закрыть меню', 'Close menu')} onClick={() => setMenuOpen(false)} />
                <div className="chat-listen-menu" role="menu">
                  <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setSaveSessionId(undefined); setSaveOpen(true) }}><Plus size={15} /><span>{t('Сохранить в плейлист', 'Save playlist')}</span></button>
                  <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setHistoryOpen(true) }}><History size={15} /><span>{t('История комнаты', 'Room history')}</span></button>
                  <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setTasteOpen(true) }}><Sparkles size={15} /><span>{t('Общий вкус', 'Group taste')}</span></button>
                  <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); setManageOpen(true) }}><Crown size={15} /><span>{t('Ведущий и управление', 'Host & controls')}</span></button>
                </div>
              </>}
            </div>
            {!active && <span className="chat-listen-tools-hint">{t('Добавь трек — комната включится у всех.', 'Add a track and the room starts for everyone.')}</span>}
          </div>
        </>}
        {issue && <p className="chat-listen-error" role="alert">{issue}</p>}
      </div>}
    </section>
    <ChatMusicDialog open={pickerOpen} mode="queue" english={english} onPick={addToQueue} onClose={() => setPickerOpen(false)} />
    <InviteRoomDialog open={inviteOpen} groupId={groupId} groupTitle={group?.title || t('Группа', 'Group')} english={english} onClose={() => setInviteOpen(false)} />
    <RoomManageDialog open={manageOpen} groupId={groupId} room={state || null} members={members} meId={meId} english={english} onUpdated={next => publishRoom(next)} onClose={() => setManageOpen(false)} />
    <RoomHistoryDialog open={historyOpen} groupId={groupId} groupTitle={group?.title || t('Группа', 'Group')} english={english} onClose={() => setHistoryOpen(false)} onSave={sessionId => { setSaveSessionId(sessionId); setHistoryOpen(false); setSaveOpen(true) }} />
    <SaveRoomDialog open={saveOpen} groupId={groupId} groupTitle={group?.title || t('Группа', 'Group')} sessionId={saveSessionId} hasQueue={!!state?.queue.length} english={english} onClose={() => setSaveOpen(false)} />
    <GroupTasteDialog open={tasteOpen} groupId={groupId} groupTitle={group?.title || t('Группа', 'Group')} members={members} room={state || null} english={english} onAdd={async track => { await addToQueue({ kind: 'track', id: track.id, title: track.title, artist: track.artist, artworkUrl: track.artworkUrl || null, url: track.url, album: false, durationMs: track.durationMs }) }} onClose={() => setTasteOpen(false)} />
    {!!floating.length && <div className="chat-reaction-float" aria-hidden="true">{floating.map(row => <span className="chat-reaction-bubble" key={row.id}><b>{row.emoji || '💬'}</b>{row.text && <em>{row.text}</em>}<small>{row.user?.username}</small></span>)}</div>}
  </>
}

export function MessagesPage() {
  const session = useChatSession()
  const { data: settings } = useQuery({ queryKey: ['settings'], queryFn: api.settings })
  const english = settings?.language === 'English'
  const t = (ru: string, en: string) => english ? en : ru
  const threadId = useChat(state => state.threadId), threadKind = useChat(state => state.threadKind), drafts = useChat(state => state.drafts)
  const activeKey = threadId ? chatThreadKey(threadKind, threadId) : ''
  const draft = activeKey ? drafts[activeKey] || emptyDraft : emptyDraft
  const queryClient = useQueryClient()
  const inbox = useQuery({ queryKey: ['chat', session.id, 'inbox'], queryFn: () => api.chat<ChatInbox>('inbox'), enabled: session.ready, refetchInterval: () => document.visibilityState === 'visible' ? 3000 : false, retry: 1 })
  const contacts = useQuery({ queryKey: ['chat', session.id, 'contacts'], queryFn: () => api.chat<ChatContacts>('contacts'), enabled: session.ready, refetchInterval: 60_000, staleTime: 30_000, retry: 1 })
  const [search, setSearch] = useState(''), [issue, setIssue] = useState(''), [sending, setSending] = useState(false), [olderBusy, setOlderBusy] = useState(false)
  const [musicMode, setMusicMode] = useState<'attach' | null>(null), [reportOpen, setReportOpen] = useState(false), [joinOpen, setJoinOpen] = useState(false), [joinCode, setJoinCode] = useState('')
  const inviteCode = useChat(state => state.inviteCode)
  useEffect(() => {
    if (!inviteCode) return
    setJoinCode(inviteCode); setJoinOpen(true); useChat.getState().setInviteCode(null)
  }, [inviteCode])
  const [groupOpen, setGroupOpen] = useState(false), [groupName, setGroupName] = useState(''), [groupMembers, setGroupMembers] = useState<number[]>([]), [groupBusy, setGroupBusy] = useState(false), [groupIssue, setGroupIssue] = useState('')
  const [feed, setFeed] = useState<{ owner: number; thread: string | null; rows: ChatMessage[]; hasOlder: boolean }>({ owner: 0, thread: null, rows: [], hasOlder: false })
  const cursor = useRef({ owner: 0, thread: null as string | null, after: 0 })
  const scroller = useRef<HTMLDivElement>(null), stick = useRef(true), prepend = useRef<number | null>(null)
  const read = useRef(0)
  const composer = useRef<HTMLTextAreaElement>(null), composerFocusPending = useRef(true)
  const page = useQuery({ queryKey: ['chat', session.id, 'messages', activeKey], enabled: session.ready && !!threadId && !!activeKey, retry: 1, refetchOnMount:'always',refetchOnWindowFocus:'always',refetchOnReconnect:'always',
    queryFn: async () => {
      const after = cursor.current.owner === session.id && cursor.current.thread === activeKey ? cursor.current.after : 0
      const result = threadKind === 'group'
        ? await api.chat<ChatPage>('group_messages', { groupId: threadId, after })
        : await api.chat<ChatPage>('messages', { threadId, after })
      return { page: result, initial: after === 0, owner: session.id, thread: activeKey }
    }, refetchInterval: query => document.visibilityState !== 'visible' ? false
      : query.state.data?.page.hasMore && !query.state.data.initial && query.state.data.page.messages.length ? 300 : 3000 })
  useEffect(() => { composerFocusPending.current = true }, [activeKey, session.id])
  useEffect(() => {
    if (!composerFocusPending.current || !activeKey || !session.ready || !page.data?.page.canSend || sending || musicMode !== null || reportOpen || groupOpen) return
    const frame = requestAnimationFrame(() => {
      const element = composer.current
      if (!element || element.disabled || document.visibilityState !== 'visible') return
      composerFocusPending.current = false
      const focused = document.activeElement
      if (focused !== element && focused?.matches('input, textarea, [contenteditable="true"]')) return
      element.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [activeKey, session.id, session.ready, page.data?.page.canSend, sending, musicMode, reportOpen, groupOpen])
  useEffect(() => { setIssue(''); stick.current = true; read.current = 0 }, [activeKey, session.id])
  useEffect(() => { setSending(false); setOlderBusy(false) }, [session.id])
  useEffect(() => {
    const received = page.data
    if (!received || received.thread !== activeKey || received.owner !== session.id) return
    setFeed(previous => {
      const same = previous.owner === session.id && previous.thread === activeKey
      const rows = mergeChatMessages(same ? previous.rows : [], received.page.messages)
      const previousCursor = cursor.current.owner === session.id && cursor.current.thread === activeKey ? cursor.current.after : 0
      cursor.current = { owner: session.id, thread: activeKey, after: Math.max(previousCursor, received.page.messages.at(-1)?.id || 0) }
      return { owner: session.id, thread: activeKey, rows, hasOlder: received.initial ? received.page.hasMore : same && previous.hasOlder }
    })
  }, [page.data, session.id, activeKey])
  const rows = feed.owner === session.id && feed.thread === activeKey ? feed.rows : []
  const markRead = () => {
    const last = cursor.current.owner === session.id && cursor.current.thread === activeKey ? cursor.current.after : 0
    if (!threadId || !last || last <= read.current || !stick.current || document.visibilityState !== 'visible' || !document.hasFocus()) return
    read.current = last
    const request = threadKind === 'group' ? api.chat('group_read', { groupId: threadId, through: last }) : api.chat('read', { threadId, through: last })
    void request.then(() => queryClient.invalidateQueries({ queryKey: ['chat', session.id, 'inbox'] })).catch(() => { read.current = 0 })
  }
  useLayoutEffect(() => {
    const element = scroller.current
    if (!element) return
    if (prepend.current !== null) { element.scrollTop += element.scrollHeight - prepend.current; prepend.current = null }
    else if (stick.current) element.scrollTop = element.scrollHeight
    markRead()
  }, [rows])
  useEffect(() => { window.addEventListener('focus', markRead); return () => window.removeEventListener('focus', markRead) }, [rows, activeKey, session.id])
  const conversation = inbox.data?.conversations.find(item => item.id === threadId && (item.kind || 'direct') === threadKind)
  const peer = page.data?.page.peer || conversation?.peer || null
  const group: ChatGroup | null = threadKind === 'group' && threadId ? page.data?.page.group || (conversation ? { id: conversation.id, kind: 'group', title: conversation.title || t('Группа', 'Group'), ownerId: conversation.ownerId || 0, createdAt: 0, members: [], memberCount: conversation.memberCount || 0 } : null) : null
  const selfBlocked = !!peer && !!contacts.data?.blocked.some(item => item.id === peer.id)
  const invalidate = () => Promise.all(['inbox', 'messages', 'contacts', 'listen'].map(section => queryClient.invalidateQueries({ queryKey: ['chat', session.id, section] })))
  const selectConversation = (next: number, kind: ChatThreadKind = 'direct') => {
    const same = useChat.getState().threadId === next && useChat.getState().threadKind === kind
    useChat.getState().select(next, kind)
    if (same) composer.current?.focus({ preventScroll: true })
  }
  const choose = async (person: ChatPerson) => {
    setIssue('')
    try { const next = await api.chat<{ id: number }>('open', { peerId: person.id }); if (useChat.getState().ownerId !== session.id) return; selectConversation(next.id, 'direct'); await invalidate() }
    catch (cause) { setIssue(chatError(cause, !!english)) }
  }
  const send = async () => {
    if (!threadId || !activeKey || sending || !page.data?.page.canSend || (!draft.text.trim() && !draft.attachment)) return
    const targetId = threadId, targetKind = threadKind, targetKey = activeKey, snapshot = { ...draft, nonce: draft.nonce || messageNonce() }
    useChat.getState().edit(targetKey, { nonce: snapshot.nonce }); setSending(true); setIssue('')
    try {
      const attachment = snapshot.attachment ? { kind: snapshot.attachment.kind, id: snapshot.attachment.id } : null
      const message = targetKind === 'group'
        ? await api.chat<ChatMessage>('group_send', { groupId: targetId, text: snapshot.text, nonce: snapshot.nonce, attachment })
        : await api.chat<ChatMessage>('send', { threadId: targetId, text: snapshot.text, nonce: snapshot.nonce, attachment })
      if (useChat.getState().ownerId !== session.id) return
      if (useChat.getState().drafts[targetKey]?.nonce === snapshot.nonce) useChat.getState().edit(targetKey, { text: '', attachment: null, nonce: null })
      stick.current = true
      setFeed(previous => previous.thread === targetKey && previous.owner === session.id ? { ...previous, rows: mergeChatMessages(previous.rows, [message]) } : previous)
      await invalidate()
    } catch (cause) { setIssue(chatError(cause, !!english)) } finally {
      if (useChat.getState().ownerId === session.id && useChat.getState().threadId === targetId && useChat.getState().threadKind === targetKind) composerFocusPending.current = true
      setSending(false)
    }
  }
  const older = async () => {
    if (!threadId || !activeKey || !rows.length || olderBusy) return
    setOlderBusy(true)
    const targetId = threadId, targetKind = threadKind, targetKey = activeKey
    try {
      const result = targetKind === 'group'
        ? await api.chat<ChatPage>('group_messages', { groupId: targetId, before: rows[0].id })
        : await api.chat<ChatPage>('messages', { threadId: targetId, before: rows[0].id })
      if (useChat.getState().ownerId !== session.id || chatThreadKey(useChat.getState().threadKind, useChat.getState().threadId || 0) !== targetKey) return
      prepend.current = scroller.current?.scrollHeight || 0
      setFeed(previous => previous.thread === targetKey ? { ...previous, rows: mergeChatMessages(previous.rows, result.messages), hasOlder: result.hasMore } : previous)
    } catch (cause) { setIssue(chatError(cause, !!english)) } finally { setOlderBusy(false) }
  }
  const action = async (type: 'archive' | 'block' | 'report', reason?: string) => {
    if (!threadId || !peer) return
    try {
      await api.chat(type, type === 'block' ? { peerId: peer.id, blocked: !selfBlocked } : { threadId, ...(reason ? { reason } : {}) })
      if (useChat.getState().ownerId !== session.id) return
      if (type !== 'block') useChat.getState().select(null)
      setReportOpen(false); await invalidate()
    } catch (cause) { setIssue(chatError(cause, !!english)) }
  }
  const leaveGroup = async () => {
    if (!threadId || threadKind !== 'group') return
    if (!window.confirm(t('Выйти из группы? История группы останется у остальных участников.', 'Leave the group? Other members will keep the group history.'))) return
    try {
      await api.chat('group_leave', { groupId: threadId })
      if (useChat.getState().ownerId !== session.id) return
      if (useChat.getState().listenGroupId === threadId) useChat.getState().setListenGroup(null)
      if (useChat.getState().listenIgnoredGroupId === threadId) useChat.getState().setListenIgnoredGroup(null)
      useChat.getState().select(null)
      await invalidate()
    } catch (cause) { setIssue(chatError(cause, !!english)) }
  }
  const openGroupDialog = () => { setGroupName(''); setGroupMembers([]); setGroupIssue(''); setGroupOpen(true) }
  const createGroup = async () => {
    if (groupBusy) return
    if (!groupName.trim() || !groupMembers.length) { setGroupIssue(t('Введи название и выбери хотя бы одного друга.', 'Enter a name and choose at least one friend.')); return }
    setGroupBusy(true); setGroupIssue('')
    try {
      const created = await api.chat<ChatGroup>('create_group', { name: groupName.trim(), memberIds: groupMembers })
      if (useChat.getState().ownerId !== session.id) return
      setGroupOpen(false)
      await invalidate()
      selectConversation(created.id, 'group')
    } catch (cause) { setGroupIssue(chatError(cause, !!english)) } finally { setGroupBusy(false) }
  }
  const active = !!threadId && session.ready
  const visibleConversations = (inbox.data?.conversations || []).filter(item => ((item.kind === 'group' ? item.title || t('Группа', 'Group') : item.peer?.username || '')).toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  const visibleContacts = (contacts.data?.contacts || []).filter(person => person.username.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
  const musicOpen = musicMode !== null
  const attach = async (item: ChatMusicPick) => {
    if (threadId && activeKey) useChat.getState().edit(activeKey, { attachment: { id: item.id, kind: item.kind, title: item.title, artworkUrl: item.artworkUrl, artist: item.artist, url: item.url, album: item.album }, nonce: null })
    setMusicMode(null)
    window.setTimeout(() => composer.current?.focus({ preventScroll: true }), 0)
  }
  const conversationName = (item: Conversation) => item.kind === 'group' || (!item.peer && item.title) ? item.title || t('Группа', 'Group') : item.peer?.username || t('Диалог', 'Conversation')
  const lastPreview = (item: Conversation) => {
    const last = item.lastMessage
    if (!last) return item.kind === 'group' ? t('Новая группа', 'New group') : t('Новый диалог', 'New conversation')
    const body = last.text || last.attachment?.title || ''
    if (item.kind === 'group' && last.senderId !== session.id && last.sender?.username) return `${last.sender.username}: ${body}`
    return body
  }
  return <div className="page-content messages-page"><div className="messages-heading"><h1>{t('Чаты', 'Chats')}</h1><p>{t('Личные диалоги и группы Veirune с друзьями по взаимной подписке SoundCloud.', 'Veirune direct chats and groups with friends you mutually follow on SoundCloud.')}</p></div>
    {!session.ready && <div className="chat-empty">{session.error ? chatError(session.error, !!english) : session.enabled ? t('Подключаем сообщения…', 'Connecting messages…') : session.id ? t('Чаты временно недоступны. Попробуй ещё раз.', 'Chat is temporarily unavailable. Try again.') : t('Войди в аккаунт, чтобы открыть сообщения.', 'Sign in to open messages.')}</div>}
    {session.ready && <div className={`chat-layout ${active ? 'chat-selected' : ''}`}>
      <aside className="chat-list">
        <div className="chat-list-top">
          <input aria-label={t('Поиск диалогов и друзей', 'Search conversations and friends')} placeholder={t('Найти друга или группу…', 'Find a friend or group…')} value={search} onChange={event => setSearch(event.target.value)} />
          <div className="chat-list-actions">
            <button type="button" className="secondary-button chat-join-code" title={t('Войти по коду приглашения', 'Join with an invite code')} aria-label={t('Войти по коду приглашения', 'Join with an invite code')} onClick={() => setJoinOpen(true)}><Ticket size={15} /><span>{t('По коду', 'Invite code')}</span></button>
            <button type="button" className="secondary-button chat-new-group" onClick={openGroupDialog}><Users size={15} /><span>{t('Группа', 'Group')}</span></button>
          </div>
        </div>
        {inbox.error && <p role="alert">{chatError(inbox.error, !!english)}</p>}
        {visibleConversations.map(item => {
          const itemKind: ChatThreadKind = item.kind === 'group' ? 'group' : 'direct'
          const selected = item.id === threadId && itemKind === threadKind
          return <button className={`chat-list-person ${selected ? 'active' : ''}`} key={`${itemKind}:${item.id}`} onClick={() => selectConversation(item.id, itemKind)}>
            <Avatar person={item.peer} group={itemKind === 'group'} />
            <span><strong><StyledName name={conversationName(item)} id={itemKind === 'group' ? undefined : item.peer?.id}/>{itemKind === 'group' && item.memberCount ? ` · ${item.memberCount}` : ''}</strong><small>{lastPreview(item)}</small></span>
            {!!item.unread && <b className="chat-badge">{item.unread}</b>}
          </button>
        })}
        <h3>{t('Начать диалог', 'Start a conversation')}</h3>
        {contacts.isPending ? <LoaderCircle className="spin" /> : visibleContacts.map(person => <button className="chat-list-person" key={person.id} onClick={() => void choose(person)}><Avatar person={person} /><span><strong><StyledName id={person.id} name={person.username}/></strong><small>Veirune</small></span><Plus size={16} /></button>)}
        {!visibleContacts.length && !contacts.isPending && <p>{t('Здесь появятся друзья, с которыми вы взаимно подписаны в SoundCloud. Для переписки обоим нужен обновлённый Veirune.', 'Friends you mutually follow on SoundCloud will appear here. Both of you need an up-to-date Veirune app to chat.')}</p>}
        {(contacts.error || contacts.data?.degraded) && <button className="text-button" onClick={() => void contacts.refetch()}>{t('Не удалось проверить все подписки. Повторить', 'Could not check all follows. Retry')}</button>}
        {!!contacts.data?.blocked.length && <details><summary>{t('Заблокированные', 'Blocked users')}</summary>{contacts.data.blocked.map(person => <button key={person.id} className="text-button" onClick={() => void api.chat('block', { peerId: person.id, blocked: false }).then(invalidate).catch(cause => setIssue(chatError(cause, !!english)))}>{person.username} · {t('Разблокировать', 'Unblock')}</button>)}</details>}
      </aside>
      <section className="chat-conversation">{active ? <>
        <header className="chat-header">
          <button className="icon-button chat-back" aria-label={t('Все диалоги', 'All conversations')} onClick={() => useChat.getState().select(null)}><ArrowLeft size={17} /></button>
          {threadKind === 'group' ? <div className="chat-peer chat-peer-group"><Avatar group /><span className="chat-peer-text"><strong>{group?.title || t('Группа', 'Group')}</strong><small>{group?.memberCount || 0} {t('участников', 'members')}</small></span></div> : <button className="chat-peer" onClick={() => peer && useApp.getState().openArtist(peer.id, peer.username)}>{peer && <Avatar person={peer} />}<strong><StyledName id={peer?.id} name={peer?.username || t('Диалог', 'Conversation')}/></strong></button>}
          <div>
            {threadKind === 'group' ? <button className="icon-button" title={t('Выйти из группы', 'Leave group')} aria-label={t('Выйти из группы', 'Leave group')} onClick={() => void leaveGroup()}><LogOut size={17} /></button> : <>
              <button className="icon-button" title={t('Убрать диалог в архив', 'Archive conversation')} aria-label={t('Убрать диалог в архив', 'Archive conversation')} onClick={() => void action('archive')}><Archive size={17} /></button>
              <button className="icon-button" title={selfBlocked ? t('Разблокировать', 'Unblock') : t('Заблокировать', 'Block')} aria-label={selfBlocked ? t('Разблокировать', 'Unblock') : t('Заблокировать', 'Block')} onClick={() => void action('block')}><Ban size={17} /></button>
              <button className="icon-button" title={t('Пожаловаться', 'Report')} aria-label={t('Пожаловаться', 'Report')} onClick={() => setReportOpen(true)}><Flag size={17} /></button>
            </>}
          </div>
        </header>
        {threadKind === 'group' && threadId && <GroupListenSection key={threadId} groupId={threadId} group={group} sessionId={session.id} meId={session.id} english={!!english} />}
        <div className="chat-history" ref={scroller} aria-label={t('История диалога', 'Conversation history')} onScroll={() => { const el = scroller.current; if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70; markRead() }}>
          {feed.hasOlder && rows.length > 0 && <button className="text-button chat-older" disabled={olderBusy} onClick={() => void older()}>{t('Ранние сообщения', 'Earlier messages')}</button>}{page.isPending && <LoaderCircle className="spin" />}{page.error && <p role="alert">{chatError(page.error, !!english)}</p>}
          {rows.map(row => <article key={row.id} className={`chat-message ${row.senderId === session.id ? 'mine' : ''}`}><div className="chat-bubble">
            {threadKind === 'group' && row.senderId !== session.id && row.sender && <small className="chat-sender-name"><StyledName id={row.sender.id} name={row.sender.username}/></small>}
            {row.text && <ChatText text={row.text} english={!!english} />}{row.attachment && <MusicCard item={row.attachment} english={!!english} />}
            <small className="chat-message-time">{new Date(row.createdAt).toLocaleString(english ? 'en-US' : 'ru-RU', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}{row.senderId === session.id && <span title={threadKind === 'group' ? t('Отправлено', 'Sent') : row.id <= (page.data?.page.peerReadId || 0) ? t('Прочитано', 'Read') : t('Отправлено', 'Sent')}>{threadKind !== 'group' && row.id <= (page.data?.page.peerReadId || 0) ? <CheckCheck size={13} /> : t('Отправлено', 'Sent')}</span>}</small>
          </div></article>)}
        </div>
        <form className="chat-compose" onSubmit={event => { event.preventDefault(); void send() }}>
          {draft.attachment && <div className="chat-draft-music">{draft.attachment.artworkUrl ? <RemoteImage src={draft.attachment.artworkUrl} pixels={80} alt="" /> : <Music2 size={17} />}<span><strong>{draft.attachment.title}</strong><small>{draft.attachment.artist}</small></span><button type="button" className="icon-button" disabled={sending} aria-label={t('Убрать вложение', 'Remove attachment')} onClick={() => activeKey && useChat.getState().edit(activeKey, { attachment: null, nonce: null })}><X size={16} /></button></div>}
          {page.data && !page.isFetching && page.data.thread === activeKey && !page.data.page.canSend && <p>{t('Чтобы отправлять сообщения, нужна взаимная подписка и доступ к чату.', 'Mutual following and chat access are required to send messages.')}</p>}
          <div className="chat-compose-row">
            <button type="button" className="icon-button" disabled={sending || !page.data?.page.canSend} aria-label={t('Добавить музыку', 'Add music')} title={t('Добавить музыку', 'Add music')} onClick={() => setMusicMode('attach')}><Music2 size={19} /></button>
            <textarea ref={composer} disabled={sending || !page.data?.page.canSend} maxLength={4000} aria-label={t('Сообщение', 'Message')} placeholder={threadKind === 'group' ? t('Напиши группе…', 'Message the group…') : t('Напиши сообщение…', 'Write a message…')} value={draft.text} onChange={event => activeKey && useChat.getState().edit(activeKey, { text: event.target.value, nonce: null })} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } }} />
            <button className="primary-button" type="submit" disabled={sending || !page.data?.page.canSend || (!draft.text.trim() && !draft.attachment)} aria-label={t('Отправить', 'Send')}>{sending ? <LoaderCircle className="spin" size={18} /> : <Send size={18} />}</button>
          </div>
        </form>
      </> : <div className="chat-empty"><MessageCircle size={38} /><p>{t('Выбери диалог, группу или друга, чтобы начать общение.', 'Choose a conversation, group or friend to start chatting.')}</p></div>}</section>
    </div>}{issue && <p className="error-text" role="alert">{issue}</p>}
    <ChatMusicDialog open={musicOpen} mode="attach" english={!!english} onPick={attach} onClose={() => { setMusicMode(null); composer.current?.focus({ preventScroll: true }) }} />
    <Dialog.Root open={groupOpen} onOpenChange={setGroupOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="chat-share-dialog chat-group-dialog">
      <Dialog.Title>{t('Новая группа', 'New group')}</Dialog.Title>
      <Dialog.Description>{t('Создай группу с друзьями и слушайте музыку вместе.', 'Create a group with friends and listen together.')}</Dialog.Description>
      <input aria-label={t('Название группы', 'Group name')} placeholder={t('Название группы…', 'Group name…')} maxLength={80} value={groupName} onChange={event => setGroupName(event.target.value)} />
      <div className="chat-group-members">{contacts.isPending ? <LoaderCircle className="spin" /> : (contacts.data?.contacts || []).map(person => {
        const selected = groupMembers.includes(person.id)
        return <label key={person.id} className={selected ? 'selected' : ''}><input type="checkbox" checked={selected} onChange={event => setGroupMembers(list => event.target.checked ? [...list, person.id] : list.filter(id => id !== person.id))} /><Avatar person={person} /><strong><StyledName id={person.id} name={person.username}/></strong></label>
      })}{!contacts.isPending && !contacts.data?.contacts.length && <p>{t('Нужен хотя бы один друг с чатами Veirune.', 'You need at least one friend with Veirune chats.')}</p>}</div>
      {groupIssue && <p className="error-text" role="alert">{groupIssue}</p>}
      <div className="chat-group-actions"><button type="button" className="primary-button" disabled={groupBusy || !groupName.trim() || !groupMembers.length} onClick={() => void createGroup()}>{groupBusy ? <LoaderCircle className="spin" size={17} /> : <Users size={16} />} {t('Создать группу', 'Create group')}</button></div>
      <Dialog.Close className="icon-button chat-dialog-close" aria-label={t('Закрыть', 'Close')}><X size={18} /></Dialog.Close>
    </Dialog.Content></Dialog.Portal></Dialog.Root>
    <JoinInviteDialog open={joinOpen} english={!!english} initialCode={joinCode} onClose={() => { setJoinOpen(false); setJoinCode('') }} onJoined={group => { setJoinOpen(false); setJoinCode(''); void invalidate(); selectConversation(group.id, 'group') }} />
    <Dialog.Root open={reportOpen} onOpenChange={setReportOpen}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className="chat-share-dialog"><Dialog.Title>{t('Пожаловаться на диалог', 'Report conversation')}</Dialog.Title><Dialog.Description>{t('Собеседник будет заблокирован, а диалог убран в архив. Последние сообщения из диалога попадут в жалобу администратору Veirune.', 'The user will be blocked and the conversation archived. Recent messages will be included in the report to the Veirune administrator.')}</Dialog.Description><div className="chat-report-actions"><button className="secondary-button" onClick={() => void action('report', 'spam')}>{t('Спам', 'Spam')}</button><button className="secondary-button" onClick={() => void action('report', 'harassment')}>{t('Оскорбления', 'Harassment')}</button></div><Dialog.Close className="icon-button chat-dialog-close" aria-label={t('Закрыть', 'Close')}><X size={18} /></Dialog.Close></Dialog.Content></Dialog.Portal></Dialog.Root>
  </div>
}
