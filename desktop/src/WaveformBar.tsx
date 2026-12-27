import { useWheelSeek } from './useWheelSeek'
import { seekStep } from './seekStep'
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { duration, type Track } from './types'

export function WaveformBar({
  track,
  positionMs,
  durationMs,
  onSeek,
  barCount = 68,
  showCenterTime = false,
  plain = false,
  windowStartMs,
  windowEndMs,
  label = 'Track waveform',
  className = '',
}: {
  track: Track
  positionMs: number
  durationMs: number
  onSeek: (ms: number) => void
  barCount?: number
  showCenterTime?: boolean
  plain?: boolean
  windowStartMs?: number
  windowEndMs?: number
  label?: string
  className?: string
}) {
  const [dragFraction, setDragFraction] = useState<number | null>(null)

  const { data: waveform } = useQuery({
    queryKey: ['waveform', track.waveform_url],
    queryFn: () => api.waveformSamples(track.waveform_url!),
    enabled: !plain && !!track.waveform_url,
    staleTime: 30 * 60_000,
    retry: false,
  })

  const total = Math.max(1, durationMs)
  const rangeStart = windowStartMs ?? 0
  const rangeEnd = windowEndMs ?? total
  const span = Math.max(1, rangeEnd - rangeStart)

  const trackRef = useWheelSeek<HTMLDivElement>(String(track.id), positionMs, rangeStart, rangeEnd, onSeek)
  const bars = useMemo(() => {
    if (plain) return []
    const startRatio = rangeStart / total
    const endRatio = rangeEnd / total
    return Array.from({ length: barCount }, (_, index) => {
      const localRatio = index / barCount
      const nextLocalRatio = (index + 1) / barCount
      if (waveform?.values.length) {
        const len = waveform.values.length
        const from = Math.max(0, Math.min(len - 1, Math.floor((startRatio + localRatio * (endRatio - startRatio)) * len)))
        const to = Math.max(from + 1, Math.min(len, Math.floor((startRatio + nextLocalRatio * (endRatio - startRatio)) * len)))
        const slice = waveform.values.slice(from, to)
        const avg = slice.reduce((sum, value) => sum + value, 0) / Math.max(1, slice.length)
        return Math.max(14, Math.min(100, Math.round((avg / Math.max(1, waveform.height)) * 100)))
      }
      const seed = track.id * 0.031 + (startRatio * 100 + index) * 0.43
      const wave = 0.5 + 0.35 * Math.sin(seed * 1.9) * Math.cos(index * 0.37) + 0.15 * Math.sin(index * 1.3)
      return Math.max(16, Math.min(96, Math.round(wave * 100)))
    })
  }, [plain, track.id, waveform, barCount, rangeStart, rangeEnd, total])

  const liveFraction = Math.max(0, Math.min(1, (positionMs - rangeStart) / span))
  const fraction = dragFraction ?? liveFraction
  const displayedMs = Math.round(rangeStart + fraction * span)

  const fractionFromPointer = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return 0
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
  }

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuetext={duration(displayedMs)}
      aria-valuemin={0}
      aria-valuemax={Math.round(span / 1000)}
      aria-valuenow={Math.round((displayedMs - rangeStart) / 1000)}
      className={`v-waveform ${showCenterTime ? 'has-center-time' : ''} ${className}`}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        setDragFraction(fractionFromPointer(event.clientX))
      }}
      onPointerMove={event => {
        if (dragFraction === null) return
        setDragFraction(fractionFromPointer(event.clientX))
      }}
      onPointerUp={event => {
        if (dragFraction === null) return
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId)
        }
        const finalFraction = fractionFromPointer(event.clientX)
        setDragFraction(null)
        onSeek(Math.round(rangeStart + finalFraction * span))
      }}
      onPointerCancel={() => setDragFraction(null)}
      onKeyDown={event => {
        const direction = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: 1, ArrowDown: -1 }[event.key]
        if (!direction && event.key !== 'Home' && event.key !== 'End') return
        event.preventDefault()
        event.stopPropagation()
        onSeek(direction ? seekStep(positionMs, direction, event.shiftKey, rangeStart, rangeEnd)
          : event.key === 'Home' ? rangeStart : rangeEnd)
      }}
    >
      {plain ? <div className="v-seek-line" aria-hidden="true"><i style={{ width: `${fraction * 100}%` }} /></div> :
      <div className="v-waveform-bars" aria-hidden="true">
        {bars.map((height, index) => {
          const pos = (index + 0.5) / bars.length
          const played = pos <= fraction
          return (
            <span
              key={index}
              className={played ? 'is-played' : ''}
              style={{ height: `${height}%` }}
            />
          )
        })}
      </div>}
      {showCenterTime && (
        <div className="v-waveform-pill" aria-hidden="true">
          <span>{duration(displayedMs)}</span>
          <small>/</small>
          <span>{duration(total)}</span>
        </div>
      )}
    </div>
  )
}
