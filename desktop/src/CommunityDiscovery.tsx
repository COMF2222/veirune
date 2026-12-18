import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { TrackRows } from './App'
import type { CommunityHome } from './communityTypes'

function useIdentity() {
  const { data } = useQuery({ queryKey: ['my-profile'], queryFn: api.myProfile })
  return data?.status === 'ready' ? data.data.id : null
}

export function CommunityHomeSection({ english = false }: { english?: boolean }) {
  const t = (ru: string, en: string) => (english ? en : ru)
  const id = useIdentity()
  const { data, error, isPending, refetch } = useQuery({
    queryKey: ['community-home', id],
    queryFn: () => api.community<CommunityHome>('home'),
    enabled: id !== null || api.preview,
    retry: false,
    staleTime: 60000,
    refetchInterval: 300000,
  })
  const [period, setPeriod] = useState<'today' | 'yesterday' | 'week'>('today')
  const rows = data?.[period] || []
  return (
    <section className="community-home" aria-label={t('Музыка сообщества', 'Community music')} aria-busy={isPending}>
      <h2>{t('Слушают в Veirune', 'Popular in Veirune')}</h2>
      <div className="tabs" role="group" aria-label={t('Период подборки', 'Discovery period')}>
        {(['today', 'yesterday', 'week'] as const).map((key) => {
          const [ru, en] = key === 'today' ? ['Сегодня', 'Today'] : key === 'yesterday' ? ['Вчера', 'Yesterday'] : ['Неделя', 'Week']
          return (
            <button key={key} className={key === period ? 'active' : ''} aria-pressed={period === key} onClick={() => setPeriod(key)}>
              {t(ru, en)}
            </button>
          )
        })}
      </div>
      <p className="community-description">{t('По числу слушателей', 'By listeners')}</p>
      {error ? (
        <p role="status">
          {t('Не удалось загрузить подборки.', 'Could not load collections.')}{' '}
          <button className="text-button" onClick={() => void refetch()}>
            {t('Повторить', 'Retry')}
          </button>
        </p>
      ) : (
        rows.length > 0 && (
          <TrackRows
            tracks={rows.map((row) => row.track)}
            listenerCounts={Object.fromEntries(rows.map((row) => [row.trackId, row.listeners || 0]))}
          />
        )
      )}
    </section>
  )
}
