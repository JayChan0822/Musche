import { getScheduleStage, getAssigneeId } from '../utils/workflow.js';
import { scheduleSessionId } from '../utils/schedule-context.js';
import { preserveWorkflowBackup, serializeWorkflowContent } from '../utils/workflow-migration.js';
import { readWorkspaceSnapshot } from '../utils/workspace-snapshot.js';
import { generateUniqueId } from '../utils/id.js';
import { replaceWorkspaceContent } from '../utils/workspace-state.js';
import { ref } from 'vue';

const escapeCalendarText = value => String(value ?? '').replace(/\\/g, '\\\\')
  .replace(/\r\n|\r|\n/g, '\\n').replace(/[;,]/g, '\\$&');
const calendarDate = date => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
  .map(value => String(value).padStart(2, '0')).join('');

function defaultDownloadTextFile(content, fileName, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  if (mimeType === 'application/json') URL.revokeObjectURL(url);
}

function defaultReadFileAsText(file, encoding, onLoad) {
  const reader = new FileReader();
  reader.onload = onLoad;
  reader.readAsText(file, encoding);
}

export function registerDataPortabilityFeature(context) {
  const { refs, state, utils, actions, ioState = {}, services = {} } = context;
  const backupStorage = services.storageService || globalThis.localStorage;
  const { itemPool, scheduledTasks, currentSessionId } = refs;
  const { settings } = state;
  const { parseTime, getNameById, getDate = () => new Date() } = utils;
  const {
    openInputModal,
    openAlertModal,
    pushHistory,
    cancelPendingTrackSave = () => {},
    downloadTextFile = defaultDownloadTextFile,
    getElementById = (id) => document.getElementById(id),
    readFileAsText = defaultReadFileAsText,
    logError = (error) => console.error(error),
  } = actions;

  const showImportModal = ioState.showImportModal || ref(false);
  let latestRestore = 0;
  const currentBackup = () => serializeWorkflowContent(settings, itemPool.value, scheduledTasks.value, {
    lastSessionId: currentSessionId?.value,
  });

  const exportToICS = () => {
    const sessionId = currentSessionId?.value || 'S_DEFAULT';
    const isSelectedSession = task => scheduleSessionId(task) === sessionId;
    if (!scheduledTasks.value.some(isSelectedSession)) {
      openAlertModal('当前日程是空的');
      return;
    }

    openInputModal('导出日历 (ICS)', 'recording_schedule.ics', '请输入文件名', (inputName) => {
      if (!inputName) return;
      const tasks = scheduledTasks.value.filter(isSelectedSession);
      if (tasks.length === 0) {
        openAlertModal('当前日程是空的');
        return;
      }

      let fileName = inputName;
      if (!fileName.toLowerCase().endsWith('.ics')) fileName += '.ics';

      const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//AudioScheduler//CN'];
      const stamp = getDate().toISOString().replace(/[-:]|\.\d{3}/g, '');
      tasks.forEach((task) => {
        const dStr = task.date.replace(/-/g, '');
        const [sh, sm] = task.startTime.split(':').map(Number);
        const startStr = `${String(sh).padStart(2, '0')}${String(sm).padStart(2, '0')}00`;
        const durSec = parseTime(task.estDuration);
        // 用数字构造起点，别拼 `${date}T${startTime}`——历史数据里没补零的 "9:00" 会让 Date 变 Invalid
        const [year, month, day] = task.date.split('-').map(Number);
        const startD = new Date(year, (month || 1) - 1, day || 1, sh || 0, sm || 0);
        const endD = new Date(startD.getTime() + durSec * 1000);
        const endStr = `${calendarDate(endD)}T${String(endD.getHours()).padStart(2, '0')}${String(endD.getMinutes()).padStart(2, '0')}00`;

        const uid = `${encodeURIComponent(sessionId)}/${encodeURIComponent(task.scheduleId)}@musche`;
        lines.push('BEGIN:VEVENT', `UID:${uid}`, `DTSTAMP:${stamp}`);
        if (task.isCalendarEvent && task.allDay) {
          lines.push(`DTSTART;VALUE=DATE:${dStr}`, `DTEND;VALUE=DATE:${calendarDate(new Date(year, month - 1, day + 1))}`);
        } else {
          lines.push(`DTSTART:${dStr}T${startStr}`, `DTEND:${endStr}`);
        }

        const stage = getScheduleStage(task);
        const musicianName = getNameById(getAssigneeId(task, stage), 'musician');
        const instrumentName = getNameById(task.instrumentId, 'instrument');
        const projectName = getNameById(task.projectId, 'project');

        const summary = task.isCalendarEvent ? task.calendarTitle || '未命名日程' : `${musicianName} - ${instrumentName} (${projectName})`;
        const description = task.isCalendarEvent ? task.notes || '' : `${stage === 'edit' ? '剪辑' : '录制'}时长:${task.estDuration}`;
        lines.push(`SUMMARY:${escapeCalendarText(summary)}`, `DESCRIPTION:${escapeCalendarText(description)}`, 'END:VEVENT');
      });
      lines.push('END:VCALENDAR', '');
      downloadTextFile(lines.join('\r\n'), fileName, 'text/calendar');
    });
  };

  const exportJSON = () => {
    const now = getDate();
    const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const defaultName = `backup_${dateStr}.json`;

    openInputModal('备份数据 (JSON)', defaultName, '请输入文件名', (inputName) => {
      if (!inputName) return;

      let fileName = inputName;
      if (!fileName.toLowerCase().endsWith('.json')) fileName += '.json';

      const data = currentBackup();
      downloadTextFile(JSON.stringify(data, null, 2), fileName, 'application/json');
    }, '文件将保存到您的下载文件夹');
  };

  const importJSON = () => {
    showImportModal.value = true;
  };

  const triggerFileSelect = () => {
    const input = getElementById('json-upload');
    if (input) {
      input.value = '';
      input.click();
    }
  };

  const handleJSONFile = (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const request = ++latestRestore;
    const poolAtSelection = itemPool.value;
    const tasksAtSelection = scheduledTasks.value;
    readFileAsText(file, 'UTF-8', (ev) => {
      if (request !== latestRestore) return;
      if (poolAtSelection !== itemPool.value || tasksAtSelection !== scheduledTasks.value) {
        openAlertModal('日程已变化', '请重新选择要恢复的备份文件。');
        return;
      }
      try {
        const original = JSON.parse(ev.target.result);
        const data = readWorkspaceSnapshot(original);

        const backupId = `import:${file.name || 'backup'}:${generateUniqueId('restore-')}`;
        const previous = currentBackup();
        try {
          preserveWorkflowBackup(backupStorage, original, backupId);
          preserveWorkflowBackup(backupStorage, previous, `${backupId}:previous`);
        } catch (error) {
          if (error?.name !== 'QuotaExceededError') throw error;
          // The selected source file already exists on disk. Preserve the replaced
          // state as a download when browser storage cannot hold another copy.
          downloadTextFile(JSON.stringify(previous, null, 2), `Musche-导入前保护备份-${Date.now()}.json`, 'application/json');
        }
        cancelPendingTrackSave();
        pushHistory();
        replaceWorkspaceContent({ settings, itemPool, scheduledTasks, currentSessionId }, data, {
          defaults: true, preferredSession: data.settings.lastSessionId ?? null,
        });
        pushHistory();

        showImportModal.value = false;
        openAlertModal('导入成功', '数据已恢复到当前页面。请保留原始备份文件；导入成功不代表云端已保存，关闭页面前请确认保存状态。');
      } catch (err) {
        logError(err);
        openAlertModal('导入失败', err.message || '文件格式错误或已损坏。');
      }
    });
    e.target.value = '';
  };

  return {
    showImportModal,
    exportToICS,
    exportJSON,
    importJSON,
    triggerFileSelect,
    handleJSONFile,
  };
}
