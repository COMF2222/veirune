import type { ChatAction, ChatAttachment, ChatGroup, ChatHistory, ChatInvite, ChatListenState, ChatListenTrack, ChatMessage, ChatPerson, ChatSavedPlaylist, ChatSession, Conversation } from './chatTypes'

const peer: ChatPerson = { id: 2, username: 'Luna Waves · демо', avatarUrl: null, permalinkUrl: null }
const me: ChatPerson = { id: 1, username: 'SoundCloud Demo', avatarUrl: null, permalinkUrl: null }
let rows: ChatMessage[] = [{ id: 1, threadId: 1, senderId: 2, text: 'Привет! Здесь можно проверить чаты Veirune. Это демонстрационный диалог.', attachment: null, nonce: 'a'.repeat(32), createdAt: Date.now() - 60_000 }]
let archived = false, blocked = false, read = 0
let groups: ChatGroup[] = []
let groupRows: ChatMessage[] = []
let groupRead = 0
let groupId = 0
let listen: ChatListenState = emptyRoom(0, 1, 1)
let sessionId = 0
let history: ChatSession[] = []
let reactionId = 0
let queueId = 0
const invites = new Map<string, ChatInvite>()

const demoTrackNames = ['Northern Lights', 'Sunset Drive', 'Rain on Glass', 'Neon District', 'Paper Planes', 'Golden Hour', 'Static Fields', 'Low Tide', 'Concrete Garden', 'Afterglow']
const demoPlaylistNames = ['Neon Nights', 'Low Tide Radio', 'Concrete Garden Mix']

function emptyRoom(group: number, ownerId: number, controllerId: number): ChatListenState {
  const now = Date.now()
  return { groupId: group, active: false, current: null, positionMs: 0, isPlaying: false, updatedAt: now, revision: 0, queue: [], serverNow: now, ownerId, controllerId, controller: controllerId === me.id ? me : null, hostOnly: false, seekLocked: false, sessionId: null, reactions: [] }
}

function demoAttachment(raw: { id: number; kind: 'track' | 'playlist' } | null): ChatAttachment | null {
  if (!raw) return null
  return { ...raw, title: raw.kind === 'track' ? demoTrackNames[raw.id - 1000] || 'Demo track' : demoPlaylistNames[raw.id - 2001] || 'Demo playlist', artist: 'SoundCloud Demo', artworkUrl: null, album: raw.kind === 'playlist' && raw.id === 2001, url: 'https://soundcloud.com/', durationMs: raw.kind === 'track' ? 180_000 : 0 }
}

function recordTrack(track: ChatListenTrack) {
  const now = Date.now()
  const active = history.find(item => item.id === listen.sessionId && item.endedAt === null)
  if (active) {
    active.tracks.push({ track, startedAt: now, addedBy: me })
    if (!active.participants.some(person => person.id === me.id)) active.participants.push(me)
    return active.id
  }
  const session: ChatSession = { id: ++sessionId, groupId: listen.groupId, startedAt: now, endedAt: null, createdBy: me, participants: [me], tracks: [{ track, startedAt: now, addedBy: me }] }
  history = [...history, session]
  listen = { ...listen, sessionId: session.id }
  return session.id
}

function listenSnapshot(): ChatListenState {
  const now = Date.now()
  if (listen.current && listen.isPlaying) {
    const duration = listen.current.durationMs || 0
    const elapsed = Math.max(0, now - listen.updatedAt)
    let position = listen.positionMs + elapsed
    if (duration > 0 && position >= duration) {
      if (listen.queue.length) {
        const next = listen.queue[0]
        listen = { ...listen, current: next.track, positionMs: position - duration, queue: listen.queue.slice(1), updatedAt: now, revision: listen.revision + 1 }
        recordTrack(next.track)
      } else {
        position = duration
        listen = { ...listen, positionMs: position, isPlaying: false, updatedAt: now, revision: listen.revision + 1 }
        history = history.map(item => item.id === listen.sessionId && item.endedAt === null ? { ...item, endedAt: now } : item)
      }
    }
  }
  return { ...listen, serverNow: now, active: !!listen.current || listen.queue.length > 0 || listen.isPlaying }
}

