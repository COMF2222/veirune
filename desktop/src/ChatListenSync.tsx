import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import { useChat } from './chatStore'
import type { ChatListenState } from './chatTypes'
import type { Track } from './types'

async function resolveListenTrack(trackId: number): Promise<Track | null> {
  for (let attempt = 0; attempt < 24; attempt++) {
    const result = await api.track(trackId)
    if (result.status === 'ready') return result.data
    if (result.status !== 'loading') return null
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  return null
}

// Keeps the shared listening room attached to the local player on every page.
export function ChatListenSync() {
  const ownerId = useChat(state => state.ownerId)
  const groupId = useChat(state => state.listenGroupId)
  const queryClient = useQueryClient()
  const applied = useRef({ groupId: 0, revision: -1 })
  const applying = useRef(false)
  const pending = useRef<ChatListenState | null>(null)
  const ignoreLocalUntil = useRef(0)
  const localTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const listen = useQuery({
    queryKey: ['chat', ownerId, 'listen', groupId],
    queryFn: () => api.chat<ChatListenState>('listen_state', { groupId }),
    enabled: ownerId > 0 && groupId != null,
    retry: false,
    refetchInterval: query => query.state.error ? false : document.visibilityState === 'visible' ? 1500 : false,
  })
  const state = listen.data
  const localPlayer = useQuery({
    queryKey: ['player'],
    queryFn: api.player,
    enabled: groupId != null && state?.active === true,
  })

  useEffect(() => {
    applied.current = { groupId: 0, revision: -1 }
    pending.current = null
    ignoreLocalUntil.current = 0
    if (localTimer.current) { clearTimeout(localTimer.current); localTimer.current = null }
  }, [groupId, ownerId])

  useEffect(() => {
    const next = listen.data
    if (!next || groupId == null || next.groupId !== groupId) return
    pending.current = next
    if (applying.current) return
    if (applied.current.groupId === groupId && applied.current.revision === next.revision) return
    applying.current = true
    void (async () => {
      try {
        if (!applied.current.groupId) applied.current.groupId = groupId
        while (pending.current) {
          const room = pending.current
          pending.current = null
          if (room.groupId !== groupId) break
          if (applied.current.groupId === room.groupId && applied.current.revision === room.revision) continue
          applied.current = { groupId: room.groupId, revision: room.revision }
          if (localTimer.current) { clearTimeout(localTimer.current); localTimer.current = null }
          ignoreLocalUntil.current = Date.now() + 2200
          try {
            if (!room.current) {
              const player = await api.player()
              if (room.isPlaying === false && player.isPlaying) await api.transport('pause')
              await queryClient.invalidateQueries({ queryKey: ['player'] })
              continue
            }
            const track = await resolveListenTrack(room.current.id)
            if (!track) continue
            const player = await api.player()
            const localId = player.current != null ? player.queue[player.current]?.id : null
            if (localId !== track.id) {
              await api.play([track], 0)
              if (room.positionMs > 0) await api.transport('seek', room.positionMs)
              if (!room.isPlaying) await api.transport('pause')
            } else {
              if (Math.abs((player.positionMs || 0) - room.positionMs) > 700) await api.transport('seek', room.positionMs)
              await api.transport(room.isPlaying ? 'play' : 'pause')
            }
            await queryClient.invalidateQueries({ queryKey: ['player'] })
          } catch {
            if (applied.current.revision === room.revision) applied.current.revision = -1
          }
        }
      } finally {
        applying.current = false
      }
    })()
  }, [listen.data?.revision, listen.data?.groupId, listen.dataUpdatedAt, groupId, queryClient])

  const localIsPlaying = localPlayer.data?.isPlaying
  const localLoading = localPlayer.data?.loading
  const localTrackId = localPlayer.data && localPlayer.data.current != null ? localPlayer.data.queue[localPlayer.data.current]?.id ?? null : null
  const roomTrackId = state?.current?.id ?? null
  const roomPlaying = state?.isPlaying
  useEffect(() => {
    const clear = () => { if (localTimer.current) { clearTimeout(localTimer.current); localTimer.current = null } }
    if (groupId == null || !state?.current || roomTrackId === null || roomPlaying == null || localIsPlaying == null || localLoading || localTrackId !== roomTrackId) { clear(); return }
    if (Date.now() < ignoreLocalUntil.current || roomPlaying === localIsPlaying) { clear(); return }
    if (localTimer.current) return
    const syncAction: 'play' | 'pause' = roomPlaying ? 'pause' : 'play'
    localTimer.current = setTimeout(() => {
      localTimer.current = null
      const latest = queryClient.getQueryData<ChatListenState>(['chat', ownerId, 'listen', groupId])
      if (!latest?.current || latest.current.id !== roomTrackId || latest.isPlaying !== roomPlaying) return
      if (Date.now() < ignoreLocalUntil.current) return
      ignoreLocalUntil.current = Date.now() + 2200
      void api.chat('listen_action', { groupId, action: syncAction })
        .then(() => queryClient.invalidateQueries({ queryKey: ['chat', ownerId, 'listen', groupId] }))
        .catch(() => {})
    }, 900)
    return clear
  }, [groupId, ownerId, state?.current?.id, roomTrackId, roomPlaying, localIsPlaying, localTrackId, localLoading, queryClient])

  return null
}
