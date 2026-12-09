const legacyKey = accountId => `musche_workflow_unsynced_v11:${accountId}`;
const pendingPrefix = accountId => `musche_workflow_pending_v11:${accountId}:`;
const sameRecord = (first, second) => JSON.stringify(first) === JSON.stringify(second);

export async function workspaceFingerprint(content) {
  if (!globalThis.crypto?.subtle) return null;
  const json = JSON.stringify(content, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(json));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function acknowledgeWorkspaceDraft(draft, remote) {
  if (!remote?.content || !draft?.sent?.length || remote.version !== draft.version + 1) return null;
  const fingerprint = await workspaceFingerprint(remote.content);
  if (!draft.sent.includes(fingerprint)) return null;
  return { fingerprint, newerEdits: await workspaceFingerprint(draft.content) !== fingerprint };
}

export function createWorkspaceSyncJournal(storage) {
  const writer = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  let localRevision = 0;
  const ownKey = accountId => storage.listKeys ? `${pendingPrefix(accountId)}${writer}:0` : legacyKey(accountId);
  const oldKey = accountId => `musche_workflow_unsynced:${accountId}`;
  const recordKey = (accountId, draft) => draft.sequence === undefined
    ? legacyKey(accountId)
    : `${pendingPrefix(accountId)}${draft.writer}:${draft.sequence}`;

  function load(accountId) {
    const own = storage.loadData(ownKey(accountId));
    if (own?.writer === writer && own.content) return own;
    let latest;
    for (const key of storage.listKeys?.(pendingPrefix(accountId)) || []) {
      const candidate = storage.loadData(key);
      if (candidate?.content && (!latest || candidate.updatedAt > latest.updatedAt)) latest = candidate;
    }
    return latest || storage.loadData(legacyKey(accountId)) || storage.loadData(oldKey(accountId));
  }

  function archive(accountId, draft) {
    const prefix = `musche_workflow_recovery:${accountId}:${draft.version ?? 'unknown'}`;
    let index = 0;
    const identity = draft.writer && draft.localRevision ? `${prefix}:${draft.writer}:${draft.localRevision}` : prefix;
    let key = identity;
    let existing = storage.loadData(key);
    while (existing) {
      if (sameRecord(existing, draft)) return key;
      key = `${identity}:${++index}`;
      existing = storage.loadData(key);
    }
    storage.saveData(key, draft);
    return key;
  }

  function save(accountId, version, content, previousAttempt) {
    const key = ownKey(accountId);
    const previous = storage.loadData(key);
    const sent = [
      ...(previous?.version === version ? previous.sent || [] : []),
      ...(previousAttempt?.version === version ? previousAttempt.sent || [] : []),
    ];
    const uniqueSent = [...new Set(sent)];
    const sameContent = previous?.content && sameRecord(previous.content, content);
    if (sameContent && previous.version === version && previous.writer === writer &&
        sameRecord(previous.sent || [], uniqueSent)) return previous;

    if (previous?.content && previous.writer !== writer && !sameContent) archive(accountId, previous);
    const draft = { version, content, writer, localRevision: ++localRevision, updatedAt: Date.now() };
    if (storage.listKeys) draft.sequence = 0;
    if (uniqueSent.length) draft.sent = uniqueSent;
    // Updating one writer's key keeps the snapshot and its upload metadata atomic.
    storage.saveData(key, draft);
    return draft;
  }

  function remove(accountId, draft) {
    if (!draft) return;
    for (const key of [recordKey(accountId, draft), oldKey(accountId)]) {
      if (sameRecord(storage.loadData(key), draft)) storage.removeItem?.(key);
    }
  }

  function discardOwn(accountId, version) {
    const key = ownKey(accountId);
    const draft = storage.loadData(key);
    if (draft?.writer === writer && draft.version === version) storage.removeItem?.(key);
  }

  function clearAccount(accountId) {
    for (const key of storage.listKeys?.(pendingPrefix(accountId)) || []) storage.removeItem(key);
    storage.removeItem(legacyKey(accountId));
    storage.removeItem(oldKey(accountId));
  }

  return { load, save, archive, remove, discardOwn, clearAccount };
}
