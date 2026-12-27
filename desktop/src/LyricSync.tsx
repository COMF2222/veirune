import { useMediaText } from './MediaLanguage'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useQueryClient } from '@tanstack/react-query'
import { Timer, X } from 'lucide-react'
import { api } from './api'
import { parseLrc } from './lyricsTiming'
import { stampLines } from './lyricAlignment'
import { duration, type LyricsRecord, type PlayerState } from './types'
import { useActions } from './actions'

export const alignmentKey = (owner: number, id: number) => 'veirune:lrc:' + owner + ':' + id

export function LyricSync({
  trackId,
  requested,
  onHandled,
  record,
  length,
  english,
}: {
  trackId: number
  requested?: boolean
  onHandled?: () => void
  record: LyricsRecord
  length: number
  english: boolean
}) {
  const client = useQueryClient()
  const owner = useActions((s) => s.owner)
  useEffect(() => {
    setOpen(false)
    setTimes([])
    setIssue('')
  }, [owner])
  const [open, setOpen] = useState(false)
  const [times, setTimes] = useState<number[]>([])
  const [issue, setIssue] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const t = useMediaText(english)
  const lines = useMemo(
    () =>
      record.plainLyrics
        ?.split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean) ||
      parseLrc(record.syncedLyrics || '')
        .map((row) => row.text)
        .filter(Boolean),
    [record],
  )
  useEffect(() => {
    if (!requested) return
    if (lines.length && length >= 2) setOpen(true)
    onHandled?.()
  }, [requested, lines, length, onHandled])
  if (!lines.length || length < 2) return null
  const stamp = () => {
    const player = client.getQueryData<PlayerState>(['player'])
    if (!player || player.queue[player.current ?? -1]?.id !== trackId || times.length >= lines.length) return
    const ms = Math.floor(player.positionMs)
    if (ms >= length || ms <= (times.at(-1) ?? -1)) {
      setIssue(t('Перейди дальше по треку', 'Seek forward first'))
      return
    }
    setIssue('')
    setTimes([...times, ms])
    list.current?.children[times.length + 1]?.scrollIntoView({ block: 'nearest' })
  }
  const save = (reset = false) => {
    if (!reset && !stampLines(lines, times, length)) return
    const key = alignmentKey(owner, trackId)
    try {
      if (reset) localStorage.removeItem(key)
      else localStorage.setItem(key, JSON.stringify(times))
      client.setQueryData(['alignment', key], reset ? [] : times)
      setOpen(false)
    } catch {
      setIssue(t('Не удалось сохранить', 'Could not save'))
    }
  }
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        setTimes([])
        setIssue('')
      }}
    >
      <Dialog.Trigger asChild>
        <button
          type="button"
          className="icon-button"
          title={t('Синхронизировать текст', 'Sync lyrics')}
          aria-label={t('Синхронизировать текст', 'Sync lyrics')}
        >
          <Timer size={16} />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay vr-align-overlay" />
        <Dialog.Content className="vr-align" aria-describedby={undefined}>
          <div className="vr-split">
            <Dialog.Title>{t('Синхронизация текста', 'Sync lyrics')}</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label={t('Закрыть', 'Close')}>
              <X size={17} />
            </Dialog.Close>
          </div>
          <div ref={list} className="vr-align-lines">
            {lines.map((line, i) => (
              <div key={i} aria-current={i === times.length}>
                <small>{i < times.length ? duration(times[i]) : '—'}</small>
                {line}
              </div>
            ))}
          </div>
          {issue && <small role="alert">{issue}</small>}
          <div className="vr-style-row">
            <button className="secondary-button" onClick={() => void api.transport('toggle')}>
              {t('Пуск / пауза', 'Play / pause')}
            </button>
            <button className="secondary-button" disabled={!times.length} onClick={() => setTimes(times.slice(0, -1))}>
              {t('Назад', 'Undo')}
            </button>
            <button className="text-button" onClick={() => save(true)}>
              {t('Сбросить', 'Reset')}
            </button>
          </div>
          {times.length < lines.length ? (
            <button className="primary-button" onClick={stamp}>
              {t('Отметить начало строки', 'Mark line start')} · {times.length + 1}/{lines.length}
            </button>
          ) : (
            <button className="primary-button" onClick={() => save()}>
              {t('Сохранить', 'Save')}
            </button>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
