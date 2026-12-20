import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as Dialog from '@radix-ui/react-dialog'
import { Check, Copy, Crown, LoaderCircle, Lock, LockOpen, Music2, Plus, Radio, RefreshCw, Search, Send, Sparkles, Users, X } from 'lucide-react'
import { api } from './api'
import { chatError, type ChatHistory, type ChatInvite, type ChatInvitePreview, type ChatListenState, type ChatListenTrack, type ChatPerson, type ChatSavedPlaylist, type ChatSession } from './chatTypes'
import { buildGroupMix, sharedLikes, type GroupLikeSet, type GroupMix } from './groupMix'
import { canManageRoom } from './chatRoomState'
import { RemoteImage } from './RemoteImage'
import { artist, type Playlist, type Track } from './types'

function DialogFrame({ open, title, description, onClose, children, className = '' }: { open: boolean; title: string; description?: string; onClose: () => void; children: React.ReactNode; className?: string }) {
  return <Dialog.Root open={open} onOpenChange={value => { if (!value) onClose() }}><Dialog.Portal><Dialog.Overlay className="dialog-overlay" /><Dialog.Content className={`chat-share-dialog chat-room-dialog ${className}`}>
    <div className="chat-dialog-head">
      <div className="chat-dialog-title">
        <Dialog.Title>{title}</Dialog.Title>
        {description && <Dialog.Description>{description}</Dialog.Description>}
      </div>
      <Dialog.Close className="icon-button chat-dialog-close" aria-label="Закрыть"><X size={18} /></Dialog.Close>
    </div>
    <div className="chat-dialog-body">{children}</div>
  </Dialog.Content></Dialog.Portal></Dialog.Root>
}

function TrackLine({ track, added, busy, actionLabel, addedLabel, onPick }: { track: ChatListenTrack | Track; added: boolean; busy: boolean; actionLabel: string; addedLabel: string; onPick: () => void }) {
  const artwork = ('artworkUrl' in track ? track.artworkUrl : null) || ('artwork_url' in track ? track.artwork_url : null) || ('artwork' in track ? track.artwork?.['500x500'] : null)
  const name = 'artist' in track ? track.artist : artist(track as Track)
  return <button type="button" className="chat-pick-row" disabled={busy || added} onClick={onPick}>
    {artwork ? <RemoteImage src={artwork} pixels={100} alt="" /> : <span className="chat-pick-art"><Music2 size={18} /></span>}
    <span><strong>{track.title}</strong><small>{name}</small></span>
    <span className={`chat-pick-action ${added ? 'done' : ''}`}>
      {busy ? <LoaderCircle className="spin" size={14} /> : added ? <Check size={14} /> : <Plus size={14} />}
      <span>{added ? addedLabel : actionLabel}</span>
    </span>
  </button>
}

