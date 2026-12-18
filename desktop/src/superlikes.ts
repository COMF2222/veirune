import { create } from 'zustand'
import type { Track } from './types'

const trackArtistName = (track: Track) => {
  const credit = (track.publisher_metadata?.artist || track.metadata_artist || '').trim()
  if (credit) return credit
  return (track.user?.username || '').replace(/^[\p{S}\s]+|[\p{S}\s]+$/gu, '').trim()
}

export type SuperlikeEntry = { track: Track; addedAt: number }

const superlikesKey = (ownerId: number) => `veirune:superlikes:v1:${ownerId}`
const mutedArtistsKey = (ownerId: number) => `veirune:muted-artists:v1:${ownerId}`
const releasesSeenKey = (ownerId: number) => `veirune:releases-seen:v1:${ownerId}`
const sidebarSeenKey = (ownerId: number) => `veirune:sidebar-releases-seen:v1:${ownerId}`

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* Storage may be unavailable. */
  }
}

type SuperlikesState = {
  ownerId: number
  items: SuperlikeEntry[]
  mutedArtists: string[]
  seenReleaseIds: number[]
  sidebarSeenReleaseIds: number[]
  setOwner: (ownerId: number) => void
  toggleSuperlike: (track: Track) => boolean
  removeSuperlike: (trackId: number) => void
  isSuperliked: (trackId: number) => boolean
  muteArtist: (name: string) => void
  unmuteArtist: (name: string) => void
  isArtistMuted: (track: Track) => boolean
  markReleasesHeard: (trackIds: number[]) => void
  markSidebarReleasesSeen: (trackIds: number[]) => void
}

const normalizeArtist = (name: string) => name.trim().toLocaleLowerCase()

export const useSuperlikes = create<SuperlikesState>((set, get) => ({
  ownerId: 0,
  items: readJson<SuperlikeEntry[]>(superlikesKey(0), []),
  mutedArtists: readJson<string[]>(mutedArtistsKey(0), []),
  seenReleaseIds: readJson<number[]>(releasesSeenKey(0), []),
  sidebarSeenReleaseIds: readJson<number[]>(sidebarSeenKey(0), []),
  setOwner: ownerId => {
    if (get().ownerId === ownerId) return
    set({
      ownerId,
      items: readJson<SuperlikeEntry[]>(superlikesKey(ownerId), []),
      mutedArtists: readJson<string[]>(mutedArtistsKey(ownerId), []),
      seenReleaseIds: readJson<number[]>(releasesSeenKey(ownerId), []),
      sidebarSeenReleaseIds: readJson<number[]>(sidebarSeenKey(ownerId), []),
    })
  },
  toggleSuperlike: track => {
    const { ownerId, items } = get()
    const exists = items.some(entry => entry.track.id === track.id)
    const next = exists
      ? items.filter(entry => entry.track.id !== track.id)
      : [{ track, addedAt: Date.now() }, ...items]
    writeJson(superlikesKey(ownerId), next)
    set({ items: next })
    return !exists
  },
  removeSuperlike: trackId => {
    const { ownerId, items } = get()
    const next = items.filter(entry => entry.track.id !== trackId)
    writeJson(superlikesKey(ownerId), next)
    set({ items: next })
  },
  isSuperliked: trackId => get().items.some(entry => entry.track.id === trackId),
  muteArtist: name => {
    const normalized = normalizeArtist(name)
    if (!normalized) return
    const { ownerId, mutedArtists } = get()
    if (mutedArtists.includes(normalized)) return
    const next = [...mutedArtists, normalized]
    writeJson(mutedArtistsKey(ownerId), next)
    set({ mutedArtists: next })
  },
  unmuteArtist: name => {
    const normalized = normalizeArtist(name)
    const { ownerId, mutedArtists } = get()
    const next = mutedArtists.filter(item => item !== normalized)
    writeJson(mutedArtistsKey(ownerId), next)
    set({ mutedArtists: next })
  },
  isArtistMuted: track => {
    const { mutedArtists } = get()
    if (!mutedArtists.length) return false
    const credit = normalizeArtist(trackArtistName(track))
    const username = normalizeArtist(track.user?.username || '')
    return mutedArtists.some(blocked => blocked === credit || (username && blocked === username))
  },
  markReleasesHeard: trackIds => {
    if (!trackIds.length) return
    const { ownerId, seenReleaseIds } = get()
    const merged = [...new Set([...seenReleaseIds, ...trackIds])].slice(-400)
    writeJson(releasesSeenKey(ownerId), merged)
    set({ seenReleaseIds: merged })
  },
  markSidebarReleasesSeen: trackIds => {
    if (!trackIds.length) return
    const { ownerId, sidebarSeenReleaseIds } = get()
    const merged = [...new Set([...sidebarSeenReleaseIds, ...trackIds])].slice(-400)
    writeJson(sidebarSeenKey(ownerId), merged)
    set({ sidebarSeenReleaseIds: merged })
  },
}))
