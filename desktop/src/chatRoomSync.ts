import { api } from './api'
import { useChat } from './chatStore'
import type { ChatListenState } from './chatTypes'
import { appendRoomOutbox, isListenState, loadRoomCache, loadRoomOutbox, removeRoomOutbox, saveRoomCache } from './chatRoomState'

const flushing = new Map<number, Promise<boolean>>()

export function queueRoomAction(groupId: number, action: Parameters<typeof api.chat>[0], input: Record<string, unknown>) {
  return appendRoomOutbox(groupId, action, input)
}

export function hasPendingRoomActions(groupId: number) {
  return loadRoomOutbox(groupId).length > 0
}

export function flushRoomOutbox(groupId: number): Promise<boolean> {
  const running = flushing.get(groupId)
  if (running) return running
  const task = (async () => {
    let changed = false
    for (const entry of loadRoomOutbox(groupId)) {
      try {
        const result = await api.chat<unknown>(entry.action, entry.input)
        removeRoomOutbox(groupId, entry.id)
        changed = true
        if (isListenState(result) && result.groupId === groupId) saveRoomCache(groupId, result)
      } catch (cause) {
        const code = String(cause instanceof Error ? cause.message : cause)
        if (!['network', 'invalid_response', 'upstream'].includes(code)) {
          removeRoomOutbox(groupId, entry.id)
          changed = true
          continue
        }
        break
      }
    }
    return changed
  })()
  flushing.set(groupId, task)
  void task.finally(() => { if (flushing.get(groupId) === task) flushing.delete(groupId) })
  return task
}

/** Fetch room state with offline cache fallback and outbox flush. */
export async function fetchRoomState(groupId: number): Promise<{ room: ChatListenState; offline: boolean }> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const cached = loadRoomCache(groupId)
    if (cached) return { room: cached, offline: true }
    throw new Error('network')
  }
  await flushRoomOutbox(groupId).catch(() => false)
  try {
    const room = await api.chat<ChatListenState>('listen_state', { groupId })
    saveRoomCache(groupId, room)
    return { room, offline: false }
  } catch (cause) {
    const code = String(cause instanceof Error ? cause.message : cause)
    if (['network', 'invalid_response', 'upstream'].includes(code)) {
      const cached = loadRoomCache(groupId)
      if (cached) return { room: cached, offline: true }
    }
    throw cause
  }
}

export function roomQueryOptions(ownerId: number, groupId: number) {
  return {
    queryKey: ['chat', ownerId, 'listen', groupId] as const,
    queryFn: async () => {
      const { room, offline } = await fetchRoomState(groupId)
      if (useChat.getState().ownerId === ownerId) useChat.getState().setListenOffline(offline)
      return room
    },
    enabled: ownerId > 0 && groupId > 0,
    retry: false as const,
    refetchInterval: () => document.visibilityState === 'visible' ? 1500 : false,
  }
}
