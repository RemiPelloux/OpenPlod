import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { PlaudCloudV4Client, parseV4Session, plaudApiHost, type PlaudV4Session } from './plaud-cloud-v4';
import { PlaudCloudClient, clearStoredCloudToken, readStoredCloudToken, readStoredV4Session, writeStoredCloudToken } from './plaud-cloud';

const jwt = (name: string, exp = Date.now() / 1000 + 86400) => ['e30', Buffer.from(JSON.stringify({ sub: 'user', wid: 'ws_1', jti: name, exp })).toString('base64url'), 'signature'].join('.');
const HOST = 'https://api-euc1.plaud.ai';
const session = (extra: Partial<PlaudV4Session> = {}): PlaudV4Session => ({ token: jwt('access'), refreshToken: jwt('refresh'), workspaceId: 'ws_1', host: HOST, ...extra });
const json = (payload: unknown, status = 200) => new Response(JSON.stringify(payload), { status });

const folder = (id: string) => ({ node_id: id, type: 1, file_type: '', file_id: '' });
const rec = (id: string, extra = {}) => ({ node_id: `n-${id}`, type: 2, file_type: 'REC', file_id: id, name: `Name ${id}`, duration_ms: 5000, trashed_at_ms: 0, ...extra });
const segments = [
  { start_time: 0, end_time: 1000, content: 'Hello', speaker: 'Ada' },
  { start_time: 1000, end_time: 2000, content: 'Hi', speaker: 'Grace' },
  { start_time: 2000, end_time: 3000, content: 'Bye', speaker: 'Ada' },
];

/** A small Plaud: recordings sit in wrapper folders and the inbox has two pages. */
function plaud(override: (url: URL, init: RequestInit) => Response | null = () => null) {
  const calls: { url: URL; authorization: string | null; method: string }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, authorization: new Headers(init.headers).get('authorization'), method: init.method ?? 'GET' });
    const custom = override(url, init);
    if (custom) return custom;
    const node = url.searchParams.get('node_id'), cursor = url.searchParams.get('cursor');
    if (url.hostname === 'files.example') {
      if (url.pathname === '/transcript') return new Response(new Uint8Array(gzipSync(JSON.stringify(segments))));
      if (url.pathname === '/summary') return new Response('# Summary');
      return new Response(new Uint8Array([1, 2, 3]));
    }
    if (url.pathname.endsWith('/folders/children')) return json({ status: 0, data: { items: [folder('inbox')], next_cursor: '' } });
    if (node === 'inbox' && !cursor) return json({ status: 0, data: { items: [folder('f1')], next_cursor: 'p2' } });
    if (node === 'inbox') return json({ status: 0, data: { items: [folder('f2'), folder('inbox')], next_cursor: '' } });
    if (node === 'f1') return json({ status: 0, data: { items: [rec('a'), { type: 2, file_type: 'MD', file_id: 'note' }] } });
    if (node === 'f2') return json({ status: 0, data: { items: [rec('b'), rec('gone', { trashed_at_ms: 1 })] } });
    const id = url.pathname.split('/').at(-1);
    return json({ status: 0, data: {
      meta: { start_time: id === 'a' ? 2000 : 1000, duration: 5000, serial_number: 'SN' },
      objects: [
        { object_type: 'AUDIO', object_size: 3, mime_type: id === 'b' ? 'audio/mpeg' : 'audio/ogg', content_url: 'https://files.example/audio' },
        ...(id === 'a' ? [
          { object_type: 'TRANSCRIPT', content_url: 'https://files.example/transcript' },
          { object_type: 'SUMMARY', content_url: 'https://files.example/summary' },
        ] : []),
      ],
    } });
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}

