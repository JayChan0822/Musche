export function isRetryableCloudError(error) {
  return error instanceof TypeError ||
    /^(MUSCHE_(STARTUP|UPLOAD)_TIMEOUT|57014|PGRST00[0-3]|5\d\d)$/.test(error?.code || '') ||
    /failed to fetch|networkerror|network request failed|load failed|fetch failed/i.test(error?.message || '');
}

export function createWorkspaceUploadQueue() {
  let active = null;
  let requested = null;

  function enqueue(scope, upload) {
    requested = { scope, upload };
    if (active) return active;
    active = Promise.resolve().then(async () => {
      let result;
      while (requested) {
        const next = requested;
        requested = null;
        result = await next.upload();
        if (!result && requested?.scope === next.scope) requested = null;
      }
      return result;
    }).finally(() => { active = null; });
    return active;
  }

  return {
    enqueue,
    discard(scope) { if (requested?.scope === scope) requested = null; },
    get active() { return active; },
  };
}
