import type WaveSurfer from 'wavesurfer.js'

type BlobPlayer = Pick<WaveSurfer, 'loadBlob' | 'on'>

export interface WaveformLoadOptions {
  peaks?: number[];
  duration?: number;
  timeoutMs?: number;
}

// Pass bytes directly: fetching an object URL violates the desktop connect-src policy.
// When precomputed server peaks are provided, WaveSurfer skips full-file WebAudio decoding.
export function loadWaveform(
  player: BlobPlayer,
  blob: Blob,
  signal: AbortSignal,
  optionsOrTimeout: number | WaveformLoadOptions = 20000,
): Promise<void> {
  const options: WaveformLoadOptions =
    typeof optionsOrTimeout === 'number' ? { timeoutMs: optionsOrTimeout } : optionsOrTimeout;
  const timeoutMs = options.timeoutMs ?? 20000;
  return new Promise((resolve, reject) => {
    let settled = false
    let removeError: (() => void) | undefined = undefined
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      removeError?.()
      if (error) reject(error)
      else resolve()
    }
    const abort = () => finish(new DOMException('Audio loading cancelled.', 'AbortError'))
    const timer = setTimeout(() => finish(new Error('Audio took too long to load. Retry playback.')), timeoutMs)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) { abort(); return }
    removeError = player.on('error', () => finish(new Error('This audio could not be decoded. Download the original or retry playback.')))
    const channelData = options.peaks?.length ? [options.peaks] : undefined
    player.loadBlob(blob, channelData, options.duration).then(() => finish(), () => finish(new Error('This audio could not be decoded. Download the original or retry playback.')))
  })
}
