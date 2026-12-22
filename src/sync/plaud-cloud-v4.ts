/**
 * Plaud 4.0 accounts.
 *
 * Migrated accounts are refused by the older `/file/*` endpoints ("Account
 * migrated to 4.0"). Their recordings live in a folder tree behind
 * `/file-app/v4`, and the workspace token lasts about a day. A refresh token
 * renews it, and every renewal replaces the refresh token as well, so the new
 * pair has to be stored before anything else uses the old one.
 *
 * These endpoints are observed behaviour of web.plaud.ai, not a public API.
 */

import { gunzipSync } from 'node:zlib';
import {
  PLAUD_CLOUD_BASE, PlaudCloudClient, PlaudCloudError, parseWorkspaceToken, toTranscript,
  type PlaudCloudRecording, type PlaudTranscript,
} from './plaud-cloud';

const CHILDREN_PATH = '/file-app/v4/folders/children';
const CONTENT_PATH = '/file-app/v4/folders/content';
const DETAIL_PATH = '/file-app/v4/files/detail';
const REFRESH_PATH = '/user-app/auth/workspace/refresh';
const PAGE_SIZE = 100;
const PARALLEL_REQUESTS = 5;
/** "workspace token revoked", sent with HTTP 200, for example after signing in elsewhere. */
const STATUS_TOKEN_REVOKED = -419;
const NODE_FOLDER = 1;
const NODE_FILE = 2;
/** Renew a little early so a long import does not start on a token about to lapse. */
const RENEW_BEFORE_MS = 10 * 60_000;

export interface PlaudV4Session {
  token: string;
  workspaceId: string;
  refreshToken: string | null;
  host: string;
}

type Json = Record<string, unknown>;
const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
const number = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const objects = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter((entry): entry is Json => Boolean(entry) && typeof entry === 'object') : [];

