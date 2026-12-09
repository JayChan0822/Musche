import { computed, onMounted, onUnmounted, toRefs, watch } from 'vue';
import { addMinutesToTime, parseTime } from '../utils/time.js';
import { getTrackListSectionIndex } from '../utils/stable-schedule.js';
import { peekItemSplitState } from '../utils/split-state.js';

export const AppTrackListModal = {
  name: 'AppTrackListModal',
  props: {
    ctx: {
      type: Object,
      required: true,
    },
  },
  setup(props) {
    const ctx = props.ctx;
    const docked = computed(() => ctx.isDesktopApp && ctx.trackListPinned);
    const sectionFor = item => getTrackListSectionIndex(ctx.settings, item, ctx.trackListData.viewType, ctx.trackListData.schedules);
    const partFor = item => peekItemSplitState(item, ctx.trackListData.viewType);
    const recordFor = item => item.records?.[ctx.trackListData.viewType] || {};
    const trackListRows = computed(() => {
      const { schedules = [], items = [] } = ctx.trackListData || {};
      const sections = new Map(schedules.map((schedule, index) => [index, { schedule, items: [] }]));
      for (const item of items) {
        const index = sectionFor(item);
        if (!sections.has(index)) sections.set(index, { schedule: null, items: [] });
        sections.get(index).items.push(item);
      }
      return [...sections].sort(([a], [b]) => a - b).flatMap(([sectionIndex, section]) => [
        { key: 'section-' + sectionIndex, sectionIndex, schedule: section.schedule, item: null },
        ...section.items.map(item => ({ key: 'track-' + item.id, item })),
      ]);
    });
    const sectionTimeRange = schedule => {
      const end = addMinutesToTime(schedule.startTime, Math.round(parseTime(schedule.estDuration) / 60));
      return `${schedule.startTime}–${end}`;
    };
    const beginTrackListInteraction = () => { ctx.trackListInteracting = true; };
    const endTrackListInteraction = () => { ctx.trackListInteracting = false; };
    watch(() => [ctx.currentSessionId, ctx.scheduledTasks || []], ([sessionId, tasks]) => {
      const active = ctx.trackListData?.taskRef;
      if (!docked.value || !ctx.showTrackList || !active) return;
      if (!tasks.some(task => task.scheduleId === active.scheduleId && (task.sessionId || 'S_DEFAULT') === sessionId)) {
        ctx.showTrackList = false;
      }
    });
    onMounted(() => {
      if (!ctx.isDesktopApp) return;
      window.addEventListener('pointerup', endTrackListInteraction, true);
      window.addEventListener('pointercancel', endTrackListInteraction, true);
      window.addEventListener('blur', endTrackListInteraction);
    });
    onUnmounted(() => {
      if (!ctx.isDesktopApp) return;
      window.removeEventListener('pointerup', endTrackListInteraction, true);
      window.removeEventListener('pointercancel', endTrackListInteraction, true);
      window.removeEventListener('blur', endTrackListInteraction);
      endTrackListInteraction();
    });
    return { ...toRefs(ctx), docked, beginTrackListInteraction, trackListRows, sectionTimeRange, sectionFor, partFor, recordFor };
  },
  template: `
<Teleport to="#desktop-track-list-slot" :disabled="!docked">
<div v-if="showTrackList" :class="docked ? 'desktop-track-list-dock' : 'modal-overlay'" @click.self="!docked && (showTrackList=false)">
    <div class="track-list-modal flex flex-col p-0 overflow-hidden"
         :class="docked ? 'desktop-track-list-panel' : 'modal-window w-[450px] max-w-[90vw] max-h-[80vh] animate-[fadeIn_0.1s]'"
         :role="docked ? 'region' : 'dialog'" :aria-modal="docked ? undefined : 'true'" aria-label="TrackList"
         @pointerdown.capture="docked && beginTrackListInteraction()">

        <div class="track-list-header p-5 bg-white/50 dark:bg-black/20 backdrop-blur border-b border-glass-border dark:border-glass-borderDark flex justify-between items-center shrink-0 gap-4">

            <div class="track-list-heading flex items-center gap-3 min-w-0">
                <h3 class="font-bold text-lg truncate" :title="trackListData.name">
                    {{ trackListData.name }}
                </h3>
                <span v-if="docked && trackListData.stage" class="text-[10px] font-semibold tracking-wide opacity-60">
                    {{ trackListData.stage === 'edit' ? 'EDIT' : 'REC' }}
                </span>

                <button @click="openRecInfoModal"
                        class="w-7 h-7 rounded-full bg-blue-500/10 hover:bg-blue-500 text-blue-600 hover:text-white flex items-center justify-center transition shadow-sm group shrink-0"
                        :title="(trackListData.stage ? trackListData.stage === 'edit' : sidebarTab === 'project') ? '填写编辑信息 (Editing Info)' : '填写录音信息 (Recording Info)'">
                    <i class="fa-solid fa-clipboard-user text-xs"></i>
                </button>
            </div>

            <div class="track-list-tools flex items-center gap-2 shrink-0">
                <div class="track-list-search relative group mr-2">
                    <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-[10px] text-gray-400 group-focus-within:text-[#007aff] transition-colors pointer-events-none"></i>
                    <input
                            v-model="trackListSearchQuery"
                            @input="handleTrackListSearchAction(false)"
                            @keydown.enter.prevent="handleTrackListSearchAction(true)"
                            type="text"
                            placeholder="Search..."
                            class="track-list-search-input glass-input h-8 pr-2 text-xs w-24 focus:w-40 transition-all duration-300 rounded-full bg-black/5 dark:bg-white/10 border-transparent focus:bg-white dark:focus:bg-black/40 placeholder:text-gray-400"
                    >
                </div>
                <button @click="autoDistributeSections"
                        class="w-8 h-8 flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/10 rounded-full transition group"
                        title="根据日程时长自动分配曲目 (Auto Distribute)">
                    <i class="fa-solid fa-wand-magic-sparkles text-xs opacity-50 group-hover:opacity-100 group-hover:text-purple-500 transition-all"></i>
                </button>
                <button @click="sortTrackList"
                        class="w-8 h-8 flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/10 rounded-full transition group"
                        title="按时间排序">
                    <i class="fa-solid fa-arrow-down-short-wide text-xs opacity-50 group-hover:opacity-100 group-hover:text-[#007aff] transition-all"></i>
                </button>

                <button v-if="isDesktopApp" type="button" @click="trackListPinned = !trackListPinned"
                        class="w-8 h-8 flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/10 rounded-full transition"
                        :aria-label="docked ? '改为弹窗' : '固定到右侧'"
                        :aria-pressed="Boolean(docked)" :title="docked ? '改为弹窗' : '固定到右侧'">
                    <i class="fa-solid fa-thumbtack text-xs" aria-hidden="true" :class="docked ? 'text-blue-500' : 'opacity-50'"></i>
                </button>
                <button @click="showTrackList=false"
                        aria-label="关闭 TrackList"
                        class="w-8 h-8 flex items-center justify-center hover:bg-black/10 dark:hover:bg-white/10 rounded-full transition">
                    ✕
                </button>
            </div>
        </div>

        <div ref="trackListContainerRef" class="p-3 overflow-y-auto flex-1 min-h-[100px] relative">
            <TransitionGroup name="list" tag="div" class="space-y-1 relative">
                <template v-for="{ key, item, schedule, sectionIndex } in trackListRows" :key="key">

                    <div v-if="!item"
                         :id="'sec-divider-' + sectionIndex"
                         class="py-3 flex items-center gap-3 select-none group/divider transition-opacity duration-0"
                         :class="{ 'opacity-0': draggingSectionIndex === sectionIndex }">

                        <div class="h-px bg-black/10 dark:bg-white/10 flex-1 group-hover/divider:bg-[#007aff]/50 transition-colors"></div>

                        <div class="px-3 py-1.5 rounded-full bg-black/5 dark:bg-white/10 border border-black/5 dark:border-white/5 flex items-center gap-2 text-[10px] font-bold transition-all shadow-sm touch-none"
                             :class="!schedule || sectionIndex <= 0
                    ? 'cursor-default opacity-80'
                    : 'cursor-ns-resize opacity-60 group-hover/divider:opacity-100 group-hover/divider:text-[#007aff] group-hover/divider:bg-[#007aff]/10'"
                             @mousedown="schedule && sectionIndex > 0 && startDividerDrag($event, sectionIndex)"
                             @touchstart.prevent.stop="schedule && sectionIndex > 0 && startDividerDrag($event, sectionIndex)">

                            <i v-if="schedule && sectionIndex > 0" class="fa-solid fa-grip-lines-vertical mr-1 opacity-50"></i>

                            <i class="fa-regular fa-calendar"></i>

                            <span>
                                {{ schedule ? schedule.date.split('-').slice(1).join('/') : (sectionIndex < 0 ? '待排期' : 'Session ' + (sectionIndex + 1)) }}
                                <span v-if="schedule" class="opacity-50 ml-1 font-mono">{{ sectionTimeRange(schedule) }}</span>
                            </span>
                        </div>
                        <div class="h-px bg-black/10 dark:bg-white/10 flex-1 group-hover/divider:bg-[#007aff]/50 transition-colors"></div>
                    </div>

                    <div v-else :id="'track-item-' + item.id"
                         class="track-card p-2.5 rounded-lg border border-transparent hover:border-white/10 transition-colors relative flex flex-col gap-2 mb-2 group transition-all duration-300"
                         :class="[
                             sectionFor(item) === trackListData.currentSectionIndex
                                 ? 'bg-black/5 dark:bg-white/10'
                                 : 'bg-black/[0.02] dark:bg-white/[0.02] opacity-60 hover:opacity-100',
                             item.isSkipped ? '!opacity-50 grayscale' : ''
                         ]"
                         @mousedown="startTrackDrag($event, item)"
                         @touchstart="startTrackDrag($event, item)"
                         @contextmenu.prevent
                    >

                        <label class="absolute top-2 right-[60px] h-4 flex items-center justify-center z-20 cursor-pointer transition-opacity duration-200 sm:opacity-0 sm:group-hover:opacity-100"
                               :class="{'!opacity-100': item.isSkipped}"
                               @click.stop
                               title="跳过/恢复 (Skip)">

                            <div class="relative w-8 h-4 rounded-full transition-colors duration-200 border border-black/10 dark:border-white/10"
                                 :class="item.isSkipped ? 'bg-red-500 border-red-500' : 'bg-black/5 dark:bg-white/5 hover:bg-black/10'">

                                <input type="checkbox"
                                       v-model="item.isSkipped"
                                       class="hidden"
                                       @change="pushHistory()">

                                <div class="absolute top-0.45 left-0.5 w-3 h-3 bg-white rounded-full shadow-sm transition-transform duration-200"
                                     :class="item.isSkipped ? 'translate-x-4' : 'translate-x-0'"></div>
                            </div>
                        </label>

                        <button @click.stop="deleteTrackFromList(item)"
                                class="absolute top-1 right-1 w-6 h-6 flex items-center justify-center rounded-md text-gray-400/50 hover:text-white hover:bg-red-500 transition-all z-20 cursor-pointer sm:opacity-0 sm:group-hover:opacity-100"
                                :class="{'!opacity-100': item.isSkipped}"> <i class="fa-solid fa-trash-can text-[10px]"></i>
                        </button>

                        <button v-if="!item.isSkipped && partFor(item).musicDuration && partFor(item).musicDuration !== '00:00'"
                                @click.stop="openSplitSlider(item)"
                                title="拆分任务：录了一半，剩下的下次录"
                                class="absolute top-1 right-8 w-6 h-6 flex items-center justify-center rounded-md text-gray-400/50 hover:text-orange-500 hover:bg-orange-500/10 transition-all z-20 cursor-pointer sm:opacity-0 sm:group-hover:opacity-100">
                            <i class="fa-solid fa-scissors text-[10px]"></i>
                        </button>

                        <div class="flex items-center gap-3 overflow-hidden flex-1">
                            <div class="w-2.5 h-2.5 rounded-full shadow-sm shrink-0 mt-0.5"
                                 :style="{backgroundColor: trackListData.viewType === 'project' ? getGroupColor(item, 'instrumentId', true) : getGroupColor(item, 'projectId', true)}">
                            </div>

                            <div class="flex flex-col min-w-0 w-full">

                                <span class="text-xs font-bold leading-tight flex items-center gap-1.5 min-w-0"
                                      :class="{'line-through decoration-black/50 dark:decoration-white/50': item.isSkipped}">

                                    <span class="truncate">
                                        {{
                                            (trackListData.viewType || sidebarTab) === 'instrument'
                                                    ? getNameById(item.musicianId, 'musician')
                                                    : (item.instrumentId ? getNameById(item.instrumentId, 'instrument') : (item.name || '未选择'))
                                        }}
                                    </span>

                                    <span v-if="partFor(item).splitTag"
                                          class="split-part-badge" :title="'已拆分 · ' + partFor(item).splitTag">
                                        <span aria-hidden="true">✂︎</span>
                                        {{ partFor(item).splitTag }}
                                    </span>

                                    <span v-if="item.orchestration && !isPercussionGroup(item) && !isStringGroup(item)"
                                          class="text-[10px] font-mono font-bold bg-yellow-500/10 text-yellow-600 dark:text-yellow-400 px-1.5 py-0.5 rounded border border-yellow-500/20 shrink-0 ml-1 select-none max-w-[200px] whitespace-normal text-left leading-tight">
                                        {{ item.orchestration }}
                                    </span>

                                    <span v-if="item.isSkipped"
                                          class="text-[9px] px-1 py-0.5 rounded-sm font-mono font-bold uppercase tracking-wider shrink-0 bg-black/10 dark:bg-white/20 text-black dark:text-white no-underline inline-block">
                                        SKIP
                                    </span>
                                </span>

                                <div class="flex items-center justify-between mt-0.5 min-w-0">

    <span class="text-[10px] opacity-50 truncate">
        <template v-if="(trackListData.viewType || sidebarTab) === 'project'">
            {{ getNameById(item.musicianId, 'musician') }}
        </template>

        <template v-else>
            {{ getNameById(item.projectId, 'project') }}
        </template>
    </span>

                                    <span v-if="partFor(item).musicDuration && partFor(item).musicDuration !== '00:00'"
                                          class="text-[10px] font-mono font-bold text-gray-500 dark:text-gray-400 opacity-60 shrink-0 ml-2">
        {{ partFor(item).musicDuration }}
    </span>
                                </div>
                            </div>
                        </div>

                        <div class="track-time-row flex items-center gap-2 bg-white/50 dark:bg-black/20 rounded-md p-1.5 border border-black/5 dark:border-white/5 transition-opacity duration-200"
                             :class="{'opacity-20 pointer-events-none select-none': item.isSkipped}">

                            <div class="track-time-field flex items-center gap-1 flex-1">
                                <input type="time" aria-label="开始时间"
                                       :value="recordFor(item).recStart || ''"
                                       @change="updateTrackTime(item, 'recStart', $event.target.value)"
                                       class="glass-input flex-1 h-7 text-xs text-center font-mono bg-white/60 dark:bg-black/30 focus:bg-white dark:focus:bg-black/50 rounded-md transition-colors p-0 cursor-text">

                                <button @click="setTrackNow(item, 'start')" title="设为当前时间"
                                        class="h-7 w-7 rounded-md bg-black/5 dark:bg-white/10 border border-black/5 dark:border-white/5 hover:bg-[#007aff] hover:border-[#007aff] hover:text-white flex items-center justify-center transition shrink-0 group/btn">
                                    <i class="fa-solid fa-clock text-[10px] opacity-60 group-hover/btn:opacity-100"></i>
                                </button>
                            </div>

                            <button @click="setTrackBreak(item)"
                                    class="h-6 min-w-[20px] px-1 flex items-center justify-center rounded cursor-pointer transition hover:bg-black/5 dark:hover:bg-white/10 group/break"
                                    :title="recordFor(item).breakMinutes > 0 ? \`已扣除 \${recordFor(item).breakMinutes} 分钟休息\` : '设置休息时间'">

                                <div v-if="recordFor(item).breakMinutes > 0"
                                     class="flex items-center gap-0.5 text-[9px] font-bold text-orange-500">
                                    <span>-{{ recordFor(item).breakMinutes }}m</span>
                                </div>

                                <span v-else
                                      class="text-[10px] opacity-20 font-bold group-hover/break:opacity-100 group-hover/break:text-[#007aff] transition-all">-</span>
                            </button>

                            <div class="track-time-field flex items-center gap-1 flex-1">
                                <input type="time" aria-label="结束时间"
                                       :value="recordFor(item).recEnd || ''"
                                       @change="updateTrackTime(item, 'recEnd', $event.target.value)"
                                       class="glass-input flex-1 h-7 text-xs text-center font-mono bg-white/60 dark:bg-black/30 focus:bg-white dark:focus:bg-black/50 rounded-md transition-colors p-0 cursor-text">

                                <button @click="setTrackNow(item, 'end')" title="设为当前时间"
                                        class="h-7 w-7 rounded-md bg-black/5 dark:bg-white/10 border border-black/5 dark:border-white/5 hover:bg-[#007aff] hover:border-[#007aff] hover:text-white flex items-center justify-center transition shrink-0 group/btn">
                                    <i class="fa-solid fa-clock text-[10px] opacity-60 group-hover/btn:opacity-100"></i>
                                </button>
                            </div>

                            <button @click="clearTrackTime(item)"
                                    :disabled="!recordFor(item).workLogId && !recordFor(item).recStart && !recordFor(item).recEnd"
                                    title="作废当前记录（可撤销）"
                                    class="w-7 h-7 ml-1 flex items-center justify-center rounded-md transition shrink-0"
                                    :class="(!recordFor(item).recStart && !recordFor(item).recEnd) ? 'opacity-20 cursor-default text-gray-400' : 'text-gray-400 hover:text-red-500 hover:bg-red-500/10 cursor-pointer'">
                                <i class="fa-solid fa-eraser text-xs"></i>
                            </button>

                            <div class="w-px h-5 bg-black/10 dark:bg-white/10 mx-1"></div>

                            <div class="flex flex-col items-end min-w-[50px] leading-none gap-1">
                                <input :value="recordFor(item).actualDuration || ''" @change="updateTrackTime(item, 'actualDuration', $event.target.value)" aria-label="本次实际耗时" placeholder="00:00:00" class="w-20 bg-transparent outline-none focus:ring-1 focus:ring-blue-500 text-right font-mono text-xs font-bold text-indigo-500">

                                <div class="flex items-center gap-1" title="效率比值">
                                    <span class="text-[8px] opacity-40 uppercase">EFF</span>
                                    <span class="font-mono text-[10px] font-bold"
                                          :class="calculateSingleRatio(item) > item.ratio ? 'text-red-500' : 'text-green-500'">
                                        x{{ calculateSingleRatio(item) }}
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>
                </template>

            </TransitionGroup>
        </div>

        <div class="p-4 border-t border-glass-border dark:border-glass-borderDark bg-gray-50/50 dark:bg-white/5 shrink-0 flex justify-between items-center">

            <button @click="deleteCurrentSchedule" aria-label="删除日程块"
                    class="px-4 py-2 rounded-lg bg-red-500/10 hover:bg-red-500 text-red-600 hover:text-white border border-red-500/20 transition text-xs font-bold flex items-center gap-2 shadow-sm">
                <i class="fa-solid fa-trash-can"></i> DELETE
            </button>
        </div>
    </div>
</div>
</Teleport>
  `,
};
