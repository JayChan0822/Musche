import { computed, reactive } from 'vue';
import { getAssigneeId, UNASSIGNED_ID } from '../utils/workflow.js';

export function createSidebarFilters({ itemPool, currentSessionId, getNameById }) {
  const selected = reactive({
    status: new Set(),
    musician: new Set(),
    instrument: new Set(),
  });
  const count = computed(() => selected.status.size + selected.musician.size + selected.instrument.size);
  const hasResourceFilters = computed(() => selected.musician.size > 0 || selected.instrument.size > 0);
  const musicianOf = item => getAssigneeId(item, 'rec') || UNASSIGNED_ID;

  const options = computed(() => {
    const musicians = new Set(selected.musician);
    const instruments = new Set(selected.instrument);
    for (const item of itemPool.value) {
      if ((item.sessionId || 'S_DEFAULT') !== currentSessionId.value) continue;
      musicians.add(musicianOf(item));
      if (item.instrumentId) instruments.add(item.instrumentId);
    }
    const resourceOptions = (ids, type) => [...ids].map(id => ({
      id,
      label: id === UNASSIGNED_ID ? '未分配演奏员' : getNameById(id, type),
    })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN', { numeric: true }));
    return { musician: resourceOptions(musicians, 'musician'), instrument: resourceOptions(instruments, 'instrument') };
  });

  function toggle(category, id) {
    const ids = selected[category];
    if (ids.has(id)) ids.delete(id);
    else ids.add(id);
  }

  function clear() {
    for (const ids of Object.values(selected)) ids.clear();
  }

  function apply(rows) {
    if (!count.value) return rows;
    const filtered = [];
    for (const row of rows) {
      const status = row.statusKey === 'full' ? 'scheduled' : row.statusKey;
      if (selected.status.size && !selected.status.has(status)) continue;
      if (!hasResourceFilters.value) {
        filtered.push(row);
        continue;
      }
      const items = row.items.filter(item =>
        (!selected.musician.size || selected.musician.has(musicianOf(item))) &&
        (!selected.instrument.size || selected.instrument.has(item.instrumentId)));
      if (items.length) {
        const partial = items.length < row.groupTrackCount;
        filtered.push(partial ? { ...row, items, isPartiallyFiltered: true } : row);
      }
    }
    return filtered;
  }

  return reactive({ selected, count, options, toggle, clear, apply });
}
