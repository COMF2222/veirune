import { useEffect, useRef, useState } from 'react'
import { Volume1, Volume2, VolumeX } from 'lucide-react'

export function VolumeControl({
  percent,
  onPreview,
  onCommit,
  onToggleMute,
  english,
}: {
  percent: number
  onPreview: (percent: number) => void
  onCommit: (percent: number) => void
  onToggleMute: () => void
  english: boolean
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<number | null>(null)
  const closeTimer = useRef<number | null>(null)
  const dragging = useRef(false)
  const value = Math.round(draft ?? percent)

  const clearClose = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }
  const show = () => {
    clearClose()
    setOpen(true)
  }
  const hide = () => {
    if (dragging.current) return
    clearClose()
    closeTimer.current = window.setTimeout(() => setOpen(false), 160)
  }
  const commit = (next: number) => {
    dragging.current = false
    onCommit(next)
    setDraft(null)
  }

  useEffect(() => () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current)
  }, [])

  return (
    <div className={`v-volume-control ${open ? 'is-open' : ''}`} onMouseEnter={show} onMouseLeave={hide}>
      <button
        type="button"
        className="icon-button volume-button"
        aria-label={value === 0 ? (english ? 'Unmute' : 'Включить звук') : (english ? 'Mute' : 'Выключить звук')}
        aria-expanded={open}
        title={`${english ? 'Volume' : 'Громкость'}: ${value}%`}
        onClick={onToggleMute}
        onFocus={show}
        onBlur={hide}
      >
        {value === 0 ? <VolumeX size={18} /> : value < 50 ? <Volume1 size={18} /> : <Volume2 size={18} />}
      </button>
      <div className="v-volume-popover" role="group" aria-label={english ? 'Volume' : 'Громкость'} aria-hidden={!open}>
        <div className="v-volume-slider-wrap">
          <input
            type="range"
            className="v-volume-range"
            min={0}
            max={100}
            step={1}
            value={value}
            style={{ '--v-volume-fill': `${value}%` } as React.CSSProperties}
            aria-label={english ? 'Volume' : 'Громкость'}
            onPointerDown={() => {
              dragging.current = true
              clearClose()
              setOpen(true)
            }}
            onChange={event => {
              const next = Number(event.target.value)
              setDraft(next)
              onPreview(next)
            }}
            onPointerUp={event => commit(Number(event.currentTarget.value))}
            onMouseUp={event => {
              if (dragging.current) commit(Number(event.currentTarget.value))
            }}
            onTouchEnd={event => {
              if (dragging.current) commit(Number(event.currentTarget.value))
            }}
            onKeyUp={event => {
              if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
                commit(Number(event.currentTarget.value))
              }
            }}
            onBlur={event => {
              if (draft !== null) commit(Number(event.currentTarget.value))
            }}
          />
        </div>
        <span>{value}%</span>
      </div>
    </div>
  )
}
