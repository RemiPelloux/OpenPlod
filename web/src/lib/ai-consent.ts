import { useSyncExternalStore } from 'react'

/**
 * Remembered consent for sending transcript text to an AI provider.
 *
 * One store for every panel that asks: the AI chat and the recurring-topics
 * panel sit side by side, and a choice made in one must reach the other at
 * once. Before this module each panel kept its own copy.
 *
 * No saved choice means no consent. A fresh profile and unreadable storage
 * both start unchecked; only an explicit saved '1' restores consent.
 */
export const AI_CONSENT_KEY = 'openplod.ai.consent'

type ConsentStorage = Pick<Storage, 'getItem' | 'setItem'>

export function readAiConsent(storage: Pick<Storage, 'getItem'> | null | undefined): boolean {
  try {
    return storage?.getItem(AI_CONSENT_KEY) === '1'
  } catch {
    return false
  }
}

export function createAiConsentStore(storage: ConsentStorage | null | undefined) {
  const listeners = new Set<() => void>()
  // The choice made in this session wins over storage, so it still applies
  // when storage cannot be written (private mode, blocked site data).
  let current: boolean | null = null
  const notify = () => listeners.forEach(listener => listener())
  return {
    get: () => current ?? readAiConsent(storage),
    set(value: boolean) {
      current = value
      try { storage?.setItem(AI_CONSENT_KEY, value ? '1' : '0') } catch { /* keep the in-memory choice */ }
      notify()
    },
    /** Another tab changed the saved choice: read it again. */
    refresh() {
      current = null
      notify()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

function browserStorage(): ConsentStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const store = createAiConsentStore(browserStorage())
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === null || event.key === AI_CONSENT_KEY) store.refresh()
  })
}

/** Shared consent state: every caller sees a change made anywhere in the app. */
export function useAiConsent(): [boolean, (value: boolean) => void] {
  const consent = useSyncExternalStore(store.subscribe, store.get, () => false)
  return [consent, store.set]
}
