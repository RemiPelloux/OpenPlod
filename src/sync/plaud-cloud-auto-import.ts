import type { Database } from 'bun:sqlite';
import { localOnly } from '../automation/common';

export const CLOUD_CHECK_INTERVAL_MS = 15 * 60_000;
const SETTING = 'plaudCloudAutoImport';

export interface CloudAutoImportAdapter {
  linked: () => Promise<boolean>;
  /** A manual import is using the account right now. */
  busy: () => boolean;
  /** Recordings on the account that were never in this vault. */
  pending: () => Promise<string[]>;
  import: (ids: string[]) => Promise<{ added: number; failed: number }>;
}

/** Opt-in: fetches new recordings from the linked Plaud account while OpenPlod is running. */
export class PlaudCloudAutoImport {
  private running = false;
  private lastChecked: string | null = null;
  private lastAdded = 0;
  private error: string | null = null;
  private nextCheck = 0;

  constructor(private database: Database, private adapter: CloudAutoImportAdapter) {}

  enabled(): boolean {
    return (this.database.query('SELECT value FROM user_settings WHERE key=?').get(SETTING) as { value: string } | null)?.value === 'true';
  }

  async set(enabled: boolean) {
    if (enabled && !(await this.adapter.linked())) throw new Error('Link your Plaud account before importing recordings.');
    this.database.query('INSERT INTO user_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(SETTING, String(enabled));
    this.nextCheck = 0;
    this.error = null;
    return this.status();
  }

  status() {
    return { enabled: this.enabled(), running: this.running, lastChecked: this.lastChecked, lastAdded: this.lastAdded, error: this.error };
  }

  async tick(): Promise<void> {
    if (this.running || !this.enabled() || Date.now() < this.nextCheck || this.adapter.busy()) return;
    if (localOnly(this.database)) { this.error = 'Local-only mode pauses automatic cloud import.'; return; }
    this.running = true;
    try {
      if (!(await this.adapter.linked())) return;
      const ids = await this.adapter.pending();
      const result = ids.length > 0 && this.enabled() && !this.adapter.busy() ? await this.adapter.import(ids) : { added: 0, failed: 0 };
      this.lastAdded = result.added;
      this.error = result.failed > 0 ? `${result.failed} recording(s) could not be imported. OpenPlod will try again.` : null;
      this.lastChecked = new Date().toISOString();
    } catch (error) {
      this.error = error instanceof Error ? error.message : 'Plaud cloud import failed';
    } finally {
      this.nextCheck = Date.now() + CLOUD_CHECK_INTERVAL_MS;
      this.running = false;
    }
  }
}
