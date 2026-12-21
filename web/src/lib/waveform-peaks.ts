export type WaveformPeaks = { peaks: number[]; duration: number }
/** The part of `fetch` this module needs; lets tests pass a plain function. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

/** How long the player waits for precomputed peaks before it loads without them. */
export const PEAKS_TIMEOUT_MS = 5000

/**
 * Precomputed waveform peaks for a recording, or null.
 *
 * Peaks are optional: without them the player decodes the audio itself. The
 * request therefore has its own time limit and never rejects. A slow or
 * stalled `/peaks` used to hold back an audio blob that was already there,
 * and it hid a failed audio download until the peaks request settled.
 */
export async function fetchWaveformPeaks(
  url: string,
  init: { headers?: HeadersInit; signal: AbortSignal },
  options: { timeoutMs?: number; fetchImpl?: FetchLike } = {},
): Promise<WaveformPeaks | null> {
  const { timeoutMs = PEAKS_TIMEOUT_MS, fetchImpl = fetch } = options
  try {
    const response = await fetchImpl(url, {
      headers: init.headers,
      signal: AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]),
    })
    if (!response.ok) return null
    const payload = await response.json()
    const data = payload?.data
    return data && Array.isArray(data.peaks) && data.peaks.length > 0
      ? (data as WaveformPeaks)
      : null
  } catch {
    return null
  }
}