export function InviteRoomDialog({ open, groupId, groupTitle, english, onClose }: { open: boolean; groupId: number; groupTitle: string; english: boolean; onClose: () => void }) {
  const t = (ru: string, en: string) => english ? en : ru
  const [invite, setInvite] = useState<ChatInvite | null>(null)
  const [busy, setBusy] = useState(false), [issue, setIssue] = useState(''), [copied, setCopied] = useState(false)
  const create = async () => {
    if (busy) return
    setBusy(true); setIssue('')
    try { setInvite(await api.chat<ChatInvite>('create_invite', { groupId, expiresInHours: 24 })) }
    catch (cause) { setIssue(chatError(cause, english)) } finally { setBusy(false) }
  }
  useEffect(() => { if (!open) return; setInvite(null); setIssue(''); setCopied(false); void create() }, [open, groupId])
  const link = invite ? `veirune://join/${invite.code}` : ''
  const copy = async () => {
    if (!link) return
    try { await navigator.clipboard.writeText(link); setCopied(true); window.setTimeout(() => setCopied(false), 2500) } catch { setIssue(link) }
  }
  return <DialogFrame open={open} title={t('Пригласить в группу', 'Invite to group')} description={groupTitle} onClose={onClose} className="chat-invite-dialog">
    <p className="chat-dialog-hint">{t('Отправь другу ссылку или код — он вступит в группу и попадёт в общую комнату. Ссылка действует 24 часа.', 'Send a friend the link or code — they join the group and the shared room. The link is valid for 24 hours.')}</p>
    {busy && !invite && <div className="chat-room-loading"><LoaderCircle className="spin" size={17} /><span>{t('Создаём приглашение…', 'Creating invite…')}</span></div>}
    {invite && <>
      <div className="chat-invite-code">{invite.code}</div>
      <small className="chat-invite-expiry">{t('Действует до', 'Valid until')} {new Date(invite.expiresAt).toLocaleString(english ? 'en-US' : 'ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>
      <div className="chat-invite-link">{link}</div>
      <div className="chat-invite-actions">
        <button type="button" className="primary-button" onClick={() => void copy()}>{copied ? <Check size={15} /> : <Copy size={15} />}{copied ? t('Скопировано', 'Copied') : t('Скопировать ссылку', 'Copy link')}</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void create()}><RefreshCw size={14} />{t('Новый код', 'New code')}</button>
        <button type="button" className="secondary-button" onClick={() => { void navigator.clipboard?.writeText(invite.code).catch(() => {}) }}><Copy size={14} />{t('Код', 'Code')}</button>
      </div>
    </>}
    {issue && <p className="error-text" role="alert">{issue}</p>}
  </DialogFrame>
}

export function JoinInviteDialog({ open, english, initialCode = '', onClose, onJoined }: { open: boolean; english: boolean; initialCode?: string; onClose: () => void; onJoined: (group: import('./chatTypes').ChatGroup) => void }) {
  const t = (ru: string, en: string) => english ? en : ru
  const [code, setCode] = useState(initialCode.toUpperCase()), [preview, setPreview] = useState<ChatInvitePreview | null>(null), [busy, setBusy] = useState(false), [loading, setLoading] = useState(false), [issue, setIssue] = useState('')
  const lookup = async (raw = code) => {
    const clean = raw.replace(/\s+/g, '').toUpperCase().slice(0, 10)
    setCode(clean); setPreview(null); setIssue('')
    if (clean.length !== 10) { if (clean) setIssue(t('Код состоит из 10 символов.', 'The code has 10 characters.')); return }
    setLoading(true)
    try { setPreview(await api.chat<ChatInvitePreview>('invite_preview', { code: clean })) }
    catch (cause) { setIssue(chatError(cause, english)) } finally { setLoading(false) }
  }
  useEffect(() => { if (!open) return; setCode(initialCode.toUpperCase()); setPreview(null); setIssue(''); if (initialCode.trim()) void lookup(initialCode) }, [open, initialCode])
  const join = async () => {
    if (busy || !preview) return
    setBusy(true); setIssue('')
    try { onJoined(await api.chat('join_invite', { code: preview.code })) } catch (cause) { setIssue(chatError(cause, english)) } finally { setBusy(false) }
  }
  return <DialogFrame open={open} title={t('Войти по коду', 'Join with a code')} description={t('Введи код приглашения, чтобы открыть группу и общую комнату.', 'Enter an invite code to open the group and shared room.')} onClose={onClose} className="chat-join-dialog">
    <form className="chat-invite-form" onSubmit={event => { event.preventDefault(); void lookup() }}>
      <input value={code} maxLength={10} placeholder="A1B2C3D4E5" autoComplete="off" aria-label={t('Код приглашения', 'Invite code')} onChange={event => setCode(event.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase())} />
      <button className="primary-button" disabled={loading || code.length !== 10}>{loading ? <LoaderCircle className="spin" size={15} /> : <Send size={15} />}{t('Проверить', 'Check')}</button>
    </form>
    {preview && <div className="chat-invite-preview">
      <span className="chat-avatar chat-group-avatar"><Users size={17} /></span>
      <span><strong>{preview.title}</strong><small>{preview.memberCount} {t('участников', 'members')} · {preview.joined ? t('ты уже в группе', 'already a member') : t('приглашение активно', 'invite is active')}</small></span>
      <button className="primary-button" disabled={busy} onClick={() => void join()}>{busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}{preview.joined ? t('Открыть', 'Open') : t('Вступить', 'Join')}</button>
    </div>}
    {issue && <p className="error-text" role="alert">{issue}</p>}
  </DialogFrame>
}

export function RoomManageDialog({ open, groupId, room, members, meId, english, onUpdated, onClose }: { open: boolean; groupId: number; room: ChatListenState | null; members: ChatPerson[]; meId: number; english: boolean; onUpdated: (room: ChatListenState) => void; onClose: () => void }) {
  const t = (ru: string, en: string) => english ? en : ru
  const [busy, setBusy] = useState(''), [issue, setIssue] = useState('')
  if (!room) return null
  const manage = canManageRoom(room, meId)
  const host = members.find(person => person.id === room.controllerId) || room.controller
  const run = async (key: string, task: () => Promise<ChatListenState>) => {
    if (!manage || busy) return
    setBusy(key); setIssue('')
    try { onUpdated(await task()) } catch (cause) { setIssue(chatError(cause, english)) } finally { setBusy('') }
  }
  return <DialogFrame open={open} title={t('Ведущий и управление', 'Host & controls')} description={t('Настройки комнаты и передача пульта', 'Room settings and remote transfer')} onClose={onClose} className="chat-manage-dialog">
    <div className="chat-room-manage">
      <div className="chat-room-host"><span className="chat-room-host-icon"><Crown size={17} /></span><span><small>{t('Ведущий комнаты', 'Room host')}</small><strong>{host?.username || '—'}</strong></span></div>
      {!manage && <p className="chat-dialog-hint">{t('Менять настройки и передавать пульт может только ведущий или создатель группы.', 'Only the host or group creator can change settings and transfer the remote.')}</p>}
      <div className="chat-room-settings">
        <button type="button" className={`chat-room-setting ${room.hostOnly ? 'on' : ''}`} disabled={!manage || !!busy} onClick={() => void run('hostOnly', () => api.chat<ChatListenState>('listen_settings', { groupId, hostOnly: !room.hostOnly }))}>
          <span className="chat-room-setting-icon">{room.hostOnly ? <Lock size={16} /> : <LockOpen size={16} />}</span><span><strong>{t('Только ведущий управляет', 'Host controls playback')}</strong><small>{t('Пауза, перемотка и переключение треков доступны только ведущему.', 'Only the host can pause, seek or skip tracks.')}</small></span><i className="chat-room-switch" />
        </button>
        <button type="button" className={`chat-room-setting ${room.seekLocked ? 'on' : ''}`} disabled={!manage || !!busy} onClick={() => void run('seekLocked', () => api.chat<ChatListenState>('listen_settings', { groupId, seekLocked: !room.seekLocked }))}>
          <span className="chat-room-setting-icon">{room.seekLocked ? <Lock size={16} /> : <LockOpen size={16} />}</span><span><strong>{t('Заблокировать перемотку', 'Lock seeking')}</strong><small>{t('Ползунок позиции отключается для всех участников.', 'The position slider is disabled for everyone.')}</small></span><i className="chat-room-switch" />
        </button>
      </div>
      <h3>{t('Передать пульт', 'Transfer remote')}</h3>
      <div className="chat-room-member-list">{members.map(person => {
        const current = person.id === room.controllerId
        return <button type="button" key={person.id} className={current ? 'selected' : ''} disabled={!manage || !!busy || current} onClick={() => void run(`host:${person.id}`, () => api.chat<ChatListenState>('listen_host', { groupId, userId: person.id }))}>
          <span className="chat-avatar">{person.avatarUrl ? <RemoteImage src={person.avatarUrl} pixels={80} alt="" /> : person.username.slice(0, 1).toUpperCase()}</span><span><strong>{person.username}</strong><small>{current ? t('Сейчас ведёт', 'Currently hosting') : person.id === meId ? t('Это ты', 'This is you') : t('Сделать ведущим', 'Make host')}</small></span>{busy === `host:${person.id}` ? <LoaderCircle className="spin" size={15} /> : current ? <Crown size={15} /> : <Radio size={15} />}
        </button>
      })}</div>
      {issue && <p className="error-text" role="alert">{issue}</p>}
    </div>
  </DialogFrame>
}

export function RoomHistoryDialog({ open, groupId, groupTitle, english, onSave, onClose }: { open: boolean; groupId: number; groupTitle: string; english: boolean; onSave: (sessionId: number) => void; onClose: () => void }) {
  const t = (ru: string, en: string) => english ? en : ru
  const [history, setHistory] = useState<ChatHistory | null>(null), [loading, setLoading] = useState(false), [error, setError] = useState('')
  const load = async () => {
    setLoading(true); setError('')
    try { setHistory(await api.chat<ChatHistory>('listen_history', { groupId, limit: 20 })) } catch (cause) { setError(chatError(cause, english)) } finally { setLoading(false) }
  }
  useEffect(() => { if (open) void load() }, [open, groupId])
  return <DialogFrame open={open} title={`${t('История комнаты', 'Room history')} · ${groupTitle}`} description={t('Что слушали вместе, и сохранение сессий в плейлист', 'What you listened to together, and saving sessions as playlists')} onClose={onClose} className="chat-history-dialog">
    <div className="chat-room-history">
      <div className="chat-room-history-top"><p className="chat-dialog-hint">{t('Обложки, участники и быстрый переход к сохранению сессии.', 'Covers, participants and a quick way to save any session.')}</p><button type="button" className="icon-button" onClick={() => void load()} disabled={loading} aria-label={t('Обновить', 'Refresh')}>{loading ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}</button></div>
      {error && <p className="error-text" role="alert">{error}</p>}
      {loading && !history && <div className="chat-room-loading"><LoaderCircle className="spin" size={17} /><span>{t('Загружаем историю…', 'Loading history…')}</span></div>}
      {history?.sessions.map((session: ChatSession) => <article className="chat-room-history-card" key={session.id}>
        <header><div><strong>{new Date(session.startedAt).toLocaleString(english ? 'en-US' : 'ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</strong><small>{session.endedAt ? t('Сессия завершена', 'Session ended') : t('Идёт сейчас', 'Ongoing')} · {session.tracks.length} {t('треков', 'tracks')}</small></div><button type="button" className="secondary-button" onClick={() => onSave(session.id)}><Plus size={14} />{t('В плейлист', 'Save')}</button></header>
        <div className="chat-room-people">{session.participants.map(person => <span key={person.id}>{person.avatarUrl ? <RemoteImage src={person.avatarUrl} pixels={60} alt="" /> : <i>{person.username.slice(0, 1).toUpperCase()}</i>}{person.username}</span>)}</div>
        {session.tracks.length ? <div className="chat-room-history-tracks">{session.tracks.map((entry, index) => <div key={`${session.id}:${index}:${entry.track.id}`} className="chat-room-history-track">{entry.track.artworkUrl ? <RemoteImage src={entry.track.artworkUrl} pixels={100} alt="" /> : <span><Music2 size={16} /></span>}<div><strong>{entry.track.title}</strong><small>{entry.track.artist}</small></div></div>)}</div> : <p className="chat-dialog-hint">{t('В этой сессии ещё не было треков.', 'No tracks in this session yet.')}</p>}
      </article>)}
      {history && !history.sessions.length && !loading && <p className="chat-dialog-hint chat-dialog-empty">{t('Пока нет совместных сессий. Добавь первый трек в комнату.', 'No listening sessions yet. Add the first track to the room.')}</p>}
    </div>
  </DialogFrame>
}

export function SaveRoomDialog({ open, groupId, groupTitle, sessionId, hasQueue, english, onClose }: { open: boolean; groupId: number; groupTitle: string; sessionId?: number; hasQueue: boolean; english: boolean; onClose: () => void }) {
  const t = (ru: string, en: string) => english ? en : ru
  const queryClient = useQueryClient()
  const [title, setTitle] = useState(`${t('Совместное прослушивание', 'Listening together')} · ${groupTitle}`), [includeQueue, setIncludeQueue] = useState(false), [busy, setBusy] = useState(false), [issue, setIssue] = useState(''), [saved, setSaved] = useState<ChatSavedPlaylist | null>(null)
  useEffect(() => { if (!open) return; setTitle(`${t('Совместное прослушивание', 'Listening together')} · ${groupTitle}`); setIncludeQueue(false); setIssue(''); setSaved(null) }, [open, groupId, sessionId])
  const save = async () => {
    if (busy || !title.trim()) return
    setBusy(true); setIssue('')
    try {
      setSaved(await api.chat<ChatSavedPlaylist>('listen_save', { groupId, title: title.trim(), ...(sessionId ? { sessionId } : {}), includeQueue }))
      void queryClient.invalidateQueries({ queryKey: ['playlists'] })
    } catch (cause) { setIssue(chatError(cause, english)) } finally { setBusy(false) }
  }
  return <DialogFrame open={open} title={t('Сохранить комнату в плейлист', 'Save room as playlist')} description={t('Приватный плейлист в твоём SoundCloud', 'A private playlist in your SoundCloud')} onClose={onClose} className="chat-save-dialog">
    <div className="chat-save-room">
      {saved ? <div className="chat-save-room-done"><span><Check size={22} /></span><h3>{saved.title}</h3><p>{saved.trackCount} {t('треков сохранено в приватный плейлист SoundCloud', 'tracks saved to a private SoundCloud playlist')}</p><button className="primary-button" type="button" onClick={onClose}>{t('Готово', 'Done')}</button></div> : <>
        <p className="chat-dialog-hint">{t('Треки сессии попадут в новый приватный плейлист твоего аккаунта SoundCloud.', 'Session tracks will be saved to a new private playlist in your SoundCloud account.')}</p>
        <label className="chat-field-label" htmlFor="room-playlist-title">{t('Название плейлиста', 'Playlist title')}</label>
        <input id="room-playlist-title" value={title} maxLength={80} aria-label={t('Название плейлиста', 'Playlist title')} onChange={event => setTitle(event.target.value)} />
        {hasQueue && <label className="chat-room-check"><input type="checkbox" checked={includeQueue} onChange={event => setIncludeQueue(event.target.checked)} /><span>{t('Добавить треки, оставшиеся в очереди', 'Also include tracks still in the queue')}</span></label>}
        {issue && <p className="error-text" role="alert">{issue}</p>}
        <div className="chat-dialog-actions"><button className="primary-button" type="button" disabled={busy || !title.trim()} onClick={() => void save()}>{busy ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}{t('Сохранить плейлист', 'Save playlist')}</button></div>
      </>}
    </div>
  </DialogFrame>
}

export function GroupTasteDialog({ open, groupId, groupTitle, members, room, english, onAdd, onClose }: { open: boolean; groupId: number; groupTitle: string; members: ChatPerson[]; room: ChatListenState | null; english: boolean; onAdd: (track: ChatListenTrack) => Promise<void>; onClose: () => void }) {
  const t = (ru: string, en: string) => english ? en : ru
  const [mix, setMix] = useState<GroupMix | null>(null), [loaded, setLoaded] = useState(0), [loading, setLoading] = useState(false), [error, setError] = useState(''), [issue, setIssue] = useState(''), [busy, setBusy] = useState(''), [added, setAdded] = useState<Set<number>>(new Set())
  useEffect(() => {
    if (!open) return
    let alive = true
    setLoading(true); setError(''); setMix(null); setIssue(''); setAdded(new Set())
    void (async () => {
      try {
        const results = await Promise.allSettled(members.map(member => api.tracks('artist_likes', undefined, member.id)))
        if (!alive) return
        const sets: GroupLikeSet[] = []
        results.forEach((result, index) => { if (result.status === 'fulfilled' && result.value.status === 'ready' && result.value.data.length) sets.push({ member: { id: members[index].id, username: members[index].username }, likes: result.value.data }) })
        if (!sets.length) { setError(t('Не удалось загрузить лайки участников. Возможно, они закрыты в SoundCloud.', 'Could not load members’ likes. They may be private on SoundCloud.')); return }
        const seeds = sharedLikes(sets, 3).map(row => row.track)
        if (!seeds.length) { const seen = new Set<number>(); for (const set of sets) { for (const track of set.likes) { if (seen.has(track.id)) continue; seen.add(track.id); seeds.push(track); break } if (seeds.length >= 3) break } }
        const related = await Promise.allSettled(seeds.map(seed => api.tracks('related', undefined, seed.id)))
        if (!alive) return
        const exclude = new Set<number>([...(room?.current ? [room.current.id] : []), ...(room?.queue || []).map(row => row.track.id)])
        const disliked = await api.waveDislikes().catch(() => [] as Track[])
        disliked.forEach(track => exclude.add(track.id))
        setLoaded(sets.length)
        setMix(buildGroupMix({ sets, relatedGroups: related.flatMap(result => result.status === 'fulfilled' && result.value.status === 'ready' ? [result.value.data] : []), excludeIds: exclude, limit: 24 }))
      } catch (cause) { if (alive) setError(chatError(cause, english)) } finally { if (alive) setLoading(false) }
    })()
    return () => { alive = false }
  }, [open, groupId])
  const toListenTrack = (track: Track): ChatListenTrack => ({ id: track.id, kind: 'track', title: track.title, artist: artist(track), url: track.permalink_url || '', artworkUrl: track.artwork_url || track.artwork?.['500x500'] || null, album: false, durationMs: track.full_duration_ms || track.duration || 0 })
  const add = async (track: Track, key = `t:${track.id}`) => {
    if (busy) return
    setBusy(key); setIssue('')
    try { await onAdd(toListenTrack(track)); setAdded(prev => new Set(prev).add(track.id)) } catch (cause) { setIssue(chatError(cause, english)) } finally { setBusy('') }
  }
  const wave = async () => {
    if (!mix || busy) return
    const pool: Track[] = [], seen = new Set<number>()
    for (const row of mix.shared.slice(0, 5)) if (!added.has(row.track.id) && !seen.has(row.track.id)) { seen.add(row.track.id); pool.push(row.track) }
    for (const track of mix.suggestions.slice(0, 7)) if (!added.has(track.id) && !seen.has(track.id)) { seen.add(track.id); pool.push(track) }
    if (!pool.length) return
    setBusy('wave'); setIssue('')
    let count = 0
    for (const track of pool) { try { await onAdd(toListenTrack(track)); setAdded(prev => new Set(prev).add(track.id)); count += 1 } catch {} }
    setBusy(''); if (!count) setIssue(t('Не удалось добавить треки в очередь.', 'Could not add tracks to the queue.'))
  }
  return <DialogFrame open={open} title={`${t('Общий вкус', 'Group taste')} · ${groupTitle}`} description={t('Подборка по лайкам всех участников', 'Picks based on everyone’s likes')} onClose={onClose} className="chat-taste-dialog">
    <div className="chat-group-mix">
      <p className="chat-dialog-hint">{t('Смотрим лайки участников: что нравится всем и что может зайти всей группе.', 'We look at members’ likes: tracks everyone loves and tracks the whole group may enjoy.')}</p>
      {loading && <div className="chat-room-loading"><Sparkles size={17} /><span>{t('Собираем общие лайки участников…', 'Collecting members’ shared likes…')}</span></div>}
      {error && <p className="error-text" role="alert">{error}</p>}
      {issue && <p className="error-text" role="alert">{issue}</p>}
      {mix && <>
        {loaded < members.length && <p className="chat-dialog-hint">{t(`Удалось загрузить лайки ${loaded} из ${members.length} участников.`, `Loaded likes for ${loaded} of ${members.length} members.`)}</p>}
        <div className="chat-taste-summary">
          {!!mix.topGenres.length && <div className="chat-room-genres">{mix.topGenres.map(genre => <span key={genre}>{genre}</span>)}</div>}
          {(mix.shared.length > 0 || mix.suggestions.length > 0) && <button type="button" className="primary-button" disabled={!!busy} onClick={() => void wave()}>{busy === 'wave' ? <LoaderCircle className="spin" size={15} /> : <Sparkles size={15} />}{t('Включить общую волну', 'Start group wave')}</button>}
        </div>
        {!!mix.shared.length && <section className="chat-taste-section"><h3>{t('Нравится нескольким', 'Liked by several')}</h3><div className="chat-pick-list">{mix.shared.map(row => <TrackLine key={row.track.id} track={row.track} added={added.has(row.track.id)} busy={busy === `t:${row.track.id}`} actionLabel={t('В очередь', 'Add')} addedLabel={t('Добавлено', 'Added')} onPick={() => void add(row.track)} />)}</div></section>}
        {!!mix.suggestions.length && <section className="chat-taste-section"><h3>{t('Может понравиться всем', 'Suggested for the group')}</h3><div className="chat-pick-list">{mix.suggestions.map(track => <TrackLine key={track.id} track={track} added={added.has(track.id)} busy={busy === `t:${track.id}`} actionLabel={t('В очередь', 'Add')} addedLabel={t('Добавлено', 'Added')} onPick={() => void add(track)} />)}</div></section>}
        {!mix.shared.length && !mix.suggestions.length && <p className="chat-dialog-hint chat-dialog-empty">{t('Пока не удалось подобрать общий трек. Добавьте музыку в очередь вручную.', 'No group picks yet. Add music to the queue manually.')}</p>}
      </>}
    </div>
  </DialogFrame>
}

export type ChatMusicPick = { kind: 'track' | 'playlist'; id: number; title: string; artist: string; artworkUrl: string | null; url: string; album: boolean; durationMs?: number }

export function ChatMusicDialog({ open, mode, english, onPick, onClose }: { open: boolean; mode: 'attach' | 'queue'; english: boolean; onPick: (item: ChatMusicPick) => Promise<void> | void; onClose: () => void }) {
  const t = (ru: string, en: string) => english ? en : ru
  const [source, setSource] = useState<'likes' | 'uploads' | 'playlists' | 'cloud'>('likes')
  const [query, setQuery] = useState(''), [searchKind, setSearchKind] = useState<'tracks' | 'playlists'>('tracks')
  const [issue, setIssue] = useState(''), [busy, setBusy] = useState(''), [added, setAdded] = useState<Set<string>>(new Set()), [limit, setLimit] = useState(150)
  const [settled, setSettled] = useState('')
  useEffect(() => { if (!open) { setQuery(''); setSettled(''); setIssue(''); setAdded(new Set()); setSource('likes'); setLimit(150) } }, [open])
  useEffect(() => { const timer = window.setTimeout(() => setSettled(query.trim()), 350); return () => window.clearTimeout(timer) }, [query])
  useEffect(() => { setIssue('') }, [source, searchKind, settled])
  const useData = <T,>(queryKey: unknown[], load: () => Promise<import('./types').Data<T>>, enabled: boolean, fallback: T) => useQuery({
    queryKey, queryFn: load, enabled: open && enabled,
    refetchInterval: result => result.state.data?.status === 'loading' ? 1200 : false,
  })
  const likes = useData<Track[]>(['tracks', 'likes', undefined, undefined], () => api.tracks('likes'), true, [])
  const uploads = useData<Track[]>(['tracks', 'uploads'], () => api.tracks('uploads'), true, [])
  const mine = useData<Playlist[]>(['playlists', 'mine'], () => api.playlists('mine'), true, [])
  const liked = useData<Playlist[]>(['playlists', 'liked'], () => api.playlists('liked'), true, [])
  const cloudTracks = useData<Track[]>(['chat-music-cloud', 'tracks', settled], () => api.tracks('search', settled), source === 'cloud' && searchKind === 'tracks' && !!settled, [])
  const cloudPlaylists = useData<Playlist[]>(['chat-music-cloud', 'playlists', settled], () => api.playlists('search', settled), source === 'cloud' && searchKind === 'playlists' && !!settled, [])
  const ready = <T,>(result: ReturnType<typeof useData<T>>, fallback: T): T => result.data?.status === 'ready' ? result.data.data : fallback
  const localLikes = ready(likes, [] as Track[]), localUploads = ready(uploads, [] as Track[])
  const localPlaylists = useMemo(() => [...new Map([...ready(mine, [] as Playlist[]), ...ready(liked, [] as Playlist[])].map(list => [list.id, list])).values()], [mine.data, liked.data])
  const needle = query.trim().toLocaleLowerCase()
  const activeLocal = source === 'likes' ? [likes] : source === 'uploads' ? [uploads] : source === 'playlists' ? [mine, liked] : []
  const loadingLocal = activeLocal.some(result => !result.data || result.data.status === 'loading')
  const searching = source === 'cloud' && !!settled && (cloudTracks.isFetching || cloudPlaylists.isFetching || cloudTracks.data?.status === 'loading' || cloudPlaylists.data?.status === 'loading')
  const tracks = useMemo(() => {
    const base = source === 'likes' ? localLikes : source === 'uploads' ? localUploads : source === 'cloud' && searchKind === 'tracks' ? ready(cloudTracks, [] as Track[]) : []
    return base.filter(track => !needle || `${track.title} ${artist(track)}`.toLocaleLowerCase().includes(needle))
  }, [source, searchKind, localLikes, localUploads, cloudTracks.data, needle])
  const playlists = useMemo(() => {
    const base = source === 'playlists' ? localPlaylists : source === 'cloud' && searchKind === 'playlists' ? ready(cloudPlaylists, [] as Playlist[]) : []
    return base.filter(list => !needle || `${list.title} ${list.user?.username || ''}`.toLocaleLowerCase().includes(needle))
  }, [source, searchKind, localPlaylists, cloudPlaylists.data, needle])
  useEffect(() => {
    const failed = [likes, uploads, mine, liked, cloudTracks, cloudPlaylists].map(result => result.data).find(data => data?.status === 'failed') as { status: 'failed'; data: string } | undefined
    if (failed) setIssue(failed.data)
  }, [likes.data, uploads.data, mine.data, liked.data, cloudTracks.data, cloudPlaylists.data])
  const chooseTrack = async (track: Track) => {
    const key = `track:${track.id}`
    if (busy || (mode === 'queue' && added.has(key))) return
    setBusy(key); setIssue('')
    try { await onPick({ kind: 'track', id: track.id, title: track.title, artist: artist(track), artworkUrl: track.artwork_url || track.artwork?.['500x500'] || null, url: track.permalink_url || '', album: false, durationMs: track.full_duration_ms || track.duration || 0 }); if (mode === 'queue') setAdded(prev => new Set(prev).add(key)) } catch (cause) { setIssue(chatError(cause, english)) } finally { setBusy('') }
  }
  const choosePlaylist = async (list: Playlist) => {
    const key = `playlist:${list.id}`
    if (busy || (mode === 'queue' && added.has(key))) return
    setBusy(key); setIssue('')
    try { await onPick({ kind: 'playlist', id: list.id, title: list.title, artist: list.user?.username || '', artworkUrl: list.artwork_url || list.artwork?.['500x500'] || null, url: list.permalink_url || '', album: !!(list.is_album || list.playlist_type === 'album' || list.set_type === 'album'), durationMs: 0 }); if (mode === 'queue') setAdded(prev => new Set(prev).add(key)) } catch (cause) { setIssue(chatError(cause, english)) } finally { setBusy('') }
  }
  const listTracks = tracks, listPlaylists = playlists
  useEffect(() => setLimit(150), [source, needle, searchKind])
  const shownTracks = listTracks.slice(0, limit), shownPlaylists = listPlaylists.slice(0, limit)
  const total = listTracks.length + listPlaylists.length
  const shown = shownTracks.length + shownPlaylists.length
  const more = total > shown
  const actionLabel = (key: string) => mode !== 'queue' ? t('Выбрать', 'Choose') : added.has(key) ? t('Добавлено', 'Added') : t('В очередь', 'Add')
  const countLabel = source === 'likes' ? `${t('Лайков', 'Likes')}: ${localLikes.length}` : source === 'uploads' ? `${t('Загрузок', 'Uploads')}: ${localUploads.length}` : source === 'playlists' ? `${t('Плейлистов', 'Playlists')}: ${localPlaylists.length}` : settled ? `${t('Найдено', 'Found')}: ${total}` : t('Поиск по SoundCloud', 'Search SoundCloud')
  return <DialogFrame open={open} title={mode === 'queue' ? t('Добавить в общую очередь', 'Add to shared queue') : t('Добавить музыку', 'Add music')} description={mode === 'queue' ? t('Трек увидят и услышат все участники группы', 'Everyone in the group will hear this track') : t('Твои лайки, загрузки, плейлисты или поиск SoundCloud', 'Your likes, uploads, playlists or SoundCloud search')} onClose={onClose} className="chat-music-dialog">
    <div className="chat-pick-search"><Search size={18} aria-hidden="true" /><input aria-label={t('Найти музыку', 'Find music')} value={query} onChange={event => setQuery(event.target.value)} placeholder={t('Найти в лайках, плейлистах или SoundCloud…', 'Search likes, playlists or SoundCloud…')} /></div>
    <div className="chat-pick-toolbar">
      <div className="chat-pick-tabs" role="tablist">
        {([['likes', 'Лайки', 'Likes'], ['uploads', 'Загрузки', 'Uploads'], ['playlists', 'Плейлисты', 'Playlists'], ['cloud', 'SoundCloud', 'SoundCloud']] as const).map(row => <button key={row[0]} type="button" role="tab" aria-selected={source === row[0]} className={source === row[0] ? 'active' : ''} onClick={() => setSource(row[0])}>{t(row[1], row[2])}</button>)}
      </div>
      <small className="chat-pick-count">{countLabel}</small>
    </div>
    {source === 'cloud' && <div className="chat-pick-tabs secondary" role="tablist"><button type="button" role="tab" aria-selected={searchKind === 'tracks'} className={searchKind === 'tracks' ? 'active' : ''} onClick={() => setSearchKind('tracks')}>{t('Треки', 'Tracks')}</button><button type="button" role="tab" aria-selected={searchKind === 'playlists'} className={searchKind === 'playlists' ? 'active' : ''} onClick={() => setSearchKind('playlists')}>{t('Плейлисты', 'Playlists')}</button></div>}
    {(loadingLocal || searching) && <div className="chat-pick-loading"><LoaderCircle className="spin" size={17} /><span>{source === 'cloud' ? t('Ищем в SoundCloud…', 'Searching SoundCloud…') : t('Загружаем подборку…', 'Loading your music…')}</span></div>}
    {issue && <p className="error-text" role="alert">{issue}</p>}
    <div className="chat-pick-list">
      {source === 'cloud' && !query.trim() && <div className="chat-pick-state"><Search size={22} /><strong>{t('Поиск по SoundCloud', 'Search SoundCloud')}</strong><span>{t('Введи название трека или плейлиста, чтобы добавить его в комнату.', 'Type a track or playlist name to add it to the room.')}</span></div>}
      {shownTracks.map(track => {
        const key = `track:${track.id}`
        const artwork = track.artwork_url || track.artwork?.['500x500'] || null
        const done = mode === 'queue' && added.has(key)
        return <button type="button" className="chat-pick-row" key={key} disabled={!!busy || done} onClick={() => void chooseTrack(track)}>{artwork ? <RemoteImage src={artwork} pixels={100} alt="" /> : <span className="chat-pick-art"><Music2 size={18} /></span>}<span><strong>{track.title}</strong><small>{artist(track)}</small></span><span className={`chat-pick-action ${done ? 'done' : ''}`}>{busy === key ? <LoaderCircle className="spin" size={14} /> : done ? <Check size={14} /> : <Plus size={14} />}<span>{actionLabel(key)}</span></span></button>
      })}
      {shownPlaylists.map(list => {
        const key = `playlist:${list.id}`
        const artwork = list.artwork_url || list.artwork?.['500x500'] || null
        const done = mode === 'queue' && added.has(key)
        return <button type="button" className="chat-pick-row" key={key} disabled={!!busy || done} onClick={() => void choosePlaylist(list)}>{artwork ? <RemoteImage src={artwork} pixels={100} alt="" /> : <span className="chat-pick-art"><Music2 size={18} /></span>}<span><strong>{list.title}</strong><small>{list.user?.username || t('Плейлист', 'Playlist')}{list.track_count ? ` · ${list.track_count} ${t('треков', 'tracks')}` : ''}</small></span><span className={`chat-pick-action ${done ? 'done' : ''}`}>{busy === key ? <LoaderCircle className="spin" size={14} /> : done ? <Check size={14} /> : <Plus size={14} />}<span>{actionLabel(key)}</span></span></button>
      })}
      {more && <button type="button" className="secondary-button chat-pick-more" onClick={() => setLimit(value => value + 150)}>{t(`Показано ${shown} из ${total} · Показать ещё`, `Showing ${shown} of ${total} · Show more`)}</button>}
      {!loadingLocal && !searching && source !== 'cloud' && !total && <div className="chat-pick-state"><Music2 size={22} /><strong>{needle ? t('Ничего не нашлось', 'Nothing found') : t('Здесь пока пусто', 'Nothing here yet')}</strong><span>{needle ? t('Попробуй поиск по SoundCloud — там можно найти больше музыки.', 'Try SoundCloud search to find more music.') : t('Лайкни или загрузи трек — он появится здесь.', 'Like or upload a track and it will appear here.')}</span></div>}
      {source === 'cloud' && query.trim() && !searching && !total && <div className="chat-pick-state"><Search size={22} /><strong>{t('Ничего не нашлось', 'Nothing found')}</strong><span>{t('Попробуй другое название или переключи тип поиска.', 'Try another name or switch the search type.')}</span></div>}
    </div>
  </DialogFrame>
}
