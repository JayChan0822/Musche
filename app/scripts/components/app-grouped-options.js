export const AppGroupedOptions = {
  name: 'AppGroupedOptions',
  props: {
    groups: { type: Array, required: true },
    search: { type: String, default: '' },
    placeholder: { type: String, required: true },
    expandedGroups: { type: Set, required: true },
    selectedIds: Set,
    fallbackColor: { type: String, default: '#3b82f6' },
  },
  emits: ['update:search', 'toggle-group', 'select'],
  template: `
    <div class="grouped-options">
        <div class="sticky top-0 shrink-0 bg-white/10 dark:bg-black/10 backdrop-blur-sm p-2 border-b border-black/5 dark:border-white/5 z-20">
            <input :value="search" :placeholder="placeholder" :aria-label="placeholder"
                   class="w-full bg-transparent text-base px-2 py-1 outline-none placeholder:text-black/30 dark:placeholder:text-white/30"
                   @click.stop @input="$emit('update:search', $event.target.value)">
        </div>
        <div class="grouped-options-scroll overflow-y-auto custom-scrollbar max-h-[35vh]">
            <div v-for="group in groups" :key="group.name">
                <button type="button" :aria-expanded="Boolean(search.trim()) || expandedGroups.has(group.name)"
                        @click.stop="$emit('toggle-group', group.name)"
                        class="sticky top-0 z-10 w-full px-4 py-2 text-[10px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400 bg-gray-50/95 dark:bg-[#2c2c2e]/95 border-y border-black/5 dark:border-white/10 shadow-sm flex justify-between items-center select-none">
                    <span>{{ group.name }}</span>
                    <i class="fa-solid fa-chevron-right text-[10px] opacity-50 transition-transform" aria-hidden="true"
                       :class="{'rotate-90': search.trim() || expandedGroups.has(group.name)}"></i>
                </button>
                <div v-show="search.trim() || expandedGroups.has(group.name)">
                    <button v-for="item in group.items" :key="item.id" type="button"
                            :aria-pressed="selectedIds ? selectedIds.has(item.id) : undefined"
                            :class="{'bg-blue-500/10': selectedIds?.has(item.id)}"
                            @click.stop="$emit('select', item)"
                            class="w-full min-w-0 text-left px-4 py-3 text-base border-b border-black/5 dark:border-white/5 hover:bg-black/5 dark:hover:bg-white/5 flex items-center gap-3">
                        <span class="w-3 h-3 rounded-full shrink-0" :style="{backgroundColor: item.color || fallbackColor}"></span>
                        <span class="min-w-0 flex-1 break-words">{{ item.name }}</span>
                        <i v-if="selectedIds?.has(item.id)" class="fa-solid fa-check text-sm text-blue-500" aria-hidden="true"></i>
                    </button>
                </div>
            </div>
            <div v-if="groups.length === 0" class="p-8 text-center opacity-40 text-sm">无结果</div>
        </div>
    </div>
  `,
};
