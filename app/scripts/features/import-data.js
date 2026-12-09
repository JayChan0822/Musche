import { computed, ref, shallowRef } from 'vue';

export function registerImportDataFeature(context) {
  const { refs, state, utils, actions } = context;
  const getElementById = actions.getElementById || ((id) => document.getElementById(id));
  const loadImportMidiFeature = actions.loadImportMidiFeature || (async () => {
    const module = await import('./import-midi.js');
    return module.registerImportMidiFeature;
  });

  const importMidiFeatureRef = shallowRef(null);
  const midiGroupExpandedVersion = ref(0);
  let importMidiFeaturePromise = null;

  const getImportMidiFeature = () => {
    if (!importMidiFeaturePromise) {
      importMidiFeaturePromise = loadImportMidiFeature().then((registerImportMidiFeature) => {
        const importMidiFeature = registerImportMidiFeature({
          refs: {
            settings: state.settings,
            managingProject: refs.managingProject,
            currentSessionId: refs.currentSessionId,
            showMidiImportModal: refs.showMidiImportModal,
            midiImportData: refs.midiImportData,
            midiBpm: refs.midiBpm,
            midiTempoMap: refs.midiTempoMap,
            midiTimeSigs: refs.midiTimeSigs,
            midiViewMode: refs.midiViewMode,
            midiTimeSig: refs.midiTimeSig,
            activeImportMenu: refs.activeImportMenu,
            importMenuPos: refs.importMenuPos,
            importSearchQuery: refs.importSearchQuery,
          },
          utils: {
            buildTempoMap: utils.buildTempoMap,
            buildTimeSigMap: utils.buildTimeSigMap,
            extractNotesFromJZZTrack: utils.extractNotesFromJZZTrack,
            calculateBarQuantizedDuration: utils.calculateBarQuantizedDuration,
            filterDurationOutlierNotes: utils.filterDurationOutlierNotes,
            normalizeForMatch: utils.normalizeForMatch,
            generateUniqueId: utils.generateUniqueId,
            generateRandomHexColor: utils.generateRandomHexColor,
            formatSecs: utils.formatSecs,
          },
          actions: {
            openAlertModal: actions.openAlertModal,
            pushHistory: actions.pushHistory,

            sortedInstruments: actions.sortedInstruments,
            nextTick: actions.nextTick,
            getElementById,
            loadMidiSmf: actions.loadMidiSmf,
          },
        });
        importMidiFeatureRef.value = importMidiFeature;
        midiGroupExpandedVersion.value++;
        return importMidiFeature;
      });
    }
    return importMidiFeaturePromise;
  };

  const withImportMidiFeature = async (callback) => callback(await getImportMidiFeature());
  const midiComputed = (key, fallback) => computed(() => importMidiFeatureRef.value?.[key]?.value ?? fallback);
  const callMidi = (key, ...args) => withImportMidiFeature((feature) => feature[key](...args));

  const midiGroupExpanded = {
    has(value) {
      midiGroupExpandedVersion.value;
      return importMidiFeatureRef.value?.midiGroupExpanded.has(value) ?? false;
    },
    add(value) {
      const result = importMidiFeatureRef.value?.midiGroupExpanded.add(value);
      midiGroupExpandedVersion.value++;
      return result;
    },
    delete(value) {
      const result = importMidiFeatureRef.value?.midiGroupExpanded.delete(value) ?? false;
      midiGroupExpandedVersion.value++;
      return result;
    },
    clear() {
      importMidiFeatureRef.value?.midiGroupExpanded.clear();
      midiGroupExpandedVersion.value++;
    },
  };

  return {
    availableInstrumentGroups: midiComputed('availableInstrumentGroups', []),
    midiGroupExpanded,
    midiGroupData: midiComputed('midiGroupData', []),
    currentMidiDisplayList: midiComputed('currentMidiDisplayList', []),
    filteredImportOptions: midiComputed('filteredImportOptions', []),
    toggleMidiGroupExpand: (...args) => callMidi('toggleMidiGroupExpand', ...args).then((result) => {
      midiGroupExpandedVersion.value++;
      return result;
    }),
    findGroupSmart: (...args) => callMidi('findGroupSmart', ...args),
    findGroupFromLibrary: (...args) => callMidi('findGroupFromLibrary', ...args),
    openImportMenu: (...args) => callMidi('openImportMenu', ...args),
    closeImportMenu: (...args) => callMidi('closeImportMenu', ...args),
    selectImportInst: (...args) => callMidi('selectImportInst', ...args),
    selectImportNewInst: (...args) => callMidi('selectImportNewInst', ...args),
    selectImportGroup: (...args) => callMidi('selectImportGroup', ...args),
    triggerMidiImportForProject: (...args) => callMidi('triggerMidiImportForProject', ...args),
    triggerMidiImport: (...args) => callMidi('triggerMidiImport', ...args),
    handleMidiFile: (...args) => callMidi('handleMidiFile', ...args),
    processMidiFile: (...args) => callMidi('processMidiFile', ...args),
    onImportInstChange: (...args) => callMidi('onImportInstChange', ...args),
    getSmartName: (...args) => importMidiFeatureRef.value?.getSmartName(...args) ?? '',
    confirmMidiImport: (...args) => callMidi('confirmMidiImport', ...args),
  };
}
