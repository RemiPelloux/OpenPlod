import { describe, expect, test } from 'bun:test'
import { fetchWaveformPeaks, type FetchLike } from './waveform-peaks'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** A fetch that never answers and only settles when its signal aborts. */
const stalled: FetchLike = (_input, init) => new Promise((_resolve, reject) => {
  const signal = init?.signal
  signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
})

describe('fetchWaveformPeaks', () => {
  test('returns the peaks of a complete answer', async () => {
    const fetchImpl: FetchLike = async () => json({ success: true, data: { peaks: [0.1, 0.5, 0.2], duration: 12 } })
    expect(await fetchWaveformPeaks('/peaks', { signal: new AbortController().signal }, { fetchImpl }))
      .toEqual({ peaks: [0.1, 0.5, 0.2], duration: 12 })
  })

  test('sends the caller headers', async () => {
    let seen: HeadersInit | undefined
    const fetchImpl: FetchLike = async (_input, init) => { seen = init?.headers; return json({ data: { peaks: [1], duration: 1 } }) }
    await fetchWaveformPeaks('/peaks', { headers: { 'X-Test': '1' }, signal: new AbortController().signal }, { fetchImpl })
    expect(seen).toEqual({ 'X-Test': '1' })
  })

  test('is null for an error status, empty peaks and a broken body', async () => {
    const signal = new AbortController().signal
    expect(await fetchWaveformPeaks('/peaks', { signal }, { fetchImpl: async () => json({ error: 'missing' }, 404) })).toBeNull()
    expect(await fetchWaveformPeaks('/peaks', { signal }, { fetchImpl: async () => json({ data: { peaks: [], duration: 3 } }) })).toBeNull()
    expect(await fetchWaveformPeaks('/peaks', { signal }, { fetchImpl: async () => json({ data: null }) })).toBeNull()
    expect(await fetchWaveformPeaks('/peaks', { signal }, { fetchImpl: async () => new Response('not json') })).toBeNull()
  })

  test('gives up on a stalled request after its own time limit instead of blocking the player', async () => {
    const started = Date.now()
    const peaks = await fetchWaveformPeaks('/peaks', { signal: new AbortController().signal }, { fetchImpl: stalled, timeoutMs: 40 })
    expect(peaks).toBeNull()
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('stops at once when the caller aborts', async () => {
    const controller = new AbortController()
    const pending = fetchWaveformPeaks('/peaks', { signal: controller.signal }, { fetchImpl: stalled, timeoutMs: 60_000 })
    controller.abort()
    expect(await pending).toBeNull()
  })

  test('never rejects when the network fails', async () => {
    const fetchImpl: FetchLike = async () => { throw new TypeError('network down') }
    expect(await fetchWaveformPeaks('/peaks', { signal: new AbortController().signal }, { fetchImpl })).toBeNull()
  })
})
