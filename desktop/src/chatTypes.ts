export type ChatPerson = { id: number; username: string; avatarUrl: string | null; permalinkUrl: string | null }
export type ChatAttachment = { id: number; kind: 'track' | 'playlist'; title: string; artist: string; url: string; artworkUrl: string | null; album: boolean; durationMs?: number }
export type ChatMessage = { id: number; threadId: number; senderId: number; text: string; attachment: ChatAttachment | null; nonce: string; createdAt: number; sender?: ChatPerson | null }
export type ChatThreadKind = 'direct' | 'group'
export type Conversation = { id: number; kind?: ChatThreadKind; peer?: ChatPerson | null; title?: string; ownerId?: number; memberCount?: number; lastMessage: ChatMessage | null; unread: number; blocked: boolean }
export type ChatInbox = { conversations: Conversation[]; unread: number; meId: number }
export type ChatContacts = { contacts: ChatPerson[]; blocked: ChatPerson[]; degraded: boolean }
export type ChatGroup = { id: number; kind: 'group'; title: string; ownerId: number; createdAt: number; members: ChatPerson[]; memberCount: number }
export type ChatPage = { messages: ChatMessage[]; hasMore: boolean; peerReadId: number; peer?: ChatPerson | null; blocked?: boolean; canSend: boolean; kind?: ChatThreadKind; group?: ChatGroup }
export type ChatListenTrack = ChatAttachment & { durationMs?: number }
export type ChatListenReaction = { id: number; groupId: number; userId: number; user: ChatPerson | null; emoji: string | null; text: string | null; positionMs: number | null; trackId: number | null; createdAt: number }
export type ChatQueueItem = { id: number; track: ChatListenTrack; addedBy: ChatPerson | null; addedAt: number; votes: number; voted: boolean; likes: number; liked: boolean }
export type ChatListenState = {
  groupId: number; active: boolean; current: ChatListenTrack | null; positionMs: number; isPlaying: boolean
  updatedAt: number; revision: number; queue: ChatQueueItem[]; serverNow: number
  ownerId: number; controllerId: number; controller: ChatPerson | null; hostOnly: boolean; seekLocked: boolean
  sessionId: number | null; reactions: ChatListenReaction[]
}
export type ChatSessionTrack = { track: ChatListenTrack; startedAt: number; addedBy?: ChatPerson | null }
export type ChatSession = { id: number; groupId: number; startedAt: number; endedAt: number | null; createdBy?: ChatPerson | null; participants: ChatPerson[]; tracks: ChatSessionTrack[] }
export type ChatHistory = { sessions: ChatSession[] }
export type ChatInvite = { code: string; groupId: number; expiresAt: number }
export type ChatInvitePreview = { code: string; groupId: number; title: string; ownerId: number; memberCount: number; expiresAt: number; joined: boolean }
export type ChatSavedPlaylist = { id: number; title: string; permalinkUrl: string | null; trackCount: number }
export type ChatAction = 'activate' | 'inbox' | 'contacts' | 'open' | 'messages' | 'send' | 'read' | 'archive' | 'block' | 'report' | 'reports' | 'create_group' | 'group_info' | 'group_messages' | 'group_send' | 'group_read' | 'group_leave' | 'listen_state' | 'listen_add' | 'listen_action' | 'listen_vote' | 'listen_like' | 'listen_settings' | 'listen_host' | 'listen_history' | 'listen_save' | 'listen_react' | 'listen_reactions' | 'create_invite' | 'invite_preview' | 'join_invite'
export type ChatDraft = { id: number; kind: 'track' | 'playlist'; title: string; artworkUrl?: string | null; artist?: string; url?: string; album?: boolean }

export function chatThreadKey(kind: ChatThreadKind, id: number): string {
  return `${kind}:${id}`
}

export function mergeChatMessages(current: ChatMessage[], received: ChatMessage[]): ChatMessage[] {
  return [...new Map([...current, ...received].map(message => [message.id, message])).values()].sort((a, b) => a.id - b.id)
}

// Retry initial registration after a backend rollout without requiring an
// application restart. An authenticated success or a login denial ends polling.
export function chatActivationInterval(id: number, registeredId: number | undefined, error: unknown): number | false {
  if (!id || registeredId === id || /sign_in|blocked|mutual_required|\b403\b/.test(String(error))) return false
  return 15_000
}

export function messageNonce(): string { return crypto.randomUUID().replaceAll('-', '') }

export function chatTextParts(text: string): { text: string; url: string | null }[] {
  const parts: { text: string; url: string | null }[] = []
  let at = 0
  for (const match of text.matchAll(/https:\/\/(?:www\.)?soundcloud\.com\/[^\s<>]+/g)) {
    const link = match[0].replace(/[.,;!?)]*$/, '')
    if (match.index > at) parts.push({ text: text.slice(at, match.index), url: null })
    parts.push({ text: link, url: link })
    at = match.index + link.length
  }
  if (at < text.length) parts.push({ text: text.slice(at), url: null })
  return parts.length ? parts : [{ text, url: null }]
}

export function chatError(cause: unknown, english: boolean): string {
  const code = String(cause instanceof Error ? cause.message : cause)
  const messages: Record<string, [string, string]> = {
    sign_in: ['Войди в аккаунт Veirune, чтобы открыть сообщения.', 'Sign in to Veirune to open messages.'],
    mutual_required: ['Для переписки нужна взаимная подписка в SoundCloud.', 'Mutual SoundCloud following is required to chat.'],
    unavailable: ['Пользователь пока недоступен в чатах Veirune.', 'This user is not available in Veirune chat yet.'],
    blocked: ['Отправка сообщений заблокирована.', 'Messaging is blocked.'],
    rate_limited: ['Слишком много сообщений. Попробуй чуть позже.', 'Too many messages. Try again shortly.'],
    private_attachment: ['Можно отправлять только публичные треки и плейлисты.', 'Only public tracks and playlists can be shared.'],
    upgrade_backend: ['Чаты ещё не доступны на сервере. Попробуй позже.', 'Chat is not available on the server yet. Try again later.'],
    not_found: ['Диалог не найден.', 'Conversation not found.'],
    conflict: ['Сообщение уже отправлено.', 'This message was already sent.'],
    group_full: ['В группе слишком много участников.', 'This group is full.'],
    inactive: ['Сначала открой чаты, чтобы создать группу.', 'Open chat once to enable groups.'],
    invalid: ['Проверь текст сообщения и попробуй ещё раз.', 'Check your message and try again.'],
    host_only: ['Сейчас плеером управляет только ведущий комнаты.', 'Only the room host can control playback right now.'],
    seek_locked: ['Перемотка заблокирована ведущим комнаты.', 'Seeking is locked by the room host.'],
    forbidden: ['Это действие доступно только ведущему комнаты.', 'Only the room host can do that.'],
    queue_empty: ['В плейлисте нет доступных треков.', 'No playable tracks in this playlist.'],
    queue_failed: ['Не удалось добавить треки в очередь.', 'Could not add tracks to the queue.'],
    invite_not_found: ['Приглашение не найдено или уже истекло.', 'Invite not found or expired.'],
  }
  return messages[code]?.[english ? 1 : 0] || (english ? 'Could not connect. Try again.' : 'Не удалось подключиться. Попробуй ещё раз.')
}
