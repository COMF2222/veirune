import { test } from 'node:test'
import assert from 'node:assert/strict'
import { freshReleases } from '../src/freshReleases.ts'
import type { Track } from '../src/types.ts'

const now = Date.parse('2026-12-17T12:00:00Z')
const track = (id: number, userId: number, createdAt: string, feedReposted = false): Track => ({
  id,
  title: `Track ${id}`,
  created_at: createdAt,
  feed_reposted: feedReposted,
  user: { id: userId, username: `Artist ${userId}` },
})

test('fresh releases keep only recent original uploads by followed artists', () => {
  const tracks = [
    track(1, 10, '2026-12-16T12:00:00Z'),
    track(2, 10, '2026-12-09T12:00:00Z'),
    track(3, 10, '2026-11-01T12:00:00Z'),
    track(4, 20, '2026-12-16T12:00:00Z'),
    track(5, 10, '2026-12-16T12:00:00Z', true),
  ]
  const fresh = freshReleases(tracks, new Set([10]), now)
  assert.deepEqual(fresh.map(item => item.id), [1])
})
