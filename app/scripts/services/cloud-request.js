export const DEFAULT_STARTUP_TIMEOUT_MS = 8000;

function createCloudTimeoutError(label, code) {
  const error = new Error(`${label} timed out`);
  error.code = code;
  return error;
}

export async function withCloudDeadline(request, label, timeoutMs = DEFAULT_STARTUP_TIMEOUT_MS, code = 'MUSCHE_STARTUP_TIMEOUT') {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(request),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(createCloudTimeoutError(label, code)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}


export function describeSyncError(error) {
  if (error?.code === 'MUSCHE_UPLOAD_TIMEOUT') return '云端上传回执超时。恢复连接后会自动核对云端版本。';
  if (error?.code === 'MUSCHE_STARTUP_TIMEOUT') return '云端读取超过等待时间。恢复连接后会自动重试，确认云端数据前暂停上传。';
  if (error?.name === 'QuotaExceededError') return '本地存储空间不足，无法归档未同步备份，已停止替换当前数据。请先导出备份；这不是网络连接错误。';
  if (error?.code === 'PT409' || error?.code === '40001') return '云端版本冲突：已暂停自动保存。请先导出当前数据，再同步核对云端版本。';
  if (error?.code === '57014') return '数据库执行超时（57014）。请求已到达数据库，但未在限制时间内完成。';
  return `${error?.code ? `[${error.code}] ` : ''}${error?.message || '无法完成同步，请检查连接后重试。'}`;
}
