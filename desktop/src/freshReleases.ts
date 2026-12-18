import type { Track } from './types'

const DAY_MS = 86_400_000

// /me/followings/tracks contains older uploads and reposts too. Show only
// recent original uploads from artists the user actually follows.
export function freshReleases(tracks: Track[], followedIds?: Set<number> | number[] | null, now = Date.now(), days = 7): Track[] {
  const cutoff = now - days * DAY_MS
  const allowed = followedIds ? new Set(followedIds) : null
  return tracks.filter(track => {
    const date = track.created_at ? Date.parse(track.created_at) : NaN
    if (!Number.isFinite(date) || date < cutoff || date > now) return false
    if (track.feed_reposted) return false
    if (allowed && track.user?.id != null && !allowed.has(track.user.id)) return false
    return true
  }).sort((a, b) => Date.parse(b.created_at!) - Date.parse(a.created_at!))
}

export function freshReleasesForDisplay(tracks: Track[], followedIds?: Set<number> | number[] | null, preview = false, limit = 3): Track[] {
  const fresh = freshReleases(tracks, followedIds)
  if (fresh.length) return fresh.slice(0, limit)
  return preview ? tracks.slice(0, limit) : []
}
