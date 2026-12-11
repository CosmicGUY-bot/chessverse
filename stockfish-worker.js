// ChessVerse Stockfish 19.0.1 lite single-threaded loader.
// Load only the two small Lite engine files from the versioned GitHub CDN path.
const STOCKFISH_BASE = 'https://cdn.jsdelivr.net/gh/nmrugg/stockfish.js@v19.0.1/bin/';
self.Module = self.Module || {};
self.Module.locateFile = function (file) {
  if (String(file).toLowerCase().endsWith('.wasm')) {
    return STOCKFISH_BASE + 'stockfish-19-lite-single.wasm';
  }
  return STOCKFISH_BASE + file;
};
try {
  importScripts(STOCKFISH_BASE + 'stockfish-19-lite-single.js');
} catch (error) {
  self.postMessage('CHESSVERSE_ENGINE_LOAD_ERROR: ' + (error && error.message ? error.message : String(error)));
}
