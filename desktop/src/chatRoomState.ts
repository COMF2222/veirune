import type { ChatAction, ChatListenReaction, ChatListenState, ChatListenTrack, ChatPerson, ChatQueueItem } from './chatTypes'

export type RoomOutboxEntry = { id: string; action: ChatAction; input: Record<string, unknown>; createdAt: number }

function storage(): Storage | null {
  try { return typeof localStorage !== 'undefined' ? localStorage : null } catch { return null }
}
const cacheKey = (groupId: number) => `veirune:room:${groupId}:cache`
const outboxKey = (groupId: number) => `veirune:room:${groupId}:outbox`

export function emptyRoom(groupId: number, ownerId: number, controllerId = ownerId, now = Date.now()): ChatListenState {
  return {
    groupId, active: false, current: null, positionMs: 0, isPlaying: false, updatedAt: now, revision: 0,
    queue: [], serverNow: now, ownerId, controllerId, controller: null, hostOnly: false, seekLocked: false,
    sessionId: null, reactions: [],
  }
}

export function normalizeQueueItem(item: ChatQueueItem): ChatQueueItem {
  return { ...item, votes: Number.isFinite(item.votes) ? item.votes : 0, voted: !!item.voted, likes: Number.isFinite(item.likes) ? item.likes : 0, liked: !!item.liked }
}

export function normalizeRoom(room: ChatListenState): ChatListenState {
  const ownerId = Number(room.ownerId) || 0
  const controllerId = Number(room.controllerId) || ownerId
  return {
    ...room, ownerId, controllerId, controller: room.controller ?? null,
    hostOnly: !!room.hostOnly, seekLocked: !!room.seekLocked, sessionId: room.sessionId ?? null,
    reactions: Array.isArray(room.reactions) ? room.reactions : [],
    queue: Array.isArray(room.queue) ? room.queue.map(normalizeQueueItem) : [],
  }
}

export function isListenState(value: unknown): value is ChatListenState {
  if (!value || typeof value !== 'object') return false
  const room = value as Partial<ChatListenState>
  return typeof room.groupId === 'number' && typeof room.revision === 'number' && typeof room.isPlaying === 'boolean' && typeof room.positionMs === 'number' && Array.isArray(room.queue)
}

export function saveRoomCache(groupId: number, room: ChatListenState) {
  if (room.groupId !== groupId) return
  try { storage()?.setItem(cacheKey(groupId), JSON.stringify(room)) } catch {}
}

