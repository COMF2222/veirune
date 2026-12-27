import { useState } from 'react'
import { LoaderCircle, Pause, Play } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import { beginCollection, useCollection } from './collectionState'
import type { Playlist } from './types'

export function CollectionPlay({
  list,
  english,
  featured = false,
}: {
  list: Playlist
  english: boolean
  featured?: boolean
}) {
  const client = useQueryClient()
  const pending = useCollection((s) => s.pending === list.id)
  const tracks = useCollection((s) => (s.id === list.id ? s.tracks : null))
  const { data: state } = useQuery({
    queryKey: ['player'],
    queryFn: api.player,
    enabled: !!tracks,
    select: (p) =>
      !p.waveActive && tracks?.has(p.queue[p.current ?? -1]?.id) ? (p.isPlaying ? 'playing' : 'paused') : '',
  })
  const [failed, setFailed] = useState(false)
  const toggle = async () => {
    if (pending) return
    setFailed(false)
    const request = beginCollection(list.id)
    const current = () => useCollection.getState().request === request
    try {
      if (tracks && state) await api.transport('toggle')
      else {
        const start = Date.now()
        while (current()) {
          const result = await api.tracks('playlist', undefined, list.id)
          if (!current()) return
          if (result.status === 'loading' && Date.now() - start < 15000) {
            await new Promise((resolve) => window.setTimeout(resolve, 400))
            continue
          }
          const items =
            result.status === 'ready' && result.data.length ? result.data : list.tracks?.filter((t) => t.title && t.id)
          if (!items?.length) throw new Error('Empty')
          await api.play(items, 0, false, list.id)
          break
        }
      }
      await client.invalidateQueries({ queryKey: ['player'] })
    } catch {
      setFailed(true)
    } finally {
      if (current()) useCollection.setState({ pending: 0 })
    }
  }
  const playing = !!tracks && state === 'playing'
  const title = (playing ? (english ? 'Pause' : 'Пауза') : english ? 'Play' : 'Слушать') + ' ' + list.title
  return (
    <>
      <button
        className={featured ? 'catalog-feature-play' : 'vr-collection-play'}
        data-active={!!tracks && !!state}
        type="button"
        aria-pressed={playing}
        disabled={pending}
        title={title}
        aria-label={title}
        onClick={() => void toggle()}
      >
        {pending ? (
          <LoaderCircle className="spin" size={17} />
        ) : playing ? (
          <Pause size={17} fill="currentColor" />
        ) : (
          <Play size={17} fill="currentColor" />
        )}
      </button>
      {failed && (
        <small className="vr-collection-error" role="alert">
          {english ? 'Cannot play' : 'Не удалось включить'}
        </small>
      )}
    </>
  )
}
