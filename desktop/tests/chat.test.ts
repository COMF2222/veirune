import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatActivationInterval, mergeChatMessages, chatError, chatTextParts, type ChatMessage } from '../src/chatTypes.ts'
import { previewChat } from '../src/chatPreview.ts'
import { useChat } from '../src/chatStore.ts'
import { applyLocalPlayback, applyLocalQueueAdd, applyLocalQueueLike, applyLocalQueueVote, emptyRoom, sortRoomQueue } from '../src/chatRoomState.ts'
import type { ChatGroup, ChatListenState } from '../src/chatTypes.ts'

const row = (id: number): ChatMessage => ({ id, threadId: 1, senderId: 2, text: String(id), nonce: String(id), attachment: null, createdAt: id })
test('message pages and repeated polls merge without duplicates and keep chronological order', () => {
  const messages = mergeChatMessages([row(51), row(52)], [row(50), row(51)])
  assert.deepEqual(messages.map(message => message.id), [50, 51, 52])
  assert.equal(mergeChatMessages(messages, [row(52)]).length, 3)
})
test('chat drafts are isolated by conversation and cleared when the account changes', () => {
  useChat.getState().reset(1)
  useChat.getState().edit(7, { text: 'private', nonce: 'a'.repeat(32) })
  useChat.getState().edit(8, { attachment: { id: 42, kind: 'track', title: 'Song' } })
  assert.equal(useChat.getState().drafts[7].text, 'private')
  assert.equal(useChat.getState().drafts[8].text, '')
  useChat.getState().reset(2)
  assert.deepEqual(useChat.getState().drafts, {})
  assert.equal(useChat.getState().ownerId, 2)
})
test('chat errors give localized actions without exposing server payloads or tokens', () => {
  assert.match(chatError('mutual_required', false), /взаимная подписка/)
  assert.match(chatError('blocked', true), /blocked/)
  for (const english of [false, true]) assert.ok(!chatError('https://server/?token=SECRET', english).includes('SECRET'))
})
test('preview chat retries do not duplicate messages and block/archive behave visibly', async () => {
  const first = await previewChat<ChatMessage>('send', { threadId: 1, text: 'Hello', attachment: null, nonce: 'b'.repeat(32) })
  const second = await previewChat<ChatMessage>('send', { threadId: 1, text: 'Hello', attachment: null, nonce: 'b'.repeat(32) })
  assert.equal(first.id, second.id)
  await previewChat('block', { peerId: 2, blocked: true })
  await assert.rejects(previewChat('send', { threadId: 1, text: 'blocked', nonce: 'c'.repeat(32) }), /blocked/)
  await previewChat('block', { peerId: 2, blocked: false })
  await previewChat('archive', { threadId: 1 })
  assert.equal((await previewChat<{ conversations: unknown[] }>('inbox')).conversations.length, 0)
  await previewChat('open', { peerId: 2 })
  assert.equal((await previewChat<{ conversations: unknown[] }>('inbox')).conversations.length, 1)
})

test('SoundCloud links and profile mentions preserve text and never link unrelated domains', () => {
  const text = 'Hi @https://soundcloud.com/artist, listen https://soundcloud.com/a/b!'
  const parts = chatTextParts(text)
  assert.equal(parts.map(part => part.text).join(''), text)
  assert.deepEqual(parts.filter(part => part.url).map(part => part.url), ['https://soundcloud.com/artist', 'https://soundcloud.com/a/b'])
  assert.equal(chatTextParts('https://soundcloud.com.evil.test/a/b').filter(part => part.url).length, 0)
})


test('chat registration recovers after backend deployment without polling signed-out accounts', () => {
  assert.equal(chatActivationInterval(1, undefined, 'upgrade_backend'), 15_000)
  assert.equal(chatActivationInterval(1, undefined, 'network'), 15_000)
  assert.equal(chatActivationInterval(1, 2, null), 15_000)
  assert.equal(chatActivationInterval(1, 1, null), false)
  assert.equal(chatActivationInterval(0, undefined, null), false)
  assert.equal(chatActivationInterval(1, undefined, 'sign_in'), false)
  assert.equal(chatActivationInterval(1, undefined, 'HTTP 403'), false)
})

