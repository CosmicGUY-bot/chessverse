// Stockfish.js v19 lite single-threaded worker.
// The matching WASM asset is resolved from the same pinned npm package.
const STOCKFISH_BASE = 'https://cdn.jsdelivr.net/npm/stockfish@19.0.1/bin/';
self.Module = {
  locateFile: function (file) {
    return STOCKFISH_BASE + file;
  }
};
try {
  importScripts(STOCKFISH_BASE + 'stockfish-19-lite-single.js');
} catch (error) {
  self.postMessage('CHESSVERSE_ENGINE_LOAD_ERROR: ' + (error && error.message ? error.message : String(error)));
}
