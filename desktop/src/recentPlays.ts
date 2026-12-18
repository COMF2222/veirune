import { useSyncExternalStore } from 'react'
import type { Track } from './types'

export type RecentPlay = { track: Track; at: number }

const STORAGE_KEY = 'veirune:recent-plays:v1'
const MAX_ITEMS = 40

function readStored(): RecentPlay[] {
  try {
    if (typeof localStorage === 'undefined') return []
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((entry): entry is RecentPlay =>
      !!entry && typeof entry === 'object' && typeof (entry as RecentPlay).at === 'number'
      && !!(entry as RecentPlay).track && typeof (entry as RecentPlay).track.id === 'number')
  } catch {
    return []
  }
}

let entries: RecentPlay[] = readStored()
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

function persist() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
  } catch {
    /* Storage can be unavailable. */
  }
}

export function recordRecentPlay(track: Track | undefined | null) {
  if (!track || !track.id) return
  const snapshot = { ...track }
  entries = [{ track: snapshot, at: Date.now() }, ...entries.filter(entry => entry.track.id !== track.id)].slice(0, MAX_ITEMS)
  persist()
  emit()
}

export function recentPlayTracks(): Track[] {
  return entries.map(entry => entry.track)
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useRecentPlays(): RecentPlay[] {
  return useSyncExternalStore(subscribe, () => entries, () => entries)
}
