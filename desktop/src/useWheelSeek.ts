import { useEffect, useRef } from 'react'
import { seekStep } from './seekStep'

// React's wheel event is passive. Only consume scroll over the seek control.
export function useWheelSeek<T extends HTMLElement>(
  key: string,
  position: number,
  start: number,
  end: number,
  seek: (ms: number) => void,
) {
  const ref = useRef<T>(null)
  const latest = useRef({ position, start, end, seek })
  latest.current = { position, start, end, seek }
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let last = -Infinity
    let target = 0
    const handle = (event: WheelEvent) => {
      const current = latest.current
      if (event.ctrlKey || event.metaKey || current.end - current.start <= 1) return
      const delta = event.deltaY || event.deltaX
      if (!delta) return
      event.preventDefault()
      event.stopPropagation()
      const elapsed = event.timeStamp - last
      if (elapsed < 100) return
      const from = elapsed < 400 ? target : current.position
      last = event.timeStamp
      target = seekStep(from, -delta, event.shiftKey, current.start, current.end)
      if (from !== target) current.seek(target)
    }
    element.addEventListener('wheel', handle, { passive: false })
    return () => element.removeEventListener('wheel', handle)
  }, [key])
  return ref
}
