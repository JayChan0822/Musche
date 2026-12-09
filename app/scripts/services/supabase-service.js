import { isRetryableCloudError } from './workspace-upload-queue.js';

export function createSupabaseService({
  url,
  key,
  reportTiming = (entry) => console.info('[Musche sync timing]', entry),
  now = () => performance.now(),
  createClientLoader = async () => {
    const module = await import('@supabase/supabase-js');
    return module.createClient;
  },
} = {}) {
  if (!url || !key) {
    const createConfigError = () => ({
      message: 'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_KEY for hosted builds, or fill app/config.local.js for local-only development.',
    });

    const rejectWithConfigError = async () => ({
      data: null,
      error: createConfigError(),
    });

    return {
      client: null,
      signInWithPassword: rejectWithConfigError,
      signUp: rejectWithConfigError,
      resetPasswordForEmail: rejectWithConfigError,
      updateUser: rejectWithConfigError,
      getUser: rejectWithConfigError,
      getSession: async () => ({
        data: { session: null },
        error: null,
      }),
      signOut: async () => ({
        error: null,
      }),
      uploadAvatar: rejectWithConfigError,
      getAvatarPublicUrl() {
        return {
          data: { publicUrl: null },
          error: createConfigError(),
        };
      },
      loadUserData: rejectWithConfigError,
      fetchUserDataVersion: rejectWithConfigError,
      subscribeToUserData: () => () => {},
      saveUserData: rejectWithConfigError,
      resetUserData: rejectWithConfigError,
    };
  }

  let clientPromise = null;
  const getClient = () => {
    if (!clientPromise) {
      clientPromise = createClientLoader().then((createClient) => createClient(url, key));
    }
    return clientPromise;
  };
  const withClient = async (callback) => callback(await getClient());
  const measured = async (operation, callback) => {
    const start = now();
    let code = null;
    try {
      const result = await withClient(callback);
      code = result?.error?.code || (result?.error ? 'request_error' : null);
      return result;
    } catch (error) {
      code = error?.name || 'request_error';
      throw error;
    } finally {
      // No URLs, tokens, user IDs or record contents in diagnostic output.
      try { reportTiming({ operation, durationMs: Math.round(now() - start), errorCode: code }); } catch { /* Diagnostics cannot break synchronization. */ }
    }
  };
  const publicUrlBase = url.replace(/\/+$/, '');

  return {
    client: null,
    signInWithPassword(credentials) {
      return withClient((client) => client.auth.signInWithPassword(credentials));
    },
    signUp(credentials) {
      return withClient((client) => client.auth.signUp(credentials));
    },
    resetPasswordForEmail(email, options) {
      return withClient((client) => client.auth.resetPasswordForEmail(email, options));
    },
    updateUser(payload) {
      return withClient((client) => client.auth.updateUser(payload));
    },
    getUser() {
      return withClient((client) => client.auth.getUser());
    },
    getSession() {
      return withClient((client) => client.auth.getSession());
    },
    signOut() {
      return withClient((client) => client.auth.signOut());
    },
    uploadAvatar(filePath, file, options = {}) {
      return withClient((client) => client.storage.from('avatars').upload(filePath, file, options));
    },
    getAvatarPublicUrl(filePath) {
      return {
        data: { publicUrl: `${publicUrlBase}/storage/v1/object/public/avatars/${filePath}` },
        error: null,
      };
    },
    loadUserData(userId) {
      return measured('load-user-data', (client) => client.from('user_data').select('content, version').eq('user_id', userId).single());
    },
    fetchUserDataVersion(userId) {
      return measured('read-version', (client) => client.from('user_data').select('version').eq('user_id', userId).single());
    },
    subscribeToUserData(userId, onRevision, onConnected) {
      let stopped = false;
      let removeChannel;
      // The polling path remains active when Realtime cannot connect.
      void withClient(async (client) => {
        await client.realtime.setAuth();
        if (stopped) return;
        const channel = client.channel(`musche:user-data:${userId}`, { config: { private: true } });
        removeChannel = () => { void client.removeChannel(channel).catch(() => {}); };
        channel.on('broadcast', { event: 'revision' }, ({ payload }) => {
          if (!stopped) onRevision(payload?.version);
        }).subscribe((status) => {
          if (!stopped && status === 'SUBSCRIBED') onConnected();
        });
      }).catch(() => {});
      return () => {
        stopped = true;
        removeChannel?.();
      };
    },
    saveUserData(userId, content, version) {
      return withClient(async (client) => {
        if (Number(content?.schemaVersion) >= 10) {
          let capability;
          try { capability = await client.rpc('musche_workflow_schema_version'); }
          catch (error) { capability = { error }; }
          if (isRetryableCloudError(capability?.error)) return capability;
          if (capability?.error || !Number.isFinite(Number(capability?.data)) || Number(capability?.data) < Number(content.schemaVersion)) {
            return { data: null, error: { code: 'MUSCHE_SCHEMA_GUARD_REQUIRED', message: '云端尚未安装 v11 数据保护迁移，已阻止保存以防旧版本覆盖。请部署 supabase/migrations/20260928_workflow_ledger_v11_guard.sql 后重试。' } };
          }
        }
        const conflict = { data: null, error: { code: 'PT409', message: 'Cloud revision changed. Reload cloud data before saving.' } };
        const records = client.from('user_data');
        if (version === 1) {
          const result = await records.insert({ user_id: userId, content, version });
          return result.error?.code === '23505' ? conflict : result;
        }
        const result = await records.update({ content, version })
          .eq('user_id', userId).eq('version', version - 1).select('version').maybeSingle();
        return !result.error && !result.data ? conflict : result;
      });
    },
    resetUserData(expectedVersion) {
      return measured('reset-user-data', async (client) => {
        const result = await client.rpc('musche_reset_workspace', { expected_version: expectedVersion });
        if (result.error?.code !== 'PGRST202') return result;
        return { data: null, error: { code: 'MUSCHE_RESET_MIGRATION_REQUIRED', message: '云端尚未安装工作区重置迁移。' } };
      });
    },
  };
}
