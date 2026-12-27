import { useMediaText } from './MediaLanguage'
import { api } from './api'
import type { LyricsRecord } from './types'

export function LyricsFallback({ english }: { english: boolean }) {
  const t = useMediaText(english)
  return <div className="lyrics-fallback">
    <p>{t('Подходящий текст не найден.', 'No matching lyrics found.')}</p>
  </div>
}

export function LyricsSource({ record, english }: { record: LyricsRecord; english: boolean }) {
  const t = useMediaText(english)
  const label = record.source || 'LRCLIB'
  return <>{t('Источник', 'Source')}: {record.sourceUrl
    ? <button className="lyrics-source-link" onClick={() => void api.openLyricsSource(record.sourceUrl!).catch(() => {})}>{label}</button>
    : <strong>{label}</strong>}</>
}
