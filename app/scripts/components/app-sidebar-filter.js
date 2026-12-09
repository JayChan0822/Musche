import { computed, nextTick, ref } from 'vue';
import { getTaskStatusColor } from '../utils/task-status-color.js';

const categories = [
  { key: 'status', label: '状态' },
  { key: 'musician', label: '演奏员' },
  { key: 'instrument', label: '乐器' },
];
const statusOptions = [
  { id: 'unscheduled', label: '未排期' },
  { id: 'scheduled', label: '已排' },
  { id: 'in-progress', label: '进行中' },
  { id: 'insufficient', label: '缺时' },
  { id: 'completed', label: '已完成' },
];

export const AppSidebarFilter = {
  name: 'AppSidebarFilter',
  props: {
    filters: { type: Object, required: true },
    sidebarTab: String,
    open: Boolean,
  },
  emits: ['update:open'],
  setup(props, { emit }) {
    const category = ref(categories[0]);
    const search = ref('');
    const trigger = ref(null);
    const optionsFor = key => key === 'status' ? statusOptions : props.filters.options[key];
    const visibleOptions = computed(() => {
      const options = optionsFor(category.value.key);
      const query = search.value.trim().toLowerCase();
      if (!query || category.value.key === 'status') return options;
      return options.filter(({ label }) => label.toLowerCase().includes(query));
    });
    const chips = computed(() => categories.flatMap(({ key }) =>
      optionsFor(key).filter(({ id }) => props.filters.selected[key].has(id))
        .map(option => ({ ...option, category: key }))));

    const changeCategory = (next) => {
      if (next.key === category.value.key) return;
      category.value = next;
      search.value = '';
    };
    const moveCategory = async (event, direction) => {
      const tabs = event.currentTarget;
      const index = categories.findIndex(({ key }) => key === category.value.key);
      changeCategory(categories[(index + direction + categories.length) % categories.length]);
      await nextTick();
      tabs.querySelector('[aria-selected="true"]')?.focus();
    };
    const closeOnEscape = (event) => {
      if (!props.open) return;
      event.preventDefault();
      event.stopPropagation();
      emit('update:open', false);
      trigger.value?.focus({ preventScroll: true });
    };

    return { categories, category, search, trigger, visibleOptions, chips, changeCategory, moveCategory, closeOnEscape, getTaskStatusColor };
  },
  template: `
    <div class="mb-2 px-1">
        <div class="relative flex items-center gap-3">
            <div class="custom-select-container mr-auto" @click.stop @keydown.tab.stop @keydown.esc="closeOnEscape">
                <button ref="trigger" type="button" aria-label="筛选任务池" :aria-expanded="open"
                        :aria-controls="open ? 'sidebar-filter-options' : undefined" @click="$emit('update:open', !open)"
                        class="flex items-center gap-1.5 px-2 py-1 rounded-md text-xs font-bold hover:bg-black/5 dark:hover:bg-white/10"
                        :class="filters.count ? 'text-blue-600 dark:text-blue-400 bg-blue-500/10' : 'text-gray-500 dark:text-gray-400'">
                    <i class="fa-solid fa-filter text-[10px]" aria-hidden="true"></i>
                    <span>筛选</span>
                    <span v-if="filters.count" class="tabular-nums">{{ filters.count }}</span>
                </button>
                <div v-if="open" id="sidebar-filter-options" role="group" aria-label="任务池筛选"
                     class="custom-dropdown-menu sidebar-task-filter-menu">
                    <div role="tablist" aria-label="筛选类别" class="flex gap-1 p-1 mb-1 rounded-xl bg-black/5 dark:bg-white/5"
                         @keydown.left.stop.prevent="moveCategory($event, -1)" @keydown.right.stop.prevent="moveCategory($event, 1)">
                        <button v-for="tab in categories" :key="tab.key" :id="'sidebar-filter-tab-' + tab.key"
                                type="button" role="tab" aria-controls="sidebar-filter-pane" :aria-selected="category.key === tab.key"
                                :tabindex="category.key === tab.key ? 0 : -1" @click="changeCategory(tab)"
                                class="flex-1 px-1 py-1.5 rounded-lg text-xs leading-4 font-bold whitespace-nowrap"
                                :class="category.key === tab.key ? 'bg-white dark:bg-white/15 text-blue-600 dark:text-blue-300 shadow-sm' : 'text-gray-500 dark:text-gray-400'">
                            {{ tab.label }}
                        </button>
                    </div>
                    <div id="sidebar-filter-pane" role="tabpanel" :aria-labelledby="'sidebar-filter-tab-' + category.key">
                        <input v-if="category.key !== 'status'" v-model="search" type="search" :aria-label="'搜索' + category.label"
                               :placeholder="'搜索' + category.label + '…'"
                               class="w-full px-2 py-1.5 rounded-md bg-black/5 dark:bg-white/10 text-sm outline-none focus:ring-1 focus:ring-blue-500 mb-1">
                        <div class="max-h-[170px] overflow-y-auto overscroll-y-contain custom-scrollbar">
                            <button v-for="option in visibleOptions" :key="option.id" type="button"
                                    :aria-pressed="filters.selected[category.key].has(option.id)"
                                    @click="filters.toggle(category.key, option.id)"
                                    class="w-full flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10">
                                <span v-if="category.key === 'status'" class="h-2 w-2 shrink-0 rounded-full"
                                      :style="{backgroundColor: getTaskStatusColor(option.id, sidebarTab)}"></span>
                                <span class="min-w-0 flex-1 break-words">{{ option.label }}</span>
                                <i v-if="filters.selected[category.key].has(option.id)" class="fa-solid fa-check text-xs text-blue-500" aria-hidden="true"></i>
                            </button>
                            <p v-if="!visibleOptions.length" class="px-2 py-4 text-center text-xs text-gray-500">无匹配项</p>
                        </div>
                    </div>
                    <div class="flex justify-end border-t border-black/5 dark:border-white/10">
                        <button type="button" :disabled="!filters.count" @click="filters.clear()"
                                class="px-3 py-2 text-xs font-bold text-blue-600 dark:text-blue-400 disabled:opacity-40">
                            清除全部
                        </button>
                    </div>
                </div>
            </div>
            <slot></slot>
        </div>

        <div v-if="chips.length" class="mt-1.5 flex gap-1 overflow-x-auto custom-scrollbar" aria-label="已选筛选条件">
            <button v-for="chip in chips" :key="chip.category + ':' + chip.id" type="button" :aria-label="'移除 ' + chip.label"
                    :title="'移除 ' + chip.label" @click.stop="filters.toggle(chip.category, chip.id)"
                    class="flex items-center gap-1 shrink-0 max-w-full px-2 py-1 rounded-md text-[11px] font-semibold bg-blue-500/10 text-blue-700 dark:text-blue-300 hover:bg-blue-500/20">
                <span class="truncate">{{ chip.label }}</span>
                <i class="fa-solid fa-xmark shrink-0 text-[10px]" aria-hidden="true"></i>
            </button>
        </div>
    </div>
  `,
};
