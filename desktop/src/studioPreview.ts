import { basicStyle, type StudioState, type PublicMessage } from './studioTypes'
import type { Track } from './types'
const profile: StudioState = {
  id: 1,
  style: basicStyle,
  tags: 'frost polar xmas26 echo bass pulse reverb lofi vinyl aurora glow midnight star nebula prism sunset orbit nova'.split(
    ' ',
  ),
  inventory: ['xmas26', 'echo'],
  visible: false,
  pending: null,
  custom: null,
  requests: [],
  people: {},
}
const messages: PublicMessage[] = []
export function previewStudio(data: Record<string, unknown>, tracks: Track[]) {
  if (data.op === 'chart')
    return tracks
      .slice(0, 6)
      .map((track, i) => ({ track, listeners: 10 - i, plays: (38 - i * 3) * Number(data.days), isNew: i === 1 }))
  if (data.op === 'live')
    return tracks.slice(0, 3).map((track, i) => ({ track, id: i + 2, username: track.user?.username || 'Demo' }))
  if (data.op === 'privacy') profile.visible = !!data.visible
  if (data.op === 'save') {
    profile.style = data.style as StudioState['style']
    profile.people[1] = profile.style
  }
  if (data.op === 'case') {
    const next = profile.tags.find((tag) => !profile.inventory.includes(tag))
    if (next) profile.inventory.push(next)
  }
  if (data.op === 'submit') profile.pending = Object.assign({}, profile.style, { label: String(data.label) })
  if (data.op === 'chat') {
    if (data.text)
      messages.push({
        id: messages.length + 1,
        userId: 1,
        username: 'SoundCloud Demo',
        text: String(data.text),
        at: Date.now() / 1000,
      })
    return { messages: messages.filter((row) => row.id > Number(data.after || 0)), more: false }
  }
  return structuredClone(profile)
}
