// Business stages are independent of the legacy view names retained by the UI adapter.
export const UNASSIGNED_ID = '__UNASSIGNED__';
export const stageFromView = (view) => view === 'edit' || view === 'project' ? 'edit' : 'rec';
export const viewFromStage = (stage) => stageFromView(stage) === 'edit' ? 'project' : 'musician';
export const getScheduleStage = (block = {}) => block.stage === 'rec' || block.stage === 'edit'
  ? block.stage
  : block.editorId || (block.projectId && !block.musicianId) ? 'edit' : 'rec';
export const getAssigneeId = (item = {}, stage = 'rec') => {
  const value = stageFromView(stage) === 'edit' ? item.editorId : item.musicianId;
  return value === UNASSIGNED_ID ? '' : value || '';
};
export const getScheduleOwner = (block) => {
  const stage = getScheduleStage(block);
  return { stage, assigneeId: getAssigneeId(block, stage) };
};
export const peopleForRole = (settings, role) => (settings.musicians || []).filter((person) =>
  Array.isArray(person.roles) ? person.roles.includes(role) : role === 'musician');
export const ownerKeyForStage = (stage) => stageFromView(stage) === 'edit' ? 'editorId' : 'musicianId';

export function assignedTaskKey(item, sessionId = item.sessionId || 'S_DEFAULT') {
  const { projectId, instrumentId } = item;
  const musicianId = getAssigneeId(item);
  return projectId && instrumentId && musicianId
    ? JSON.stringify([sessionId, projectId, instrumentId, musicianId].map(String))
    : '';
}

export const normalizePartName = name => String(name || '').normalize('NFKC').trim().toLowerCase();

export function taskPartName(item, instrumentName) {
  if (typeof item.partName === 'string') return item.partName;
  const instrument = normalizePartName(instrumentName);
  const source = item.midiSource;
  if (source?.projectId === item.projectId && source?.instrumentId === item.instrumentId && source?.partName) {
    return normalizePartName(source.partName) === instrument ? '' : source.partName;
  }
  if (Object.hasOwn(item, 'instrumentNameSuffix')) return '';
  // Old CSV exports stored numbered parts in the label and the base instrument separately.
  const label = normalizePartName(item.name);
  return instrument && label.startsWith(instrument) && /^\s+\d+$/.test(label.slice(instrument.length)) ? item.name : '';
}

export function matchesTaskPart(first, second, instrumentName) {
  return normalizePartName(taskPartName(first, instrumentName)) === normalizePartName(taskPartName(second, instrumentName));
}

export function conflictsWithAssignedTask(existing, candidate, sessionId, instrumentName) {
  const key = assignedTaskKey(candidate, sessionId);
  return !!key && assignedTaskKey(existing) === key && matchesTaskPart(existing, candidate, instrumentName);
}

export function stageStatus(item, stage) {
  return item.workflowStatus?.[stageFromView(stage)] || 'not-started';
}

export function updateInstrumentDerivedName(item, previousName, nextName) {
  const suffix = item.instrumentNameSuffix ?? '';
  if (previousName && nextName && item.name === previousName + suffix) {
    item.name = nextName + suffix;
  }
}