test('preview room supports voting, likes, host controls, reactions, history, saving and invites', async () => {
  const group = await previewChat<ChatGroup>('create_group', { name: 'Room', memberIds: [2] })
  const gid = group.id
  let state = await previewChat<ChatListenState>('listen_add', { groupId: gid, trackId: 1000 })
  assert.equal(state.current?.id, 1000)
  state = await previewChat<ChatListenState>('listen_add', { groupId: gid, trackId: 1001 })
  state = await previewChat<ChatListenState>('listen_add', { groupId: gid, trackId: 1002 })
  const second = state.queue[1]
  state = await previewChat<ChatListenState>('listen_vote', { groupId: gid, itemId: second.id, active: true })
  assert.equal(state.queue[0].id, second.id)
  assert.equal(state.queue[0].voted, true)
  state = await previewChat<ChatListenState>('listen_like', { groupId: gid, itemId: second.id, active: true })
  assert.equal(state.queue[0].likes, 1)
  state = await previewChat<ChatListenState>('listen_settings', { groupId: gid, hostOnly: true, seekLocked: true })
  assert.equal(state.hostOnly, true)
  assert.equal(state.seekLocked, true)
  await assert.rejects(previewChat('listen_action', { groupId: gid, action: 'seek', positionMs: 1000 }), /seek_locked/)
  state = await previewChat<ChatListenState>('listen_host', { groupId: gid, userId: 2 })
  assert.equal(state.controllerId, 2)
  await assert.rejects(previewChat('listen_action', { groupId: gid, action: 'pause' }), /host_only/)
  await previewChat('listen_host', { groupId: gid, userId: 1 })
  const reaction = await previewChat<{ emoji: string; trackId: number }>('listen_react', { groupId: gid, emoji: '🔥' })
  assert.equal(reaction.emoji, '🔥')
  const comment = await previewChat<{ text: string; positionMs: number }>('listen_react', { groupId: gid, text: 'drop', positionMs: 999999 })
  assert.equal(comment.positionMs, 180000)
  const reactions = await previewChat<{ reactions: unknown[] }>('listen_reactions', { groupId: gid, trackId: 1000 })
  assert.equal(reactions.reactions.length, 2)
  const history = await previewChat<{ sessions: { tracks: unknown[] }[] }>('listen_history', { groupId: gid })
  assert.equal(history.sessions.length, 1)
  assert.equal(history.sessions[0].tracks.length, 1)
  const saved = await previewChat<{ title: string; trackCount: number }>('listen_save', { groupId: gid, title: 'Room mix', includeQueue: true })
  assert.equal(saved.title, 'Room mix')
  assert.ok(saved.trackCount >= 1)
  const invite = await previewChat<{ code: string }>('create_invite', { groupId: gid })
  assert.match(invite.code, /^[A-F0-9]{10}$/)
  const preview = await previewChat<{ title: string; joined: boolean }>('invite_preview', { code: invite.code })
  assert.equal(preview.title, 'Room')
  assert.equal(preview.joined, true)
  assert.equal((await previewChat<ChatGroup>('join_invite', { code: invite.code })).id, gid)
})

test('offline room optimistic updates keep queue order and playback responsive', () => {
  const base = emptyRoom(9, 1, 1, 1000)
  const track = { id: 55, kind: 'track' as const, title: 'Song', artist: 'A', url: '', artworkUrl: null, album: false, durationMs: 60000 }
  const started = applyLocalQueueAdd(base, track, null, 5000)
  assert.equal(started.current?.id, 55)
  assert.equal(started.isPlaying, true)
  const queued = applyLocalQueueAdd(started, { ...track, id: 56 }, null, 6000)
  assert.equal(queued.queue.length, 1)
  assert.ok(queued.queue[0].id < 0)
  const sorted = sortRoomQueue([{ ...queued.queue[0], id: 2, votes: 1 }, { ...queued.queue[0], id: 1, votes: 3 }])
  assert.deepEqual(sorted.map(item => item.id), [1, 2])
  const voted = applyLocalQueueVote({ ...queued, queue: [{ ...queued.queue[0], id: 1, votes: 2 }, { ...queued.queue[0], id: 2, votes: 2 }] }, 1, true)
  assert.equal(voted.queue[0].votes, 3)
  assert.equal(applyLocalQueueLike(voted, 1, true).queue[0].likes, 1)
  const paused = applyLocalPlayback(started, 'pause', 10000)
  assert.equal(paused.isPlaying, false)
  assert.equal(paused.positionMs, 5000)
  const next = applyLocalPlayback({ ...started, queue: [{ ...queued.queue[0], id: 5, track: { ...track, id: 70 } }] }, 'next', 10000)
  assert.equal(next.current?.id, 70)
})
