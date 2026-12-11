// ChessVerse Stockfish 19.0.1 lite single-threaded loader.
// The JS glue and WASM binary must use their exact matching filenames.
const STOCKFISH_BASE = 'https://cdn.jsdelivr.net/npm/stockfish@19.0.1/bin/';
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
