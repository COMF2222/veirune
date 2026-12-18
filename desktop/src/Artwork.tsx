import { createContext, useContext } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Music2 } from 'lucide-react'
import { api } from './api'
import { RemoteImage } from './RemoteImage'
import { artworkForSize, cover, type Playlist, type Settings, type Track } from './types'

export const MemoryProfile = createContext<Settings['memory_profile']>('Balanced')

export function Artwork({ item, size = 'row', profile: providedProfile }: { item: Track | Playlist; size?: 'row' | 'card' | 'hero'; profile?: Settings['memory_profile'] }) {
  const contextProfile = useContext(MemoryProfile)
  const profile = providedProfile || contextProfile
  // Playlists often arrive from SoundCloud without their own artwork. Resolve a
  // cover from the playlist detail or from the first track with artwork.
  const playlist = 'track_count' in item || 'playlist_type' in item || 'set_type' in item
  if (playlist && !cover(item)) return <MissingPlaylistArtwork item={item as Playlist} size={size} profile={profile} />
  return <ArtworkFrame item={item} size={size} profile={profile} />
}

function MissingPlaylistArtwork({ item, size, profile }: { item: Playlist; size: 'row' | 'card' | 'hero'; profile: Settings['memory_profile'] }) {
  const { data: coverDetail } = useQuery({
    queryKey: ['playlist', item.id],
    queryFn: () => api.playlist(item.id),
    staleTime: 5 * 60_000,
    retry: false,
  })
  const hasDetailCover = coverDetail?.status === 'ready' && !!cover(coverDetail.data)
  const { data: coverTracks } = useQuery({
    queryKey: ['tracks', 'playlist', item.id],
    queryFn: () => api.tracks('playlist', undefined, item.id),
    enabled: !hasDetailCover,
    staleTime: 5 * 60_000,
    retry: false,
  })
  const firstTrackWithArt = coverTracks?.status === 'ready' ? coverTracks.data.find(track => !!cover(track)) : undefined
  const source = hasDetailCover ? coverDetail!.data : firstTrackWithArt || item
  return <ArtworkFrame item={source} size={size} profile={profile} />
}

function ArtworkFrame({ item, size, profile }: { item: Track | Playlist; size: 'row' | 'card' | 'hero'; profile: Settings['memory_profile'] }) {
  const image = artworkForSize(item, size, profile)
  const previewImage = size === 'hero' ? artworkForSize(item, 'row', profile) : undefined
  const hue = (item.id * 47) % 360
  return <div className={`art art-${size}`} style={{ '--art-hue': hue } as React.CSSProperties}>
    {image ? <RemoteImage src={image} previewSrc={previewImage} fallback={cover(item)} alt="" loading={size === 'hero' ? 'eager' : 'lazy'} /> : <Music2 size={size === 'row' ? 20 : 38} strokeWidth={1.5} />}
  </div>
}
