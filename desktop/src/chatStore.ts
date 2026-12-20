import { create } from 'zustand'
import type { ChatDraft } from './chatTypes'

// Drafts are session-local: no private chat text enters portable settings or logs.
type Draft = { text: string; attachment: ChatDraft | null; nonce: string | null }
export const useChat = create<{
  ownerId: number; threadId: number | null; threadKind: 'direct' | 'group'; listenGroupId: number | null; listenIgnoredGroupId: number | null; listenOffline: boolean; inviteCode: string | null; share: ChatDraft | null; drafts: Record<string, Draft>
  select: (id: number | null, kind?: 'direct' | 'group') => void; setListenGroup: (id: number | null) => void; setListenIgnoredGroup: (id: number | null) => void; setListenOffline: (offline: boolean) => void; setInviteCode: (code: string | null) => void; sharing: (item: ChatDraft | null) => void
  edit: (id: string, draft: Partial<Draft>) => void; reset: (ownerId?: number) => void
}>((set) => ({
  ownerId: 0, threadId: null, threadKind: 'direct', listenGroupId: null, listenIgnoredGroupId: null, listenOffline: false, inviteCode: null, share: null, drafts: {},
  select: (threadId, threadKind = 'direct') => set({ threadId, threadKind }),
  setListenGroup: listenGroupId => set({ listenGroupId }),
  setListenIgnoredGroup: listenIgnoredGroupId => set({ listenIgnoredGroupId }),
  setListenOffline: listenOffline => set({ listenOffline }),
  setInviteCode: inviteCode => set({ inviteCode }),
  sharing: share => set({ share }),
  edit: (id, draft) => set(state => ({ drafts: { ...state.drafts, [id]: { ...(state.drafts[id] || { text: '', attachment: null, nonce: null }), ...draft } } })),
  reset: (ownerId = 0) => set({ ownerId, threadId: null, threadKind: 'direct', listenGroupId: null, listenIgnoredGroupId: null, listenOffline: false, inviteCode: null, share: null, drafts: {} }),
}))
