import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { createSupabaseService } from '../../app/scripts/services/supabase-service.js';

const emptyWorkspace = {
  schemaVersion: 11,
  pool: [],
  tasks: [],
  settings: {
    workflow: { version: 11, baseTasks: [], stageWorks: [], workParts: [], allocations: [], workLogs: [] },
  },
};
const fixture = phase => ({ ...emptyWorkspace, muscheStagingFixture: phase });
const topicFor = id => `musche:user-data:${id}`;

function stagingConfig() {
  const { MUSCHE_STAGING_PROJECT_REF: project, MUSCHE_STAGING_SUPABASE_URL: url,
    MUSCHE_STAGING_PUBLISHABLE_KEY: key } = process.env;
  assert.ok(/^[a-z0-9]{20}$/.test(project) && url === `https://${project}.supabase.co`,
    'Set MUSCHE_STAGING_PROJECT_REF and the matching MUSCHE_STAGING_SUPABASE_URL for a disposable project.');
  assert.ok(/^sb_publishable_[a-zA-Z0-9_-]+$/.test(key), 'Use a staging publishable key.');
  const credentials = ['A', 'B'].map(suffix => ({
    email: process.env[`MUSCHE_STAGING_TEST_EMAIL_${suffix}`],
    password: process.env[`MUSCHE_STAGING_TEST_PASSWORD_${suffix}`],
  }));
  assert.ok(credentials.every(({ email, password }) => email && password) &&
    credentials[0].email.toLowerCase() !== credentials[1].email.toLowerCase(),
    'Set credentials for two distinct disposable accounts.');
  return { url, key, credentials };
}

function successful(result, step) {
  assert.ok(!result.error, `${step} failed.`);
  return result.data;
}

async function waitUntil(check, step) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return;
    await sleep(150);
  }
  assert.fail(`${step} timed out.`);
}

test('hosted Supabase protects revisions and private broadcast across sessions', { timeout: 90_000 }, async () => {
  const { url, key, credentials } = stagingConfig();
  const clients = [];
  const unsubscribe = [];
  let releaseWrite;
  let staleWrite;
  try {
    async function signIn(credential, request = fetch) {
      const client = createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: {
          fetch: (input, options) => {
            const timeout = AbortSignal.timeout(30_000);
            const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
            return request(input, { ...options, signal });
          },
        },
      });
      clients.push(client);
      const service = createSupabaseService({ url, key, createClientLoader: async () => () => client, reportTiming: () => {} });
      const { user } = successful(await service.signInWithPassword(credential), 'Staging sign-in');
      assert.ok(user?.app_metadata?.musche_workspace_test === true,
        'Both accounts must have admin-set app_metadata.musche_workspace_test.');
      return { client, service, id: user.id };
    }

    let held = false;
    const gate = new Promise(resolve => { releaseWrite = resolve; });
    const owner = await signIn(credentials[0]);
    const viewer = await signIn(credentials[0], async (input, options) => {
      if (options.method === 'PATCH' && new URL(input).pathname === '/rest/v1/user_data') {
        held = true;
        await gate;
      }
      return fetch(input, options);
    });
    const other = await signIn(credentials[1]);
    assert.ok(owner.id === viewer.id && owner.id !== other.id, 'Account identity mismatch.');

    const read = async ({ client }, id) => successful(
      await client.from('user_data').select('content, version').eq('user_id', id).maybeSingle(), 'Read workspace');
    const existing = await read(owner, owner.id);
    assert.ok(!existing || [emptyWorkspace, fixture('before'), fixture('after')].some(content =>
      isDeepStrictEqual(content, existing.content)), 'Use a disposable workspace with no existing data.');

    const seen = new Set();
    let viewerConnected = false;
    let otherConnected = false;
    unsubscribe.push(viewer.service.subscribeToUserData(owner.id, version => seen.add(version), () => { viewerConnected = true; }));
    unsubscribe.push(other.service.subscribeToUserData(other.id, () => {}, () => { otherConnected = true; }));
    await waitUntil(() => viewerConnected && otherConnected, 'Create both private subscriptions');

    let foreignStatus;
    const foreign = other.client.channel(topicFor(owner.id), { config: { private: true } });
    foreign.on('broadcast', { event: 'revision' }, () => {}).subscribe(status => { foreignStatus = status; });
    await waitUntil(() => foreignStatus, 'Authorize account B on account A’s channel');
    assert.equal(foreignStatus, 'CHANNEL_ERROR', 'Account B’s private channel authorization must be rejected.');

    const base = (existing?.version ?? 0) + 1;
    successful(await owner.service.saveUserData(owner.id, fixture('before'), base), 'Seed fixture');
    assert.ok(await read(other, owner.id) === null, 'Account B can read account A’s saved workspace.');
    await waitUntil(() => seen.has(base), 'Receive first committed revision');
    staleWrite = viewer.service.saveUserData(owner.id, fixture('before'), base + 1);
    // Keep an early rejection from becoming unhandled while the other session verifies reset.
    void staleWrite.catch(() => {});
    await waitUntil(() => held, 'Hold the old PATCH request');

    const reset = successful(await owner.service.resetUserData(base), 'Reset fixture');
    assert.equal(reset, base + 1);
    const resetRow = await read(owner, owner.id);
    assert.ok(resetRow?.version === reset && isDeepStrictEqual(resetRow.content, emptyWorkspace), 'Reset did not store an empty v11 workspace.');
    await waitUntil(() => seen.has(reset), 'Receive the reset revision');
    successful(await owner.service.saveUserData(owner.id, fixture('after'), reset + 1), 'Save after reset');
    releaseWrite();
    assert.equal((await staleWrite).error?.code, 'PT409');
    await waitUntil(() => seen.has(reset + 1), 'Receive the post-reset revision');
    const legacyWrite = await owner.client.from('user_data').update({ content: { schemaVersion: 9 }, version: reset + 2 })
      .eq('user_id', owner.id).eq('version', reset + 1);
    assert.equal(legacyWrite.error?.code, '23514', 'Legacy downgrade must be rejected.');
    const final = await read(viewer, owner.id);
    assert.ok(final?.version === reset + 1 && isDeepStrictEqual(final.content, fixture('after')),
      'Delayed write changed the post-reset workspace.');
  } finally {
    releaseWrite?.();
    await staleWrite?.catch(() => {});
    unsubscribe.forEach(stop => stop());
    await Promise.allSettled(clients.map(async client => {
      await client.removeAllChannels();
      await client.auth.signOut({ scope: 'local' });
    }));
  }
});
