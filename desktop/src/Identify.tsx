import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AudioLines, X } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import './identify.css'

type Signature = { uri: string; samplems: number }
const capture = (id: number) => invoke<string>('capture_output', {id})
const cancel = (id: number) => invoke('cancel_capture', {id})
const lookup = (signature: Signature) => invoke<string>('identify_signature', signature)

export function Identify({english, search}: {english: boolean; search: (value: string) => void}) {
  const t = (ru: string, en: string) => english ? en : ru
  const [open, show] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, say] = useState('')
  const [match, setMatch] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const session = useRef(0)
  const worker = useRef<Worker | null>(null)
  const cleanup = () => {
    if (session.current) void cancel(session.current).catch(() => {})
    session.current = 0
    worker.current?.terminate()
    worker.current = null
  }
  useEffect(() => {
    if (open) dialog.current?.showModal()
    return cleanup
  }, [open])
  const close = () => {
    cleanup()
    dialog.current?.close()
    show(false)
    setBusy(false)
    setMatch('')
    say('')
  }
  const start = async () => {
    if (session.current) return
    const id = session.current = Date.now()
    setBusy(true)
    say(t('Слушаю звук устройства…', 'Listening to device audio…'))
    try {
      const pcm = await capture(id)
      if (session.current !== id) return
      say(t('Ищу совпадение…', 'Looking for a match…'))
      const job = worker.current = new Worker(new URL('./fingerprint.worker.ts', import.meta.url), {type:'module'})
      const signature = await new Promise<Signature>((resolve, reject) => {
        job.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data)
        job.onerror = () => reject(new Error('signature'))
        job.postMessage(pcm)
      })
      job.terminate()
      if (session.current !== id) return
      const value = await lookup(signature)
      if (session.current !== id) return
      setMatch(value)
      say(value || t('Совпадений нет. Попробуй другой момент.', 'No match. Try another part.'))
    } catch (error) {
      if (session.current !== id) return
      const reason = String(error)
      say(reason.includes('silent') ? t('Звука нет или приложение запрещает захват.', 'No sound or capture is blocked.')
        : /permission|cancelled/.test(reason) ? t('Доступ к звуку не разрешён.', 'Audio access denied.')
        : reason.includes('unsupported') ? t('Захват звука недоступен на этом устройстве.', 'Capture unavailable on this device.')
        : t('Не получилось распознать. Попробуй ещё раз.', 'Could not identify. Try again.'))
    } finally { if (session.current === id) { cleanup(); setBusy(false) } }
  }
  const title = t('Что играет?', 'What’s playing?')
  if (!/Windows/i.test(navigator.userAgent)) return null
  return <><button type="button" className="vr-identify" aria-label={title} title={title} onClick={e => {e.preventDefault(); show(true)}}><AudioLines size={20}/></button>
    {open && createPortal(<dialog className="vr-identify-dialog" ref={dialog} onCancel={close} aria-label={title}
      onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
      <button type="button" onClick={close} aria-label={t('Закрыть','Close')}><X size={18}/></button>
      <div className={busy ? 'listening' : ''}><AudioLines size={32}/></div>
      <h2>{title}</h2>
      <p role="status">{status || t('Послушаем звук устройства 8 секунд. В Shazam отправится только звуковой отпечаток.', 'Listen to device audio for 8 seconds. Only the fingerprint is sent to Shazam.')}</p>
      <button type="button" onClick={busy ? close : match ? () => {search(match); close()} : start}>{busy ? t('Отменить','Cancel') : match ? t('Найти в Veirune','Search Veirune') : t('Распознать','Identify')}</button>
    </dialog>,document.body)}
  </>
}
