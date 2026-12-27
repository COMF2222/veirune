import { releaseNotesUrl } from '../src/releaseNotes.ts'
import assert from 'node:assert/strict'
import { quickAction } from '../src/quickActions.ts'
import { test } from 'node:test'
import { mergePublic, sampleListen, type ListenState } from '../src/studioTypes.ts'
import { stampLines } from '../src/lyricAlignment.ts'
import { parseLrc } from '../src/lyricsTiming.ts'
import { seekStep } from '../src/seekStep.ts'
import { mediaLocales } from '../src/mediaLocales.ts'

function session() {
  const state: ListenState = {}
  let stamp = 0
  return (id: number, position: number, handoff?: [number, number, number]) =>
    sampleListen(state, {
      key: 'index:' + id,
      id,
      position,
      duration: 40000,
      stamp: (stamp += 500),
      speed: 1,
      handoff,
    })
}

test('complete listens count once, including replay but excluding skips', () => {
  const read = session()
  assert.deepEqual(read(3, 0), [])
  assert.deepEqual(read(3, 39700), [])
  for (let replay = 0; replay < 2; replay++) {
    const results = Array.from({ length: 81 }, (_, i) => read(4, i * 500)).flat()
    assert.deepEqual(results, [{ trackId: 4, listened: 38500 }])
  }
})

test('crossfade counts only after the actual tail, never after a manual skip or seek', () => {
  for (const outcome of ['auto', 'skip', 'seek', 'interrupted']) {
    const read = session()
    for (let i = 0; i <= 64; i++) assert.deepEqual(read(4, i * 500), [])
    const handoff: [number, number, number] | undefined = outcome === 'skip' ? undefined : [0, 4, 8000]
    const results = Array.from({ length: 20 }, (_, i) =>
      read(outcome === 'interrupted' && i >= 6 ? 6 : 5, i * 500 + (outcome === 'seek' && i >= 4 ? 7500 : 0), handoff),
    )
    assert.deepEqual(results.slice(0, 16).flat(), [])
    assert.deepEqual(results.flat(), outcome === 'auto' ? [{ trackId: 4, listened: 40000 }] : [])
  }
})

test('community chat merges overlapping pages in order with bounded memory', () => {
  const messages = Array.from({ length: 230 }, (_, id) => ({ id, userId: 2, text: 'ok', at: id, username: 'Ada' }))
  assert.deepEqual(mergePublic(messages.slice(0, 150), messages.slice(131).reverse()), messages.slice(-200))
})

test('manual alignment roundtrips long timestamps and rejects missing and invalid marks', () => {
  const lines = ['One', 'Two']
  const values = [0, 7400123]
  assert.deepEqual(
    parseLrc(stampLines(lines, values, 8000000)!),
    lines.map((text, i) => ({ text, time: values[i] })),
  )
  for (const bad of [[1], [-1, 4], [12, 10], [4, 4.4], [2, NaN], [0, 200]])
    assert.equal(stampLines(lines, bad, 200), null)
})

test('wheel follows direction and clamps to the active range', () => {
  assert.equal(seekStep(6000, -1, false, 2000, 50000), 2000)
  assert.equal(seekStep(30000, 1, true, 2000, 50000), 45000)
  assert.equal(seekStep(48000, 1, false, 2000, 50000), 50000)
})

test('all ten locales cover news and lyrics tools', () => {
  assert.equal(Object.keys(mediaLocales).length, 10)
  for (const data of Object.values(mediaLocales)) {
    assert.deepEqual(Object.keys(data), Object.keys(mediaLocales.en))
    assert.ok(Object.values(data).every((value) => value.trim()))
  }
})

test('quick actions never interpret a track title or a SoundCloud URL as a command', () => {
  assert.deepEqual(quickAction('/История sunset'), { type: 'history', query: 'sunset' })
  assert.deepEqual(quickAction('/history'), { type: 'history', query: '' })
  assert.deepEqual(quickAction('/lyrics_align'), { type: 'lyrics_align' })
  assert.equal(quickAction('history'), null)
  assert.equal(quickAction('https://soundcloud.com/artist/history'), null)
  assert.equal(quickAction('/lyrics_align extra'), null)
})

test('news opens the published Veirune history in the selected language', () => {
  assert.equal(releaseNotesUrl('1.2.0', false), 'https://veirune.comf.workers.dev/changes.html#release-v1.2.0')
  assert.equal(releaseNotesUrl('1.2.0', true), 'https://veirune.comf.workers.dev/en/changes.html#release-v1.2.0')
})