let root: string, previous: string | undefined;
beforeEach(() => {
  previous = process.env.OPENPLOD_LIBRARY_PATH;
  root = mkdtempSync(join(tmpdir(), 'openplod-v4-'));
  process.env.OPENPLOD_LIBRARY_PATH = join(root, 'vault', 'recordings');
});
afterEach(() => {
  if (previous === undefined) delete process.env.OPENPLOD_LIBRARY_PATH; else process.env.OPENPLOD_LIBRARY_PATH = previous;
  rmSync(root, { recursive: true, force: true });
});

describe('Plaud 4.0 sign-in', () => {
  test('reads the copied sign-in and leaves other shapes to the older parser', () => {
    const { token, refreshToken } = session();
    expect(parseV4Session(JSON.stringify({ workspaceId: 'ws_9', token, refreshToken, host: HOST }))).toEqual({ workspaceId: 'ws_9', token, refreshToken, host: HOST });
    expect(parseV4Session(JSON.stringify({ workspace_token: token, refresh_token: refreshToken }))).toMatchObject({ workspaceId: 'ws_1', host: 'https://api.plaud.ai' });
    expect(parseV4Session(token)).toBeNull();
    expect(parseV4Session(JSON.stringify({ workspaceToken: token }))).toBeNull();
  });

  test('never trusts a host outside plaud.ai', () => {
    const { token, refreshToken } = session();
    for (const host of ['https://plaud.ai.evil.example', 'http://api.plaud.ai', 'https://evilplaud.ai', 'https://api.plaud.ai:444', '']) {
      expect(plaudApiHost(host)).toBeNull();
      expect(() => parseV4Session(JSON.stringify({ token, refreshToken, host }))).toThrow(/not Plaud/);
    }
  });

  test('is stored and removed with the linked account', async () => {
    const value = session();
    await writeStoredCloudToken(value.token, value);
    expect(readStoredV4Session()).toEqual(value);
    expect(await readStoredCloudToken()).toBe(value.token);
    await writeStoredCloudToken(value.token);
    expect(readStoredV4Session()).toBeNull();
    await clearStoredCloudToken();
    expect(await readStoredCloudToken()).toBeNull();
  });
});

describe('Plaud 4.0 recordings', () => {
  test('walks folders and pages, oldest first', async () => {
    const { fetcher } = plaud();
    const client = new PlaudCloudV4Client({ session: session(), fetcher });
    const found = await client.listRecordings({ includeTrash: false });
    expect(found.map(item => [item.id, item.extension, item.sizeBytes, item.hasTranscript])).toEqual([['b', '.mp3', 3, false], ['a', '.ogg', 3, true]]);
    expect((await client.listRecordings()).map(item => item.id).sort()).toEqual(['a', 'b', 'gone']);
  });

  test('asks for details only of the recordings it needs', async () => {
    const { fetcher, calls } = plaud();
    const client = new PlaudCloudV4Client({ session: session(), fetcher });
    expect((await client.listRecordingIds()).sort()).toEqual(['a', 'b']);
    expect(calls.some(call => call.url.pathname.includes('/detail/'))).toBe(false);
    expect((await client.listRecordings({ ids: ['a'] })).map(item => item.id)).toEqual(['a']);
    expect(calls.filter(call => call.url.pathname.includes('/detail/'))).toHaveLength(1);
  });

  test('downloads audio and reads a gzip transcript without sending the account token to storage', async () => {
    const { fetcher, calls } = plaud();
    const client = new PlaudCloudV4Client({ session: session(), fetcher });
    const destination = join(root, 'a.ogg');
    expect(await client.download('a', destination)).toBe(3);
    expect(readFileSync(destination)).toHaveLength(3);
    expect(await client.transcript('a')).toMatchObject({ fullText: 'Hello Hi Bye', speakerCount: 2, summaryMarkdown: '# Summary', segments: [{ speaker: 0 }, { speaker: 1 }, { speaker: 0 }] });
    expect(await client.transcript('b')).toBeNull();
    const storage = calls.filter(call => call.url.hostname === 'files.example');
    expect(storage).toHaveLength(3);
    expect(storage.every(call => call.authorization === null)).toBe(true);
  });

  test('follows a region redirect only to Plaud', async () => {
    const redirect = (api: string) => plaud(url => url.hostname === 'api.plaud.ai' ? json({ status: -302, data: { domains: { api } } }) : null);
    const good = redirect(HOST), bad = redirect('https://evil.example');
    const start = session({ host: 'https://api.plaud.ai' });
    const client = new PlaudCloudV4Client({ session: start, fetcher: good.fetcher });
    expect(await client.listRecordingIds()).toHaveLength(2);
    expect(client.resolvedDomain).toBe(HOST);
    await expect(new PlaudCloudV4Client({ session: start, fetcher: bad.fetcher }).listRecordingIds()).rejects.toMatchObject({ code: 'region_unknown' });
    expect(bad.calls.some(call => call.url.hostname === 'evil.example')).toBe(false);
  });
});

