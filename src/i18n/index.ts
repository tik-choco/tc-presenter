// Minimal i18n: flat catalogs, with English as the fallback for unsupported
// browser languages and missing keys. The interface language is independent of
// `Deck.lang` (the *content* language a deck is generated in, see types.ts).

import en, { type TranslationKey } from './en'
import ja from './ja'
import zh from './zh'
import zhTW from './zh-TW'

export type Locale = 'en' | 'ja' | 'zh-CN' | 'zh-TW'
export type { TranslationKey }

const STORAGE_KEY = 'tc-presenter-locale'
const CATALOGS: Record<Locale, Partial<Record<TranslationKey, string>>> = { en, ja, 'zh-CN': zh, 'zh-TW': zhTW }

function isLocale(value: string | null): value is Locale {
  return value === 'en' || value === 'ja' || value === 'zh-CN' || value === 'zh-TW'
}

function getStoredLocale(): Locale | undefined {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (isLocale(stored)) return stored
  } catch {
    // localStorage unavailable — use the browser language
  }
}

function getBrowserLocale(): Locale {
  const [language, variant] = globalThis.navigator?.language.toLowerCase().split('-') ?? []
  if (language === 'ja') return 'ja'
  if (language === 'zh') {
    return variant === 'hant' || variant === 'tw' || variant === 'hk' || variant === 'mo'
      ? 'zh-TW'
      : 'zh-CN'
  }
  return 'en'
}

let currentLocale: Locale = getStoredLocale() ?? getBrowserLocale()
if (typeof document !== 'undefined') document.documentElement.lang = currentLocale
const listeners = new Set<(locale: Locale) => void>()

export function getLocale(): Locale {
  return currentLocale
}

export function setLocale(locale: Locale): void {
  currentLocale = locale
  if (typeof document !== 'undefined') document.documentElement.lang = locale
  try {
    localStorage.setItem(STORAGE_KEY, locale)
  } catch {
    // best-effort persistence only
  }
  for (const listener of listeners) listener(locale)
}

/** Subscribes to locale changes (e.g. so components can re-render on toggle). Returns an unsubscribe function. */
export function subscribeLocale(listener: (locale: Locale) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Simple `{name}`-style interpolation — no plurals/ICU, matching PLAN.md's "シンプルな t() 実装". */
function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = vars[key]
    return value === undefined ? match : String(value)
  })
}

/** Looks up `key` in the current locale, falling back to English, then to
 * the raw key itself (so a missing translation is visible/debuggable rather
 * than blank). */
export function t(key: TranslationKey, vars?: Record<string, string | number>): string {
  const template = CATALOGS[currentLocale][key] ?? en[key] ?? key
  return interpolate(template, vars)
}
