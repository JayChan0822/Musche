import { normalizePartName, updateInstrumentDerivedName } from '../utils/workflow.js';
import { ensureWorkflowLedger } from '../utils/workflow-ledger.js';

function midiParts(mapping, instrument) {
  if (Array.isArray(mapping)) return mapping;
  return mapping ? [{ name: instrument.name, duration: mapping }] : [];
}

export function mergeInstrument({ settings, pool, tasks }, sourceId, targetId) {
  const source = settings.instruments.find(item => item.id === sourceId);
  const target = settings.instruments.find(item => item.id === targetId);
  if (!source || !target || source === target) throw new Error('乐器资料已变化，请重新选择。');

  const sourcePartsByProject = new Map();
  for (const project of settings.projects) {
    const mappings = project.midiData;
    if (!mappings || !Object.hasOwn(mappings, sourceId)) continue;
    const sourceParts = midiParts(mappings[sourceId], source);
    const targetParts = midiParts(mappings[targetId], target);
    const targetNames = new Set(targetParts.map(part => normalizePartName(part.name)));
    const duplicate = sourceParts.find(part => targetNames.has(normalizePartName(part.name)));
    if (duplicate) {
      throw new Error(`项目“${project.name || project.id}”的两件乐器都有 MIDI 分部“${duplicate.name}”。请先解决重名分部再合并。`);
    }
    sourcePartsByProject.set(project.id, sourceParts);
    if (sourceParts.length) mappings[targetId] = [...targetParts, ...sourceParts];
    delete mappings[sourceId];
  }

  for (const task of [...pool, ...tasks]) {
    if (task.midiSource?.instrumentId === sourceId) {
      task.midiSource.instrumentId = targetId;
    }
    if (task.instrumentId !== sourceId) continue;
    const parts = sourcePartsByProject.get(task.projectId) || [];
    if (!task.midiSource) {
      const previousName = normalizePartName(task.partName || task.name || source.name);
      const matching = parts.filter(part => normalizePartName(part.name) === previousName);
      if (matching.length === 1) {
        task.midiSource = { projectId: task.projectId, instrumentId: targetId, partName: matching[0].name };
      }
    }
    updateInstrumentDerivedName(task, source.name, target.name);
    task.instrumentId = targetId;
  }
  settings.instruments = settings.instruments.filter(item => item.id !== sourceId);
  if (settings.workflow) ensureWorkflowLedger(settings, pool, tasks);
}
