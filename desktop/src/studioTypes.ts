export type NameStyle = {
  font: 'system' | 'serif' | 'mono' | 'rounded'
  from: string
  to: string
  neon: boolean
  tag: string
}
export type CustomTag = NameStyle & { label: string }
export type PublicStyle = NameStyle & { custom?: CustomTag | null }
export type StudioState = {
  id: number
  style: NameStyle
  inventory: string[]
  tags: string[]
  visible: boolean
  custom: CustomTag | null
  pending: CustomTag | null
  people: Record<number, PublicStyle>
  requests: { id: number; username: string; request: CustomTag }[]
}
export const basicStyle: NameStyle = { font: 'system', from: '', to: '', neon: false, tag: '' }
export type PublicMessage = { id: number; username: string; userId: number; text: string; at: number }
export type PublicPage = { messages: PublicMessage[]; more: boolean }
export type Progress = { key: string; position: number; stamp: number; listened: number; sent: boolean }

export function advanceListen(
  last: Progress | undefined,
  key: string,
  position: number,
  duration: number,
  stamp: number,
  speed: number,
) {
  const change = position - (last?.position || 0)
  const reset = !last || key !== last.key || (change < 0 && position < 1500 && last.position > duration * 0.85)
  let listened = reset ? 0 : last.listened
  if (!reset && change > 0 && change <= Math.min(8000, (stamp - last.stamp) * speed + 600)) listened += change
  const sent = !reset && last.sent
  const finish =
    !sent && duration >= 1000 && listened >= duration * 0.9 && position >= duration - Math.min(1500, duration * 0.05)
  return { key, position, stamp, listened, sent: sent || finish, finish }
}

export function mergePublic(before: PublicMessage[], incoming: PublicMessage[]) {
  const rows = new Map(before.map((row) => [row.id, row]))
  for (const row of incoming) rows.set(row.id, row)
  return Array.from(rows.values())
    .sort((a, b) => a.id - b.id)
    .slice(-200)
}

// Rust announces only automatic transitions. Wait for the outgoing audio
// to finish under the next track, ignoring skips and seeks into its tail.
type Tail = { key: string; id: number; tail: number; before: number; duration: number }
export type ListenState = { current?: Progress; duration?: number; handoff?: number; tail?: Tail }
type Sample = {
  key: string
  id: number
  position: number
  duration: number
  stamp: number
  speed: number
  handoff?: [number, number, number] | null
}
export function sampleListen(state: ListenState, sample: Sample) {
  const { key, id, position, duration, stamp, speed, handoff } = sample
  const completions: { trackId: number; listened: number }[] = []
  const last = state.current
  if (handoff && handoff[0] !== state.handoff) {
    state.handoff = handoff[0]
    const [, outgoing, tail] = handoff
    state.tail = undefined
    if (
      last &&
      !last.sent &&
      last.key.endsWith(':' + outgoing) &&
      last.key !== key &&
      state.duration &&
      last.position + tail >= state.duration - 1500
    ) {
      state.tail = { key, id: outgoing, tail, before: last.listened, duration: state.duration }
    }
  }
  const step = advanceListen(last, key, position, duration, stamp, speed)
  state.current = step
  state.duration = duration
  const pending = state.tail
  if (pending) {
    if (pending.key !== key || position - step.listened > 1500) state.tail = undefined
    else if (position >= pending.tail) {
      const heard = pending.before + Math.min(pending.tail, step.listened)
      if (heard >= pending.duration * 0.9) completions.push({ trackId: pending.id, listened: Math.floor(heard) })
      state.tail = undefined
    }
  }
  if (step.finish) completions.push({ trackId: id, listened: Math.floor(step.listened) })
  return completions
}
