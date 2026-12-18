import type { ChatAction, ChatAttachment, ChatGroup, ChatListenState, ChatListenTrack, ChatMessage, ChatPerson, Conversation } from './chatTypes'

const peer: ChatPerson = { id: 2, username: 'Luna Waves · демо', avatarUrl: null, permalinkUrl: null }
const me: ChatPerson = { id: 1, username: 'SoundCloud Demo', avatarUrl: null, permalinkUrl: null }
let rows: ChatMessage[] = [{ id: 1, threadId: 1, senderId: 2, text: 'Привет! Здесь можно проверить чаты Veirune. Это демонстрационный диалог.', attachment: null, nonce: 'a'.repeat(32), createdAt: Date.now() - 60_000 }]
let archived = false, blocked = false, read = 0
let groups: ChatGroup[] = []
let groupRows: ChatMessage[] = []
let groupRead = 0
let groupId = 0
let listen: ChatListenState = { groupId: 0, active: false, current: null, positionMs: 0, isPlaying: false, updatedAt: Date.now(), revision: 0, queue: [], serverNow: Date.now() }

const demoTrackNames = ['Northern Lights', 'Sunset Drive', 'Rain on Glass', 'Neon District', 'Paper Planes', 'Golden Hour', 'Static Fields', 'Low Tide', 'Concrete Garden', 'Afterglow']
const demoPlaylistNames = ['Neon Nights', 'Low Tide Radio', 'Concrete Garden Mix']

function demoAttachment(raw: { id: number; kind: 'track' | 'playlist' } | null): ChatAttachment | null {
  if (!raw) return null
  return { ...raw, title: raw.kind === 'track' ? demoTrackNames[raw.id - 1000] || 'Demo track' : demoPlaylistNames[raw.id - 2001] || 'Demo playlist', artist: 'SoundCloud Demo', artworkUrl: null, album: raw.kind === 'playlist' && raw.id === 2001, url: 'https://soundcloud.com/', durationMs: raw.kind === 'track' ? 180_000 : 0 }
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
      } else {
        position = duration
        listen = { ...listen, positionMs: position, isPlaying: false, updatedAt: now, revision: listen.revision + 1 }
      }
    }
  }
  return { ...listen, serverNow: now, active: !!listen.current || listen.queue.length > 0 || listen.isPlaying }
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
  if (action === 'group_info') {
    const group = groups.find(item => item.id === Number(input.groupId))
    if (!group) throw Error('not_found')
    result = group
  }
  if (action === 'group_messages') {
    const group = groups.find(item => item.id === Number(input.groupId))
    if (!group) throw Error('not_found')
    const messages = groupRows.filter(row => row.threadId === group.id && (!input.after || row.id > Number(input.after)) && (!input.before || row.id < Number(input.before)))
    result = { messages, hasMore: false, peerReadId: 0, peer: null, blocked: false, canSend: true, kind: 'group', group }
  }
  if (action === 'group_send') {
    const group = groups.find(item => item.id === Number(input.groupId))
    if (!group) throw Error('not_found')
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
    result = { ok: true }
  }
  if (action === 'listen_state') {
    const group = groups.find(item => item.id === Number(input.groupId))
    if (!group) throw Error('not_found')
    if (listen.groupId !== group.id) listen = { groupId: group.id, active: false, current: null, positionMs: 0, isPlaying: false, updatedAt: Date.now(), revision: 0, queue: [], serverNow: Date.now() }
    result = listenSnapshot()
  }
  if (action === 'listen_add') {
    const group = groups.find(item => item.id === Number(input.groupId))
    if (!group) throw Error('not_found')
    const id = Number(input.trackId)
    const track: ChatListenTrack = demoAttachment({ kind: 'track', id })!
    if (!listen.current) listen = { ...listen, groupId: group.id, current: track, positionMs: 0, isPlaying: true, updatedAt: Date.now(), revision: listen.revision + 1, active: true }
    else listen = { ...listen, queue: [...listen.queue, { id: (listen.queue.at(-1)?.id || 0) + 1, track, addedBy: me, addedAt: Date.now() }] }
    result = listenSnapshot()
  }
  if (action === 'listen_action') {
    const group = groups.find(item => item.id === Number(input.groupId))
    if (!group) throw Error('not_found')
    const now = Date.now()
    const current = listenSnapshot()
    const actionName = String(input.action || '')
    if (actionName === 'play') {
      if (!current.current && current.queue.length) { listen = { ...current, current: current.queue[0].track, queue: current.queue.slice(1), positionMs: 0, isPlaying: true, updatedAt: now, revision: current.revision + 1 } }
      else if (current.current) listen = { ...current, positionMs: (current.current.durationMs && current.positionMs >= current.current.durationMs) ? 0 : current.positionMs, isPlaying: true, updatedAt: now, revision: current.revision + 1 }
    }
    if (actionName === 'pause') listen = { ...current, isPlaying: false, updatedAt: now, revision: current.revision + 1 }
    if (actionName === 'seek') listen = { ...current, positionMs: Math.max(0, Number(input.positionMs || 0)), updatedAt: now, revision: current.revision + 1 }
    if (actionName === 'next') {
      if (current.queue.length) listen = { ...current, current: current.queue[0].track, queue: current.queue.slice(1), positionMs: 0, isPlaying: true, updatedAt: now, revision: current.revision + 1 }
      else listen = { ...current, positionMs: current.current?.durationMs || current.positionMs, isPlaying: false, updatedAt: now, revision: current.revision + 1 }
    }
    if (actionName === 'jump') {
      const item = current.queue.find(entry => entry.id === Number(input.itemId))
      if (item) listen = { ...current, current: item.track, queue: current.queue.filter(entry => entry.id !== item.id), positionMs: 0, isPlaying: true, updatedAt: now, revision: current.revision + 1 }
    }
    result = listenSnapshot()
  }
  return result as T
}