export function loadRoomCache(groupId: number): ChatListenState | null {
  try {
    const raw = storage()?.getItem(cacheKey(groupId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!isListenState(parsed) || parsed.groupId !== groupId) return null
    return normalizeRoom(parsed)
  } catch { return null }
}

export function loadRoomOutbox(groupId: number): RoomOutboxEntry[] {
  try {
    const raw = storage()?.getItem(outboxKey(groupId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is RoomOutboxEntry => !!entry && typeof entry === 'object' && typeof (entry as RoomOutboxEntry).id === 'string' && typeof (entry as RoomOutboxEntry).action === 'string' && !!(entry as RoomOutboxEntry).input && typeof (entry as RoomOutboxEntry).input === 'object')
  } catch { return [] }
}

export function saveRoomOutbox(groupId: number, entries: RoomOutboxEntry[]) {
  try {
    const target = storage()
    if (!target) return
    if (!entries.length) target.removeItem(outboxKey(groupId))
    else target.setItem(outboxKey(groupId), JSON.stringify(entries.slice(-80)))
  } catch {}
}

export function appendRoomOutbox(groupId: number, action: ChatAction, input: Record<string, unknown>): RoomOutboxEntry {
  const entry: RoomOutboxEntry = {
    id: typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    action, input, createdAt: Date.now(),
  }
  const entries = loadRoomOutbox(groupId)
  entries.push(entry)
  saveRoomOutbox(groupId, entries)
  return entry
}

export function removeRoomOutbox(groupId: number, id: string) {
  saveRoomOutbox(groupId, loadRoomOutbox(groupId).filter(entry => entry.id !== id))
}

export function clearChatRoomStorage() {
  try {
    const target = storage()
    if (!target) return
    const keys: string[] = []
    for (let index = 0; index < target.length; index += 1) {
      const key = target.key(index)
      if (key?.startsWith('veirune:room:')) keys.push(key)
    }
    keys.forEach(key => target.removeItem(key))
  } catch {}
}

export function sortRoomQueue(queue: ChatQueueItem[]): ChatQueueItem[] {
  return [...queue].sort((a, b) => {
    const pendingA = a.id < 0 ? 1 : 0
    const pendingB = b.id < 0 ? 1 : 0
    if (pendingA !== pendingB) return pendingA - pendingB
    if (b.votes !== a.votes) return b.votes - a.votes
    return a.id - b.id
  })
}

export function canControlRoom(room: ChatListenState, meId: number): boolean {
  return !room.hostOnly || room.controllerId === meId
}

export function canManageRoom(room: ChatListenState, meId: number): boolean {
  return room.controllerId === meId || room.ownerId === meId
}

export function liveRoomPosition(room: ChatListenState, now = Date.now()): number {
  const base = Math.max(0, room.positionMs)
  const duration = Math.max(0, room.current?.durationMs || 0)
  const next = room.isPlaying ? base + Math.max(0, now - room.serverNow) : base
  return duration > 0 ? Math.min(next, duration) : next
}

function clampPosition(room: ChatListenState, value: number): number {
  const duration = Math.max(0, room.current?.durationMs || 0)
  const next = Math.max(0, Math.round(value))
  return duration > 0 ? Math.min(next, duration) : next
}

export type LocalPlaybackAction = 'play' | 'pause' | 'seek' | 'next' | 'jump'

export function applyLocalPlayback(room: ChatListenState, action: LocalPlaybackAction, now = Date.now(), extra: { positionMs?: number; itemId?: number } = {}): ChatListenState {
  const queue = sortRoomQueue(room.queue)
  let current = room.current
  let nextQueue = queue
  let position = liveRoomPosition(room, now)
  let playing = room.isPlaying
  if (action === 'pause') { playing = false; position = clampPosition(room, position) }
  else if (action === 'play') {
    const duration = current?.durationMs || 0
    if (!current && queue.length) { current = queue[0].track; nextQueue = queue.slice(1); position = 0 }
    else if (current && duration > 0 && position >= duration) position = 0
    playing = true
  } else if (action === 'seek') position = clampPosition(room, extra.positionMs || 0)
  else if (action === 'next') {
    if (queue.length) { current = queue[0].track; nextQueue = queue.slice(1); position = 0; playing = true }
    else { position = current?.durationMs || 0; playing = false }
  } else if (action === 'jump') {
    const item = queue.find(row => row.id === extra.itemId)
    if (item) { current = item.track; nextQueue = queue.filter(row => row.id !== extra.itemId); position = 0; playing = true }
  }
  return { ...room, current, queue: nextQueue, positionMs: position, isPlaying: playing, active: !!current || nextQueue.length > 0 || playing, updatedAt: now, serverNow: now, revision: room.revision + 1 }
}

export function applyLocalQueueAdd(room: ChatListenState, track: ChatListenTrack, addedBy: ChatPerson | null, now = Date.now()): ChatListenState {
  if (!room.current) return { ...room, current: track, positionMs: 0, isPlaying: true, active: true, updatedAt: now, serverNow: now, revision: room.revision + 1 }
  const pending: ChatQueueItem = { id: -now, track, addedBy, addedAt: now, votes: 0, voted: false, likes: 0, liked: false }
  return { ...room, active: true, queue: sortRoomQueue([...room.queue, pending]) }
}

export function applyLocalQueueVote(room: ChatListenState, itemId: number, active: boolean): ChatListenState {
  return { ...room, queue: sortRoomQueue(room.queue.map(item => item.id === itemId ? { ...item, voted: active, votes: Math.max(0, item.votes + (active ? 1 : -1)) } : item)) }
}

export function applyLocalQueueLike(room: ChatListenState, itemId: number, active: boolean): ChatListenState {
  return { ...room, queue: room.queue.map(item => item.id === itemId ? { ...item, liked: active, likes: Math.max(0, item.likes + (active ? 1 : -1)) } : item) }
}

export function applyLocalReaction(room: ChatListenState, reaction: ChatListenReaction): ChatListenState {
  return { ...room, reactions: [...room.reactions.slice(-29), reaction] }
}
