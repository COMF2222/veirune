import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Save, X } from 'lucide-react'
import { api } from './api'
import { useApp } from './store'
import type { MusicTaste, Settings } from './types'
import { builtInThemes, savedThemes, themeIsActive, type ThemePreset } from './themePresets'
import { playbackError } from './playbackErrors'

export function TasteSettings({ settings, update }: { settings: Settings; update: (key: string, value: unknown) => Promise<void> }) {
  const t = (ru: string, en: string) => settings.language === 'English' ? en : ru
  const [draft, setDraft] = useState<MusicTaste>(settings.music_taste)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => setDraft(settings.music_taste), [settings.music_taste])
  const genres = ['Hip-hop & Rap', 'Trap', 'Phonk', 'R&B', 'Soul', 'Pop', 'Hyperpop', 'Indie', 'Rock', 'Alternative Rock', 'Metal', 'Punk', 'Electronic', 'House', 'Deep House', 'Techno', 'Trance', 'Drum & Bass', 'Dubstep', 'Garage', 'Dance', 'Disco', 'Ambient', 'Lo-fi', 'Chillout', 'Jazz', 'Blues', 'Classical', 'Acoustic', 'Folk', 'Country', 'Reggae']
  return <div className="settings-card improvement-card taste-settings">
    <h3>{t('Музыкальный вкус', 'Musical taste')}</h3>
    <p className="muted">{t('Настрой, какую музыку предлагает «Моя волна».', 'Choose what music My Wave recommends.')}</p>
    <div className="settings-range-grid">
      <div className="settings-range-card">
        <div className="settings-range-head"><span>{t('Знакомое → новое', 'Familiar → new')}</span><output>{Math.round(draft.discovery * 100)}%</output></div>
        <input aria-label={t('Знакомое → новое', 'Familiar → new')} type="range" min="0" max="1" step=".05" value={draft.discovery} onChange={e => setDraft({ ...draft, discovery: Number(e.target.value) })} />
        <div className="settings-range-hints"><span>{t('Знакомое', 'Familiar')}</span><span>{t('Новое', 'New')}</span></div>
      </div>
      <div className="settings-range-card">
        <div className="settings-range-head"><span>{t('Разнообразие исполнителей', 'Artist diversity')}</span><output>{Math.round(draft.diversity * 100)}%</output></div>
        <input aria-label={t('Разнообразие исполнителей', 'Artist diversity')} type="range" min="0" max="1" step=".05" value={draft.diversity} onChange={e => setDraft({ ...draft, diversity: Number(e.target.value) })} />
        <div className="settings-range-hints"><span>{t('Похожие', 'Similar')}</span><span>{t('Разные', 'Varied')}</span></div>
      </div>
    </div>
    <div className="settings-field-block">
      <div className="settings-field-head"><strong>{t('Реже повторять прослушанное', 'Reduce recently played repeats')}</strong><span className="settings-field-hint">{t('Пауза перед повтором', 'Pause before repeating')}</span></div>
      <div className="settings-segmented settings-segmented-wrap" role="group" aria-label={t('Реже повторять прослушанное', 'Reduce recently played repeats')}>
        {[0, 1, 2, 3, 7].map(days => <button key={days} type="button" className={draft.repeat_days === days ? 'active' : ''} aria-pressed={draft.repeat_days === days} onClick={() => setDraft({ ...draft, repeat_days: days })}>{days ? t(`${days} дн.`, `${days} days`) : t('Без ограничения', 'No restriction')}</button>)}
      </div>
    </div>
    <div className="settings-field-block">
      <div className="preference-heading"><strong>{t('Предпочитаемые жанры', 'Preferred genres')}</strong><small>{draft.genres.length} / 12</small></div>
      <div className="preference-genres">{[...new Set([...genres, ...draft.genres])].map(genre => <button key={genre} disabled={busy || (draft.genres.length >= 12 && !draft.genres.includes(genre))} aria-pressed={draft.genres.includes(genre)} className={draft.genres.includes(genre) ? 'active' : ''} onClick={() => setDraft({ ...draft, genres: draft.genres.includes(genre) ? draft.genres.filter(item => item !== genre) : [...draft.genres, genre] })}>{genre}</button>)}</div>
    </div>
    <div className="settings-actions-row">
      <button className="primary-button" disabled={busy || JSON.stringify(draft) === JSON.stringify(settings.music_taste)} onClick={() => { setBusy(true); setMessage(''); void update('music_taste', draft).then(() => setMessage(t('Вкус сохранён. Запусти новую волну, чтобы применить сразу.', 'Preferences saved. Start a new wave to apply immediately.'))).catch(e => setMessage(String(e))).finally(() => setBusy(false)) }}><Save size={15} /> {t('Сохранить предпочтения', 'Save preferences')}</button>
      {message && <p role="status" className="settings-message">{message}</p>}
    </div>
  </div>
}

