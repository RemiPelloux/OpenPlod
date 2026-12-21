import { describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createAiSettingsApi } from './ai-settings';

function createDb(): Database {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE user_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)`);
  return db;
}

describe('local AI endpoint discovery and custom model listing', () => {
  test('detects reachable loopback endpoints and sorts chat models ahead of embeddings', async () => {
    const db = createDb();
    const fetcher: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === 'http://127.0.0.1:1234/v1/models') {
        return new Response(JSON.stringify({
          data: [
            { id: 'text-embedding-nomic' },
            { id: 'qwen/qwen3.6-35b-a3b' },
            { id: 'google/gemma-4-26b-a4b' },
          ],
        }), { status: 200 });
      }
      if (url.endsWith('/api/tags')) {
        return new Response(JSON.stringify({
          models: [{ name: 'bge-m3:latest' }, { name: 'qwen2.5:7b' }],
        }), { status: 200 });
      }
      throw new Error('ECONNREFUSED');
    }) as typeof fetch;

    const app = createAiSettingsApi(db, fetcher);
    const res = await app.request('/local-endpoints');
    expect(res.status).toBe(200);
    const body = await res.json() as { success: boolean; data: Array<{ id: string; reachable: boolean; models: string[] }> };
    expect(body.success).toBe(true);

    const lmStudio = body.data.find(item => item.id === 'lm-studio');
    expect(lmStudio?.reachable).toBe(true);
    expect(lmStudio?.models).toEqual(['google/gemma-4-26b-a4b', 'qwen/qwen3.6-35b-a3b', 'text-embedding-nomic']);

    const ollama = body.data.find(item => item.id === 'ollama');
    expect(ollama?.reachable).toBe(true);
    expect(ollama?.models).toEqual(['bge-m3:latest', 'qwen2.5:7b']);

    const llamaCpp = body.data.find(item => item.id === 'llama-cpp');
    expect(llamaCpp?.reachable).toBe(false);
    expect(llamaCpp?.models).toEqual([]);
  });

  test('lists models from a loopback custom endpoint even in local-only privacy mode', async () => {
    const db = createDb();
    db.query("INSERT INTO user_settings(key, value) VALUES('aiConfig', ?)").run(JSON.stringify({
      privacyMode: 'local-only',
      customBaseUrl: 'http://127.0.0.1:1234/v1',
    }));
    const fetcher: typeof fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === 'http://127.0.0.1:1234/v1/models') {
        return new Response(JSON.stringify({ data: [{ id: 'gemma-4' }] }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const app = createAiSettingsApi(db, fetcher);
    const ok = await app.request('/custom-models');
    expect(ok.status).toBe(200);
    expect((await ok.json() as { data: string[] }).data).toEqual(['gemma-4']);

    const blocked = await app.request('/custom-models?baseUrl=https%3A%2F%2Fapi.example.com%2Fv1');
    expect(blocked.status).toBe(403);
  });
});
