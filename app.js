(() => {
  const boardEl = document.getElementById('board');
  const $ = id => document.getElementById(id);
  if (!boardEl || typeof Chess === 'undefined') {
    if (boardEl) boardEl.innerHTML = '<p>Chess library could not load. Refresh and check your connection.</p>';
    return;
  }

  const game = new Chess();
  if (!document.getElementById('promotion-modal')) {
    const modal = document.createElement('div');
    modal.className = 'promotion-modal'; modal.id = 'promotion-modal'; modal.hidden = true;
    modal.innerHTML = '<div class="promotion-card"><h2>Choose your promotion</h2><p>Your pawn reached the final rank. Which piece would you like?</p><div class="promotion-options" id="promotion-options"></div><button class="cancel-promotion" id="cancel-promotion">Cancel</button></div>';
    document.body.appendChild(modal);
  }
  const files = 'abcdefgh';
  const glyph = { w:{k:'♔',q:'♕',r:'♖',b:'♗',n:'♘',p:'♙'}, b:{k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'} };
  let selected = null, legal = [], flipped = false, thinking = false, lastMove = null;
  let engine = null, engineReady = false, pendingPromotion = null, dragFrom = null;
  let premoveMode = false, queuedPremove = null;
  let whiteMs = 300000, blackMs = 300000, incrementMs = 0, clockStarted = false, clockTimer = null, lastTick = 0, clockExpired = false;
  let engineFailed = false;

  function say(message) { $('notice').textContent = message; }
  function level() { return Number($('level').value); }
  function coords() {
    const ranks = flipped ? [1,2,3,4,5,6,7,8] : [8,7,6,5,4,3,2,1];
    const cols = flipped ? [7,6,5,4,3,2,1,0] : [0,1,2,3,4,5,6,7];
    return { ranks, cols };
  }
  function render() {
    boardEl.innerHTML = '';
    const {ranks, cols} = coords();
    ranks.forEach(rank => cols.forEach(file => {
      const sq = files[file] + rank, piece = game.get(sq);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'square ' + (((file + rank) % 2 === 0) ? 'light' : 'dark');
      btn.dataset.square = sq;
      btn.setAttribute('role','gridcell');
      btn.setAttribute('aria-label', sq + (piece ? ' ' + (piece.color === 'w' ? 'white ' : 'black ') + piece.type : ' empty'));
      if (selected === sq) btn.classList.add('selected');
      if (lastMove && (lastMove.from === sq || lastMove.to === sq)) btn.classList.add('last');
      if (legal.some(m => m.to === sq)) btn.classList.add(piece ? 'capture' : 'legal');
      if (piece) {
        const span = document.createElement('span');
        span.textContent = glyph[piece.color][piece.type];
        span.className = 'piece ' + (piece.color === 'w' ? 'piece-white' : 'piece-black');
        if (piece.color === 'w' && game.turn() === 'w' && !thinking) span.draggable = true;
        btn.appendChild(span);
      }
      if ((!flipped && rank === 1) || (flipped && rank === 8)) {
        const c = document.createElement('i'); c.className = 'coords'; c.textContent = files[file]; btn.appendChild(c);
      }
      if ((flipped && file === 7) || (!flipped && file === 0)) {
        const r = document.createElement('i'); r.className = 'rank-coord'; r.textContent = rank; btn.appendChild(r);
      }
      btn.addEventListener('click', () => onSquare(sq));
      btn.addEventListener('dragover', e => { if (dragFrom) e.preventDefault(); });
      btn.addEventListener('drop', e => {
        e.preventDefault();
        if (dragFrom) { const from = dragFrom; dragFrom = null; attemptMove(from, sq); }
      });
      const pieceEl = btn.querySelector('.piece');
      if (pieceEl) {
        pieceEl.addEventListener('dragstart', e => {
          if (piece.color !== 'w' || game.turn() !== 'w' || thinking) { e.preventDefault(); return; }
          dragFrom = sq; e.dataTransfer.setData('text/plain', sq); e.dataTransfer.effectAllowed = 'move';
          selected = sq; legal = game.moves({square:sq, verbose:true}); boardEl.querySelectorAll('.square').forEach(el => { if (el.dataset.square === sq) el.classList.add('selected'); });
        });
        pieceEl.addEventListener('dragend', () => { dragFrom = null; });
      }
      boardEl.appendChild(btn);
    }));
    $('turn-status').textContent = game.game_over() ? 'Game finished' : (game.turn() === 'w' ? 'Your turn — White' : 'Black to move');
    $('game-state').textContent = game.game_over() ? 'FINISHED' : (thinking ? 'THINKING' : 'IN PLAY');
    $('ai-status').textContent = engineFailed ? 'Engine unavailable' : (thinking ? 'Stockfish is thinking…' : 'Stockfish 19 Lite opponent');
    if ($('white-clock')) { $('white-clock').textContent = fmt(whiteMs); $('black-clock').textContent = fmt(blackMs); }
    if ($('premove-toggle')) $('premove-toggle').textContent = 'Premove: ' + (premoveMode ? 'On' : 'Off');
    renderMoves();
  }
  function renderMoves() {
    const list = game.history();
    if (!list.length) { $('moves').innerHTML = '<p class="empty">Moves will appear here.</p>'; return; }
    let html = '';
    for (let i=0;i<list.length;i+=2) html += '<div class="move-line"><span>'+(i/2+1)+'.</span><span>'+list[i]+'</span><span>'+(list[i+1]||'')+'</span></div>';
    $('moves').innerHTML = html; $('moves').scrollTop = $('moves').scrollHeight;
  }
  function clearSelection() { selected = null; legal = []; }
  function fmt(ms) { const t=Math.max(0,Math.ceil(ms/1000)); return Math.floor(t/60)+':'+String(t%60).padStart(2,'0'); }
  function stopClock() { if(clockTimer) clearInterval(clockTimer); clockTimer=null; }
  function resetClock() { stopClock(); const opt=$('time-control').value.split('+'); whiteMs=blackMs=Number(opt[0])*60000; incrementMs=Number(opt[1])*1000; clockStarted=false; clockExpired=false; lastTick=0; }
  function startClock() { if(clockStarted||clockExpired) return; clockStarted=true; lastTick=Date.now(); clockTimer=setInterval(()=>{ const now=Date.now(), elapsed=now-lastTick; lastTick=now; if(game.turn()==='w') whiteMs-=elapsed; else blackMs-=elapsed; if(whiteMs<=0||blackMs<=0){ whiteMs=Math.max(0,whiteMs); blackMs=Math.max(0,blackMs); clockExpired=true; stopClock(); if(engine&&thinking) engine.postMessage('stop'); thinking=false; say(whiteMs===0?'Time out — Stockfish wins.':'Time out — you win!'); $('game-state').textContent='TIME OUT'; } render(); },250); }
  function addIncrement(color) { if(color==='w') whiteMs+=incrementMs; else blackMs+=incrementMs; }
  function executePremove() { if(!queuedPremove || game.turn()!=='w' || game.game_over() || clockExpired) return; const p=queuedPremove; queuedPremove=null; const m=game.move({from:p.from,to:p.to,promotion:'q'}); if(m){ lastMove=m; clearSelection(); addIncrement('w'); render(); if(game.game_over()) finish(); else window.setTimeout(aiMove,100); } else { say('Premove was not legal in the new position.'); render(); } }
  function onSquare(sq) {
    if (game.game_over() || clockExpired || pendingPromotion) return;
    if ((thinking || game.turn() !== 'w') && premoveMode) {
      const p=game.get(sq);
      if(selected && sq!==selected){ queuedPremove={from:selected,to:sq}; clearSelection(); say('Premove queued. It will play automatically if legal.'); render(); return; }
      if(p && p.color==='w'){ selected=sq; legal=[]; render(); return; }
      if(selected){ clearSelection(); render(); } return;
    }
    if (thinking || game.turn() !== 'w') return;
    const p = game.get(sq);
    if (selected && legal.some(m => m.to === sq)) { attemptMove(selected, sq); return; }
    if (p && p.color === 'w') { selected = sq; legal = game.moves({square:sq, verbose:true}); }
    else clearSelection();
    render();
  }
  function attemptMove(from, to) {
    if ((thinking || game.turn() !== 'w') && premoveMode) { queuedPremove={from,to}; clearSelection(); say('Premove queued.'); render(); return; }
    if (thinking || game.turn() !== 'w' || game.game_over() || clockExpired) return;
    const candidates = game.moves({square:from, verbose:true}).filter(m => m.to === to);
    if (!candidates.length) { clearSelection(); render(); return; }
    const promotes = candidates.some(m => m.flags && m.flags.indexOf('p') !== -1);
    if (promotes) { showPromotion(from,to); return; }
    commitMove(from,to);
  }
  function showPromotion(from,to) {
    pendingPromotion = {from,to};
    const modal = $('promotion-modal'); modal.hidden = false;
    $('promotion-options').innerHTML = '';
    [['q','Queen'],['r','Rook'],['b','Bishop'],['n','Knight']].forEach(([type,label]) => {
      const b = document.createElement('button'); b.className='promotion-choice';
      b.innerHTML = '<span>'+glyph.w[type]+'</span><small>'+label+'</small>';
      b.addEventListener('click', () => { const p = pendingPromotion; pendingPromotion = null; modal.hidden = true; commitMove(p.from,p.to,type); });
      $('promotion-options').appendChild(b);
    });
  }
  function commitMove(from,to,promotion) {
    if(!clockStarted) startClock();
    const move = game.move({from,to,promotion:promotion || 'q'});
    clearSelection();
    if (!move) { render(); return; }
    lastMove = move; addIncrement('w'); render();
    if (game.game_over()) { finish(); return; }
    window.setTimeout(aiMove, 120);
  }
  function initEngine() {
    try {
      engine = new Worker('./stockfish-worker.js?v=sf1901-wasmurl1#' + encodeURIComponent('https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-lite-single.wasm'));
      engineReady = false;
      engineFailed = false;
      $('ai-status').textContent = 'Loading Stockfish…';
      const loadTimeout = window.setTimeout(() => {
        if (!engineReady) {
          engineFailed = true;
          engineReady = false;
          say('Stockfish is taking too long to load. Refresh the page and check your connection.');
          render();
        }
      }, 20000);
      engine.onmessage = e => {
        const line = String(e.data || '');
        if (line.startsWith('CHESSVERSE_ENGINE_LOAD_ERROR:')) {
          window.clearTimeout(loadTimeout);
          engineFailed = true; engineReady = false; thinking = false;
          $('ai-status').textContent = 'Engine unavailable';
          say('Stockfish worker error: ' + line.replace('CHESSVERSE_ENGINE_LOAD_ERROR:','').trim());
          render(); return;
        }
        if (line === 'uciok') engine.postMessage('isready');
        if (line === 'readyok') { window.clearTimeout(loadTimeout); engineReady = true; engineFailed = false; $('ai-status').textContent = 'Stockfish ready'; say('Stockfish 19 Lite engine ready. Make your move.'); render(); }
        if (line.startsWith('bestmove ')) {
          const uci = line.split(/\s+/)[1];
          if (uci && uci !== '(none)' && thinking) {
            const move = game.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4] || 'q'});
            if (move) { lastMove = move; addIncrement('b'); }
          }
          thinking = false; render();
          if (game.game_over()) finish(); else { say('Your turn. Stockfish has moved.'); executePremove(); }
        }
      };
      engine.onerror = event => { window.clearTimeout(loadTimeout); engineFailed = true; engineReady = false; thinking = false; render(); say('Stockfish worker failed: ' + (event && event.message ? event.message : 'script or WASM could not be loaded.')); };
      engine.postMessage('uci');
    } catch (err) { engineFailed = true; say('Could not start Stockfish in this browser.'); }
  }
  function aiMove() {
    if (game.game_over()) return;
    if (!engine || !engineReady) { say('Stockfish is still loading. Please wait a moment.'); return; }
    thinking = true; render();
    engine.postMessage('position fen ' + game.fen());
    const depth = [5,8,11,14,17,20][level()-1];
    engine.postMessage('go depth ' + depth);
  }
  function finish() {
    stopClock();
    const msg = game.in_checkmate() ? (game.turn()==='w' ? 'Checkmate — Stockfish wins.' : 'Checkmate — you win!') : game.in_draw() ? 'Draw game.' : 'Game over.';
    say(msg); $('ai-status').textContent = 'Game complete'; render();
  }
  function newGame() {
    if (engine && thinking) engine.postMessage('stop');
    game.reset(); clearSelection(); lastMove=null; thinking=false; pendingPromotion=null; queuedPremove=null; resetClock();
    $('promotion-modal').hidden=true;
    $('review-output').innerHTML='<span class="empty">Play a game, then choose Review game.</span>';
    say(engineReady ? 'New game started. You play White.' : 'New game started. Loading Stockfish…');
    render();
  }
  $('new-game').addEventListener('click',newGame);
  $('time-control').addEventListener('change',()=>{resetClock();render();say('Time control updated. Start a new game to use it.');});
  $('premove-toggle').addEventListener('click',()=>{premoveMode=!premoveMode;if(!premoveMode){queuedPremove=null;clearSelection();}render();say(premoveMode?'Premove enabled. During Stockfish thinking, select your piece and destination.':'Premove disabled.');});
  $('flip-board').addEventListener('click',()=>{flipped=!flipped;render();});
  $('undo').addEventListener('click',()=>{
    if (thinking) { engine.postMessage('stop'); thinking=false; }
    game.undo(); if (game.turn()==='b') game.undo();
    queuedPremove=null; resetClock(); clearSelection(); lastMove=null; render(); say('Your last turn was undone.');
  });
  $('hint').addEventListener('click',()=>{
    if (!engine || !engineReady || game.game_over() || game.turn()!=='w' || thinking) { say('Hint is available on your turn after Stockfish loads.'); return; }
    say('Finding a strong move…');
    const hintWorker = engine;
    const handler = e => {
      const line = String(e.data||'');
      if (line.startsWith('bestmove ')) {
        hintWorker.removeEventListener('message',handler);
        const uci=line.split(/\s+/)[1];
        if (uci && uci!=='(none)') {
          selected=uci.slice(0,2); legal=game.moves({square:selected,verbose:true});
          render(); const target=boardEl.querySelector('[data-square="'+uci.slice(2,4)+'"]');
          if(target) target.classList.add('hint-target');
          say('Suggested move: '+uci.slice(0,2)+' → '+uci.slice(2,4)+'. Engine suggestion, not a full explanation yet.');
        }
      }
    };
    engine.addEventListener('message',handler);
    engine.postMessage('position fen '+game.fen()); engine.postMessage('go depth '+Math.max(8, [3,5,7,9,11,13][level()-1]));
  });
  $('copy-pgn').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(game.pgn());say('PGN copied.');}catch(e){say('Clipboard unavailable in this browser.');}});
  $('review').addEventListener('click',()=>{
    const h=game.history(); $('review-output').innerHTML=h.length?h.map((m,i)=>'<span class="review-item">'+(Math.floor(i/2)+1)+(i%2? '… ':' . ')+m+'</span>').join(''):'<span class="empty">No moves to review yet.</span>';
  });
  $('level').addEventListener('change',()=>{ $('ai-level-label').textContent='Level '+level(); say('Stockfish search depth updated for the next move.'); });
  $('cancel-promotion').addEventListener('click',()=>{pendingPromotion=null;$('promotion-modal').hidden=true;clearSelection();render();});
  $('ai-level-label').textContent='Level '+level();
  resetClock(); initEngine(); render();
})();