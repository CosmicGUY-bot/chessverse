// Stockfish.js v19 lite single-threaded worker.
// Try multiple official distribution hosts so one CDN/network failure does not disable the engine.
const STOCKFISH_BASES = [
  'https://github.com/nmrugg/stockfish.js/releases/download/v19.0.1/',
  'https://cdn.jsdelivr.net/npm/stockfish@19.0.1/bin/',
  'https://unpkg.com/stockfish@19.0.1/bin/'
];
let loaded = false;
let lastError = null;

for (const base of STOCKFISH_BASES) {
  try {
    self.Module = {
      locateFile: function (file) {
        return base + file;
      }
    };
    importScripts(base + 'stockfish-19-lite-single.js');
    loaded = true;
    break;
  } catch (error) {
    lastError = error;
  }
}

if (!loaded) {
  self.postMessage(
    'CHESSVERSE_ENGINE_LOAD_ERROR: Could not load Stockfish from the available hosts. ' +
    (lastError && lastError.message ? lastError.message : String(lastError))
  );
}
