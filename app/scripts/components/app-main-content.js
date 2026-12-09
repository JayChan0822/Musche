import { useDesktopSpringTransition, pageSpringSpec } from '../utils/desktop-spring-transition.js';
import { AppMobileCalendar } from './app-mobile-calendar.js';
import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, toRefs, watch } from 'vue';
import { lunarLabel } from '../utils/mobile-calendar-dates.js';
import { parseTime } from '../utils/time.js';
import { getScheduleSplitPoint } from '../utils/schedule-split-point.js';

export const AppMainContent = {
  name: 'AppMainContent',
  components: { AppMobileCalendar },
  props: {
    ctx: {
      type: Object,
      required: true,
    },
  },
  setup(props) {
    const calendarLabel = ref('');
    const splitPreview = shallowRef(null);
    let splitModifierHeld = false;
    let splitHover = null;
    const canSplitSchedule = task => !task.isCalendarEvent && !props.ctx.isTaskGhost(task)
      && Boolean(getScheduleSplitPoint(task.startTime, parseTime(task.estDuration), 0));
    const refreshSplitPreview = () => {
      if (splitModifierHeld && splitHover && !props.ctx.resizing && props.ctx.currentView === 'week') {
        const { card, task, clientX, clientY } = splitHover;
        const target = card.ownerDocument.elementFromPoint(clientX, clientY);
        if (card.contains(target) && !target.closest('.resize-handle') && canSplitSchedule(task)) {
          const seconds = parseTime(task.estDuration);
          const offset = (clientY - card.getBoundingClientRect().top) / props.ctx.pxPerMin;
          const point = getScheduleSplitPoint(task.startTime, seconds, offset);
          if (point) {
            const top = `${(point.offsetMinutes * 60 / seconds) * 100}%`;
            if (splitPreview.value?.task !== task || splitPreview.value.time !== point.time || splitPreview.value.top !== top) {
              splitPreview.value = { task, time: point.time, top };
            }
            return;
          }
        }
      }
      splitPreview.value = null;
    };
    const updateScheduleSplitModifier = (event) => {
      splitModifierHeld = event.metaKey || event.ctrlKey;
      refreshSplitPreview();
    };
    const trackSplitHover = (event, task) => {
      if (event.pointerType === 'touch') return;
      splitHover = { card: event.currentTarget, task, clientX: event.clientX, clientY: event.clientY };
      updateScheduleSplitModifier(event);
    };
    const clearSplitHover = () => {
      splitHover = null;
      splitPreview.value = null;
    };
    const resetScheduleSplitModifier = () => {
      splitModifierHeld = false;
      clearSplitHover();
    };
    const activateWeekTask = (event, task) => {
      props.ctx.handleTaskDblClick(event, task);
      clearSplitHover();
    };
    watch(() => [props.ctx.currentView, props.ctx.slotHeight, props.ctx.resizing], refreshSplitPreview, { flush: 'post' });
    onMounted(() => {
      window.addEventListener('keydown', updateScheduleSplitModifier, true);
      window.addEventListener('keyup', updateScheduleSplitModifier, true);
      window.addEventListener('blur', resetScheduleSplitModifier);
    });
    onBeforeUnmount(() => {
      window.removeEventListener('keydown', updateScheduleSplitModifier, true);
      window.removeEventListener('keyup', updateScheduleSplitModifier, true);
      window.removeEventListener('blur', resetScheduleSplitModifier);
    });
    const calendarMotion = useDesktopSpringTransition(element => ({
      exit: 1,
      transform: position => `scale(${1 + (element.classList.contains('calendar-month-view') ? .03 : -.03) * position})`,
    }));
    const weekMotion = useDesktopSpringTransition(() => pageSpringSpec(props.ctx.weekTransitionName));
    const monthMotion = useDesktopSpringTransition(() => pageSpringSpec(props.ctx.dateTransitionName));
    const leaveWeek = (element) => {
      element.inert = true;
      props.ctx.onBeforeLeave(element);
    };
    const leaveMonth = (element) => { element.inert = true; };
    const prepareCalendarView = () => {
      if (props.ctx.currentView === 'month' && props.ctx.monthViewMode === 'scrolled') {
        nextTick(() => props.ctx.scrollToMonthDate(props.ctx.viewDate));
      }
    };
    watch(() => [props.ctx.weekContainer, props.ctx.timeSlots], ([week], _, onCleanup) => {
      const header = week?.querySelector('[data-week-ruler-heading]');
      if (!header) return;
      const observer = new IntersectionObserver(entries => {
        for (const { target, boundingClientRect, rootBounds } of entries) {
          target.toggleAttribute('data-covered', Boolean(rootBounds && boundingClientRect.top < rootBounds.top));
        }
      }, { root: week, rootMargin: `-${header.offsetHeight}px 0px 0px`, threshold: [0, 1] });
      week.querySelectorAll('[data-week-time-label]').forEach(label => observer.observe(label));
      onCleanup(() => observer.disconnect());
    }, { flush: 'post' });
    let monthDrag = null;
    const resetMonthDrag = () => {
      if (!monthDrag) return;
      const { scroller } = monthDrag;
      scroller.draggable = false;
      scroller.ownerDocument.defaultView.removeEventListener('mouseup', cancelPendingMonthDrag, true);
      monthDrag = null;
    };
    const cancelPendingMonthDrag = () => { if (!monthDrag?.started) resetMonthDrag(); };
    const prepareMonthDrag = (event, task) => {
      if (event.button !== 0) return;
      resetMonthDrag();
      const card = event.currentTarget;
      const scroller = card.closest('[data-calendar-scroller]');
      // 原生拖动由月历外层承载，切月卸载原卡片后仍可继续拖动。
      monthDrag = { card, task, scroller, started: false };
      scroller.draggable = true;
      scroller.ownerDocument.defaultView.addEventListener('mouseup', cancelPendingMonthDrag, true);
    };
    const startMonthDrag = (event) => {
      if (event.target !== monthDrag?.scroller) return;
      monthDrag.started = true;
      props.ctx.dragStart(event, monthDrag.task, 'schedule', monthDrag.card);
    };
    const endMonthDrag = (event) => {
      if (event.target !== monthDrag?.scroller) return;
      props.ctx.handleDragEnd(event, monthDrag.card);
      resetMonthDrag();
    };
    onBeforeUnmount(resetMonthDrag);
    return { ...toRefs(props.ctx), prepareCalendarView, calendarLabel, lunarLabel, calendarMotion, weekMotion, monthMotion, leaveWeek, leaveMonth,
      prepareMonthDrag, startMonthDrag, endMonthDrag, splitPreview, trackSplitHover, clearSplitHover, refreshSplitPreview,
      activateWeekTask, canSplitSchedule };
  },
  template: `
            <main id="main-content"
                  v-show="!isMobile || mobileTab==='schedule'"
                  class="flex-1 min-w-0 flex flex-col relative bg-white/30 dark:bg-[#1e1e1e]/60 backdrop-blur-md"
                  :class="isMobile ? 'w-full absolute inset-0 z-30' : ''"
                  @touchstart="onMainTouchStart"
                  @touchend="onMainTouchEnd"

                  @mousedown="onMainMouseDown"
                  @mouseup="onMainMouseUp"
                  @mouseleave="isMouseViewDrag = false"
                  @wheel="onMainWheel">
                <div class="flex items-center justify-between pr-4 shrink-0 z-50 relative">
                    <button @click="toggleSidebar"
                            class="hidden sm:flex w-14 h-14 rounded-full bg-black/5 dark:bg-white/10 hover:bg-black/10 dark:hover:bg-white/20 items-center justify-center transition text-gray-500 hover:text-[#007aff] ml-4 shrink-0"
                            :title="isSidebarOpen ? '收起侧边栏' : '展开侧边栏'">
                        <i class="fa-solid text-lg transition-transform duration-300"
                           :class="isSidebarOpen ? 'fa-outdent' : 'fa-indent'"></i>
                    </button>
                    <div class="mobile-header-nav flex-1 !ml-2">
                        <button @click="isMobile ? $refs.mobileCalendar?.navigate(-1) : changeDate(-1)"
                                class="w-12 h-10 flex items-center justify-center text-xl text-[#007aff] active:opacity-50">
                            <i class="fa-solid fa-chevron-left"></i>
                        </button>

                        <button @click="isMobile ? $refs.mobileCalendar?.jumpToday() : jumpToToday()"
                                class="flex-1 flex flex-col items-center justify-center leading-none">
                            <span class="text-xs opacity-50 font-bold uppercase mb-0.5">{{ isToday(formatDate(viewDate)) ? 'Today' : 'Date'
                                }}</span>
                            <span class="text-base font-bold">{{ isMobile && calendarLabel ? calendarLabel : currentDateLabel }}</span>
                        </button>

                        <button @click="isMobile ? $refs.mobileCalendar?.navigate(1) : changeDate(1)"
                                class="w-12 h-10 flex items-center justify-center text-xl text-[#007aff] active:opacity-50">
                            <i class="fa-solid fa-chevron-right"></i>
                        </button>
                    </div>

                    <button v-if="isMobile" aria-label="切换日历视图" @click="$refs.mobileCalendar?.toggleMenu()"
                            class="w-10 h-10 rounded-full bg-black/5 dark:bg-white/10 flex items-center justify-center text-[#007aff] shrink-0">
                        <i class="fa-solid fa-calendar-days"></i>
                    </button>
                    <!-- 视图切换 / 排布切换：手机端已有「点日期开日视图」，两个按钮只留给桌面端 -->
                    <button id="tour-view-switch"
                            v-if="!isMobile"
                            @click="switchView(currentView === 'week' ? 'month' : 'week')"
                            class="ml-2 w-14 h-14 rounded-full bg-black/5 dark:bg-white/10 flex items-center justify-center active:bg-[#007aff] active:text-white transition shrink-0">
                        <i class="fa-solid" :class="currentView==='week'?'fa-calendar-week':'fa-calendar-days'"></i>
                    </button>

                    <button v-if="!isMobile"
                            @click="cycleDayWidth"
                            :aria-label="currentView === 'week' ? (dayColWidth >= 100 ? '收起日列' : '展开日列') : '切换月历排布'"
                            :title="currentView === 'week' ? (dayColWidth >= 100 ? '收起日列' : '展开日列') : '切换月历排布'"
                            class="ml-4 w-14 h-14 rounded-full bg-black/5 dark:bg-white/10 flex items-center justify-center active:bg-[#007aff] active:text-white transition shrink-0">
                        <i class="fa-solid" :class="widthIcon"></i>
                    </button>
                </div>

                <div class="flex-1 relative isolate w-full overflow-hidden flex flex-col">

                    <app-mobile-calendar v-if="isMobile" ref="mobileCalendar" :ctx="$props.ctx" @label="calendarLabel = $event"></app-mobile-calendar>
                    <Transition v-else name="calendar-zoom" v-bind="calendarMotion"
                                @before-enter="prepareCalendarView">

                        <div v-if="currentView === 'week'"
                             key="view-week"
                             class="calendar-week-view w-full h-full flex flex-col overflow-y-auto relative no-scrollbar overscroll-none"

                             :class="{ 'touch-pan-y': dayColWidth < 60, 'is-zooming-now': isZooming }"

                             :ref="(el) => { weekContainer = el; }"
                             :style="{ '--slot-height': slotHeight + 'px', overflowAnchor: 'none' }"
                             @scroll.passive="refreshSplitPreview"
                             @click="clearSelection">
                            <!-- 时间列 + 任务格区 -->
                            <div class="flex min-w-full shrink-0" :ref="(el) => { weekGridWrapper = el; }">
                                <!-- 时间列：sticky left-0，切周 slide 动画时不随内容位移 -->
                                <div data-week-ruler class="shrink-0 sticky left-0 z-[800] bg-white/95 dark:bg-[#1c1c1e]/95 backdrop-blur-xl border-r border-glass-border dark:border-glass-borderDark shadow-sm"
                                     style="width: var(--time-col-width)">
                                    <div data-week-ruler-heading class="sticky top-0 z-10 box-content h-16 bg-white dark:bg-[#1c1c1e] border-b border-glass-border dark:border-glass-borderDark"></div>
                                    <div v-for="t in timeSlots" :key="t" class="time-label-slot">
                                        <span v-if="t.endsWith('00')" data-week-time-label>{{ t }}</span>
                                    </div>
                                    <div class="time-label-slot absolute top-full left-0 right-0">
                                        <span data-week-time-label>{{ settings.endHour === 24 ? '00:00' : settings.endHour + ':00' }}</span>
                                    </div>
                                </div>

                                <!-- 任务格容器：relative 让 leave 元素 absolute 锚定在时间列右侧 -->
                                <div class="relative flex-1 min-w-0">
                                    <Transition :name="weekTransitionName" v-bind="weekMotion"
                                                @before-leave="leaveWeek"
                                                @after-leave="onAfterLeave">
                                        <div :key="currentWeekDays[0].dateStr" data-week-page>
                                            <div data-week-scroll-header class="sticky top-0 z-[700] flex bg-white/95 dark:bg-[#1c1c1e]/95 backdrop-blur-xl border-b border-glass-border dark:border-glass-borderDark shadow-sm">
                                                <div v-for="day in currentWeekDays" :key="'weekday-' + day.dateStr" :data-week-header="day.dateStr"
                                                     class="week-day-column h-16 flex-1 flex flex-col items-center justify-center border-r border-glass-border dark:border-glass-borderDark cursor-pointer transition-colors hover:bg-gray-50 dark:hover:bg-white/5"
                                                     :style="{ minWidth: dayColWidth + 'px' }"
                                                     @dblclick="switchView('month')"
                                                     @touchend="handleHeaderDoubleTap($event)"
                                                     title="双击返回月视图">
                                                    <span class="text-xs uppercase font-bold opacity-60 mb-0.5">{{ day.weekday }}</span>
                                                    <div class="w-8 h-8 flex items-center justify-center rounded-full text-base font-bold"
                                                         :class="isToday(day.dateStr) ? 'bg-[#ff3b30] text-white' : 'opacity-90'">{{ day.dateShort.split('/')[1] }}</div>
                                                    <span :data-week-lunar="day.dateStr" class="text-[10px] leading-3 opacity-50 whitespace-nowrap">{{ lunarLabel(day.dateStr) }}</span>
                                                </div>
                                            </div>
                                            <div class="flex">
                                            <div v-for="day in currentWeekDays" :key="day.dateStr"
                                                 class="week-day-column flex-1 border-r border-glass-border dark:border-glass-borderDark flex flex-col relative"
                                                 :style="{ minWidth: dayColWidth + 'px' }"
                                                 :data-date-str="day.dateStr">
                                                <div class="relative" data-week-grid>
                                                <div v-for="t in timeSlots" :key="t"
                                                     class="grid-slot droppable-slot"
                                                     :data-time="t"
                                                     @dragenter="dragEnterSlot" @dragleave="dragLeaveSlot"
                                                     @dragover.prevent
                                                     @drop="dropToSchedule($event, day.dateStr)"></div>

                                                <div v-for="task in (tasksByDateMap[day.dateStr] || [])"
                                                     :key="task.scheduleId"
                                                     class="task-block group"
                                                     @mousedown="initPreciseScheduleMove($event, task)"
                                                     :data-schedule-split-preview="splitPreview?.task === task ? '' : null"
                                                     :title="getBlockTitle(task) + ' · ' + task.startTime + ' · 时长 ' + task.estDuration + (hasScheduleSplit(task) ? ' · 包含拆分曲目' : '') + (canSplitSchedule(task) ? ' · ⌘ Command + 双击拆分' : '') + ' · 格内拖动：15 分钟吸附；按住 ⌘ Command 可按 1 分钟微调'"
                                                     :draggable="!isMobile"
                                                     @pointerenter="trackSplitHover($event, task)"
                                                     @pointermove="trackSplitHover($event, task)"
                                                     @pointerleave="clearSplitHover"
                                                     @dragstart.stop="clearSplitHover(); dragStart($event, task, 'schedule')"
                                                     @dragend="handleDragEnd"

                                                     @touchstart.stop="handleTouchStart($event, task, day.dateStr)"
                                                     @touchmove="handleTouchMove"
                                                     @touchend.stop="handleTouchEnd"

                                                     @dblclick.stop="activateWeekTask($event, task)"

                                                     @dragover.prevent
                                                     @drop.stop="dropToSchedule($event, day.dateStr)"

                                                     :class="{
                                                       'is-selected': selectedTaskId === task.scheduleId && !isTaskGhost(task),
                                                       'is-overlapping': getOverlapCount(task) > 0,
                                                       'is-flashing': flashingTaskId === task.scheduleId,
                                                       'is-ghost': isTaskGhost(task)
                                                     }"
                                                     :style="getTaskStyle(task)"
                                                     @click.stop="selectTask(task, 'schedule')">

                                                    <div class="schedule-block-content pointer-events-none">
                                                        <strong class="schedule-block-title">{{ getBlockTitle(task) }}</strong>
                                                        <div class="schedule-block-meta">
                                                            <span data-schedule-start class="schedule-block-start">{{task.startTime}}</span>
                                                            <span class="schedule-block-duration">{{ getDisplayedScheduleDuration(task) }}</span>
                                                        </div>
                                                    </div>
                                                    <div class="resize-handle"
                                                         title="拖动调整时长：15 分钟吸附；按住 ⌘ Command 可按 1 分钟微调"
                                                         @mousedown.stop="initResize($event, task)"></div>
                                                    <div v-if="hasScheduleSplit(task) || hasRecordingInfo(task)" class="schedule-block-markers">
                                                        <span v-if="hasScheduleSplit(task)" role="img" aria-label="包含拆分曲目">✂︎</span>
                                                        <i v-if="hasRecordingInfo(task)" class="fa-solid fa-circle-info" aria-hidden="true"></i>
                                                    </div>
                                                    <div v-if="splitPreview?.task === task" class="schedule-split-preview" aria-hidden="true">
                                                        <div class="schedule-split-guide" :style="{ top: splitPreview.top }">
                                                            <span>{{ splitPreview.time }}</span>
                                                        </div>
                                                    </div>
                                                    <div v-if="isMobile" class="mobile-resize-handle"
                                                         @touchstart.stop.prevent="initMobileResize($event, task)">
                                                        <div class="mobile-resize-bar"></div>
                                                    </div>
                                                </div>

                                            </div>
                                        </div>
                                            </div>
                                        </div>
                                </Transition>
                                </div>
                            </div>
                        </div>

                        <div v-else-if="currentView === 'month'"
                             key="view-month"
                             data-calendar-scroller
                             class="calendar-month-view w-full h-full overflow-y-auto overflow-x-hidden relative scroll-pt-[34px]"
                             @scroll.passive="handleInfiniteScroll"
                             @dragstart="startMonthDrag" @dragover.prevent @dragend="endMonthDrag"
                             @click="clearSelection">

                            <Transition :name="dateTransitionName" v-bind="monthMotion" @before-leave="leaveMonth" v-if="monthViewMode === 'paged'">
                                <div :key="viewDate.getFullYear() + '-' + viewDate.getMonth()" data-month-page
                                     class="w-full min-h-full"
                                     :class="isMobile ? 'p-2 pb-24' : 'p-4'">

                                    <div class="grid grid-cols-7 border-t border-l border-glass-border dark:border-glass-borderDark bg-white/50 dark:bg-[#1e1e1e]/50 rounded-xl overflow-hidden shadow-liquid"
                                         :class="isMobile ? 'w-full min-h-[50vh]' : ''">

                                        <div v-for="w in ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']"
                                             class="p-3 text-right text-xs uppercase font-bold opacity-40 border-b border-r border-glass-border dark:border-glass-borderDark bg-black/5 dark:bg-white/5">
                                            {{w}}
                                        </div>

                                        <div v-for="day in currentMonthDays" :key="day.fullDate"
                                             class="month-cell min-h-[100px] sm:h-48 p-1.5 border-b border-r border-glass-border dark:border-glass-borderDark relative droppable-slot group flex flex-col"
                                             :class="day.isCurrentMonth ? 'is-active-month' : 'opacity-60'"
                                             :data-date="day.fullDate"
                                         :role="isMobile ? 'button' : undefined"
                                         :tabindex="isMobile ? 0 : undefined"
                                         :aria-label="isMobile ? day.fullDate + '，' + (tasksByDateMap[day.fullDate] || []).length + ' 项日程' : undefined"
                                         @keydown.enter="isMobile && openDayView(day.fullDate)"
                                         @keydown.space.prevent="isMobile && openDayView(day.fullDate)"
                                             @click="isMobile && openDayView(day.fullDate)"
                                             @dblclick="!isMobile && switchToWeek(day.fullDate)"
                                             @touchend="!isMobile && handleMonthCellDoubleTap($event, day.fullDate)"
                                             @dragover.prevent @drop="dropToMonth($event, day.fullDate)">

                                            <div class="flex items-center justify-between gap-1 mb-1 shrink-0">
                                                <span :data-month-lunar="day.fullDate" class="text-xs opacity-50 truncate">{{ lunarLabel(day.fullDate) }}</span>
                                                <span data-month-day-number class="text-sm font-bold w-7 h-7 inline-flex items-center justify-center rounded-full"
                                                      :class="[isToday(day.fullDate) ? 'bg-[#ff3b30] text-white' : (day.isCurrentMonth ? 'opacity-80' : 'opacity-30')]">
                                                    {{ day.dayNum }}
                                                </span>
                                            </div>

                                            <div class="space-y-1 overflow-y-auto max-h-[90px] no-scrollbar flex-1">
                                                <div v-for="task in (tasksByDateMap[day.fullDate] || [])"
                                                     :key="task.scheduleId"
                                                     data-month-schedule
                                                     class="month-schedule-chip text-[11px] px-2 py-1 rounded-md truncate flex items-center gap-1.5 cursor-grab hover:brightness-95 shadow-sm"
                                                     :class="{
                                                                 'is-selected': selectedTaskId === task.scheduleId && !isTaskGhost(task),
                                                                 'is-flashing': flashingTaskId === task.scheduleId,
                                                                 'is-ghost': isTaskGhost(task)
                                                             }"
                                                     :style="{ '--task-border': getScheduleColor(task) }"
                                                     @click.stop="isMobile ? openDayView(day.fullDate) : selectTask(task, 'schedule')"
                                                     @dblclick.stop="handleTaskDblClick($event, task)"
                                                     @mousedown.stop="prepareMonthDrag($event, task)"
                                                     @touchstart="handleTouchStart($event, task, day.fullDate)"
                                                     @touchmove="handleTouchMove"
                                                     @touchend.stop="handleTouchEnd">
                                                    <div class="w-1.5 h-1.5 rounded-full bg-current opacity-40"></div>
                                                    <span class="font-mono">{{task.startTime}}</span>
                                                    <span class="font-bold truncate">{{ getBlockTitle(task) }}</span>
                                                    <span v-if="hasScheduleSplit(task) || hasRecordingInfo(task)" class="ml-auto flex shrink-0 gap-1 text-[8px] opacity-90">
                                                        <span v-if="hasScheduleSplit(task)" role="img" aria-label="包含拆分曲目" title="包含拆分曲目">✂︎</span>
                                                        <i v-if="hasRecordingInfo(task)" class="fa-solid fa-circle-info" aria-hidden="true"></i>
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </Transition>

                            <div v-else class="w-full pb-20">
                                <div data-calendar-weekdays class="sticky top-0 z-[100] grid grid-cols-7 bg-gray-100/95 dark:bg-[#1c1c1e]/95 backdrop-blur-md border-b border-glass-border dark:border-glass-borderDark shadow-sm">
                                    <div v-for="w in ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']"
                                         class="p-2 text-center text-[10px] uppercase font-bold opacity-50">
                                        {{w}}
                                    </div>
                                </div>

                                <div data-scrolled-month-grid class="grid grid-cols-7 border-l border-glass-border dark:border-glass-borderDark bg-white/50 dark:bg-[#1e1e1e]/50">

                                    <div v-for="day in flatScrolledDays" :key="day.fullDate"
                                         class="month-cell min-h-[100px] sm:h-48 p-1.5 border-b border-r border-glass-border dark:border-glass-borderDark relative droppable-slot group flex flex-col"
                                         :class="day.monthKey === activeMonthKey ? 'is-active-month' : 'opacity-60'"
                                         :data-date="day.fullDate"
                                         :role="isMobile ? 'button' : undefined"
                                         :tabindex="isMobile ? 0 : undefined"
                                         :aria-label="isMobile ? day.fullDate + '，' + (tasksByDateMap[day.fullDate] || []).length + ' 项日程' : undefined"
                                         @keydown.enter="isMobile && openDayView(day.fullDate)"
                                         @keydown.space.prevent="isMobile && openDayView(day.fullDate)"
                                         :data-month-key="day.monthKey"
                                         :data-month-start="day.isFirstDay ? day.fullDate : null"
                                         :ref="day.isFirstDay ? setMonthRef : null"
                                         @click="isMobile && day.isCurrentMonth && openDayView(day.fullDate)"
                                         @dblclick="!isMobile && day.isCurrentMonth && switchToWeek(day.fullDate)"
                                         @touchend="!isMobile && day.isCurrentMonth && handleMonthCellDoubleTap($event, day.fullDate)"
                                         @dragover.prevent
                                         @drop="day.isCurrentMonth && dropToMonth($event, day.fullDate)">

                                        <div class="flex items-center justify-between gap-1 mb-1 shrink-0">
                                            <div class="flex items-center gap-2 min-w-0">
                                                <span v-if="day.dayNum === 1" class="text-xs font-bold text-[#007aff] opacity-80 whitespace-nowrap">{{ day.dateObj.getMonth() + 1 }}月</span>
                                                <span :data-month-lunar="day.fullDate" class="text-xs opacity-50 truncate">{{ lunarLabel(day.fullDate) }}</span>
                                            </div>

                                                <span data-month-day-number class="text-sm font-bold w-7 h-7 inline-flex items-center justify-center rounded-full"
                                                  :class="[isToday(day.fullDate) ? 'bg-[#ff3b30] text-white' : (day.monthKey === activeMonthKey ? 'opacity-80' : 'opacity-30')]">
                    {{ day.dayNum }}
                </span>
                                        </div>

                                        <div class="space-y-1 overflow-y-auto no-scrollbar flex-1">
                                            <div v-for="task in (tasksByDateMap[day.fullDate] || [])"
                                                 :key="task.scheduleId"
                                                 data-month-schedule
                                                 class="month-schedule-chip text-[11px] px-2 py-1 rounded-md truncate flex items-center gap-1.5 cursor-grab hover:brightness-95 shadow-sm"
                                                 :class="{
                         'is-selected': selectedTaskId === task.scheduleId && !isTaskGhost(task),
                         'is-flashing': flashingTaskId === task.scheduleId,
                         'is-ghost': isTaskGhost(task)
                     }"
                                                 :style="{ '--task-border': getScheduleColor(task) }"
                                                 @click.stop="isMobile ? openDayView(day.fullDate) : selectTask(task, 'schedule')"
                                                 @dblclick.stop="handleTaskDblClick($event, task)"
                                                 @mousedown.stop="prepareMonthDrag($event, task)"
                                                 @touchstart="handleTouchStart($event, task, day.fullDate)"
                                                 @touchmove="handleTouchMove"
                                                 @touchend.stop="handleTouchEnd">
                                                <div class="w-1.5 h-1.5 rounded-full bg-current opacity-40"></div>
                                                <span class="font-mono">{{task.startTime}}</span>
                                                <span class="font-bold truncate">{{ getBlockTitle(task) }}</span>
                                                <span v-if="hasScheduleSplit(task) || hasRecordingInfo(task)" class="ml-auto flex shrink-0 gap-1 text-[8px] opacity-90">
                                                    <span v-if="hasScheduleSplit(task)" role="img" aria-label="包含拆分曲目" title="包含拆分曲目">✂︎</span>
                                                    <i v-if="hasRecordingInfo(task)" class="fa-solid fa-circle-info" aria-hidden="true"></i>
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </Transition>
                    <div v-if="currentView === 'week' && !isMobile"
                         class="week-zoom-control"
                         @mousedown.stop @mouseup.stop @touchstart.stop @touchend.stop
                         @click.stop @wheel.stop @keydown.stop>
                        <span aria-hidden="true" class="week-zoom-symbol">+</span>
                        <input type="range" class="week-zoom-slider"
                               min="16" max="120" step="1"
                               :value="slotHeight"
                               :disabled="!!resizing || isResizingMobile"
                               aria-label="周视图纵向缩放" aria-orientation="vertical"
                               :aria-valuetext="Math.round(slotHeight * 2.5) + '%'"
                               @input="setWeekZoom($event.target.value)">
                        <span aria-hidden="true" class="week-zoom-symbol">−</span>
                        <span class="week-zoom-value" aria-hidden="true">{{ Math.round(slotHeight * 2.5) }}%</span>
                    </div>
                </div>


            </main>
  `,
};
