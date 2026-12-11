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

  let soundEnabled = localStorage.getItem('chessverse-sound') !== 'off';
  let audioContext = null;
  function syncSoundButton() {
    const b=$('sound-toggle');
    if(b){b.textContent='♪ Sound: '+(soundEnabled?'On':'Off');b.setAttribute('aria-pressed',String(soundEnabled));}
  }
  function playTone(freq, start, duration, type='sine', volume=0.045) {
    if(!soundEnabled)return;
    try{
      const Ctx=window.AudioContext||window.webkitAudioContext;
      if(!Ctx)return;
      if(!audioContext)audioContext=new Ctx();
      if(audioContext.state==='suspended')audioContext.resume();
      const osc=audioContext.createOscillator(), gain=audioContext.createGain();
      osc.type=type;osc.frequency.setValueAtTime(freq,audioContext.currentTime+start);
      gain.gain.setValueAtTime(0.0001,audioContext.currentTime+start);
      gain.gain.exponentialRampToValueAtTime(volume,audioContext.currentTime+start+0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001,audioContext.currentTime+start+duration);
      osc.connect(gain);gain.connect(audioContext.destination);
      osc.start(audioContext.currentTime+start);osc.stop(audioContext.currentTime+start+duration+0.02);
    }catch(e){}
  }
  function playMoveSound(move) {
    if(!soundEnabled||!move)return;
    if(move.san&&move.san.includes('#')){playTone(523,0,.12,'triangle',.055);playTone(659,.13,.15,'triangle',.055);playTone(784,.29,.24,'triangle',.06);return;}
    if(move.san&&move.san.includes('+')){playTone(740,0,.11,'sine',.045);playTone(880,.1,.12,'sine',.04);return;}
    if(move.flags&&move.flags.includes('k')||move.flags&&move.flags.includes('q')){playTone(460,0,.1,'triangle');playTone(620,.1,.12,'triangle');return;}
    if(move.captured){playTone(245,0,.09,'triangle',.06);playTone(185,.07,.12,'sine',.04);return;}
    playTone(410,0,.055,'triangle',.035);playTone(560,.025,.07,'sine',.025);
  }
  function playEndSound(draw=false) {
    if(draw){playTone(440,0,.16,'sine');playTone(370,.17,.24,'sine');}
    else {playTone(523,0,.12,'triangle');playTone(659,.12,.13,'triangle');playTone(784,.25,.3,'triangle');}
  }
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
  function resetClock() { stopClock(); const custom=$('time-control').value==='custom'; const opt=custom?[$('custom-minutes').value,$('custom-increment').value]:$('time-control').value.split('+'); const minutes=Math.min(180,Math.max(1,Number(opt[0])||5)); const seconds=Math.min(600,Math.max(0,Number(opt[1])||0)); whiteMs=blackMs=minutes*60000; incrementMs=seconds*1000; clockStarted=false; clockExpired=false; lastTick=0; }
  function startClock() { if(clockStarted||clockExpired) return; clockStarted=true; lastTick=Date.now(); clockTimer=setInterval(()=>{ const now=Date.now(), elapsed=now-lastTick; lastTick=now; if(game.turn()==='w') whiteMs-=elapsed; else blackMs-=elapsed; if(whiteMs<=0||blackMs<=0){ whiteMs=Math.max(0,whiteMs); blackMs=Math.max(0,blackMs); clockExpired=true; stopClock(); if(engine&&thinking) engine.postMessage('stop'); thinking=false; say(whiteMs===0?'Time out — Stockfish wins.':'Time out — you win!'); $('game-state').textContent='TIME OUT'; render(); return; } if($('white-clock')) $('white-clock').textContent=fmt(whiteMs); if($('black-clock')) $('black-clock').textContent=fmt(blackMs); },250); }
  function addIncrement(color) { if(color==='w') whiteMs+=incrementMs; else blackMs+=incrementMs; }
  function executePremove() { if(!queuedPremove || game.turn()!=='w' || game.game_over() || clockExpired) return; const p=queuedPremove; queuedPremove=null; const m=game.move({from:p.from,to:p.to,promotion:'q'}); if(m){ lastMove=m; playMoveSound(m); clearSelection(); addIncrement('w'); render(); if(game.game_over()) finish(); else window.setTimeout(aiMove,100); } else { say('Premove was not legal in the new position.'); render(); } }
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
    lastMove = move; playMoveSound(move); addIncrement('w'); render();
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
            if (move) { lastMove = move; playMoveSound(move); addIncrement('b'); }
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
    say(msg); playEndSound(game.in_checkmate()); $('ai-status').textContent = 'Game complete'; render();
  }

  let reviewWorker = null, reviewResults = [], reviewRunning = false;
  const bookLines = [
    "e2e4 e7e5 g1f3 b8c6 f1b5","e2e4 e7e5 g1f3 b8c6 f1c4","e2e4 e7e5 f1c4 g8f6",
    "e2e4 c7c5","e2e4 e7e6","e2e4 c7c6","e2e4 d7d5","e2e4 d7d6",
    "d2d4 d7d5 c2c4","d2d4 g8f6 c2c4 e7e6","d2d4 g8f6 c2c4 g7g6",
    "c2c4 e7e5","g1f3 d7d5","d2d4 d7d5 c1f4","e2e4 e7e5 g1f3 g8f6"
  ].map(x=>x.split(" "));
  const pieceValue = {p:1,n:3,b:3,r:5,q:9,k:0};
  function isBookMove(prefix, uci) {
    return bookLines.some(line=>line.length>prefix.length && line.slice(0,prefix.length).every((m,i)=>m===prefix[i]) && line[prefix.length]===uci);
  }
  function scoreNumber(info) {
    if (!info) return null;
    return info.type==="mate" ? (info.value>0 ? 1000-info.value : -1000-info.value) : info.value/100;
  }
  function parseEngineInfo(line, target) {
    if (!line.startsWith("info ") || !line.includes(" score ")) return;
    const depth=(line.match(/\bdepth\s+(\d+)/)||[])[1];
    const multipv=Number((line.match(/\bmultipv\s+(\d+)/)||[])[1]||1);
    const score=line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);
    const pv=(line.match(/\bpv\s+(.+)$/)||[])[1]||"";
    if (!score) return;
    const d=Number(depth||0), prior=target[multipv];
    if (!prior || d>=prior.depth) target[multipv]={depth:d,type:score[1],value:Number(score[2]),pv};
  }
  function engineSearch(worker, fen, depth, searchMove) {
    return new Promise((resolve,reject)=>{
      const info={}; let settled=false;
      const timeout=window.setTimeout(()=>{if(!settled){settled=true;worker.onmessage=null;reject(new Error("Engine search timed out."));}},90000);
      worker.onmessage=e=>{
        const line=String(e.data||"");
        if(line.startsWith("CHESSVERSE_ENGINE_LOAD_ERROR:")){if(!settled){settled=true;clearTimeout(timeout);reject(new Error(line));}return;}
        if(line.startsWith("info ")) parseEngineInfo(line,info);
        if(line.startsWith("bestmove ")){
          if(settled)return; settled=true;clearTimeout(timeout);worker.onmessage=null;
          resolve({bestmove:line.split(/\s+/)[1],info});
        }
      };
      worker.postMessage("position fen "+fen);
      worker.postMessage("go depth "+depth+(searchMove?" searchmoves "+searchMove:""));
    });
  }
  function pvSan(fen,pv) {
    if(!pv)return "—";
    const g=new Chess(fen), out=[];
    for(const u of pv.split(/\s+/).slice(0,8)){
      if(!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(u))break;
      const m=g.move({from:u.slice(0,2),to:u.slice(2,4),promotion:u[4]||"q"});
      if(!m)break; out.push(m.san);
    }
    return out.join(" ");
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g,ch=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch]));
  }
  function moveClass(loss, legalCount, sacrifice, book) {
    if(book)return "Book";
    if(sacrifice && loss<=18)return "Brilliant";
    if(legalCount===1 && loss<=25)return "Great";
    if(loss<=10)return "Best";
    if(loss<=25)return "Excellent";
    if(loss<=50)return "Good";
    if(loss<=100)return "Inaccuracy";
    if(loss<=200)return "Mistake";
    return "Blunder";
  }
  function moveExplanation(item) {
    if(item.classification==="Book")return "This move matches a recognised opening-book line in ChessVerse's small built-in opening reference.";
    if(item.classification==="Brilliant")return "A strong engine-approved move that appears to leave a valuable piece capturable while keeping the evaluation almost unchanged. Brilliant is a heuristic label, not an official Chess.com rating.";
    if(item.classification==="Great")return "This was the only legal move in the position and it preserves the evaluation.";
    if(item.loss<=10)return "This move keeps almost all of the engine's evaluation. It is essentially the top choice at the selected analysis depth.";
    if(item.loss<=25)return "A very accurate move. The engine's top choice was "+item.bestSan+", but your move gives up only about "+item.loss.toFixed(2)+" pawns of evaluation.";
    if(item.loss<=50)return "A good practical move, though "+item.bestSan+" was more precise. The estimated evaluation loss is "+item.loss.toFixed(2)+" pawns.";
    if(item.loss<=100)return "An inaccuracy: "+item.bestSan+" was stronger. This move gives the opponent a noticeably better position.";
    if(item.loss<=200)return "A mistake: "+item.bestSan+" was the best continuation. The move loses about "+item.loss.toFixed(2)+" pawns of evaluation.";
    return "A blunder: the engine finds a much stronger move, "+item.bestSan+". This move changes the evaluation by about "+item.loss.toFixed(2)+" pawns.";
  }
  function renderReviewDetail(index) {
    const item=reviewResults[index], box=$("review-detail");
    if(!item||!box)return;
    box.innerHTML='<div class="detail-top"><span class="move-badge '+item.classification.toLowerCase()+'">'+escapeHtml(item.classification)+'</span><b>'+escapeHtml(item.moveNumber)+'. '+escapeHtml(item.san)+'</b><span class="detail-eval">Loss '+item.loss.toFixed(2)+'</span></div>'+
      '<p>'+escapeHtml(moveExplanation(item))+'</p>'+
      '<div class="detail-grid"><div><small>Best move</small><strong>'+escapeHtml(item.bestSan)+'</strong></div><div><small>Played move</small><strong>'+escapeHtml(item.san)+'</strong></div><div><small>Best eval</small><strong>'+escapeHtml(item.bestEvalText)+'</strong></div><div><small>After move</small><strong>'+escapeHtml(item.playedEvalText)+'</strong></div></div>'+
      '<div class="pv-box"><small>TOP ENGINE CANDIDATES</small>'+item.candidates.map((x,i)=>'<strong class="candidate-line"><span>'+(i+1)+'.</span> '+escapeHtml(x.san)+' <em>'+escapeHtml(x.score)+'</em></strong>').join("")+'</div>'+
      '<div class="pv-box"><small>PRINCIPAL VARIATION</small><strong>'+escapeHtml(item.pvSan||"No line available")+'</strong></div>';
  }
  function renderReview() {
    const out=$("review-output");
    if(!reviewResults.length){out.innerHTML='<span class="empty">No moves to analyse yet.</span>';return;}
    const order=["Brilliant","Great","Best","Excellent","Good","Book","Inaccuracy","Mistake","Blunder"];
    const counts={};order.forEach(x=>counts[x]=0);reviewResults.forEach(x=>counts[x.classification]=(counts[x.classification]||0)+1);
    const average=reviewResults.reduce((s,x)=>s+x.loss,0)/reviewResults.length;
    out.innerHTML='<div class="review-summary"><div><small>Moves analysed</small><strong>'+reviewResults.length+'</strong></div><div><small>Avg. eval loss</small><strong>'+average.toFixed(2)+'</strong></div><div><small>Best moves</small><strong>'+((counts.Best||0)+(counts.Brilliant||0)+(counts.Great||0))+'</strong></div></div>'+
      '<div class="review-counts">'+order.filter(x=>counts[x]).map(x=>'<span class="count-chip '+x.toLowerCase()+'">'+x+' <b>'+counts[x]+'</b></span>').join("")+'</div>'+
      '<div class="review-layout"><div class="review-moves"><h3>Move-by-move review</h3><div class="review-move-list">'+reviewResults.map((x,i)=>'<button class="review-move '+x.classification.toLowerCase()+'" data-review-index="'+i+'"><span>'+escapeHtml(x.moveNumber)+'. '+escapeHtml(x.san)+'</span><b>'+escapeHtml(x.classification)+'</b></button>').join("")+'</div></div><div id="review-detail" class="review-detail"></div></div>'+
      '<p class="analysis-footnote">Engine labels are ChessVerse estimates based on centipawn loss at the chosen depth. Brilliant and Book use limited local heuristics; they are not official Chess.com labels or a complete opening database.</p>';
    out.querySelectorAll("[data-review-index]").forEach(b=>b.addEventListener("click",()=>renderReviewDetail(Number(b.dataset.reviewIndex))));
    renderReviewDetail(0);
  }
  async function runReview() {
    if(reviewRunning)return;
    const moves=game.history({verbose:true});
    if(!moves.length){$("review-output").innerHTML='<span class="empty">Play a game before analysing it.</span>';return;}
    if(!window.Worker){say("This browser does not support Web Workers.");return;}
    reviewRunning=true;reviewResults=[];$("review").disabled=true;$("review").textContent="Analysing…";
    $("review-output").innerHTML='<div class="analysis-progress"><b>Preparing Stockfish analysis…</b><div class="progress-track"><span id="review-progress-bar"></span></div><small id="review-progress-text">Starting engine</small></div>';
    const depth=Number($("analysis-depth").value||12);
    const replay=new Chess();
    const prefix=[];
    try{
      reviewWorker=new Worker("./stockfish-worker.js?v=sf1901-wasmurl1#"+encodeURIComponent("https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-lite-single.wasm"));
      await new Promise((resolve,reject)=>{
        const timeout=window.setTimeout(()=>reject(new Error("Stockfish analysis engine timed out while starting.")),30000);
        reviewWorker.onmessage=e=>{
          const line=String(e.data||"");
          if(line==="uciok")reviewWorker.postMessage("isready");
          if(line==="readyok"){clearTimeout(timeout);reviewWorker.postMessage("setoption name MultiPV value 3");resolve();}
          if(line.startsWith("CHESSVERSE_ENGINE_LOAD_ERROR:")){clearTimeout(timeout);reject(new Error(line));}
        };
        reviewWorker.onerror=()=>{clearTimeout(timeout);reject(new Error("Could not start the analysis worker."));};
        reviewWorker.postMessage("uci");
      });
      for(let i=0;i<moves.length;i++){
        const mv=moves[i],fen=replay.fen(),uci=mv.from+mv.to+(mv.promotion||"");
        const progress=Math.round((i/moves.length)*100);
        const bar=$("review-progress-bar"),label=$("review-progress-text");
        if(bar)bar.style.width=progress+"%";
        if(label)label.textContent="Analysing move "+(i+1)+" of "+moves.length+" · depth "+depth;
        const best=await engineSearch(reviewWorker,fen,depth);
        const bestInfo=best.info[1]||Object.values(best.info).sort((a,b)=>b.depth-a.depth)[0];
        const bestScore=scoreNumber(bestInfo);
        const played=await engineSearch(reviewWorker,fen,depth,uci);
        const playedInfo=played.info[1]||Object.values(played.info).sort((a,b)=>b.depth-a.depth)[0];
        const playedScore=scoreNumber(playedInfo);
        const loss=bestScore===null||playedScore===null?0:Math.max(0,bestScore-playedScore);
        const bestUci=best.bestmove||"";
        const bestGame=new Chess(fen);
        const bestMove=bestUci&&bestUci!=="(none)"?bestGame.move({from:bestUci.slice(0,2),to:bestUci.slice(2,4),promotion:bestUci[4]||"q"}):null;
        const legalCount=replay.moves().length;
        const after=new Chess(fen);after.move({from:mv.from,to:mv.to,promotion:mv.promotion||"q"});
        const movedPiece=fen.split(" ")[0]; // Material-sacrifice heuristic: immediate legal capture of the moved piece.
        const targetPiece=after.get(mv.to);
        const sacrifice=!!targetPiece&&pieceValue[targetPiece.type]>=3&&after.moves({verbose:true}).some(x=>x.to===mv.to&&x.captured);
        const book=isBookMove(prefix,uci);
        const classification=moveClass(loss,legalCount,sacrifice,book);
        const pv=bestInfo?.pv||"";
        reviewResults.push({
          moveNumber:(Math.floor(i/2)+1)+(mv.color==="b"?"…":""),
          san:mv.san, color:mv.color, uci, bestUci, bestSan:bestMove?bestMove.san:"Unavailable",
          loss,classification,pvSan:pvSan(fen,pv),
          candidates:Object.keys(best.info).sort((a,b)=>Number(a)-Number(b)).map(k=>{const x=best.info[k],n=scoreNumber(x);return {san:pvSan(fen,x.pv),score:x.type==="mate"?"Mate "+x.value:(n>=0?"+":"")+n.toFixed(2)};}),
          bestEvalText:bestInfo?(bestInfo.type==="mate"?"Mate "+bestInfo.value:(bestScore>=0?"+":"")+bestScore.toFixed(2)):"—",
          playedEvalText:playedInfo?(playedInfo.type==="mate"?"Mate "+playedInfo.value:(playedScore>=0?"+":"")+playedScore.toFixed(2)):"—"
        });
        replay.move({from:mv.from,to:mv.to,promotion:mv.promotion||"q"});
        prefix.push(uci);
      }
      const bar=$("review-progress-bar"),label=$("review-progress-text");
      if(bar)bar.style.width="100%";if(label)label.textContent="Analysis complete.";
      renderReview();say("Game analysis complete. Select any move to see its explanation.");
    }catch(err){
      $("review-output").innerHTML='<p class="analysis-error">'+escapeHtml(err.message||"Analysis failed.")+'</p><p class="empty">Check that Stockfish is available, then try Review game again.</p>';
      say("Game analysis could not finish: "+(err.message||"Unknown error."));
    }finally{
      if(reviewWorker){reviewWorker.terminate();reviewWorker=null;}
      reviewRunning=false;$("review").disabled=false;$("review").textContent="Review game";
    }
  }

  function newGame() {
    if (engine && thinking) engine.postMessage('stop');
    game.reset(); clearSelection(); lastMove=null; thinking=false; pendingPromotion=null; queuedPremove=null; resetClock();
    $('promotion-modal').hidden=true;
    reviewResults=[]; $('review-output').innerHTML='<span class="empty">Play a game, then choose Review game.</span>';
    say(engineReady ? 'New game started. You play White.' : 'New game started. Loading Stockfish…');
    render();
  }
  $('new-game').addEventListener('click',newGame);
  if($('sound-toggle')) $('sound-toggle').addEventListener('click',()=>{soundEnabled=!soundEnabled;localStorage.setItem('chessverse-sound',soundEnabled?'on':'off');syncSoundButton();if(soundEnabled)playTone(560,0,.09,'triangle');say(soundEnabled?'Move sounds enabled.':'Move sounds muted.');});
  function syncCustomTimeControls(){const show=$('time-control').value==='custom';$('custom-time-controls').hidden=!show;resetClock();render();say('Time control updated. Start a new game to use it.');}
  $('time-control').addEventListener('change',syncCustomTimeControls);
  ['custom-minutes','custom-increment'].forEach(id=>$(id).addEventListener('change',()=>{if($('time-control').value==='custom'){resetClock();render();say('Custom clock updated. Start a new game to use it.');}}));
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
  $('review').addEventListener('click',runReview);
  $('level').addEventListener('change',()=>{ $('ai-level-label').textContent='Level '+level(); say('Stockfish search depth updated for the next move.'); });
  $('cancel-promotion').addEventListener('click',()=>{pendingPromotion=null;$('promotion-modal').hidden=true;clearSelection();render();});
  $('ai-level-label').textContent='Level '+level();
  syncSoundButton(); resetClock(); initEngine(); render();
})();