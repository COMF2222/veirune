import {
  Children,
  isValidElement,
  cloneElement,
  useState,
  useRef,
  type ReactElement,
  type ReactNode,
  type PointerEvent,
} from 'react'
const storage = 'veirune:transport-order:'
export function Transport({ layout, children }: { layout: 'deck' | 'bar'; children: ReactNode }) {
  const buttons = Children.toArray(children).filter(isValidElement) as ReactElement<Record<string, unknown>>[]
  const [order, setOrder] = useState<number[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storage + layout) || 'null')
      if (Array.isArray(saved) && saved.length === buttons.length && buttons.every((_, i) => saved.includes(i)))
        return saved
    } catch {
      /* Invalid old layout */
    }
    return buttons.map((_, i) => i)
  })
  const [over, setOver] = useState<number | null>(null)
  // The host handles native file drops. Pointer capture keeps reordering
  // inside the player without intercepting files dropped into the window.
  const drag = useRef<{ pointer: number; x: number; y: number; active: boolean } | null>(null)
  const suppressClick = useRef(false)
  const target = (event: PointerEvent<HTMLButtonElement>) => {
    const button = document.elementFromPoint(event.clientX, event.clientY)?.closest('button')
    if (!button || button.parentElement !== event.currentTarget.parentElement) return null
    return Array.from(button.parentElement!.children).indexOf(button)
  }
  const cancel = () => {
    drag.current = null
    setOver(null)
  }
  const move = (from: number, to: number) => {
    const next = [...order]
    next.splice(to, 0, ...next.splice(from, 1))
    setOrder(next)
    localStorage.setItem(storage + layout, JSON.stringify(next))
  }
  return (
    <div className={layout === 'bar' ? 'transport-controls' : 'v-deck-transport'}>
      {order.map((id, i) =>
        cloneElement(buttons[id], {
          key: id,
          draggable: false,
          'data-drop': i === over,
          onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
            if (!event.isPrimary || event.button !== 0) return
            suppressClick.current = false
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, active: false }
          },
          onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
            const start = drag.current
            if (!start || start.pointer !== event.pointerId) return
            if (!(event.buttons & 1)) return cancel()
            if (!start.active) {
              if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return
              start.active = true
              suppressClick.current = true
            }
            setOver(target(event))
          },
          onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
            const start = drag.current
            if (!start || start.pointer !== event.pointerId) return
            const to = target(event)
            if (start.active && to !== null && to !== i) move(i, to)
            cancel()
          },
          onPointerCancel: cancel,
          onLostPointerCapture: cancel,
          onClickCapture: (event: React.MouseEvent) => {
            if (suppressClick.current && event.detail !== 0) {
              event.preventDefault()
              event.stopPropagation()
            }
            suppressClick.current = false
          },
          onKeyDown: (event: React.KeyboardEvent) => {
            if (!event.altKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
            event.preventDefault()
            event.stopPropagation()
            move(i, Math.max(0, Math.min(order.length - 1, i + (event.key === 'ArrowRight' ? 1 : -1))))
          },
        }),
      )}
    </div>
  )
}
