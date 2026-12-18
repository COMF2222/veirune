import { test } from 'node:test'
import assert from 'node:assert/strict'
import { useSuperlikes } from '../src/superlikes.ts'
import type { Track } from '../src/types.ts'

const track = (id: number, title: string, artistName: string): Track => ({
  id,
  title,
  user: { id: id * 10, username: artistName },
})

test('superlikes toggle, isolate by account, and track muted artists and heard releases', () => {
  const storage = new Map<string, string>()
  ;(globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, value) },
    removeItem: key => { storage.delete(key) },
    clear: () => { storage.clear() },
    key: index => [...storage.keys()][index] ?? null,
    get length() { return storage.size },
  }

  useSuperlikes.getState().setOwner(101)
  const song = track(1, 'Night Drive', 'Luna')
  assert.equal(useSuperlikes.getState().toggleSuperlike(song), true)
  assert.equal(useSuperlikes.getState().isSuperliked(1), true)
  assert.equal(useSuperlikes.getState().items.length, 1)

  useSuperlikes.getState().muteArtist('Luna')
  assert.equal(useSuperlikes.getState().isArtistMuted(song), true)
  useSuperlikes.getState().markReleasesHeard([1, 2])
  assert.deepEqual(useSuperlikes.getState().seenReleaseIds, [1, 2])
  useSuperlikes.getState().markSidebarReleasesSeen([1, 3])
  assert.deepEqual(useSuperlikes.getState().sidebarSeenReleaseIds, [1, 3])

  // Switching account isolates superlikes, muted artists and seen releases.
  useSuperlikes.getState().setOwner(202)
  assert.equal(useSuperlikes.getState().isSuperliked(1), false)
  assert.equal(useSuperlikes.getState().isArtistMuted(song), false)
  assert.deepEqual(useSuperlikes.getState().seenReleaseIds, [])
  assert.deepEqual(useSuperlikes.getState().sidebarSeenReleaseIds, [])

  // Switching back restores account 101 state.
  useSuperlikes.getState().setOwner(101)
  assert.equal(useSuperlikes.getState().isSuperliked(1), true)
  assert.equal(useSuperlikes.getState().isArtistMuted(song), true)
  assert.equal(useSuperlikes.getState().toggleSuperlike(song), false)
  assert.equal(useSuperlikes.getState().isSuperliked(1), false)
})
