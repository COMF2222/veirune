import { create } from 'zustand'
export const useCollection = create<{ id: number; tracks: Set<number>; pending: number; request: number }>(() => ({
  id: 0,
  tracks: new Set(),
  pending: 0,
  request: 0,
}))
export function beginCollection(pending = 0) {
  const request = useCollection.getState().request + 1
  useCollection.setState({ pending, request })
  return request
}
