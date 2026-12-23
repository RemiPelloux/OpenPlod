/**
 * Plaud recorders write a second logical stream next to the Opus audio. Its
 * first packet starts with "PLAUD.AI". Players skip it, but Deepgram answers
 * the whole file with HTTP 400.
 */
const MARKER = 'PLAUD.AI';
const HEADER_BYTES = 27;
const BEGINNING_OF_STREAM = 0x02;

/**
 * Returns the same audio without that stream. Pages are copied unchanged, so
 * nothing is re-encoded. Anything else, including damaged Ogg, is returned as is.
 */
export function withoutPlaudStream(file: Buffer): Buffer {
  if (file.toString('latin1', 0, 4) !== 'OggS') return file;
  const pages: { start: number; end: number; serial: number }[] = [];
  const extra = new Set<number>();
  let start = 0;
  while (start < file.length) {
    if (start + HEADER_BYTES > file.length || file.toString('latin1', start, start + 4) !== 'OggS') return file;
    const body = start + HEADER_BYTES + file.readUInt8(start + 26);
    if (body > file.length) return file;
    let end = body;
    for (let index = start + HEADER_BYTES; index < body; index += 1) end += file.readUInt8(index);
    if (end > file.length) return file;
    const serial = file.readUInt32LE(start + 14);
    const first = (file.readUInt8(start + 5) & BEGINNING_OF_STREAM) !== 0;
    if (first && file.toString('latin1', body, Math.min(end, body + MARKER.length)) === MARKER) extra.add(serial);
    pages.push({ start, end, serial });
    start = end;
  }
  const kept = pages.filter(page => !extra.has(page.serial));
  if (extra.size === 0 || kept.length === 0) return file;
  return Buffer.concat(kept.map(page => file.subarray(page.start, page.end)));
}