export function ThemePresets({ settings }: { settings: Settings }) {
  const t = (ru: string, en: string) => settings.language === 'English' ? en : ru
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const perform = async (action: 'apply' | 'save' | 'delete' | 'import' | 'export', preset?: ThemePreset, presetName?: string) => {
    setBusy(true); setMessage('')
    try {
      const next = await api.themeAction(action, presetName ?? name.trim(), preset)
      queryClient.setQueryData(['settings'], next)
      setMessage(t('Готово', 'Done'))
    } catch (error) { setMessage(String(error)) }
    finally { setBusy(false) }
  }
  return <div className="settings-card improvement-card theme-presets"><h3>{t('Пресеты оформления', 'Theme presets')}</h3>
    <p className="muted">{t('Выбери готовую тему или сохрани свою.', 'Choose a ready-made theme or save your own.')}</p>
    <div className="theme-preset-grid">{builtInThemes.map(preset => {
      const panel = preset.values.panel_rgb ?? (preset.values.theme === 'Light' ? [249, 249, 251] : [23, 25, 32])
      const accent = preset.values.accent_rgb!
      return <button className="theme-preset-choice" key={preset.name} aria-pressed={themeIsActive(settings, preset)} disabled={busy} onClick={() => void perform('apply', preset)}>
        <span className="theme-preset-preview" aria-hidden="true" style={{ background: `rgb(${panel.join(' ')})`, color: `rgb(${accent.join(' ')})` }}><i /><b /></span>
        <span className="theme-preset-name">{preset.name}</span>
      </button>
    })}</div>
    <details className="theme-preset-custom settings-disclosure"><summary>{t('Свои темы и файлы', 'Custom themes and files')}</summary>
      <p className="muted">{t('Фоновое изображение и файл шрифта выбираются отдельно.', 'Choose wallpaper and font files separately.')}</p>
      <form className="inline-form settings-save-theme-form" onSubmit={e => { e.preventDefault(); void perform('save') }}><input value={name} maxLength={64} placeholder={t('Название своей темы', 'Your theme name')} aria-label={t('Название темы', 'Theme name')} onChange={e => setName(e.target.value)} /><button className="secondary-button" disabled={busy || !name.trim()}>{t('Сохранить', 'Save')}</button></form>
      {savedThemes(settings.theme_presets).map(preset => <div className="saved-theme" key={preset.name}><button className="preset-action" disabled={busy} onClick={() => void perform('apply', preset)}>{preset.name}</button><button className="icon-button" disabled={busy} aria-label={t('Удалить тему', 'Delete theme') + ': ' + preset.name} onClick={() => void perform('delete', undefined, preset.name)}><X size={16} /></button></div>)}
      <div className="theme-preset-files"><button className="secondary-button" disabled={busy} onClick={() => void perform('export')}>{t('Экспорт JSON', 'Export JSON')}</button><button className="secondary-button" disabled={busy} onClick={() => void perform('import')}>{t('Импорт темы', 'Import theme')}</button></div>
    </details>
    {message && <p role="status" className="settings-message">{message}</p>}
  </div>
}

export function PlaybackError({ error, english, retry }: { error: string; english: boolean; retry?: () => void }) {
  const issue = playbackError(error, english)
  return <small className="error-text playback-issue" role="alert"><span>{issue.message}</span>{issue.action === 'retry' && retry && <button onClick={retry}>{english ? 'Retry' : 'Повторить'}</button>}{issue.action === 'account' && <button onClick={() => { useApp.getState().openAccountSettings() }}>{english ? 'Account' : 'Аккаунт'}</button>}</small>
}
