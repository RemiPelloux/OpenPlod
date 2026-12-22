import type { Database } from 'bun:sqlite';
import { localOnly } from '../automation/common';
import { PlaudCloudError } from './plaud-cloud';

export const CLOUD_CHECK_INTERVAL_MS = 15 * 60_000;
const SETTING = 'plaudCloudAutoImport';
/** Cloud IDs whose audio was already in the vault from another source. */
const KNOWN = 'plaudCloudKnownIds';

export interface CloudAutoImportAdapter {
  linked: () => Promise<boolean>;
  /** A manual import is using the account right now. */
  busy: () => boolean;
  /** Recordings on the account that were never in this vault. */
  pending: () => Promise<string[]>;
  import: (ids: string[]) => Promise<{ added: number; failed: number; duplicates?: string[] }>;
}

/** Opt-in: fetches new recordings from the linked Plaud account while OpenPlod is running. */
export class PlaudCloudAutoImport {
  private running = false;
  private lastChecked: string | null = null;
  private lastAdded = 0;
  private error: string | null = null;
  private needsSignIn = false;
  private nextCheck = 0;

  constructor(private database: Database, private adapter: CloudAutoImportAdapter) {}

  enabled(): boolean {
    return this.read(SETTING) === 'true';
  }

  /** After linking or changing the setting: forget the last error and check at the next tick. */
  reset(): void {
    this.nextCheck = 0;
    this.error = null;
    this.needsSignIn = false;
  }

  private read(key: string): string | undefined {
    return (this.database.query('SELECT value FROM user_settings WHERE key=?').get(key) as { value: string } | null)?.value;
  }

  private write(key: string, value: string): void {
    this.database.query('INSERT INTO user_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value);
  }

  private known(): string[] {
    try { return JSON.parse(this.read(KNOWN) ?? '[]') as string[]; } catch { return []; }
  }

  async set(enabled: boolean) {
    if (enabled && !(await this.adapter.linked())) throw new Error('Link your Plaud account before importing recordings.');
    this.write(SETTING, String(enabled));
    this.reset();
    return this.status();
  }

  status() {
    return { enabled: this.enabled(), running: this.running, lastChecked: this.lastChecked, lastAdded: this.lastAdded, error: this.error, needsSignIn: this.needsSignIn };
  }

  async tick(): Promise<void> {
    if (this.running || !this.enabled() || Date.now() < this.nextCheck || this.adapter.busy()) return;
    if (localOnly(this.database)) { this.error = 'Local-only mode pauses automatic cloud import.'; return; }
    this.running = true;
    try {
      if (!(await this.adapter.linked())) return;
      const known = this.known();
      const ids = (await this.adapter.pending()).filter(id => !known.includes(id));
      const result: Awaited<ReturnType<CloudAutoImportAdapter['import']>> = ids.length > 0 && this.enabled() && !this.adapter.busy() ? await this.adapter.import(ids) : { added: 0, failed: 0 };
      if (result.duplicates?.length) this.write(KNOWN, JSON.stringify([...known, ...result.duplicates]));
      this.needsSignIn = false;
      this.lastAdded = result.added;
      this.error = result.failed > 0 ? `${result.failed} recording(s) could not be imported. OpenPlod will try again.` : null;
      this.lastChecked = new Date().toISOString();
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Plaud cloud import failed';
      this.needsSignIn = error instanceof PlaudCloudError && error.code === 'expired';
    } finally {
      this.nextCheck = Date.now() + CLOUD_CHECK_INTERVAL_MS;
      this.running = false;
    }
  }
}