describe('Plaud 4.0 renewal', () => {
  const renewing = (next: { token: string; refreshToken: string }) => plaud(url => url.pathname.includes('/workspace/refresh/')
    ? json({ status: 0, data: { workspace_token: next.token, refresh_token: next.refreshToken } }) : null);

  test('uses a refresh token once, even with several requests and clients', async () => {
    const old = session({ token: jwt('old', Date.now() / 1000 - 5), refreshToken: jwt('single-use') });
    const next = { token: jwt('new'), refreshToken: jwt('next') };
    const { fetcher, calls } = renewing(next);
    const saved: PlaudV4Session[] = [];
    const client = () => new PlaudCloudV4Client({ session: old, fetcher, onRenewed: value => { saved.push(value); } });
    await Promise.all([client().listRecordings(), client().listRecordingIds()]);
    await client().listRecordingIds();
    const refreshes = calls.filter(call => call.url.pathname.includes('/refresh/'));
    expect(refreshes.map(call => [call.method, call.authorization])).toEqual([['POST', `Bearer ${old.refreshToken}`]]);
    expect(saved).toEqual([{ ...old, ...next }]);
    expect(calls.filter(call => call.url.pathname.includes('/folders/')).every(call => call.authorization === `Bearer ${next.token}`)).toBe(true);
  });

  test.each([['HTTP 401', 401, {}], ['a revoked status', 200, { status: -419, msg: 'workspace token revoked' }]] as const)('renews a token that still looks valid after %s', async (name, http, body) => {
    const start = session({ token: jwt(`revoked ${name}`), refreshToken: jwt(`for ${name}`) });
    const next = { token: jwt('after-401'), refreshToken: jwt('after-401-r') };
    const { fetcher } = plaud((url, init) => {
      if (url.pathname.includes('/refresh/')) return json({ status: 0, data: { workspace_token: next.token, refresh_token: next.refreshToken } });
      return new Headers(init.headers).get('authorization') === `Bearer ${start.token}` ? json(body, http) : null;
    });
    expect(await new PlaudCloudV4Client({ session: start, fetcher }).listRecordingIds()).toHaveLength(2);
  });

  test('asks for a new sign-in when renewal is refused', async () => {
    const { fetcher } = plaud(url => url.pathname.includes('/refresh/') ? json({ status: -420, msg: 'token invalid or session expired' }) : null);
    const expired = session({ token: jwt('x', 1), refreshToken: jwt('refused') });
    await expect(new PlaudCloudV4Client({ session: expired, fetcher }).listRecordingIds()).rejects.toThrow(/Copy a fresh one/);
  });
});

test('the older API explains that the account moved to Plaud 4.0', async () => {
  const fetcher = (async () => json({ status: -1800907, msg: 'Account migrated to 4.0.' })) as unknown as typeof fetch;
  await expect(new PlaudCloudClient({ token: jwt('legacy'), fetcher }).listRecordings()).rejects.toThrow(/Plaud 4\.0/);
});
