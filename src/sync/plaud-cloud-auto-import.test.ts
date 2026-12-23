import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, expect, setSystemTime, test } from 'bun:test';
import { PlaudCloudError } from './plaud-cloud';
import { CLOUD_CHECK_INTERVAL_MS, PlaudCloudAutoImport } from './plaud-cloud-auto-import';

let db: Database;
beforeEach(() => { db = new Database(':memory:'); db.exec('CREATE TABLE user_settings(key TEXT PRIMARY KEY, value TEXT)'); });
afterEach(() => { db.close(); setSystemTime(); });

const setPrivacy = (privacyMode: string) => db.query('INSERT OR REPLACE INTO user_settings(key,value) VALUES(?,?)').run('aiConfig', JSON.stringify({ privacyMode }));
const later = () => setSystemTime(new Date(Date.now() + CLOUD_CHECK_INTERVAL_MS + 1000));

test('is off until enabled, imports only new recordings and waits between checks', async () => {
  let pending = ['a', 'b'], checks = 0;
  const imports: string[][] = [];
  const auto = new PlaudCloudAutoImport(db, {
    linked: async () => true, busy: () => false,
    pending: async () => { checks++; return pending; },
    import: async ids => { imports.push(ids); pending = []; return { added: ids.length, failed: 0 }; },
  });
  await auto.tick(); expect(checks).toBe(0);
  await auto.set(true); await auto.tick(); await auto.tick();
  expect(checks).toBe(1); expect(imports).toEqual([['a', 'b']]); expect(auto.status()).toMatchObject({ enabled: true, lastAdded: 2, error: null });
  later(); await auto.tick();
  expect(checks).toBe(2); expect(imports).toHaveLength(1); expect(auto.status().lastAdded).toBe(0);
  await auto.set(false); later(); await auto.tick(); expect(checks).toBe(2);
});

test('needs a linked account, yields to a manual import and reports failures', async () => {
  let linked = false, busy = false, checks = 0;
  const auto = new PlaudCloudAutoImport(db, {
    linked: async () => linked, busy: () => busy,
    pending: async () => { if (checks++ === 0) throw new Error('offline'); return ['a']; },
    import: async () => ({ added: 0, failed: 1 }),
  });
  await expect(auto.set(true)).rejects.toThrow(/Link your Plaud account/);
  linked = true; await auto.set(true);
  busy = true; await auto.tick(); expect(checks).toBe(0);
  busy = false; await auto.tick(); expect(auto.status()).toMatchObject({ error: 'offline', running: false });
  later(); await auto.tick(); expect(auto.status().error).toMatch(/1 recording/);
});

test('stays offline in local-only mode', async () => {
  let checks = 0;
  const auto = new PlaudCloudAutoImport(db, {
    linked: async () => true, busy: () => false,
    pending: async () => { checks++; return []; },
    import: async () => ({ added: 0, failed: 0 }),
  });
  await auto.set(true);
  setPrivacy('local-only'); await auto.tick();
  expect(checks).toBe(0); expect(auto.status().error).toMatch(/Local-only/);
  setPrivacy('selected-providers'); await auto.tick();
  expect(checks).toBe(1); expect(auto.status().error).toBeNull();
});

test('fetches audio that is already in the vault only once', async () => {
  const imports: string[][] = [];
  const auto = new PlaudCloudAutoImport(db, {
    linked: async () => true, busy: () => false,
    pending: async () => ['known', 'new'],
    import: async ids => { imports.push(ids); return { added: 0, failed: 0, duplicates: ['known'] }; },
  });
  await auto.set(true); await auto.tick(); later(); await auto.tick();
  expect(imports).toEqual([['known', 'new'], ['new']]);
});

test('asks for a new sign-in only when Plaud ended it, and checks again after linking', async () => {
  let failure: Error | null = new PlaudCloudError('ended', 'expired'), checks = 0;
  const auto = new PlaudCloudAutoImport(db, {
    linked: async () => true, busy: () => false,
    pending: async () => { checks++; if (failure) throw failure; return []; },
    import: async () => ({ added: 0, failed: 0 }),
  });
  await auto.set(true); await auto.tick(); expect(auto.status().needsSignIn).toBe(true);
  auto.reset(); failure = new Error('offline'); await auto.tick(); expect(auto.status().needsSignIn).toBe(false);
  auto.reset(); failure = null; await auto.tick();
  expect(checks).toBe(3); expect(auto.status()).toMatchObject({ error: null, needsSignIn: false });
});
