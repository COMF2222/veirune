import { create } from 'zustand'
export type ActionKind = 'track' | 'playlist' | 'artist'
export type ActionEntry = { target: ActionKind; id: number; title: string; label: [string, string]; at: number }
const key = (owner: number) => 'veirune:actions:' + owner
export const useActions = create<{ owner: number; rows: ActionEntry[] }>(() => ({ owner: 0, rows: [] }))
export function bindActions(owner: number) {
  let rows: ActionEntry[] = []
  try {
    const saved = JSON.parse(localStorage.getItem(key(owner)) || '[]')
    if (Array.isArray(saved))
      rows = saved
        .filter((r) => r?.id && Array.isArray(r.label) && typeof r.title === 'string' && Number.isFinite(r.at))
        .slice(0, 100)
  } catch {
    /* Start empty when storage is disabled. */
  }
  useActions.setState({ owner, rows })
}
export function writeActions(rows: ActionEntry[]) {
  const { owner } = useActions.getState()
  if (!owner) return
  useActions.setState({ rows })
  try {
    localStorage.setItem(key(owner), JSON.stringify(rows))
  } catch {
    /* Session only. */
  }
}
export function recordAction(target: ActionKind, id: number, title: string, label: [string, string]) {
  const { rows } = useActions.getState()
  writeActions([{ target, id, title: title || String(id), label, at: Date.now() }, ...rows.slice(0, 99)])
}
