import { create } from 'zustand'
import { api } from './api'
import { mediaLocales } from './mediaLocales'

type Language = keyof typeof mediaLocales
const storage = 'veirune:media-language'
const valid = (value: string | null): value is Language => !!value && Object.hasOwn(mediaLocales, value)
const current = localStorage.getItem(storage)
const usePreference = create<{ language: Language | 'auto' }>(() => ({ language: valid(current) ? current : 'auto' }))
function useLanguage(english: boolean) {
  const language = usePreference((s) => s.language)
  return language === 'auto' ? (english ? 'en' : 'ru') : language
}

export function useMediaText(english: boolean) {
  const language = useLanguage(english)
  const strings: Record<string, string> = mediaLocales[language]
  return (ru: string, en: string) => strings[en] || (english ? en : ru)
}

const editions = [
  ['1.2.0', null],
  ['1.1.2', '2026-12-27'],
  ['1.1.1', '2026-12-20'],
  ['1.1.0', '2026-12-20'],
] as const

export function MediaLanguage({ english }: { english: boolean }) {
  const preference = usePreference((s) => s.language)
  const language = useLanguage(english)
  const strings = mediaLocales[language]
  const formatter = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' })
  return (
    <section className="settings-card vr-media">
      <label className="setting-row">
        <strong>{english ? 'Lyrics controls and news' : 'Язык панели текста и новостей'}</strong>
        <select
          value={preference}
          onChange={(event) => {
            const choice = event.target.value
            const language = valid(choice) ? choice : 'auto'
            localStorage.setItem(storage, language)
            usePreference.setState({ language })
          }}
        >
          <option value="auto">{english ? 'App language' : 'Как в приложении'}</option>
          {Object.entries(mediaLocales).map(([code, entry]) => (
            <option key={code} value={code}>
              {entry.name}
            </option>
          ))}
        </select>
      </label>
      <details lang={language}>
        <summary>{strings.news}</summary>
        {editions.map(([version, date]) => (
          <button
            type="button"
            className="vr-news"
            key={version}
            onClick={() => void api.openReleaseNotes(version, language !== 'ru').catch(() => {})}
          >
            <strong>{version}</strong>
            <span>{strings[version]}</span>
            {date && <time dateTime={date}>{formatter.format(new Date(date))}</time>}
          </button>
        ))}
      </details>
    </section>
  )
}