function currentGroup(input: Record<string, unknown>) {
  const group = groups.find(item => item.id === Number(input.groupId))
  if (!group) throw Error('not_found')
  return group
}

function ensureRoom(group: ChatGroup) {
  if (listen.groupId !== group.id) {
    listen = emptyRoom(group.id, group.ownerId, group.ownerId)
    history = history.filter(item => item.groupId !== group.id)
    listen = { ...listen, controller: group.ownerId === me.id ? me : null }
  }
}

function groupInbox(): Conversation[] {
  return groups.map(group => {
    const latest = groupRows.filter(row => row.threadId === group.id).at(-1) || null
    const unread = groupRows.filter(row => row.threadId === group.id && row.senderId !== me.id && row.id > groupRead).length
    return { id: group.id, kind: 'group', peer: null, title: group.title, ownerId: group.ownerId, memberCount: group.memberCount, lastMessage: latest, unread, blocked: false }
  })
}

export async function previewChat<T>(action: ChatAction, input: Record<string, unknown> = {}): Promise<T> {
  let result: unknown = { ok: true }
  if (action === 'activate') result = me
  if (action === 'contacts') result = { contacts: blocked ? [] : [peer], blocked: blocked ? [peer] : [], degraded: false }
  if (action === 'inbox') {
    const unread = rows.filter(row => row.senderId !== 1 && row.id > read).length
    const direct: Conversation[] = archived ? [] : [{ id: 1, kind: 'direct', peer, lastMessage: rows.at(-1) ?? null, unread, blocked }]
    const groupsInbox = groupInbox()
    result = { meId: 1, unread: (archived ? 0 : unread) + groupsInbox.reduce((sum, item) => sum + item.unread, 0), conversations: [...direct, ...groupsInbox].sort((a, b) => (b.lastMessage?.createdAt || 0) - (a.lastMessage?.createdAt || 0)) }
  }
  if (action === 'open') { if (blocked) throw Error('blocked'); if (input.peerId !== peer.id) throw Error('unavailable'); archived = false; result = { id: 1, peer } }
  if (action === 'messages') result = { messages: rows.filter(row => (!input.after || row.id > Number(input.after)) && (!input.before || row.id < Number(input.before))), hasMore: false, peerReadId: 0, peer, blocked, canSend: !blocked, kind: 'direct' }
  if (action === 'send') {
    if (blocked) throw Error('blocked')
    const previous = rows.find(row => row.nonce === input.nonce)
    if (previous) result = previous
    else {
      const attachment = demoAttachment(input.attachment as { id: number; kind: 'track' | 'playlist' } | null)
      const next = { id: (rows.at(-1)?.id || 0) + 1, threadId: 1, senderId: 1, text: String(input.text || ''), attachment, nonce: String(input.nonce), createdAt: Date.now() }
      rows = [...rows, next]; result = next; archived = false
    }
  }
  if (action === 'read') read = Math.max(read, Number(input.through))
  if (action === 'archive' || action === 'report') { archived = true; read = rows.at(-1)?.id || 0 }
  if (action === 'block') blocked = !!input.blocked
  if (action === 'report') blocked = true
  if (action === 'reports') result = { reports: [] }
  if (action === 'create_group') {
    const memberIds = Array.isArray(input.memberIds) ? input.memberIds.map(Number) : []
    const members = [me, ...(blocked ? [] : [peer].filter(person => memberIds.includes(person.id)))]
    if (!String(input.name || '').trim() || members.length < 2) throw Error('invalid')
    const group: ChatGroup = { id: ++groupId, kind: 'group', title: String(input.name).trim().slice(0, 80), ownerId: me.id, createdAt: Date.now(), members, memberCount: members.length }
    groups = [...groups, group]; result = group
  }
  if (action === 'group_info') result = currentGroup(input)
  if (action === 'group_messages') {
    const group = currentGroup(input)
    const messages = groupRows.filter(row => row.threadId === group.id && (!input.after || row.id > Number(input.after)) && (!input.before || row.id < Number(input.before)))
    result = { messages, hasMore: false, peerReadId: 0, peer: null, blocked: false, canSend: true, kind: 'group', group }
  }
  if (action === 'group_send') {
    const group = currentGroup(input)
    const previous = groupRows.find(row => row.nonce === input.nonce)
    if (previous) result = previous
    else {
      const attachment = demoAttachment(input.attachment as { id: number; kind: 'track' | 'playlist' } | null)
      const next: ChatMessage = { id: (groupRows.at(-1)?.id || 0) + 1, threadId: group.id, senderId: me.id, sender: me, text: String(input.text || ''), attachment, nonce: String(input.nonce), createdAt: Date.now() }
      groupRows = [...groupRows, next]; result = next
    }
  }
  if (action === 'group_read') groupRead = Math.max(groupRead, Number(input.through))
  if (action === 'group_leave') {
    groups = groups.filter(item => item.id !== Number(input.groupId))
    groupRows = groupRows.filter(row => row.threadId !== Number(input.groupId))
    history = history.filter(item => item.groupId !== Number(input.groupId))
    result = { ok: true }
  }
  if (action === 'listen_state') {
    const group = currentGroup(input)
    ensureRoom(group)
    result = listenSnapshot()
  }
  if (action === 'listen_add') {
    const group = currentGroup(input)
    ensureRoom(group)
    const track: ChatListenTrack = demoAttachment({ kind: 'track', id: Number(input.trackId) })!
    if (!listen.current) {
      listen = { ...listen, groupId: group.id, current: track, positionMs: 0, isPlaying: true, updatedAt: Date.now(), revision: listen.revision + 1, active: true }
      recordTrack(track)
    } else {
      listen = { ...listen, queue: [...listen.queue, { id: ++queueId, track, addedBy: me, addedAt: Date.now(), votes: 0, voted: false, likes: 0, liked: false }] }
    }
    result = listenSnapshot()
  }
  if (action === 'listen_action') {
    const group = currentGroup(input)
    ensureRoom(group)
    if (listen.seekLocked && input.action === 'seek') throw Error('seek_locked')
    if (listen.hostOnly && listen.controllerId !== me.id) throw Error('host_only')
    const now = Date.now()
    const current = listenSnapshot()
    const actionName = String(input.action || '')
    if (actionName === 'play') {
      if (!current.current && current.queue.length) {
        const next = current.queue[0]
        listen = { ...current, current: next.track, queue: current.queue.slice(1), positionMs: 0, isPlaying: true, updatedAt: now, revision: current.revision + 1 }
        recordTrack(next.track)
      } else if (current.current) listen = { ...current, positionMs: (current.current.durationMs && current.positionMs >= current.current.durationMs) ? 0 : current.positionMs, isPlaying: true, updatedAt: now, revision: current.revision + 1 }
    }
    if (actionName === 'pause') listen = { ...current, positionMs: Math.round(current.positionMs), isPlaying: false, updatedAt: now, revision: current.revision + 1 }
    if (actionName === 'seek') listen = { ...current, positionMs: Math.max(0, Number(input.positionMs || 0)), updatedAt: now, revision: current.revision + 1 }
    if (actionName === 'next') {
      if (current.queue.length) {
        const next = current.queue[0]
        listen = { ...current, current: next.track, queue: current.queue.slice(1), positionMs: 0, isPlaying: true, updatedAt: now, revision: current.revision + 1 }
        recordTrack(next.track)
      } else {
        listen = { ...current, positionMs: current.current?.durationMs || current.positionMs, isPlaying: false, updatedAt: now, revision: current.revision + 1 }
        history = history.map(item => item.id === listen.sessionId && item.endedAt === null ? { ...item, endedAt: now } : item)
      }
    }
    if (actionName === 'jump') {
      const item = current.queue.find(entry => entry.id === Number(input.itemId))
      if (item) {
        listen = { ...current, current: item.track, queue: current.queue.filter(entry => entry.id !== item.id), positionMs: 0, isPlaying: true, updatedAt: now, revision: current.revision + 1 }
        recordTrack(item.track)
      }
    }
    result = listenSnapshot()
  }
  if (action === 'listen_vote' || action === 'listen_like') {
    const group = currentGroup(input)
    ensureRoom(group)
    const item = listen.queue.find(row => row.id === Number(input.itemId))
    if (!item) throw Error('not_found')
    const active = !!input.active
    listen = {
      ...listen,
      queue: listen.queue.map(row => row.id !== item.id ? row : action === 'listen_vote'
        ? { ...row, voted: active, votes: Math.max(0, row.votes + (active ? 1 : -1)) }
        : { ...row, liked: active, likes: Math.max(0, row.likes + (active ? 1 : -1)) }).sort((a, b) => b.votes - a.votes || a.id - b.id),
    }
    result = listenSnapshot()
  }
  if (action === 'listen_settings') {
    const group = currentGroup(input)
    ensureRoom(group)
    if (me.id !== listen.controllerId && me.id !== listen.ownerId) throw Error('forbidden')
    if (typeof input.hostOnly === 'boolean') listen = { ...listen, hostOnly: input.hostOnly, revision: listen.revision + 1 }
    if (typeof input.seekLocked === 'boolean') listen = { ...listen, seekLocked: input.seekLocked, revision: listen.revision + 1 }
    result = listenSnapshot()
  }
  if (action === 'listen_host') {
    const group = currentGroup(input)
    ensureRoom(group)
    const target = group.members.find(person => person.id === Number(input.userId))
    if (!target) throw Error('invalid')
    listen = { ...listen, controllerId: target.id, controller: target, revision: listen.revision + 1 }
    result = listenSnapshot()
  }
  if (action === 'listen_history') {
    const group = currentGroup(input)
    const sessions = history.filter(item => item.groupId === group.id).slice().reverse()
    result = { sessions } as ChatHistory
  }
  if (action === 'listen_save') {
    const group = currentGroup(input)
    if (!String(input.title || '').trim()) throw Error('invalid')
    const session = history.find(item => item.id === Number(input.sessionId)) || history.filter(item => item.groupId === group.id).at(-1)
    if (!session) throw Error('not_found')
    const tracks = new Map<number, ChatListenTrack>()
    session.tracks.forEach(row => tracks.set(row.track.id, row.track))
    if (input.includeQueue) listen.queue.forEach(row => tracks.set(row.track.id, row.track))
    result = { id: 7000 + group.id, title: String(input.title).trim(), permalinkUrl: 'https://soundcloud.com/demo/sets/room', trackCount: tracks.size } as ChatSavedPlaylist
  }
  if (action === 'listen_react') {
    const group = currentGroup(input)
    ensureRoom(group)
    const state = listenSnapshot()
    const emoji = typeof input.emoji === 'string' ? input.emoji : null
    const text = typeof input.text === 'string' ? input.text.trim() : null
    if (!emoji && !text) throw Error('invalid')
    const duration = state.current?.durationMs || 0
    const position = input.positionMs != null ? Math.max(0, Math.min(Number(input.positionMs), duration || Number(input.positionMs))) : null
    if (position !== null && !state.current) throw Error('not_found')
    const reaction = { id: ++reactionId, groupId: group.id, userId: me.id, user: me, emoji, text, positionMs: position, trackId: state.current?.id ?? null, createdAt: Date.now() }
    listen = { ...listen, reactions: [...listen.reactions.slice(-29), reaction] }
    result = reaction
  }
  if (action === 'listen_reactions') {
    const group = currentGroup(input)
    const trackId = input.trackId == null ? null : Number(input.trackId)
    result = { reactions: listen.reactions.filter(row => trackId == null || row.trackId === trackId) }
  }
  if (action === 'create_invite') {
    const group = currentGroup(input)
    const code = 'A1B2C3D4E5'
    const invite = { code, groupId: group.id, expiresAt: Date.now() + 24 * 3600 * 1000 }
    invites.set(code, invite)
    result = invite
  }
  if (action === 'invite_preview') {
    const code = String(input.code || '').toUpperCase()
    const invite = invites.get(code)
    if (!invite) throw Error('invite_not_found')
    const group = groups.find(item => item.id === invite.groupId)
    if (!group) throw Error('invite_not_found')
    result = { code, groupId: group.id, title: group.title, ownerId: group.ownerId, memberCount: group.memberCount, expiresAt: invite.expiresAt, joined: group.members.some(person => person.id === me.id) }
  }
  if (action === 'join_invite') {
    const code = String(input.code || '').toUpperCase()
    const invite = invites.get(code)
    const group = invite && groups.find(item => item.id === invite.groupId)
    if (!group) throw Error('invite_not_found')
    result = group
  }
  return result as T
}
