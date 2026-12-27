import React from 'react'
import { emit } from '@tauri-apps/api/event'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import App from './App'
import { WindowControls } from './WindowControls'
import { UpdateProvider } from './Updater'
import { onLibraryUpdate } from './libraryCache'
import { startWebPlayback } from './playback'
import './style.css'
import './features.css'
import './theme.css'
import './community.css'
import './redesign.css'
import './playerControls.css'

startWebPlayback()
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 800, refetchOnWindowFocus: false } } })
onLibraryUpdate((key, value, accountChanged) => {
  if (accountChanged) queryClient.removeQueries({ predicate: query => ['server-session', 'my-profile', 'tracks', 'playlists', 'approval-users', 'approval-settings', 'approval-media', 'server-operations', 'personal-collections', 'listening-statistics', 'leaderboard', 'smart-playlist', 'studio', 'studio-chat', 'listening-now', 'top-chart', 'alignment'].includes(String(query.queryKey[0])) })
  const trackView = key.startsWith('tracks:') ? key.slice(7) : null
  const queryKey = key === 'profile' ? ['my-profile'] : trackView
    ? ['likes', 'discover'].includes(trackView) ? ['tracks', trackView, undefined, undefined] : ['tracks', trackView]
    : ['playlists', key.slice(10)]
  queryClient.setQueryData(queryKey, value)
})
function Ready() {
  React.useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window) || !navigator.platform.startsWith('Linux')) return
    const frame = requestAnimationFrame(() => {
      void emit('veirune-ready').catch(() => {})
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  return null
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><QueryClientProvider client={queryClient}><UpdateProvider><App /><WindowControls /><Ready /></UpdateProvider></QueryClientProvider></React.StrictMode>,
)
