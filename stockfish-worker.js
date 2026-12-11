// ChessVerse Stockfish worker (single-threaded WASM; no cross-origin isolation required)
self.Module = {
  locateFile: function (file) {
    return 'https://cdn.jsdelivr.net/npm/stockfish@19.0.2/bin/' + file;
  }
};
importScripts('https://cdn.jsdelivr.net/npm/stockfish@19.0.2/bin/stockfish-19-lite-single.js');