/** The account token is only ever sent to Plaud's own HTTPS hosts. */
export function plaudApiHost(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    const trusted = url.hostname === 'plaud.ai' || url.hostname.endsWith('.plaud.ai');
    return url.protocol === 'https:' && trusted && !url.port && !url.username ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Reads the sign-in a 4.0 account can copy out of web.plaud.ai: a JSON object
 * with the workspace token and its refresh token. Null for anything else.
 */
export function parseV4Session(raw: string): PlaudV4Session | null {
  let value: Json;
  try { value = JSON.parse(raw.trim()) as Json; } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const refreshToken = text(value.refreshToken) ?? text(value.refresh_token);
  const token = text(value.token) ?? text(value.workspace_token);
  if (!refreshToken || !token) return null;
  const workspace = parseWorkspaceToken(token);
  parseWorkspaceToken(refreshToken);
  const workspaceId = text(value.workspaceId) ?? text(value.workspace_id) ?? text(value.workspace) ?? workspace.workspaceId;
  if (!workspaceId) throw new PlaudCloudError('That Plaud sign-in has no workspace in it. Copy it again.', 'invalid_token');
  const host = value.host === undefined ? PLAUD_CLOUD_BASE : plaudApiHost(value.host);
  if (!host) throw new PlaudCloudError('That Plaud sign-in points to a server that is not Plaud.', 'invalid_token');
  return { token: workspace.token, workspaceId, refreshToken, host };
}

export interface PlaudV4ClientOptions {
  session: PlaudV4Session;
  fetcher?: typeof fetch;
  /** Persists a renewed sign-in. `previous` lets the store skip an account that was unlinked meanwhile. */
  onRenewed?: (session: PlaudV4Session, previous: PlaudV4Session) => void | Promise<void>;
}

// A refresh token works once, so clients that share one also share its renewal.
const renewals = new Map<string, Promise<PlaudV4Session>>();

const expiresSoon = (token: string) => {
  const { expiresAt } = parseWorkspaceToken(token);
  return expiresAt !== null && expiresAt * 1000 - Date.now() < RENEW_BEFORE_MS;
};

export class PlaudCloudV4Client extends PlaudCloudClient {
  session: PlaudV4Session;
  private readonly details = new Map<string, Json>();
  private readonly onRenewed: PlaudV4ClientOptions['onRenewed'];

  constructor(options: PlaudV4ClientOptions) {
    super({ token: options.session.token, baseUrl: options.session.host, fetcher: options.fetcher });
    this.session = options.session;
    this.onRenewed = options.onRenewed;
  }

  override get resolvedDomain(): string | null { return this.session.host; }

  private async fetchJson(path: string, token: string, method = 'GET'): Promise<{ http: number; payload: Json }> {
    for (let redirects = 0; redirects < 3; redirects += 1) {
      const response = await this.fetcher(`${this.session.host}${path}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(60_000),
        headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'OpenPlod', Accept: 'application/json' },
      });
      if (response.status === 401) return { http: 401, payload: {} };
      if (!response.ok) throw new PlaudCloudError(`Plaud returned HTTP ${response.status}.`, 'http_error');
      const payload = await response.json().catch(() => null) as Json | null;
      if (!payload) throw new PlaudCloudError('Plaud returned something that was not a response. Try again.', 'http_error');
      if (payload.status === STATUS_TOKEN_REVOKED) return { http: 401, payload };
      if (payload.status !== -302) return { http: response.status, payload };
      const host = plaudApiHost((((payload.data ?? {}) as Json).domains as Json | undefined)?.api);
      if (!host) break;
      this.session = { ...this.session, host };
    }
    throw new PlaudCloudError('Plaud did not report a server for this account. Try again.', 'region_unknown');
  }

  private async renew(): Promise<void> {
    const previous = this.session;
    const { refreshToken } = previous;
    const signInAgain = 'This Plaud sign-in has expired. Copy a fresh one from web.plaud.ai.';
    if (!refreshToken) throw new PlaudCloudError(signInAgain, 'expired');
    let renewal = renewals.get(refreshToken);
    if (!renewal) {
      renewal = (async () => {
        const { http, payload } = await this.fetchJson(`${REFRESH_PATH}/${encodeURIComponent(previous.workspaceId)}`, refreshToken, 'POST');
        const data = (payload.data ?? {}) as Json;
        const token = text(data.workspace_token);
        if (http === 401 || payload.status !== 0 || !token) throw new PlaudCloudError(signInAgain, 'expired');
        const next = { ...this.session, token, refreshToken: text(data.refresh_token) ?? refreshToken };
        await this.onRenewed?.(next, previous);
        return next;
      })();
      renewals.set(refreshToken, renewal);
      // Kept after success: another client may still hold the token this one replaced.
      renewal.catch(() => renewals.delete(refreshToken));
    }
    this.session = await renewal;
  }

  private async get(path: string): Promise<Json> {
    if (this.session.refreshToken && expiresSoon(this.session.token)) await this.renew();
    let result = await this.fetchJson(path, this.session.token);
    if (result.http === 401) {
      await this.renew();
      result = await this.fetchJson(path, this.session.token);
    }
    if (result.http === 401) throw new PlaudCloudError('Plaud rejected the sign-in. Copy a fresh one from web.plaud.ai.', 'expired');
    const { payload } = result;
    if (payload.status !== 0) {
      throw new PlaudCloudError(`Plaud refused the request: ${text(payload.msg) ?? 'unknown reason'}`, 'request_failed', number(payload.status));
    }
    return (payload.data ?? {}) as Json;
  }

  private async page(path: string, nodeId: string): Promise<Json[]> {
    const items: Json[] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const query = new URLSearchParams({ node_id: nodeId, page_size: String(PAGE_SIZE), ...(cursor ? { cursor } : {}) });
      const data = await this.get(`${path}?${query}`);
      items.push(...objects(data.items));
      cursor = text(data.next_cursor);
      if (cursor && seen.has(cursor)) break;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return items;
  }

  /** Every recording in the folder tree. Plaud wraps each one in a folder of its own. */
  private async nodes(): Promise<Json[]> {
    const found = new Map<string, Json>();
    const visited = new Set<string>();
    let folders = (await this.page(CHILDREN_PATH, 'root')).flatMap(item => text(item.node_id) ?? []);
    while (folders.length > 0) {
      const next: string[] = [];
      const fresh = [...new Set(folders)].filter(id => !visited.has(id));
      fresh.forEach(id => visited.add(id));
      await inParallel(fresh, async id => {
        for (const item of await this.page(CONTENT_PATH, id)) {
          const nodeId = text(item.node_id), fileId = text(item.file_id);
          if (item.type === NODE_FOLDER && nodeId) next.push(nodeId);
          else if (item.type === NODE_FILE && item.file_type === 'REC' && fileId) found.set(fileId, item);
        }
      });
      folders = next;
    }
    return [...found.values()];
  }

  private async detail(id: string, fresh = false): Promise<Json> {
    const known = this.details.get(id);
    if (known && !fresh) return known;
    const data = await this.get(`${DETAIL_PATH}/${encodeURIComponent(id)}`);
    this.details.set(id, data);
    return data;
  }

  override async listRecordingIds(): Promise<string[]> {
    return (await this.nodes()).filter(node => number(node.trashed_at_ms) === 0).map(node => node.file_id as string);
  }

  override async listRecordings(options: { includeTrash?: boolean; ids?: readonly string[] } = {}): Promise<PlaudCloudRecording[]> {
    const wanted = options.ids ? new Set(options.ids) : null;
    const nodes = (await this.nodes())
      .filter(node => !wanted || wanted.has(node.file_id as string))
      .filter(node => options.includeTrash !== false || number(node.trashed_at_ms) === 0);
    const result: PlaudCloudRecording[] = [];
    await inParallel(nodes, async node => {
      const id = node.file_id as string;
      const detail = await this.detail(id);
      const meta = (detail.meta ?? {}) as Json;
      const files = objects(detail.objects);
      const audio = files.find(file => file.object_type === 'AUDIO');
      const startTimeMs = number(meta.start_time) || number(node.created_at_show_ms);
      const durationMs = number(meta.duration) || number(node.duration_ms);
      result.push({
        id,
        filename: text(node.name) ?? id,
        recordedAt: new Date(startTimeMs).toISOString(),
        startTimeMs,
        endTimeMs: startTimeMs > 0 ? startTimeMs + durationMs : null,
        durationMs,
        sizeBytes: number(audio?.object_size),
        serial: text(meta.serial_number),
        md5: null,
        scene: null,
        isTrash: number(node.trashed_at_ms) > 0,
        hasTranscript: files.some(file => file.object_type === 'TRANSCRIPT'),
        hasSummary: files.some(file => file.object_type === 'SUMMARY'),
        originalReady: Boolean(text(audio?.content_url)),
        // Recordings made with the phone app are MP3; the recorders produce Ogg.
        extension: text(audio?.mime_type) === 'audio/mpeg' ? '.mp3' : '.ogg',
      });
    });
    return result.sort((a, b) => a.startTimeMs - b.startTimeMs);
  }

  override async temporaryUrl(id: string): Promise<string> {
    // Signed links expire, so ask again instead of using the one from the listing.
    const audio = objects((await this.detail(id, true)).objects).find(file => file.object_type === 'AUDIO');
    const url = text(audio?.content_url);
    if (!url || !url.startsWith('https://')) {
      throw new PlaudCloudError('Plaud did not provide a download for that recording. Try again.', 'no_download');
    }
    return url;
  }

  private async content(files: Json[], type: string): Promise<string | null> {
    const url = text(files.find(file => file.object_type === type)?.content_url);
    if (!url || !url.startsWith('https://')) return null;
    // A signed storage link: the account token must not be sent along.
    const response = await this.fetcher(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new PlaudCloudError(`Plaud could not serve that transcript (HTTP ${response.status}).`, 'download_failed');
    const bytes = new Uint8Array(await response.arrayBuffer());
    return new TextDecoder().decode(bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes);
  }

  override async transcript(id: string): Promise<PlaudTranscript | null> {
    const files = objects((await this.detail(id)).objects);
    const raw = await this.content(files, 'TRANSCRIPT');
    if (!raw) return null;
    let segments: unknown;
    try { segments = JSON.parse(raw); } catch {
      throw new PlaudCloudError('Plaud returned a transcript that could not be read.', 'http_error');
    }
    return toTranscript({ data_result: numberSpeakers(objects(segments)), data_result_summ: await this.content(files, 'SUMMARY') });
  }
}

/** Plaud 4.0 replaces "Speaker 1" with names. The library stores numbers, so each name keeps one. */
function numberSpeakers(segments: Json[]): Json[] {
  const names = [...new Set(segments.map(segment => text(segment.speaker)).filter((name): name is string => name !== null))];
  if (names.every(name => /^Speaker \d+$/.test(name))) return segments;
  return segments.map(segment => {
    const name = text(segment.speaker);
    return { ...segment, speaker: name === null ? null : names.indexOf(name) };
  });
}

async function inParallel<T>(items: readonly T[], run: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(PARALLEL_REQUESTS, queue.length) }, async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await run(item);
  }));
}
