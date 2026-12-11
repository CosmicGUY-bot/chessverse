// ChessVerse Stockfish 19.0.1 Lite single-threaded worker.
// unpkg serves the individual npm package files without downloading the full package.
const STOCKFISH_BASE = 'https://unpkg.com/stockfish@19.0.1/bin/';
self.Module = self.Module || {};
self.Module.locateFile = function (file) {
  return String(file).toLowerCase().endsWith('.wasm')
    ? STOCKFISH_BASE + 'stockfish-19-lite-single.wasm'
    : STOCKFISH_BASE + file;
};
try {
  importScripts(STOCKFISH_BASE + 'stockfish-19-lite-single.js');
} catch (error) {
  self.postMessage('CHESSVERSE_ENGINE_LOAD_ERROR: ' + (error && error.message ? error.message : String(error)));
}
