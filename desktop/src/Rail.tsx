import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

export function Rail({ children, className, english }: { children: ReactNode; className: string; english: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ left: false, right: false })
  const update = useCallback(() => {
    const el = ref.current
    if (!el) return
    const max = Math.max(0, el.scrollWidth - el.clientWidth)
    const next = { left: el.scrollLeft > 4, right: el.scrollLeft < max - 4 && max > 4 }
    setEdges(prev => prev.left === next.left && prev.right === next.right ? prev : next)
  }, [])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    const mutations = new MutationObserver(update)
    mutations.observe(el, { childList: true, subtree: true })
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      mutations.disconnect()
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [update])
  const move = (direction: number) => {
    const el = ref.current
    if (el) el.scrollBy({ left: direction * Math.max(220, el.clientWidth * .8), behavior: 'smooth' })
  }
  return <div className="rail-wrap">
    {edges.left && <button type="button" className="rail-arrow rail-prev" aria-label={english ? 'Scroll left' : 'Листать влево'} onClick={() => move(-1)}><ChevronLeft size={18} /></button>}
    <div ref={ref} className={className}>{children}</div>
    {edges.right && <button type="button" className="rail-arrow rail-next" aria-label={english ? 'Scroll right' : 'Листать вправо'} onClick={() => move(1)}><ChevronRight size={18} /></button>}
  </div>
}
