// ChessVerse Stockfish 19.0.1 Lite single-threaded loader.
// GitHub release assets are fetched as bytes and the JS glue is imported via a Blob
// because GitHub's download endpoint may use application/octet-stream MIME.
const RELEASE_BASE = 'https://github.com/nmrugg/stockfish.js/releases/download/v19.0.1/';
const JS_URL = RELEASE_BASE + 'stockfish-19-lite-single.js';
const WASM_URL = RELEASE_BASE + 'stockfish-19-lite-single.wasm';
let engineLoaded = false;
const queuedCommands = [];
self.addEventListener('message', event => {
  if (!engineLoaded) queuedCommands.push(event.data);
});
self.Module = self.Module || {};
self.Module.locateFile = function (file) {
  return String(file).toLowerCase().endsWith('.wasm') ? WASM_URL : file;
};
(async () => {
  try {
    const response = await fetch(JS_URL, { mode: 'cors', cache: 'force-cache' });
    if (!response.ok) throw new Error('Stockfish JS download failed: HTTP ' + response.status);
    const source = await response.blob();
    const blobUrl = URL.createObjectURL(source);
    try { importScripts(blobUrl); }
    finally { URL.revokeObjectURL(blobUrl); }
    engineLoaded = true;
    queuedCommands.splice(0).forEach(data => self.dispatchEvent(new MessageEvent('message', { data })));
  } catch (error) {
    self.postMessage('CHESSVERSE_ENGINE_LOAD_ERROR: ' + (error && error.message ? error.message : String(error)));
  }
})();
