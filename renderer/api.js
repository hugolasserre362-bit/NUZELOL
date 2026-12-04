/* NuzLoL – pont entre l'interface et le cœur Rust (Tauri). Remplace l'ancien preload Electron. */
(() => {
  const { core, event } = window.__TAURI__;
  const on = (name, cb) => event.listen(name, e => cb(e.payload));
  window.api = {
    getState: () => core.invoke('get_state'),
    getChampions: () => core.invoke('get_champions'),
    action: (name, payload) => core.invoke('action', { name, payload: payload || {} }),
    onState: cb => on('state', cb),
    onChampions: cb => on('champions', () => cb()),
    onTracker: cb => on('tracker', cb)
  };
})();
