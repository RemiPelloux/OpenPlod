import { describe, expect, test } from 'bun:test'
import { AI_CONSENT_KEY, createAiConsentStore, readAiConsent } from './ai-consent'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  }
}

describe('readAiConsent', () => {
  test('a fresh profile has not consented', () => {
    expect(readAiConsent(memoryStorage())).toBe(false)
  })

  test('only an explicit saved yes restores consent', () => {
    expect(readAiConsent(memoryStorage({ [AI_CONSENT_KEY]: '1' }))).toBe(true)
    expect(readAiConsent(memoryStorage({ [AI_CONSENT_KEY]: '0' }))).toBe(false)
    expect(readAiConsent(memoryStorage({ [AI_CONSENT_KEY]: 'true' }))).toBe(false)
  })

  test('unreadable or missing storage means no consent', () => {
    expect(readAiConsent({ getItem: () => { throw new Error('blocked') } })).toBe(false)
    expect(readAiConsent(null)).toBe(false)
    expect(readAiConsent(undefined)).toBe(false)
  })
})

describe('createAiConsentStore', () => {
  test('saves the choice and tells every subscriber', () => {
    const storage = memoryStorage()
    const store = createAiConsentStore(storage)
    const seen: boolean[] = []
    const stopChat = store.subscribe(() => seen.push(store.get()))
    const stopTopics = store.subscribe(() => seen.push(store.get()))

    store.set(true)
    expect(store.get()).toBe(true)
    expect(storage.data.get(AI_CONSENT_KEY)).toBe('1')
    expect(seen).toEqual([true, true])

    store.set(false)
    expect(store.get()).toBe(false)
    expect(storage.data.get(AI_CONSENT_KEY)).toBe('0')
    expect(seen).toEqual([true, true, false, false])

    stopChat()
    stopTopics()
    store.set(true)
    expect(seen).toHaveLength(4)
  })

  test('revoking applies in this session even when storage cannot be written', () => {
    const store = createAiConsentStore({
      getItem: () => '1',
      setItem: () => { throw new Error('quota') },
    })
    expect(store.get()).toBe(true)
    store.set(false)
    expect(store.get()).toBe(false)
  })

  test('a change from another tab is read after refresh', () => {
    const storage = memoryStorage({ [AI_CONSENT_KEY]: '1' })
    const store = createAiConsentStore(storage)
    store.set(true)
    storage.data.set(AI_CONSENT_KEY, '0')
    let notified = 0
    store.subscribe(() => { notified++ })
    store.refresh()
    expect(store.get()).toBe(false)
    expect(notified).toBe(1)
  })

  test('works without any storage', () => {
    const store = createAiConsentStore(null)
    expect(store.get()).toBe(false)
    store.set(true)
    expect(store.get()).toBe(true)
  })
})
