import assert from 'node:assert/strict';
import test from 'node:test';

import { createSupabaseService } from '../app/scripts/services/supabase-service.js';

test('createSupabaseService stays boot-safe when config is missing', async () => {
  const service = createSupabaseService({ url: '', key: '' });

  const sessionResult = await service.getSession();
  assert.deepEqual(sessionResult, { data: { session: null }, error: null });

  const loginResult = await service.signInWithPassword({
    email: 'test@example.com',
    password: 'secret',
  });
  assert.equal(loginResult.data, null);
  assert.match(loginResult.error.message, /Supabase is not configured/i);

  const saveResult = await service.saveUserData('user-1', {}, 1);
  assert.equal(saveResult.data, null);
  assert.match(saveResult.error.message, /Supabase is not configured/i);
});

test('createSupabaseService lazy-loads the Supabase client only when cloud APIs are used', async () => {
  const calls = [];
  const fakeClient = {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: 'USER_1' } } }, error: null }),
      signOut: async () => ({ error: null }),
    },
    storage: {
      from: () => {
        throw new Error('storage client should not be needed for public URL generation');
      },
    },
    from: () => {
      throw new Error('table client was not expected in this test');
    },
  };
  const service = createSupabaseService({
    url: 'https://example.supabase.co/',
    key: 'publishable-key',
    createClientLoader: async () => {
      calls.push('load');
      return (url, key) => {
        calls.push(['create', url, key]);
        return fakeClient;
      };
    },
  });

  assert.deepEqual(calls, [], 'constructing the service must not load @supabase/supabase-js');
  assert.deepEqual(
    service.getAvatarPublicUrl('avatars/user.png'),
    { data: { publicUrl: 'https://example.supabase.co/storage/v1/object/public/avatars/avatars/user.png' }, error: null },
    'public avatar URLs should remain synchronously available without loading the Supabase client',
  );
  assert.deepEqual(calls, [], 'public URL generation must not load the Supabase client');

  const session = await service.getSession();
  assert.equal(session.data.session.user.id, 'USER_1');
  assert.deepEqual(calls, ['load', ['create', 'https://example.supabase.co/', 'publishable-key']]);

  await service.signOut();
  assert.deepEqual(calls, ['load', ['create', 'https://example.supabase.co/', 'publishable-key']], 'subsequent calls must reuse the lazy client');
});

test('workflow writes require a verified server schema guard', async () => {
 let writes = 0;
 const update = {
   eq() { return this; },
   select() { return this; },
   async maybeSingle() { writes++; return { data: { version: 2 }, error: null }; },
 };
 const client = { rpc: async()=>({error:{message:'missing function'}}), from:()=>({ update: () => update }) };
 const service = createSupabaseService({url:'https://example.supabase.co',key:'key',createClientLoader:async()=>()=>client});
 const result = await service.saveUserData('u',{schemaVersion:10},2);
 assert.equal(writes,0); assert.match(result.error.message,/迁移|guard/i);
 client.rpc=async()=>({data:10,error:null});
 const success=await service.saveUserData('u',{schemaVersion:10},2);
 assert.equal(success.error,null); assert.equal(writes,1);
 const ledgerWrite=await service.saveUserData('u',{schemaVersion:11},3);
 assert.equal(ledgerWrite.error.code,'MUSCHE_SCHEMA_GUARD_REQUIRED');
 assert.equal(writes,1);
 client.rpc=async()=>({data:undefined,error:null});
 assert.equal((await service.saveUserData('u',{schemaVersion:11},3)).error.code,'MUSCHE_SCHEMA_GUARD_REQUIRED');
 assert.equal(writes,1);
 client.rpc=async()=>({data:11,error:null});
 assert.equal((await service.saveUserData('u',{schemaVersion:11},3)).error,null);
 assert.equal(writes,2);
});

test('first save inserts once and updates require the expected existing revision', async () => {
  const calls = [];
  const records = {
    async insert(row) {
      calls.push(['insert', row]);
      return { error: { code: '23505' } };
    },
    update(fields) { calls.push(['update', fields]); return this; },
    eq(...filter) { calls.push(filter); return this; },
    select(fields) { calls.push(['select', fields]); return this; },
    async maybeSingle() { return { data: null, error: null }; },
  };
  const client = { from: () => records, rpc: async () => ({ data: 11 }) };
  const service = createSupabaseService({ url: 'https://example.supabase.co', key: 'key', createClientLoader: async () => () => client });
  const content = { schemaVersion: 11 };
  assert.equal((await service.saveUserData('A', content, 1)).error.code, 'PT409');
  assert.equal((await service.saveUserData('A', content, 7)).error.code, 'PT409');
  assert.deepEqual(calls, [
    ['insert', { user_id: 'A', content, version: 1 }],
    ['update', { content, version: 7 }],
    ['user_id', 'A'],
    ['version', 6],
    ['select', 'version'],
  ]);
  client.rpc = async () => ({ error: { code: 'PGRST002', message: 'upstream unavailable' } });
  assert.equal((await service.saveUserData('A', content, 7)).error.code, 'PGRST002');
});

test('reset uses the signed-in account RPC with the expected revision and no delete fallback', async () => {
  const calls = [];
  const client = {
    from: () => assert.fail('reset must never delete the table row'),
    rpc: async (...args) => { calls.push(args); return { data: 8, error: null }; },
  };
  const service = createSupabaseService({ url: 'https://example.supabase.co', key: 'key', createClientLoader: async () => () => client });
  assert.equal((await service.resetUserData(7)).data, 8);
  assert.deepEqual(calls, [['musche_reset_workspace', { expected_version: 7 }]]);
  client.rpc = async () => ({ error: { code: 'PGRST202' } });
  assert.equal((await service.resetUserData(7)).error.code, 'MUSCHE_RESET_MIGRATION_REQUIRED');
});

test('revision broadcasts use a private account channel and stop on disposal', async () => {
  let onMessage;
  let onStatus;
  let signalSubscribed;
  const subscribed = new Promise(resolve => { signalSubscribed = resolve; });
  const channel = {
    on(type, filter, callback) {
      assert.equal(type, 'broadcast');
      assert.deepEqual(filter, { event: 'revision' });
      onMessage = callback;
      return this;
    },
    subscribe(callback) { onStatus = callback; signalSubscribed(); },
  };
  let ready = false;
  let removes = 0;
  const client = {
    realtime: { setAuth: async () => { ready = true; } },
    channel(topic, options) {
      assert.equal(ready, true);
      assert.equal(topic, 'musche:user-data:USER_1');
      assert.deepEqual(options, { config: { private: true } });
      return channel;
    },
    async removeChannel(target) { assert.equal(target, channel); removes++; },
  };
  const service = createSupabaseService({ url: 'https://example.supabase.co', key: 'key', createClientLoader: async () => () => client });
  const revisions = [];
  let connects = 0;
  const stop = service.subscribeToUserData('USER_1', version => revisions.push(version), () => { connects++; });
  await subscribed;
  onStatus('TIMED_OUT');
  onStatus('SUBSCRIBED');
  onMessage({ payload: { version: 2 } });
  stop();
  onStatus('SUBSCRIBED');
  onMessage({ payload: { version: 3 } });
  assert.deepEqual(revisions, [2]);
  assert.equal(connects, 1);
  assert.equal(removes, 1);
});
