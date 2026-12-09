export function createImportDataDependencyLoader({ loadMidiSmf } = {}) {
  return () => Promise.all([
    import('../features/import-data.js'),
    import('../utils/midi.js'),
  ]).then(([importDataModule, midiUtils]) => ({
    registerImportDataFeature: (context) => importDataModule.registerImportDataFeature({
      ...context,
      actions: {
        ...context.actions,
        loadMidiSmf,
      },
    }),
    midiUtils,
  }));
}
