import type { CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { artworkForSize, type Settings, type Track } from './types'

function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  const h = ((hue % 360) + 360) % 360 / 360
  const s = Math.max(0, Math.min(1, saturation))
  const l = Math.max(0, Math.min(1, lightness))
  if (s === 0) {
    const value = Math.round(l * 255)
    return [value, value, value]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const channel = (t: number) => {
    const value = t < 0 ? t + 1 : t > 1 ? t - 1 : t
    const mixed = value < 1 / 6 ? p + (q - p) * 6 * value
      : value < 1 / 2 ? q
        : value < 2 / 3 ? p + (q - p) * (2 / 3 - value) * 6 : p
    return Math.round(mixed * 255)
  }
  return [channel(h + 1 / 3), channel(h), channel(h - 1 / 3)]
}

function fallbackPalette(track: Track): [number, number, number][] {
  const hue = (track.id * 47) % 360
  return [
    hslToRgb(hue, 0.58, 0.5),
    hslToRgb(hue + 46, 0.52, 0.4),
    hslToRgb(hue - 44, 0.46, 0.48),
  ]
}

export function CoverColorsLayer({ enabled, profile }: { enabled: boolean; profile: Settings['memory_profile'] }) {
  const { data: player } = useQuery({ queryKey: ['player'], queryFn: api.player, enabled })
  const track = player && player.current != null ? player.queue[player.current] ?? null : null
  const artUrl = track ? artworkForSize(track, 'row', profile) : undefined
  const palette = useQuery({
    queryKey: ['cover-colors-palette', artUrl],
    queryFn: () => api.imagePalette(artUrl!),
    enabled: enabled && !!artUrl,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: false,
  })
  if (!enabled || !track) return null
  const colors = palette.data?.length ? palette.data : fallbackPalette(track)
  const primary = colors[0] ?? [255, 85, 25]
  const secondary = colors[1] ?? primary
  const tertiary = colors[2] ?? secondary
  const style = {
    '--cover-a': `rgb(${primary.join(' ')})`,
    '--cover-b': `rgb(${secondary.join(' ')})`,
    '--cover-c': `rgb(${tertiary.join(' ')})`,
  } as CSSProperties
  return <div className="v-cover-colors" aria-hidden="true" data-track={track.id} style={style} />
}
