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
  const pieceGlyph = (color,type) => ({k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'}[type] || '');
  let selected = null, legal = [], flipped = false, thinking = false, lastMove = null;
  let gameMode = 'ai';
  let humanSide = 'w';
  const stockfishSide = () => humanSide === 'w' ? 'b' : 'w';
  // Independently randomize the human side for every new bot game (50/50).
  function chooseHumanSide(){
    return (crypto.getRandomValues(new Uint8Array(1))[0]&1) ? 'b' : 'w';
  }
  let pointerDrag = null, dragGhost = null, suppressBoardClick = false;
  let reviewPosition = null, reviewIndex = -1, gameBrowsePly = null;
  let engine = null, engineReady = false, pendingPromotion = null, dragFrom = null;
  let premoveMode = false, queuedPremoves = [];
  const LOCAL_MATCH_KEY='chessverse-local-match-history-v1';
  let gameStartedAt=Date.now(), savedGamePgn='';
  function readLocalMatches(){try{return JSON.parse(localStorage.getItem(LOCAL_MATCH_KEY)||'[]')}catch(e){return []}}
  function renderLocalHistory(){
    const host=$('local-history-list');if(!host)return;
    const rows=readLocalMatches();
    if(!rows.length){host.innerHTML='<span class="empty">Your games on this device will appear here.</span>';return;}
    host.innerHTML=rows.slice(0,30).map((m,i)=>'<article class="local-match"><div><b>'+String(m.mode||'Local').replace(/[&<>"]/g,'')+'</b><small>'+new Date(m.date).toLocaleString()+'</small></div><strong>'+String(m.result||'Unfinished').replace(/[&<>"]/g,'')+'</strong><details><summary>View moves ('+(m.moves||[]).length+')</summary><p>'+((m.moves||[]).join(' ')||'No moves recorded.')+'</p><button type="button" data-local-pgn="'+i+'">Copy PGN</button></details></article>').join('');
    host.querySelectorAll('[data-local-pgn]').forEach(b=>b.addEventListener('click',async()=>{const m=readLocalMatches()[Number(b.dataset.localPgn)];try{await navigator.clipboard.writeText(m.pgn||'');say('Saved game PGN copied.')}catch(e){say('Clipboard unavailable.')}}));
  }
  function saveLocalMatch(result){
    if(gameMode==='online'||!game.history().length)return;
    const pgn=game.pgn();if(!pgn||pgn===savedGamePgn)return;
    const rows=readLocalMatches();
    rows.unshift({date:new Date(gameStartedAt).toISOString(),mode:gameMode==='pvp'?'Local PvP':'vs Stockfish',result,moves:game.history(),pgn,fen:game.fen()});
    try{localStorage.setItem(LOCAL_MATCH_KEY,JSON.stringify(rows.slice(0,100)));savedGamePgn=pgn;renderLocalHistory();}catch(e){say('Could not save local match history: device storage is full.');}
  }
  function buildPremovePosition(){
    const position=new Chess(game.fen());
    for(const queued of queuedPremoves){
      try{
        const fields=position.fen().split(' ');
        fields[1]=queued.color;
        fields[3]='-';
        const turnPosition=new Chess(fields.join(' '));
        const move=turnPosition.move({from:queued.from,to:queued.to,promotion:'q'});
        if(move) { position.load(turnPosition.fen()); }
      }catch(e){}
    }
    return position;
  }
  function legalPremoveMoves(from,color){
    try{
      const position=buildPremovePosition();
      const piece=position.get(from);
      if(!piece||piece.color!==color)return [];
      const fields=position.fen().split(' ');
      fields[1]=color;fields[3]='-';
      const turnPosition=new Chess(fields.join(' '));
      return turnPosition.moves({square:from,verbose:true}).filter(m=>{
        const target=position.get(m.to);
        if(target&&target.color===color)return false;
        if(piece.type==='p'&&from[0]===m.to[0]){
          if(target)return false;
          const fr=Number(from[1]),tr=Number(m.to[1]);
          if(Math.abs(tr-fr)===2){
            const middle=from[0]+String((fr+tr)/2);
            if(position.get(middle))return false;
          }
        }
        return true;
      });
    }catch(e){return [];}
  }
  function queuePremove(from,to,color){
    if(game.history().length===0&&color==='b'){say('White must make the first move. Black premoves are locked until then.');return;}
    if(!from||!to||from===to)return;
    const virtual=buildPremovePosition();
    const piece=virtual.get(from);
    if(!piece||piece.color!==color){say('That square does not contain your queued piece.');return;}
    const legalTargets=legalPremoveMoves(from,color);
    if(!legalTargets.some(m=>m.to===to)){
      say('Illegal premove: '+from+' cannot move to '+to+'.');
      clearSelection();render();return;
    }
    if(queuedPremoves.some(p=>p.from===from&&p.to===to&&p.color===color))return;
    queuedPremoves.push({from,to,color});
    clearSelection();render();
    say('Premove #'+queuedPremoves.length+': '+from+' → '+to+' queued.');
  }
  function executeQueuedPremove(){
    if(!queuedPremoves.length||game.game_over()||clockExpired)return false;
    const at=queuedPremoves.findIndex(p=>p.color===game.turn());
    if(at<0)return false;
    const p=queuedPremoves.splice(at,1)[0];
    const candidates=game.moves({square:p.from,verbose:true}).filter(m=>m.to===p.to);
    const promotionMove=candidates.find(m=>m.flags&&m.flags.indexOf('p')!==-1);
    if(promotionMove){
      // A queued promotion must still let the player choose Q/R/B/N.
      showPromotion(p.from,p.to);
      say('Choose the piece for your promotion.');
      return true;
    }
    const move=game.move({from:p.from,to:p.to});
    if(!move){say('A queued premove was no longer legal and was skipped.');render();return false;}
    lastMove=move;playMoveSound(move);clearSelection();addIncrement(move.color);renderAnimatedMove(move);
    if(game.game_over())finish();
    return true;
  }
  let whiteMs = 300000, blackMs = 300000, incrementMs = 0, clockStarted = false, clockTimer = null, lastTick = 0, clockExpired = false;
  let engineFailed = false;


  // ChessVerse Online: Supabase Auth, matchmaking, move persistence and live sync.
  const SUPABASE_URL = 'https://ilmsfsdqfbjhvnsdpjht.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_JLl7RqvEu8f7dURZg5r-Kw_WyMNJLPf';
  const sb = window.supabase?.createClient ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;
  let onlineUser=null, onlineProfile=null, onlineGameId=null, onlineSide=null, onlineGameStatus=null, onlineChannel=null, onlineBusy=false;
  const onlinePanel=$('online-panel');
  function onlineSay(message){ if($('online-message')) $('online-message').textContent=message; }
  function syncOnlinePanel(){
    if(onlinePanel) onlinePanel.hidden=gameMode!=='online';
    if($('google-signin')) $('google-signin').hidden=!!onlineUser;
    if($('google-signout')) $('google-signout').hidden=!onlineUser;
    if($('find-match')) $('find-match').disabled=!onlineUser||onlineBusy||!sb;
    if($('online-account')) $('online-account').textContent=onlineUser ? ('Signed in as '+(onlineProfile?.username||onlineUser.email||'ChessVerse player')) : 'Sign in to save your profile and game history.';
    if($('online-connection')) $('online-connection').textContent=sb?'Backend connected':'Backend unavailable';
  }
  async function refreshOnlineProfile(){
    if(!sb||!onlineUser)return;
    const {data,error}=await sb.from('profiles').select('*').eq('id',onlineUser.id).maybeSingle();
    if(!error) onlineProfile=data;
  }
  async function refreshOnlineHistory(){
    if(!sb||!onlineUser||!$('online-history-list'))return;
    const {data,error}=await sb.from('games').select('id,white_player_id,black_player_id,status,result,finish_reason,created_at,finished_at,time_control').or('white_player_id.eq.'+onlineUser.id+',black_player_id.eq.'+onlineUser.id).eq('status','completed').order('finished_at',{ascending:false}).limit(12);
    if(error){$('online-history-list').textContent='Could not load game history.';return;}
    if(!data?.length){$('online-history-list').innerHTML='<span class="empty">No completed online games yet.</span>';return;}
    $('online-history-list').innerHTML=data.map(g=>{
      const mineWhite=g.white_player_id===onlineUser.id;
      const won=(g.result==='white_win'&&mineWhite)||(g.result==='black_win'&&!mineWhite);
      const draw=g.result==='draw';
      return '<div class="history-item"><span class="history-result '+(won?'won':draw?'draw':'lost')+'">'+(won?'WIN':draw?'DRAW':'LOSS')+'</span><span>'+escapeHtml(g.time_control||'Chess')+' · '+escapeHtml(g.finish_reason||'Completed')+'</span><small>'+new Date(g.finished_at||g.created_at).toLocaleDateString()+'</small></div>';
    }).join('');
  }
  async function initOnlineAuth(){
    if(!sb){syncOnlinePanel();onlineSay('Could not load the Supabase client. Refresh the page.');return;}
    try{
      const {data}=await sb.auth.getSession(); onlineUser=data.session?.user||null;
      if(onlineUser){await refreshOnlineProfile();await refreshOnlineHistory();}
      sb.auth.onAuthStateChange(async(_event,session)=>{
        onlineUser=session?.user||null;onlineProfile=null;
        if(onlineUser){await refreshOnlineProfile();await refreshOnlineHistory();}
        else {leaveOnlineChannel();onlineGameId=null;onlineSide=null;}
        syncOnlinePanel();
      });
      syncOnlinePanel();
      onlineSay(onlineUser?'You are signed in. Find an opponent when ready.':'Sign in with Google to play online.');
    }catch(e){onlineSay('Authentication could not be initialized: '+e.message);}
  }
  async function googleSignIn(){
    if(!sb)return;
    const {error}=await sb.auth.signInWithOAuth({provider:'google',options:{redirectTo:location.href}});
    if(error)onlineSay('Google sign-in is not configured yet: '+error.message);
  }
  async function googleSignOut(){if(sb){await sb.auth.signOut();onlineSay('Signed out.');}}
  function leaveOnlineChannel(){if(sb&&onlineChannel){sb.removeChannel(onlineChannel);onlineChannel=null;}}
  async function syncOnlineGame(){
    if(!sb||!onlineGameId)return;
    const {data:row,error}=await sb.from('games').select('*').eq('id',onlineGameId).maybeSingle();
    if(error||!row)return;
    const {data:moves}=await sb.from('game_moves').select('ply,uci,san,fen_after').eq('game_id',onlineGameId).order('ply',{ascending:true});
    game.reset();
    (moves||[]).forEach(m=>{try{game.move({from:m.uci.slice(0,2),to:m.uci.slice(2,4),promotion:m.uci[4]||'q'});}catch(e){}});
    onlineGameStatus=row.status;
    const history=game.history({verbose:true});lastMove=history.length?history[history.length-1]:null;
    clearSelection();queuedPremoves=[];
    if(row.status==='completed'){stopClock();onlineSay('Game finished · '+(row.result||'completed').replace('_',' '));}
    else onlineSay(row.status==='waiting'?'Waiting for an opponent…':(game.turn()===(onlineSide==='white'?'w':'b')?'Your turn.':'Opponent to move.'));
    render();
    if(row.status==='completed') refreshOnlineHistory();
  }
  function watchOnlineGame(){
    leaveOnlineChannel();
    if(!sb||!onlineGameId)return;
    onlineChannel=sb.channel('chessverse-game-'+onlineGameId)
      .on('postgres_changes',{event:'*',schema:'public',table:'games',filter:'id=eq.'+onlineGameId},()=>syncOnlineGame())
      .on('postgres_changes',{event:'INSERT',schema:'public',table:'game_moves',filter:'game_id=eq.'+onlineGameId},()=>syncOnlineGame())
      .subscribe();
  }
  async function findOnlineMatch(){
    if(!sb||!onlineUser||onlineBusy)return;
    onlineBusy=true;syncOnlinePanel();onlineSay('Finding an opponent…');
    try{
      const tc=$('time-control').value==='custom' ? (Math.min(180,Math.max(1,Number($('custom-minutes').value)||5))+'+'+Math.min(600,Math.max(0,Number($('custom-increment').value)||0))) : $('time-control').value;
      const {data,error}=await sb.rpc('find_or_create_chess_match',{p_time_control:tc});
      if(error)throw error;
      onlineGameId=typeof data==='string'?data:(Array.isArray(data)?data[0]:data?.id);
      if(!onlineGameId)throw new Error('Matchmaking did not return a game ID.');
      const {data:row,error:loadError}=await sb.from('games').select('*').eq('id',onlineGameId).single();
      if(loadError)throw loadError;
      onlineSide=row.white_player_id===onlineUser.id?'white':'black';
      gameMode='online';$('game-mode').value='online';flipped=onlineSide==='black';
      reviewPosition=null;reviewResults=[];resetClock();
      await syncOnlineGame();watchOnlineGame();
      onlineSay(row.status==='waiting'?'Match created. Waiting for an opponent…':'Opponent found! You are playing '+onlineSide+'.');
      say('Online match ready. '+(onlineSide==='white'?'You play White.':'You play Black.'));
    }catch(e){onlineSay('Could not find a match: '+e.message);}
    finally{onlineBusy=false;syncOnlinePanel();}
  }
  async function onlineCommitMove(from,to,promotion){
    if(onlineBusy||!onlineGameId||!onlineUser||!onlineSide||onlineGameStatus!=='active')return;
    const myTurn=onlineSide==='white'?'w':'b';
    if(game.history().length===0&&game.turn()!=='w'){onlineSay('White must make the first move.');return;}
    if(game.turn()!==myTurn){onlineSay('Wait for your opponent to move.');return;}
    const test=new Chess(game.fen()),move=test.move({from,to,promotion:promotion||'q'});
    if(!move)return;
    onlineBusy=true;syncOnlinePanel();
    try{
      const nextPly=game.history().length+1;
      const {error}=await sb.rpc('submit_chess_move',{p_game_id:onlineGameId,p_expected_ply:nextPly,p_san:move.san,p_uci:move.from+move.to+(move.promotion||''),p_fen_after:test.fen(),p_pgn:test.pgn(),p_clock_ms:null});
      if(error)throw error;
      await syncOnlineGame();
      if(test.game_over()){
        const result=test.in_checkmate()?(test.turn()==='w'?'black_win':'white_win'):'draw';
        const {error:finishError}=await sb.rpc('finish_chess_game',{p_game_id:onlineGameId,p_result:result,p_reason:test.in_checkmate()?'checkmate':'draw'});
        if(finishError)throw finishError;
        await syncOnlineGame();
      }
      onlineSay(game.game_over()?'Game finished.':(game.turn()===myTurn?'Your turn.':'Move sent. Waiting for opponent…'));
    }catch(e){onlineSay('Move was not saved: '+e.message);await syncOnlineGame();}
    finally{onlineBusy=false;syncOnlinePanel();}
  }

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
  function playWoodTap(capture=false, delay=0) {
    if(!soundEnabled)return;
    try{
      const Ctx=window.AudioContext||window.webkitAudioContext;if(!Ctx)return;
      if(!audioContext)audioContext=new Ctx();if(audioContext.state==='suspended')audioContext.resume();
      const t=audioContext.currentTime+delay, duration=capture?.105:.065;
      const buffer=audioContext.createBuffer(1,Math.ceil(audioContext.sampleRate*duration),audioContext.sampleRate), data=buffer.getChannelData(0);
      for(let i=0;i<data.length;i++) data[i]=(Math.random()*2-1)*Math.pow(1-i/data.length, capture?3.8:5.5);
      const noise=audioContext.createBufferSource(), filter=audioContext.createBiquadFilter(), gain=audioContext.createGain();
      noise.buffer=buffer;filter.type='lowpass';filter.frequency.setValueAtTime(capture?780:1250,t);
      gain.gain.setValueAtTime(capture?.17:.105,t);gain.gain.exponentialRampToValueAtTime(.0001,t+duration);
      noise.connect(filter);filter.connect(gain);gain.connect(audioContext.destination);noise.start(t);noise.stop(t+duration);
      const body=audioContext.createOscillator(), bodyGain=audioContext.createGain();body.type='sine';body.frequency.setValueAtTime(capture?125:185,t);body.frequency.exponentialRampToValueAtTime(65,t+.055);
      bodyGain.gain.setValueAtTime(capture?.12:.075,t);bodyGain.gain.exponentialRampToValueAtTime(.0001,t+.075);body.connect(bodyGain);bodyGain.connect(audioContext.destination);body.start(t);body.stop(t+.08);
    }catch(e){}
  }
  function playMoveSound(move) {
    if(!soundEnabled||!move)return;
    if(move.flags&&(move.flags.includes('k')||move.flags.includes('q'))){playWoodTap(false,0);playWoodTap(false,.09);return;}
    playWoodTap(!!move.captured);
    if(move.san&&move.san.includes('+'))playTone(760,.035,.09,'sine',.025);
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
  function ensureEvalBar() {
    const wrap=boardEl.closest('.board-wrap');
    if(!wrap || wrap.querySelector('.eval-meter')) return;
    const meter=document.createElement('div'); meter.className='eval-meter'; meter.setAttribute('aria-label','Position evaluation');
    meter.innerHTML='<div class="eval-dark"></div><div class="eval-white" id="eval-white-fill"></div><span class="eval-score" id="eval-score">0.0</span>';
    wrap.appendChild(meter);
  }
  function updateEvaluation(cp, mate) {
    const score=mate!==undefined ? (mate>0?'+M'+Math.abs(mate):'-M'+Math.abs(mate)) : (cp>0?'+':'')+cp.toFixed(1);
    const whiteShare=mate!==undefined ? (mate>0?100:0) : 50+50*Math.tanh(cp/4);
    const fill=$('eval-white-fill'), label=$('eval-score');
    if(fill) fill.style.height=Math.max(2,Math.min(98,whiteShare))+'%';
    if(label) label.textContent=score;
  }
  function gamePositionAt(ply){const pos=new Chess();game.history({verbose:true}).slice(0,ply).forEach(m=>pos.move({from:m.from,to:m.to,promotion:m.promotion||'q'}));return pos;}
  function updateGameMoveNav(){const total=game.history().length,view=gameBrowsePly===null?total:gameBrowsePly,prev=$('game-move-prev'),next=$('game-move-next'),label=$('game-move-count');if(label)label.textContent=view+' / '+total;if(prev)prev.disabled=view<=0;if(next)next.disabled=view>=total;}
  function render() {
    // Keep the human player's own color at the bottom; never let a stale Flip
    // state put the opponent's army beside the You label.
    if(gameMode==='ai') flipped=humanSide==='b';
    else if(gameMode==='online') flipped=onlineSide==='black';
    else flipped=false;
    ensureEvalBar();
    boardEl.innerHTML = '';
    const browsingGame=gameBrowsePly!==null&&!reviewPosition?gamePositionAt(gameBrowsePly):null;
    const displayGame = reviewPosition ? new Chess(reviewPosition) : (browsingGame||game);
    const browseHistory=game.history({verbose:true});
    const displayLastMove = reviewPosition && reviewResults[reviewIndex] ? {from:reviewResults[reviewIndex].uci.slice(0,2),to:reviewResults[reviewIndex].uci.slice(2,4)} : (browsingGame?(browseHistory[gameBrowsePly-1]||null):lastMove);
    const {ranks, cols} = coords();
    const checkedKingColor=displayGame.in_check()?displayGame.turn():null;
    const checkedKingSquare=checkedKingColor?displayGame.board().flatMap((row,r)=>row.map((p,f)=>p&&p.type==='k'&&p.color===checkedKingColor?files[f]+(8-r):null)).find(Boolean):null;
    const matePosition=displayGame.in_checkmate();
    // Build transparent future-piece ghosts for every queued premove in sequence.
    const premoveGhosts=new Map();
    if(!reviewPosition&&gameBrowsePly===null&&premoveMode&&queuedPremoves.length){
      const virtualBoard=new Chess(game.fen());
      queuedPremoves.forEach((pm,index)=>{
        try{
          const fields=virtualBoard.fen().split(' ');fields[1]=pm.color;fields[3]='-';
          const turnBoard=new Chess(fields.join(' '));
          const movingPiece=turnBoard.get(pm.from);
          if(!movingPiece||movingPiece.color!==pm.color)return;
          const ghost={type:movingPiece.type,color:movingPiece.color,index:index+1};
          if(!premoveGhosts.has(pm.to))premoveGhosts.set(pm.to,[]);
          premoveGhosts.get(pm.to).push(ghost);
          const moved=turnBoard.move({from:pm.from,to:pm.to,promotion:'q'});
          if(moved)virtualBoard.load(turnBoard.fen());
        }catch(e){}
      });
    }
    ranks.forEach(rank => cols.forEach(file => {
      const sq = files[file] + rank, piece = displayGame.get(sq);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'square ' + (((file + rank) % 2 === 0) ? 'light' : 'dark');
      btn.dataset.square = sq;
      btn.setAttribute('role','gridcell');
      btn.setAttribute('aria-label', sq + (piece ? ' ' + (piece.color === 'w' ? 'white ' : 'black ') + piece.type : ' empty'));
      if (selected === sq) btn.classList.add('selected');
      const fromNumbers=[],toNumbers=[];
      queuedPremoves.forEach((pm,index)=>{
        if(pm.from===sq){btn.classList.add('premove-from-square');fromNumbers.push(index+1);}
        if(pm.to===sq){btn.classList.add('premove-to-square');toNumbers.push(index+1);}
      });
      const addPremoveNumbers=(numbers,kind)=>{
        if(!numbers.length)return;
        const marks=document.createElement('span');
        marks.className='premove-number-list '+(kind==='from'?'premove-from-numbers':'premove-to-numbers');
        marks.textContent=numbers.map(n=>'#'+n).join(' ');
        marks.title=queuedPremoves.map((pm,index)=>({pm,index})).filter(x=>(kind==='from'?x.pm.from:x.pm.to)===sq).map(x=>'#'+(x.index+1)+' '+x.pm.from+' → '+x.pm.to).join(' · ');
        btn.appendChild(marks);
      };
      addPremoveNumbers(fromNumbers,'from');
      addPremoveNumbers(toNumbers,'to');
      if(displayLastMove?.from===sq){btn.classList.add('last','last-from');btn.dataset.moveMark='FROM';btn.title='Last move: '+displayLastMove.from+' → '+displayLastMove.to+' (origin)';}if(displayLastMove?.to===sq){btn.classList.add('last','last-to');btn.dataset.moveMark='TO';btn.title='Last move: '+displayLastMove.from+' → '+displayLastMove.to+' (destination)';}
      if(sq===checkedKingSquare)btn.classList.add(matePosition?'checkmate-square':'check-square');
      if (legal.some(m => m.to === sq)) btn.classList.add(piece ? 'capture' : 'legal');
      const ghosts=premoveGhosts.get(sq)||[];
      if(ghosts.length){
        const ghostLayer=document.createElement('span');
        ghostLayer.className='premove-ghost-layer';
        ghosts.forEach(ghost=>{
          const ghostPiece=document.createElement('span');
          ghostPiece.className='premove-ghost '+(ghost.color==='w'?'piece-white':'piece-black');
          ghostPiece.textContent=pieceGlyph(ghost.color,ghost.type);
          ghostPiece.title='Premove #'+ghost.index+' future piece';
          ghostLayer.appendChild(ghostPiece);
        });
        btn.appendChild(ghostLayer);
      }
      if (piece) {
        const span = document.createElement('span');
        span.className = 'piece ' + (piece.color === 'w' ? 'piece-white' : 'piece-black');
        span.draggable = false;
        span.textContent = pieceGlyph(piece.color,piece.type);
        btn.appendChild(span);
      }
      if ((!flipped && rank === 1) || (flipped && rank === 8)) {
        const c = document.createElement('i'); c.className = 'coords'; c.textContent = files[file]; btn.appendChild(c);
      }
      if ((flipped && file === 7) || (!flipped && file === 0)) {
        const r = document.createElement('i'); r.className = 'rank-coord'; r.textContent = rank; btn.appendChild(r);
      }
      btn.addEventListener('click', () => { if (!reviewPosition && gameBrowsePly===null && !suppressBoardClick) onSquare(sq); });
      btn.addEventListener('dragover', e => { if (dragFrom) e.preventDefault(); });
      btn.addEventListener('drop', e => {
        e.preventDefault();
        if (dragFrom && !reviewPosition && gameBrowsePly===null) { const from = dragFrom; dragFrom = null; attemptMove(from, sq); }
      });
      boardEl.appendChild(btn);
    }));
    updateGameMoveNav();
    $('turn-status').textContent = reviewPosition ? 'Reviewing move '+(reviewIndex+1) : (gameBrowsePly!==null?'Viewing move '+gameBrowsePly+' / '+game.history().length : (game.game_over() ? 'Game finished' : (gameMode==='pvp' ? (game.turn()==='w'?'White to move':'Black to move') : gameMode==='online' ? (game.turn()===(onlineSide==='white'?'w':'b')?'Your turn — '+(onlineSide==='white'?'White':'Black'):'Opponent to move') : (game.turn() === humanSide ? 'Your turn — '+(humanSide==='w'?'White':'Black') : 'Stockfish to move'))));
    // The board is oriented from the human player's side: their pieces and
    // player bar are always at the bottom. Never infer colors from DOM labels.
    const topName=$('opponent-name');
    const topStatus=$('ai-status');
    const bottomBar=document.querySelector('.board-panel > .bottom-player');
    const topBar=document.querySelector('.board-panel > .playerbar:not(.bottom-player)');
    const bottomName=bottomBar?.querySelector('b');
    const bottomStatus=$('turn-status');
    const playerColor=gameMode==='online'?(onlineSide==='white'?'White':'Black'):(gameMode==='pvp'?'White':(humanSide==='w'?'White':'Black'));
    const topColor=flipped?'White':'Black';
    const bottomColor=flipped?'Black':'White';
    const humanColor=playerColor;
    const labelFor=color=>gameMode==='pvp'?(color==='White'?'Player 1':'Player 2'):gameMode==='online'?(color===playerColor?'You':'Opponent'):(color===humanColor?'You':'ChessVerse AI');
    if(topName)topName.textContent=topColor+' · '+labelFor(topColor);
    if(bottomName)bottomName.textContent=bottomColor+' · '+labelFor(bottomColor);
    if(topStatus)topStatus.textContent=gameMode==='pvp'?'Local player':gameMode==='online'?'Online match':(topColor===humanColor?'Your side':'Computer opponent');
    if(bottomStatus)bottomStatus.textContent=reviewPosition?'Reviewing move '+(reviewIndex+1):(gameBrowsePly!==null?'Viewing move '+gameBrowsePly+' / '+game.history().length:(game.game_over()?'Game finished':(gameMode==='pvp'?(game.turn()==='w'?'White to move':'Black to move'):gameMode==='online'?(game.turn()===(onlineSide==='white'?'w':'b')?'Your turn — '+playerColor:'Opponent to move'):(game.turn()===humanSide?'Your turn — '+humanColor:'Stockfish to move'))));
    // Attach each clock beside the matching color's name, just like chess.com.
    const whiteClock=$('white-clock'), blackClock=$('black-clock');
    const topClock=topColor==='White'?whiteClock:blackClock;
    const bottomClock=bottomColor==='White'?whiteClock:blackClock;
    if(topClock&&topBar)topBar.appendChild(topClock);
    if(bottomClock&&bottomBar)bottomBar.appendChild(bottomClock);
    $('game-state').textContent = reviewPosition ? 'REVIEW' : (game.game_over() ? 'FINISHED' : (thinking ? 'THINKING' : 'IN PLAY'));
    $('ai-status').textContent = gameMode==='pvp' ? 'Two local players' : (engineFailed ? 'Engine unavailable' : (thinking ? 'Stockfish is thinking…' : 'Stockfish 19 Lite opponent'));
    if($('ai-level-label'))$('ai-level-label').textContent=gameMode==='pvp'?'P1':gameMode==='online'?'ONLINE':'Level '+level();
    const bottomRating=document.querySelector('.bottom-player .rating');if(bottomRating)bottomRating.textContent=gameMode==='pvp'?'P2':gameMode==='online'?'ONLINE':'YOU';
    if ($('white-clock')) { $('white-clock').textContent = fmt(whiteMs); $('black-clock').textContent = fmt(blackMs); }
    if ($('premove-toggle')) $('premove-toggle').textContent = 'Premove: ' + (premoveMode ? 'On' : 'Off');
    renderMoves();
    if (reviewPosition) drawReviewArrow();
  }
  function renderAnimatedMove(move) {
    const fromEl=boardEl.querySelector('[data-square="'+move.from+'"]');
    const toEl=boardEl.querySelector('[data-square="'+move.to+'"]');
    const fromRect=fromEl&&fromEl.getBoundingClientRect();
    const toRect=toEl&&toEl.getBoundingClientRect();
    render();
    if(!fromRect||!toRect||!boardEl.animate)return;
    const pieceEl=boardEl.querySelector('[data-square="'+move.to+'"] .piece');
    if(!pieceEl||!pieceEl.animate)return;
    const dx=fromRect.left-toRect.left,dy=fromRect.top-toRect.top;
    const base=getComputedStyle(pieceEl).transform;
    pieceEl.animate([{transform:'translate('+dx+'px,'+dy+'px) '+base},{transform:base}],{duration:165,easing:'cubic-bezier(.2,.75,.25,1)'});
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
  function startClock() { if(clockStarted||clockExpired) return; clockStarted=true; lastTick=Date.now(); clockTimer=setInterval(()=>{ const now=Date.now(), elapsed=now-lastTick; lastTick=now; if(game.turn()==='w') whiteMs-=elapsed; else blackMs-=elapsed; if(whiteMs<=0||blackMs<=0){ whiteMs=Math.max(0,whiteMs); blackMs=Math.max(0,blackMs); clockExpired=true; stopClock(); if(engine&&thinking) engine.postMessage('stop'); thinking=false; say(gameMode==='pvp' ? (whiteMs===0?'Time out — Black wins.':'Time out — White wins.') : (whiteMs===0?'Time out — Stockfish wins.':'Time out — you win!')); $('game-state').textContent='TIME OUT'; render(); return; } if($('white-clock')) $('white-clock').textContent=fmt(whiteMs); if($('black-clock')) $('black-clock').textContent=fmt(blackMs); },250); }
  function addIncrement(color) { if(color==='w') whiteMs+=incrementMs; else blackMs+=incrementMs; }
  function executePremove(){
    if(gameMode!=='ai'||!queuedPremoves.length||game.turn()!==humanSide||game.game_over()||clockExpired)return false;
    const p=queuedPremoves.shift();
    const m=game.move({from:p.from,to:p.to,promotion:'q'});
    if(m){lastMove=m;playMoveSound(m);clearSelection();addIncrement(m.color);renderAnimatedMove(m);if(game.game_over())finish();else window.setTimeout(aiMove,100);return true;}
    say('Queued premove was no longer legal and was skipped.');render();return false;
  }
  function onSquare(sq) {
    if (game.game_over() || clockExpired || pendingPromotion) return;
    if(game.history().length===0&&game.get(sq)?.color==='b'){
      say('White must make the first move. Black cannot move or premove yet.');return;
    }
    const virtualCandidate=premoveMode&&gameMode==='pvp'?buildPremovePosition().get(sq):game.get(sq);
    if(premoveMode && (gameMode==='ai' && (thinking || game.turn()!==humanSide) || gameMode==='pvp' && (selected || (virtualCandidate&&virtualCandidate.color!==game.turn())))){
      const virtual=buildPremovePosition();
      const p=virtual.get(sq);
      if(selected && sq!==selected){
        const fromPiece=virtual.get(selected);
        if(fromPiece){
          if(gameMode==='pvp' && fromPiece.color===game.turn())attemptMove(selected,sq);
          else queuePremove(selected,sq,fromPiece.color);
        }
        return;
      }
      if(p && (gameMode==='pvp'?p.color!==game.turn():p.color===humanSide)){selected=sq;legal=[];render();return;}
      if(selected){clearSelection();render();}return;
    }
    if (gameMode==='ai' && (thinking || game.turn() !== humanSide)) return;
    const p = game.get(sq);
    // If a piece is already selected, clicking any legal destination (including an
    // occupied enemy square) must move/capture. Check this BEFORE rejecting enemy pieces.
    if (selected && legal.some(m => m.to === sq)) { attemptMove(selected, sq); return; }
    const canSelect = p && (gameMode==='pvp' ? p.color===game.turn() : gameMode==='online' ? p.color===(onlineSide==='white'?'w':'b') : p.color===humanSide);
    if (canSelect) {
      selected = sq;
      legal = game.moves({square:sq, verbose:true});
    } else {
      clearSelection();
    }
    render();
  }
  function attemptMove(from, to) {
    // Local PvP opening lock: no Black move or premove is accepted before White's first move.
    if(game.history().length===0&&game.get(from)?.color!=='w'){say('White must make the first move. Black cannot move or premove yet.');return;}
    if(game.history().length===0&&game.turn()!=='w'){say('White must make the first move.');return;}
    if (premoveMode && gameMode==='ai' && (thinking || game.turn() !== humanSide)) { queuePremove(from,to,humanSide); return; }
    if (premoveMode && gameMode==='pvp' && game.get(from)?.color!==game.turn()) { const virtualPiece=buildPremovePosition().get(from);if(virtualPiece)queuePremove(from,to,virtualPiece.color);return; }
    if ((gameMode==='ai' && (thinking || game.turn() !== humanSide)) || (gameMode==='online' && (!onlineGameId || onlineGameStatus!=='active' || onlineBusy || game.turn()!==(onlineSide==='white'?'w':'b'))) || game.game_over() || clockExpired) return;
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
      b.innerHTML = '<span class="promotion-piece '+(game.turn()==='w'?'piece-white':'piece-black')+'">'+pieceGlyph(game.turn(),type)+'</span><small>'+label+'</small>';
      b.type='button';
      b.setAttribute('aria-label','Promote pawn to '+label);
      b.addEventListener('click', e => {
        e.preventDefault(); e.stopPropagation();
        const p=pendingPromotion;
        if(!p)return;
        // Keep the pending choice until the move is successfully committed.
        if(gameMode==='online'){pendingPromotion=null;modal.hidden=true;onlineCommitMove(p.from,p.to,type);return;}
        const move=game.move({from:p.from,to:p.to,promotion:type});
        if(!move){say('That promotion could not be applied. Please choose again.');return;}
        pendingPromotion=null;modal.hidden=true;clearSelection();
        lastMove=move;playMoveSound(move);addIncrement(move.color);renderAnimatedMove(move);
        if(game.game_over())finish();
        else if(gameMode==='ai'&&game.turn()===stockfishSide())window.setTimeout(aiMove,120);
        else if(gameMode==='pvp'&&premoveMode)window.setTimeout(executeQueuedPremove,80);
      });
      $('promotion-options').appendChild(b);
    });
  }
  function commitMove(from,to,promotion) {
    if(gameMode==='online'){onlineCommitMove(from,to,promotion);return;}
    if(!clockStarted) startClock();
    const move = game.move({from,to,promotion:promotion || 'q'});
    clearSelection();
    if (!move) { render(); return; }
    lastMove = move; playMoveSound(move); addIncrement(move.color); renderAnimatedMove(move);
    if (game.game_over()) { finish(); return; }
    if(gameMode==='ai' && game.turn()===stockfishSide()) window.setTimeout(aiMove, 120);
    if(gameMode==='pvp' && premoveMode) window.setTimeout(executeQueuedPremove,80);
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
        if(line.startsWith('info ') && line.includes(' score ')) {
          const sm=line.match(/\\bscore\\s+(cp|mate)\\s+(-?\\d+)/);
          if(sm){let v=Number(sm[2]);if(game.turn()==='b')v=-v;if(sm[1]==='cp')updateEvaluation(v/100);else updateEvaluation(0,v);}
        }
        if (line.startsWith('CHESSVERSE_ENGINE_LOAD_ERROR:')) {
          window.clearTimeout(loadTimeout);
          engineFailed = true; engineReady = false; thinking = false;
          $('ai-status').textContent = 'Engine unavailable';
          say('Stockfish worker error: ' + line.replace('CHESSVERSE_ENGINE_LOAD_ERROR:','').trim());
          render(); return;
        }
        if (line === 'uciok') engine.postMessage('isready');
        if (line === 'readyok') { window.clearTimeout(loadTimeout); engineReady = true; engineFailed = false; $('ai-status').textContent = 'Stockfish ready'; say(humanSide==='b' && gameMode==='ai' && game.history().length===0 ? 'Stockfish (White) moves first.' : 'Stockfish 19 Lite engine ready.'); render(); if(gameMode==='ai' && game.turn()===stockfishSide()) scheduleAIMove(250); }
        if (line.startsWith('bestmove ')) {
          const uci = line.split(/\s+/)[1];
          if (uci && uci !== '(none)' && thinking && gameMode==='ai' && game.turn()===stockfishSide()) {
            const move = game.move({from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4] || 'q'});
            if (move) { lastMove = move; playMoveSound(move); addIncrement(move.color); }
          }
          thinking = false; if(lastMove) renderAnimatedMove(lastMove); else render();
          if (game.game_over()) finish(); else { say('Your turn. Stockfish has moved.'); executePremove(); }
        }
      };
      engine.onerror = event => { window.clearTimeout(loadTimeout); engineFailed = true; engineReady = false; thinking = false; render(); say('Stockfish worker failed: ' + (event && event.message ? event.message : 'script or WASM could not be loaded.')); };
      engine.postMessage('uci');
    } catch (err) { engineFailed = true; say('Could not start Stockfish in this browser.'); }
  }
  let aiStartTimer=null;
  function scheduleAIMove(delay=120){
    if(aiStartTimer)window.clearTimeout(aiStartTimer);
    aiStartTimer=window.setTimeout(()=>{
      aiStartTimer=null;
      if(gameMode!=='ai'||game.game_over()||game.turn()!==stockfishSide()||thinking)return;
      if(!engineReady){if(!engineFailed)scheduleAIMove(500);else say('Stockfish could not load. Refresh and try again.');return;}
      aiMove();
    },delay);
  }
  function aiMove() {
    // Stockfish always plays the side opposite the human, including the opening move.
    if (gameMode!=='ai' || game.game_over() || game.turn()!==stockfishSide() || thinking) return;
    if (!engine || !engineReady) { say('Stockfish is still loading. Please wait a moment.'); return; }
    if(!clockStarted) startClock();
    thinking = true; render();
    // Start a fresh UCI search directly; sending stop before position/go can
    // produce a stale bestmove and prematurely clear the thinking state.
    engine.postMessage('position fen ' + game.fen());
    const depth = [5,8,11,14,17,20][level()-1];
    engine.postMessage('go depth ' + depth);
  }
  function finish() {
    stopClock();
    const winner=game.turn()==='w'?'Black':'White';
    const msg = game.in_checkmate() ? (gameMode==='pvp' ? 'Checkmate — '+winner+' wins.' : (game.turn()==='w' ? 'Checkmate — Stockfish wins.' : 'Checkmate — you win!')) : game.in_draw() ? 'Draw game.' : 'Game over.';
    saveLocalMatch(msg); say(msg); playEndSound(game.in_checkmate()); $('ai-status').textContent = 'Game complete'; render();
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
  function moveClass(loss, legalCount, sacrifice, book, bestScore) {
    if(book)return "Book";
    if(sacrifice && loss<=0.18)return "Brilliant";
    if(legalCount===1 && loss<=0.25)return "Great";
    if(loss<=0.10)return "Best";
    if(loss<=0.25)return "Excellent";
    if(loss<=0.50)return "Good";
    if(bestScore>=2.5 && loss>=1.00)return "Miss";
    if(loss<=1.00)return "Inaccuracy";
    if(loss<=2.00)return "Mistake";
    return "Blunder";
  }
  function moveAccuracy(loss) { return Math.max(0,Math.min(100,100*Math.exp(-Math.max(0,loss)/1.65))); }
  function gameRating(items,color) { const own=items.filter(x=>x.color===color); if(!own.length)return 0; const acc=own.reduce((n,x)=>n+moveAccuracy(x.loss),0)/own.length; return Math.round(400+acc*12); }
  function sideAccuracy(items,color) { const own=items.filter(x=>x.color===color); return own.length?own.reduce((n,x)=>n+moveAccuracy(x.loss),0)/own.length:0; }
  function moveExplanation(item) {
    const bits=[];
    if(item.captured) bits.push(item.pieceName+' captures the '+item.capturedName+' on '+item.to+', removing that piece from the board.');
    else bits.push(item.pieceName+' moves from '+item.from+' to '+item.to+'.');
    if(item.check) bits.push(item.mate?'This is checkmate: the opposing king has no legal escape.':'This gives check, so the opponent must answer the king threat.');
    if(item.promotion) bits.push('The pawn promotes to a '+item.promotion+'.');
    if(item.attacks && item.attacks.length) bits.push('From '+item.to+', this piece also attacks the '+item.attacks.join(' and ')+', giving the opponent another piece to worry about.');
    if(item.developsMinor) bits.push('This develops a minor piece from its starting square, helping bring another piece into the game.');
    if(item.controlsCenter) bits.push('The move occupies a central square, helping influence important central routes and squares.');
    if(item.castles) bits.push('Castling moves the king toward safety and brings a rook into play.');
    if(item.threatenedBy) bits.push('Caution: the moved piece on '+item.to+' can be captured by the opponent’s '+item.threatenedBy+' in the resulting position.');
    if(item.classification==='Brilliant') bits.push('This is marked as a possible sacrifice. Treat the label as an engine estimate, not a guarantee.');
    else if(item.loss>100) bits.push('This move gives up a significant amount of the position’s advantage. The stronger engine choice was '+item.bestSan+'.');
    else if(item.loss>25) bits.push('A more accurate continuation was available: '+item.bestSan+'.');
    else if(item.captured) bits.push('The capture changes the material balance; check the candidate lines below for the follow-up.');
    else bits.push('The engine evaluation stays close to its preferred continuation at this analysis depth.');
    if(item.pvSan) bits.push('Likely continuation to study: '+item.pvSan+'. This is the engine’s principal line, not a forced plan in every position.');
    return bits.join(' ');
  }
  function returnToGame() {
    const wrap=boardEl.closest('.board-wrap');
    const home=document.querySelector('.board-panel');
    const bottom=document.querySelector('.bottom-player');
    if(wrap&&home&&bottom) home.insertBefore(wrap,bottom);
    const workspace=document.querySelector('.workspace');
    if(workspace) workspace.style.display='';
    reviewPosition=null; reviewIndex=-1; render();
    const analysis=document.querySelector('.analysis');
    if(analysis) analysis.classList.remove('review-active');
    const play=document.getElementById('play');
    navigateView(gameMode==='online'?'online':gameMode==='pvp'?'pvp':'bot',false);
    if(play) play.scrollIntoView({behavior:'smooth',block:'start'});
  }
  function renderReviewDetail(index) {
    const item=reviewResults[index], box=$("review-detail");
    if(!item||!box)return;
    reviewIndex=index; reviewPosition=item.afterFen; render();
    document.querySelectorAll("[data-review-index]").forEach(el=>el.classList.toggle("active",Number(el.dataset.reviewIndex)===index));
    const tone = item.classification==='Brilliant'?'✨':(['Best','Great','Excellent'].includes(item.classification)?'⭐':(['Mistake','Blunder'].includes(item.classification)?'⚠️':'💡'));
    box.innerHTML=
      '<div class="coach-card"><div class="coach-avatar">♟</div><div class="coach-copy"><div class="coach-heading"><b>ChessVerse Coach</b><span class="move-badge '+item.classification.toLowerCase()+'">'+tone+' '+escapeHtml(item.classification)+'</span></div><p>'+escapeHtml(moveExplanation(item))+'</p><small>Move '+(index+1)+' of '+reviewResults.length+' · Eval loss '+item.loss.toFixed(2)+'</small></div></div>'+
      '<div class="review-selected"><div><small>YOUR MOVE</small><strong>'+escapeHtml(item.san)+'</strong></div><div><small>BEST MOVE</small><strong>'+escapeHtml(item.bestSan)+'</strong></div><div><small>POSITION EVALUATION</small><strong>'+escapeHtml(item.bestEvalText)+' → '+escapeHtml(item.playedEvalText)+'</strong></div></div>'+
      '<div class="pv-box"><small>WHY THE ENGINE PREFERS IT</small><strong>'+escapeHtml(item.pvSan||'No continuation available at this depth.')+'</strong></div>'+
      '<div class="pv-box"><small>OTHER CANDIDATE MOVES</small>'+item.candidates.slice(0,3).map((x,i)=>'<strong class="candidate-line"><span>'+(i+1)+'.</span> '+escapeHtml(x.san)+' <em>'+escapeHtml(x.score)+'</em></strong>').join("")+'</div>'+
      '<div class="review-nav"><button id="review-prev" '+(index===0?'disabled':'')+'>← Previous</button><span>Move '+(index+1)+' / '+reviewResults.length+'</span><button id="review-next" '+(index===reviewResults.length-1?'disabled':'')+'>Next →</button></div>';
    const prev=$("review-prev"),next=$("review-next");
    if(prev)prev.addEventListener('click',()=>renderReviewDetail(index-1));
    if(next)next.addEventListener('click',()=>renderReviewDetail(index+1));
    const evalValue=$("review-eval-value");
    if(evalValue)evalValue.textContent=item.playedEvalText;
  }
  function drawReviewArrow() {
    const old=boardEl.querySelector('.review-arrow-layer'); if(old)old.remove();
    const item=reviewResults[reviewIndex]; if(!item)return;
    const layer=document.createElementNS('http://www.w3.org/2000/svg','svg');
    layer.setAttribute('viewBox','0 0 8 8'); layer.setAttribute('preserveAspectRatio','none'); layer.setAttribute('class','review-arrow-layer');
    const pos=sq=>{const file=files.indexOf(sq[0]),rank=Number(sq[1])-1;return {x:(flipped?7-file:file)+.5,y:(flipped?rank:7-rank)+.5};};
    const a=pos(item.from),b=pos(item.to);
    const line=document.createElementNS(layer.namespaceURI,'line');
    ['x1','y1','x2','y2'].forEach((k,i)=>line.setAttribute(k,[a.x,a.y,b.x,b.y][i]));
    line.setAttribute('stroke','#f5c84c'); line.setAttribute('stroke-width','.12'); line.setAttribute('stroke-linecap','round'); line.setAttribute('marker-end','url(#review-arrowhead)');
    layer.appendChild(line);
    if(item.bestUci && item.bestUci!=='(none)' && item.bestUci.length>=4){
      const ba=pos(item.bestUci.slice(0,2)),bb=pos(item.bestUci.slice(2,4));
      const bestLine=document.createElementNS(layer.namespaceURI,'line');
      ['x1','y1','x2','y2'].forEach((k,i)=>bestLine.setAttribute(k,[ba.x,ba.y,bb.x,bb.y][i]));
      bestLine.setAttribute('stroke','#54d6c5');bestLine.setAttribute('stroke-width','.075');bestLine.setAttribute('stroke-dasharray','.16 .13');bestLine.setAttribute('stroke-linecap','round');
      layer.appendChild(bestLine);
    }
    const defs=document.createElementNS(layer.namespaceURI,'defs'),marker=document.createElementNS(layer.namespaceURI,'marker');
    marker.setAttribute('id','review-arrowhead'); marker.setAttribute('markerWidth','5'); marker.setAttribute('markerHeight','5'); marker.setAttribute('refX','4'); marker.setAttribute('refY','2.5'); marker.setAttribute('orient','auto');
    const head=document.createElementNS(layer.namespaceURI,'path');head.setAttribute('d','M0,0 L5,2.5 L0,5 z');head.setAttribute('fill','#f5c84c');marker.appendChild(head);defs.appendChild(marker);layer.appendChild(defs);boardEl.appendChild(layer);
  }
  function renderReview() {
    const out=$("review-output");
    if(!reviewResults.length){out.innerHTML='<span class="empty">No moves to analyse yet.</span>';return;}
    const order=["Brilliant","Great","Best","Excellent","Good","Book","Inaccuracy","Mistake","Miss","Blunder"];
    const counts={};order.forEach(x=>counts[x]=0);reviewResults.forEach(x=>counts[x.classification]=(counts[x.classification]||0)+1);
    const average=reviewResults.reduce((s,x)=>s+x.loss,0)/reviewResults.length;
    const whiteAcc=sideAccuracy(reviewResults,'w'),blackAcc=sideAccuracy(reviewResults,'b');
    const whiteRating=gameRating(reviewResults,'w'),blackRating=gameRating(reviewResults,'b');
    const totalAccuracy=(whiteAcc+blackAcc)/2;
    const evalPoints=reviewResults.map(x=>{const n=Number.parseFloat(x.playedEvalText);return Number.isFinite(n)?Math.max(-10,Math.min(10,n)):0;});
    const graphPoints=evalPoints.map((v,i)=>(i/Math.max(1,evalPoints.length-1))*100+','+(50-v*4.2)).join(' ');
    const rows=[];
    for(let i=0;i<reviewResults.length;i+=2){
      const w=reviewResults[i],b=reviewResults[i+1];
      rows.push('<div class="notation-row"><span class="notation-number">'+(Math.floor(i/2)+1)+'.</span>'+
        '<button class="notation-move '+w.classification.toLowerCase()+'" data-review-index="'+i+'">'+escapeHtml(w.san)+' <i>'+escapeHtml(w.classification)+'</i></button>'+
        (b?'<button class="notation-move '+b.classification.toLowerCase()+'" data-review-index="'+(i+1)+'">'+escapeHtml(b.san)+' <i>'+escapeHtml(b.classification)+'</i></button>':'<span></span>')+'</div>');
    }
    out.innerHTML='<div class="review-topline"><div><span class="review-kicker">CHESSVERSE ANALYSIS</span><h2>Game Review</h2></div><button id="review-exit">← Back to game</button></div>'+
      '<div class="review-report-grid"><div class="review-report-card"><small>YOUR ACCURACY</small><strong>'+whiteAcc.toFixed(1)+'%</strong><span>Game rating · '+whiteRating+'</span></div><div class="review-report-card"><small>OPPONENT ACCURACY</small><strong>'+blackAcc.toFixed(1)+'%</strong><span>Game rating · '+blackRating+'</span></div><div class="review-report-card"><small>OVERALL ACCURACY</small><strong>'+totalAccuracy.toFixed(1)+'%</strong><span>'+reviewResults.length+' half-moves analysed</span></div></div>'+
      '<div class="review-summary"><div><small>Moves analysed</small><strong>'+reviewResults.length+'</strong></div><div><small>Average eval loss</small><strong>'+average.toFixed(2)+'</strong></div><div><small>Strong moves</small><strong>'+((counts.Best||0)+(counts.Brilliant||0)+(counts.Great||0)+(counts.Excellent||0))+'</strong></div></div>'+
      '<section class="review-eval-graph"><div class="review-side-heading"><b>Evaluation over the game</b><span>White advantage · pawns</span></div><svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Evaluation graph"><path d="M0 50 H100" stroke="#777" stroke-width=".7" stroke-dasharray="2 2" fill="none"/><polyline points="'+graphPoints+'" fill="none" stroke="#72b34a" stroke-width="2" vector-effect="non-scaling-stroke"/></svg></section>'+
      '<section class="review-move-stats"><div class="review-side-heading"><b>Move classifications</b><span>You · Opponent</span></div>'+order.map(x=>'<div class="review-stat-row"><span class="review-stat-name '+x.toLowerCase()+'">'+x+'</span><b>'+reviewResults.filter(m=>m.color==="w"&&m.classification===x).length+'</b><i>'+x+'</i><b>'+reviewResults.filter(m=>m.color==="b"&&m.classification===x).length+'</b></div>').join("")+'</section>'+
      '<div class="chess-review-layout"><section class="review-board-column"><div class="review-player-label"><span class="mini-avatar">♟</span><span><b>Stockfish 19</b><small>Computer opponent</small></span><em>AI</em></div><div id="review-board-slot"></div><div class="review-player-label review-you"><span class="mini-avatar">♙</span><span><b>You</b><small>Game participant</small></span><em>YOU</em></div><div class="review-board-note">Played move · Best engine move · Move classification</div></section>'+
      '<aside class="review-side-column"><section class="review-notation"><div class="review-side-heading"><b>Move list</b><span>'+reviewResults.length+' plies</span></div><div class="notation-list">'+rows.join("")+'</div><div class="review-eval-strip"><span>Position evaluation</span><b id="review-eval-value">Select a move</b></div></section><div id="review-detail" class="review-detail"></div></aside></div>'+
      '<p class="analysis-footnote">Accuracy and game ratings are ChessVerse estimates derived from Stockfish evaluation loss; they are not official Chess.com ratings. Move labels are engine-based heuristics and may differ from Chess.com classifications.</p>';
    const wrap=boardEl.closest('.board-wrap'),workspace=document.querySelector('.workspace');
    if(wrap)$("review-board-slot").appendChild(wrap);
    if(workspace)workspace.style.display='none';
    const analysis=document.querySelector('.analysis');
    if(analysis)analysis.classList.add('review-active');
    $("review-exit").addEventListener('click',returnToGame);
    out.querySelectorAll("[data-review-index]").forEach(b=>b.addEventListener("click",()=>renderReviewDetail(Number(b.dataset.reviewIndex))));
    renderReviewDetail(0);
    analysis.scrollIntoView({behavior:'smooth',block:'start'});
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
        const matchedCandidate=Object.values(best.info).find(x=>x.pv&&x.pv.split(/\s+/)[0]===uci);
        const played=matchedCandidate?{info:{1:matchedCandidate}}:await engineSearch(reviewWorker,fen,depth,uci);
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
        const captureThreat=!!targetPiece&&pieceValue[targetPiece.type]>=3&&after.moves({verbose:true}).some(x=>x.to===mv.to&&x.captured);
        const opponentCapture=after.moves({verbose:true}).find(x=>x.to===mv.to&&x.captured);
        const threatenedBy=opponentCapture?({p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen',k:'king'})[after.get(opponentCapture.from)?.type]||'piece':'';
        const moverFen=after.fen().split(' ');moverFen[1]=mv.color;
        const moverPosition=new Chess(moverFen.join(' '));
        const attacks=moverPosition.moves({square:mv.to,verbose:true}).filter(x=>x.captured).map(x=>{
          const target=after.get(x.to);
          return (target?({p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen',k:'king'})[target.type]:'piece')+' on '+x.to;
        });
        const developsMinor=(mv.piece==='n'||mv.piece==='b')&&((mv.color==='w'&&['1'].includes(mv.from[1]))||(mv.color==='b'&&['8'].includes(mv.from[1])));
        const controlsCenter=['d4','e4','d5','e5'].includes(mv.to);
        const castles=!!(mv.flags&&(mv.flags.includes('k')||mv.flags.includes('q')));
        let sacrifice=false;
        if(opponentCapture && mv.piece!=='p' && pieceValue[mv.piece]>=3 && loss<=0.25){
          const reply=await engineSearch(reviewWorker,after.fen(),Math.min(depth,14));
          const replyUci=reply.bestmove||'';
          if(replyUci.slice(2,4)===mv.to){
            const accepted=new Chess(after.fen());
            const acceptedMove=accepted.move({from:replyUci.slice(0,2),to:replyUci.slice(2,4),promotion:replyUci[4]||'q'});
            if(acceptedMove){
              const acceptedEval=await engineSearch(reviewWorker,accepted.fen(),Math.min(depth,14));
              const acceptedInfo=acceptedEval.info[1]||Object.values(acceptedEval.info).sort((a,b)=>b.depth-a.depth)[0];
              const acceptedScore=scoreNumber(acceptedInfo);
              sacrifice=acceptedScore!==null&&acceptedScore>=1.5;
            }
          }
        }
        const book=isBookMove(prefix,uci);
        const classification=moveClass(loss,legalCount,sacrifice,book,bestScore);
        const pv=bestInfo?.pv||"";
        reviewResults.push({
          moveNumber:(Math.floor(i/2)+1)+(mv.color==="b"?"…":""),
          san:mv.san, color:mv.color, uci, bestUci, bestSan:bestMove?bestMove.san:"Unavailable",
          beforeFen:fen, afterFen:after.fen(), from:mv.from, to:mv.to, threatenedBy, attacks, developsMinor, controlsCenter, castles, pieceName:({p:'Pawn',n:'Knight',b:'Bishop',r:'Rook',q:'Queen',k:'King'})[mv.piece], captured:mv.captured||'', capturedName:mv.captured?({p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen',k:'king'})[mv.captured]:'', check:!!mv.san.match(/[+#]/), mate:mv.san.includes('#'), promotion:mv.promotion||'',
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
    if (document.querySelector('.workspace')?.style.display==='none') returnToGame();
    // A stopped Stockfish search can still emit bestmove asynchronously.
    // Recreate the worker before a new game so an old search cannot move for
    // the wrong side or consume the new game's opening search.
    const restartEngine=!!(engine&&thinking);
    if(restartEngine){engine.terminate();engine=null;engineReady=false;thinking=false;}
    if(gameMode!=='online'&&game.history().length)saveLocalMatch(game.game_over()?'Completed':'Unfinished · new game started');
    gameMode=$('game-mode')?.value||'ai';
    if(gameMode==='online'){thinking=false;clearSelection();render();syncOnlinePanel();onlineSay(onlineUser?'Choose Find an opponent to start.':'Sign in with Google first.');return;}
    thinking=false; premoveMode=false; queuedPremoves=[];
    gameBrowsePly=null;game.reset(); // Standard chess start position always has White to move.
    if(game.turn()!=='w')game.reset();
    gameStartedAt=Date.now(); savedGamePgn=''; gameBrowsePly=null; humanSide=gameMode==='ai'?chooseHumanSide():'w'; flipped=gameMode==='ai' && humanSide==='b'; reviewPosition=null; reviewIndex=-1; clearSelection(); lastMove=null; thinking=false; pendingPromotion=null; queuedPremoves=[]; resetClock();
    $('promotion-modal').hidden=true;
    reviewResults=[]; $('review-output').innerHTML='<span class="empty">Play a game, then choose Review game.</span>';
    say(gameMode==='pvp' ? 'Local Player vs Player game started. White moves first.' : (humanSide==='b' ? (engineReady?'You are Black. Stockfish (White) moves first.':'You are Black. Loading Stockfish to move first…') : (engineReady ? 'You are White. Make the first move.' : 'You are White. Loading Stockfish…')));
    render(); renderLocalHistory();
    if(restartEngine)initEngine();
    // If the player is Black, Stockfish owns White and must make move one.
    if(gameMode==='ai' && humanSide==='b'){
      say(engineReady?'You are Black. Stockfish (White) is making the first move.':'You are Black. Waiting for Stockfish (White) to make the first move…');
      // Retry until the engine is ready, then launch White's opening search.
      scheduleAIMove(250);
    }
  }
  // Pointer-based drag: avoids unreliable native HTML5 drag behaviour and supports trackpads/touch.
  boardEl.addEventListener('pointerdown', e => {
    if (reviewPosition || (gameMode==='ai' && (!premoveMode) && (thinking || game.turn() !== humanSide)) || (gameMode==='online' && (!onlineGameId || onlineGameStatus!=='active' || onlineBusy || game.turn()!==(onlineSide==='white'?'w':'b'))) || game.game_over() || clockExpired) return;
    const squareEl=e.target.closest('.square');
    if(!squareEl) return;
    const from=squareEl.dataset.square;
    if(game.history().length===0&&game.get(from)?.color==='b'){say('White must make the first move. Black cannot move or premove yet.');return;}
    const piece=(premoveMode&&gameMode==='pvp'&&game.get(from)?.color!==game.turn())?buildPremovePosition().get(from):game.get(from);
    if(!piece || (gameMode==='pvp'?(piece.color!==game.turn()&&!(premoveMode&&piece.color!==game.turn())):piece.color!==humanSide)) return;
    const rect=squareEl.getBoundingClientRect();
    pointerDrag={pointerId:e.pointerId,from,startX:e.clientX,startY:e.clientY,dragging:false,offsetX:rect.width/2,offsetY:rect.height/2};
  });
  document.addEventListener('pointermove', e => {
    if(!pointerDrag || e.pointerId!==pointerDrag.pointerId) return;
    const dx=e.clientX-pointerDrag.startX,dy=e.clientY-pointerDrag.startY;
    if(!pointerDrag.dragging && Math.hypot(dx,dy)>7){
      pointerDrag.dragging=true;
      const source=boardEl.querySelector('[data-square="'+pointerDrag.from+'"] .piece');
      if(source){
        dragGhost=source.cloneNode(true);
        Object.assign(dragGhost.style,{position:'fixed',left:'0',top:'0',width:source.getBoundingClientRect().width+'px',height:source.getBoundingClientRect().height+'px',pointerEvents:'none',zIndex:'99999',transform:'translate3d('+(e.clientX-pointerDrag.offsetX)+'px,'+(e.clientY-pointerDrag.offsetY)+'px,0)',filter:'drop-shadow(0 5px 7px #0008)'});
        document.body.appendChild(dragGhost);
      }
      const sourceSquare=boardEl.querySelector('[data-square="'+pointerDrag.from+'"]');
      if(sourceSquare) sourceSquare.classList.add('drag-source');
      selected=pointerDrag.from;legal=(gameMode==='ai' && (thinking || game.turn()!==humanSide)) ? [] : game.moves({square:pointerDrag.from,verbose:true});
      boardEl.querySelectorAll('.square').forEach(el=>{if(legal.some(m=>m.to===el.dataset.square))el.classList.add('legal');});
    }
    if(pointerDrag.dragging && dragGhost) dragGhost.style.transform='translate3d('+(e.clientX-pointerDrag.offsetX)+'px,'+(e.clientY-pointerDrag.offsetY)+'px,0)';
    if(pointerDrag.dragging) e.preventDefault();
  },{passive:false});
  document.addEventListener('pointerup', e => {
    if(!pointerDrag || e.pointerId!==pointerDrag.pointerId) return;
    const drag=pointerDrag;pointerDrag=null;
    if(dragGhost){dragGhost.remove();dragGhost=null;}
    if(drag.dragging){
      const under=document.elementFromPoint(e.clientX,e.clientY);
      let target=under&&under.closest?under.closest('.square'):null;
      if(!target || !boardEl.contains(target)){
        target=Array.from(boardEl.querySelectorAll('.square')).find(el=>{const r=el.getBoundingClientRect();return e.clientX>=r.left&&e.clientX<=r.right&&e.clientY>=r.top&&e.clientY<=r.bottom;})||null;
      }
      const to=target&&boardEl.contains(target)?target.dataset.square:null;
      suppressBoardClick=true;window.setTimeout(()=>{suppressBoardClick=false;},350);
      if(to && to!==drag.from) attemptMove(drag.from,to);
      else {clearSelection();render();}
      e.preventDefault();
    }
  });
  document.addEventListener('pointercancel',()=>{pointerDrag=null;if(dragGhost){dragGhost.remove();dragGhost=null;}clearSelection();render();});
  $('new-game').addEventListener('click',newGame);
  renderLocalHistory();
  if($('google-signin'))$('google-signin').addEventListener('click',googleSignIn);
  if($('google-signout'))$('google-signout').addEventListener('click',googleSignOut);
  if($('find-match'))$('find-match').addEventListener('click',findOnlineMatch);
  if($('refresh-history'))$('refresh-history').addEventListener('click',refreshOnlineHistory);
  if($('game-mode'))$('game-mode').addEventListener('change',newGame);
  if($('sound-toggle')) $('sound-toggle').addEventListener('click',()=>{soundEnabled=!soundEnabled;localStorage.setItem('chessverse-sound',soundEnabled?'on':'off');syncSoundButton();if(soundEnabled)playTone(560,0,.09,'triangle');say(soundEnabled?'Move sounds enabled.':'Move sounds muted.');});
  function syncCustomTimeControls(){const show=$('time-control').value==='custom';$('custom-time-controls').hidden=!show;resetClock();render();say('Time control updated. Start a new game to use it.');}
  $('time-control').addEventListener('change',syncCustomTimeControls);
  ['custom-minutes','custom-increment'].forEach(id=>$(id).addEventListener('change',()=>{if($('time-control').value==='custom'){resetClock();render();say('Custom clock updated. Start a new game to use it.');}}));
  $('premove-toggle').addEventListener('click',()=>{premoveMode=!premoveMode;if(!premoveMode){queuedPremoves=[];clearSelection();}render();say(premoveMode?'Premove enabled. Queue unlimited moves; illegal destinations are blocked.':'Premove disabled.');});
  $('flip-board').addEventListener('click',()=>{flipped=!flipped;render();});
  $('game-move-prev')?.addEventListener('click',()=>{const current=gameBrowsePly===null?game.history().length:gameBrowsePly;if(current>0){gameBrowsePly=current-1;selected=null;clearSelection();render();}});
  $('game-move-next')?.addEventListener('click',()=>{const total=game.history().length,current=gameBrowsePly===null?total:gameBrowsePly;if(current<total){gameBrowsePly=current+1>=total?null:current+1;selected=null;clearSelection();render();}});
  $('game-move-live')?.addEventListener('click',()=>{gameBrowsePly=null;reviewPosition=null;selected=null;clearSelection();render();say('Back to the live game position.');});
  $('undo').addEventListener('click',()=>{
    if (thinking) { engine.postMessage('stop'); thinking=false; }
    gameBrowsePly=null;game.undo(); if (gameMode==='ai' && game.turn()!==humanSide && game.history().length) game.undo();
    queuedPremoves=[]; resetClock(); clearSelection(); lastMove=null; render(); say('Your last turn was undone.');
  });
  $('hint').addEventListener('click',()=>{
    if (!engine || !engineReady || game.game_over() || game.turn()!==humanSide || thinking) { say('Hint is available on your turn after Stockfish loads.'); return; }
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
    engine.postMessage('position fen '+game.fen()); engine.postMessage('go depth 20');
  });
  $('copy-pgn').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(game.pgn());say('PGN copied.');}catch(e){say('Clipboard unavailable in this browser.');}});

  // Independent analysis board: freely explore moves without changing the live game.
  let analysisGame=new Chess(), analysisSelected=null, analysisLastMove=null, analysisSuppressClick=false, analysisSearchHandler=null, analysisViewPly=0;
  function analysisPositionAt(ply){const pos=new Chess();analysisGame.history({verbose:true}).slice(0,ply).forEach(m=>pos.move({from:m.from,to:m.to,promotion:m.promotion||'q'}));return pos;}
  function analysisViewNavigation(){const total=analysisGame.history().length,label=$('analysis-ply-label'),prev=$('analysis-prev'),next=$('analysis-next');if(label)label.textContent=analysisViewPly+' / '+total;if(prev)prev.disabled=analysisViewPly<=0;if(next)next.disabled=analysisViewPly>=total;}
  let analysisEngine=null, analysisEngineReady=false, analysisEngineFailed=false, analysisEngineWaiters=[];
  function ensureAnalysisEngine(){
    if(analysisEngineReady)return Promise.resolve(true);
    if(analysisEngineFailed)return Promise.resolve(false);
    if(!analysisEngine){
      try{
        analysisEngine=new Worker('./stockfish-worker.js?v=sf1901-wasmurl1#'+encodeURIComponent('https://unpkg.com/stockfish@19.0.1/bin/stockfish-19-lite-single.wasm'));
        analysisEngine.onmessage=e=>{
          const line=String(e.data||'');
          if(line==='uciok')analysisEngine.postMessage('isready');
          if(line==='readyok'){analysisEngineReady=true;analysisEngineWaiters.splice(0).forEach(resolve=>resolve(true));}
          if(line.startsWith('CHESSVERSE_ENGINE_LOAD_ERROR:')){analysisEngineFailed=true;analysisEngineWaiters.splice(0).forEach(resolve=>resolve(false));}
        };
        analysisEngine.onerror=()=>{analysisEngineFailed=true;analysisEngineWaiters.splice(0).forEach(resolve=>resolve(false));};
        analysisEngine.postMessage('uci');
      }catch(e){analysisEngineFailed=true;}
    }
    if(analysisEngineReady)return Promise.resolve(true);
    return new Promise(resolve=>{analysisEngineWaiters.push(resolve);window.setTimeout(()=>{if(!analysisEngineReady){analysisEngineFailed=true;analysisEngineWaiters.splice(0).forEach(fn=>fn(false));}},25000);});
  }
  function clearAnalysisArrow(){const svg=$('analysis-arrow');if(svg)svg.innerHTML='';}
  function showAnalysisArrow(from,to){
    const svg=$('analysis-arrow');if(!svg)return;
    const point=sq=>({x:((sq.charCodeAt(0)-97)+.5)*12.5,y:(8-Number(sq[1])+.5)*12.5});
    const a=point(from),b=point(to),dx=b.x-a.x,dy=b.y-a.y,len=Math.hypot(dx,dy)||1;
    const sx=a.x+dx/len*2.8,sy=a.y+dy/len*2.8,ex=b.x-dx/len*5.2,ey=b.y-dy/len*5.2;
    svg.innerHTML='<defs><marker id="analysis-arrow-head" markerWidth="4" markerHeight="4" refX="3.1" refY="2" orient="auto"><path d="M0,0 L3.5,2 L0,4 Z" fill="#f2c94c"/></marker></defs><line x1="'+sx+'" y1="'+sy+'" x2="'+ex+'" y2="'+ey+'" stroke="#f2c94c" stroke-width="1.05" stroke-linecap="round" marker-end="url(#analysis-arrow-head)" opacity=".78"/>'; 
  }
  const solidAnalysisGlyph=type=>({k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'}[type]||'');
  const analysisBoard=$('analysis-board');
  function renderAnalysisBoard(){
    if(!analysisBoard)return;analysisBoard.innerHTML='';const viewGame=analysisPositionAt(analysisViewPly),viewHistory=viewGame.history({verbose:true}),viewLast=viewHistory.length?viewHistory[viewHistory.length-1]:null;
    for(let rank=8;rank>=1;rank--)for(let file=0;file<8;file++){
      const sq=files[file]+rank,p=viewGame.get(sq),btn=document.createElement('button');
      btn.type='button';btn.className='analysis-square '+(((file+rank)%2===0)?'light':'dark');btn.dataset.square=sq;
      if(analysisSelected===sq)btn.classList.add('selected');
      if(viewLast?.from===sq){btn.classList.add('last','last-from');btn.dataset.moveMark='FROM';btn.title='Move: '+viewLast.from+' → '+viewLast.to+' (origin)';}if(viewLast?.to===sq){btn.classList.add('last','last-to');btn.dataset.moveMark='TO';btn.title='Move: '+viewLast.from+' → '+viewLast.to+' (destination)';}
      if(analysisSelected&&analysisViewPly===analysisGame.history().length&&analysisGame.moves({square:analysisSelected,verbose:true}).some(m=>m.to===sq))btn.classList.add(p?'capture':'legal');
      if(p){const piece=document.createElement('span');piece.className='analysis-piece '+(p.color==='w'?'piece-white':'piece-black');piece.textContent=solidAnalysisGlyph(p.type);piece.setAttribute('aria-label',(p.color==='w'?'White ':'Black ')+({k:'king',q:'queen',r:'rook',b:'bishop',n:'knight',p:'pawn'}[p.type]||'piece'));btn.appendChild(piece);}
      if(rank===1){const coord=document.createElement('i');coord.className='analysis-coord';coord.textContent=files[file];btn.appendChild(coord);}
      if(file===0){const coord=document.createElement('i');coord.className='analysis-rank';coord.textContent=rank;btn.appendChild(coord);}
      btn.addEventListener('click',()=>{if(analysisSuppressClick){analysisSuppressClick=false;return;}if(analysisViewPly===analysisGame.history().length)analysisSquareClick(sq);});
      analysisBoard.appendChild(btn);
    }
  }
  let analysisEvalByPly=[{kind:'cp',value:0}];
  function renderAnalysisEval(){
    const score=analysisEvalByPly[analysisViewPly]||null;
    const fill=$('analysis-eval-fill'),label=$('analysis-eval-score');if(!fill||!label)return;
    if(!score){fill.style.height='50%';label.textContent='…';return;}
    const white=score.kind==='mate'?(score.value>0?10:-10):score.value/100;
    const pct=100/(1+Math.exp(-Math.max(-10,Math.min(10,white))*0.72));
    fill.style.height=pct+'%';label.textContent=score.kind==='mate'?(score.value>0?'+M'+score.value:'-M'+Math.abs(score.value)):(score.value>=0?'+':'')+(score.value/100).toFixed(2);
  }
  function renderAnalysisMoves(){
    const host=$('analysis-moves');if(!host)return;const hist=analysisGame.history({verbose:true});
    if(!hist.length){host.innerHTML='<span class="empty">No moves yet. White moves first.</span>';renderAnalysisEval();analysisViewNavigation();return;}
    host.innerHTML=Array.from({length:Math.ceil(hist.length/2)},(_,i)=>{
      const w=hist[i*2],b=hist[i*2+1],entry=(m,ply)=>m?'<span class="analysis-move">'+escapeHtml(m.san)+' <small>'+m.from+' → '+m.to+'</small><em class="analysis-move-eval">'+(analysisEvalByPly[ply]?analysisScoreLabel(analysisEvalByPly[ply]):'…')+'</em></span>':'';
      return '<div class="analysis-move-row"><b>'+(i+1)+'.</b>'+entry(w,i*2+1)+entry(b,i*2+2)+'</div>';
    }).join('');host.scrollTop=host.scrollHeight;renderAnalysisEval();analysisViewNavigation();
  }
  function analysisExplainMove(move){
    const names={p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen',k:'king'};
    const parts=[(names[move.piece]||'piece')+' moved from '+move.from+' to '+move.to+'.'];
    if(move.captured)parts.push('It captured the '+(names[move.captured]||'piece')+' on '+move.to+'.');
    if(move.flags?.includes('k')||move.flags?.includes('q'))parts.push('Castling improves king safety and brings a rook toward the centre.');
    if(move.promotion)parts.push('The pawn promotes to a '+move.promotion+'.');
    if(move.san.includes('#'))parts.push('This is checkmate.');
    else if(move.san.includes('+'))parts.push('This gives check and forces the opponent to answer the king threat.');
    if(['n','b'].includes(move.piece)&&['b1','g1','b8','g8','c1','f1','c8','f8'].includes(move.from))parts.push('It develops a minor piece from its starting square.');
    if(['d4','e4','d5','e5'].includes(move.to))parts.push('It occupies a central square and helps control important central squares.');
    return parts.join(' ');
  }
  function analysisUciMove(fen,uci){
    if(!uci||uci==='(none)')return null;
    try{
      const temp=new Chess(fen),from=uci.slice(0,2),to=uci.slice(2,4),promotion=uci[4];
      const move=temp.move({from,to,...(promotion?{promotion}:{})});
      return move?{from,to,san:move.san,piece:move.piece,captured:move.captured,promotion:move.promotion,flags:move.flags}:null;
    }catch(_){return null;}
  }
  function analysisScore(line,turn){
    const m=line.match(/\\bscore\\s+(cp|mate)\\s+(-?\\d+)/);
    if(!m)return null;
    let v=Number(m[2]);if(turn==='b')v=-v;
    return {kind:m[1],value:v,cp:m[1]==='cp'?v:null};
  }
  function analysisScoreLabel(score){
    if(!score)return 'not available';
    if(score.kind==='mate')return score.value>0?'+M'+score.value:'-M'+Math.abs(score.value);
    return (score.value>=0?'+':'')+(score.value/100).toFixed(2);
  }
  function analysisWhy(move,fen){
    if(!move)return 'Stockfish did not return a legal continuation.';
    const temp=new Chess(fen),before=move.from,to=move.to,piece=move.piece;
    const parts=[];
    if(move.captured)parts.push('It wins material by capturing the '+({p:'pawn',n:'knight',b:'bishop',r:'rook',q:'queen'}[move.captured]||'piece')+'.');
    if(move.san.includes('+'))parts.push('It gives check and makes the opponent respond to a direct king threat.');
    if(move.san.includes('#'))parts.push('It is checkmate.');
    if(['d4','e4','d5','e5'].includes(to))parts.push('It fights for the centre and controls key central squares.');
    if(['n','b'].includes(piece)&&['b1','g1','b8','g8','c1','f1','c8','f8'].includes(before))parts.push('It develops a minor piece and brings it into the game.');
    if(piece==='r'&&['a','d','e','h'].some(f=>to[0]===f))parts.push('It can activate a rook on a useful file or rank.');
    if(!parts.length)parts.push('Stockfish prefers this move because its deeper position search finds the strongest continuation. It improves the position while limiting the opponent’s best replies.');
    return parts.join(' ');
  }
  let analysisRequestId=0;
  async function analyzeAnalysisPosition(move,beforeFen,mover){
    const out=$('analysis-explain');if(!out)return;
    const id=++analysisRequestId,afterFen=analysisGame.fen(),sideToMove=analysisGame.turn();
    clearAnalysisArrow();
    out.textContent='Loading independent Stockfish analysis…';
    const ready=await ensureAnalysisEngine();
    if(id!==analysisRequestId)return;
    if(!ready){out.textContent=analysisExplainMove(move)+' Stockfish could not start. Check your connection and reload Analysis.';return;}
    if(analysisGame.game_over()){
      out.textContent='YOUR MOVE — '+analysisExplainMove(move)+' The position is terminal; there is no legal best move.';
      return;
    }
    const beforeTurn=beforeFen.split(' ')[1];
    let phase='before',beforeScore=null,afterScore=null,afterBest=null,lastScore=null;
    const parseScore=(line,turn)=>{
      const m=line.match(/\bscore\s+(cp|mate)\s+(-?\d+)/);if(!m)return null;
      let value=Number(m[2]);if(turn==='b')value=-value;
      return {kind:m[1],value};
    };
    const label=sc=>!sc?'unavailable':sc.kind==='mate'?(sc.value>0?'+M'+sc.value:'-M'+Math.abs(sc.value)):(sc.value>=0?'+':'')+(sc.value/100).toFixed(2);
    const finish=()=>{
      if(id!==analysisRequestId)return;
      const best=analysisUciMove(afterFen,afterBest);
      const loss=beforeScore&&afterScore&&beforeScore.kind==='cp'&&afterScore.kind==='cp'
        ?(mover==='w'?beforeScore.value-afterScore.value:afterScore.value-beforeScore.value)/100:null;
      const history=analysisGame.history({verbose:true});
      const uciFor=m=>m.from+m.to+(m.promotion||'');
      const prefix=history.slice(0,-1).map(uciFor),playedUci=uciFor(move);
      const book=isBookMove(prefix,playedUci);
      const legalCount=new Chess(beforeFen).moves().length;
      const moverBest=beforeScore&&beforeScore.kind==='cp'?(mover==='w'?beforeScore.value:-beforeScore.value)/100:0;
      const classification=loss===null?'Unrated':moveClass(loss,legalCount,false,book,moverBest);
      const lossText=loss===null?'Mate or forced result detected; compare the displayed evaluations.':
        loss>0.10?'This move worsened your position by '+loss.toFixed(2)+' pawns. The opponent gained roughly '+loss.toFixed(2)+' pawns of advantage.':
        loss< -0.10?'This move improved your position by '+Math.abs(loss).toFixed(2)+' pawns and reduced the opponent’s advantage.':
        'The evaluation barely changed; neither side gained a meaningful advantage from this move.';
      const classText=classification==='Book'?'📖 BOOK MOVE — This follows a recognised opening line.':
        classification==='Brilliant'?'✨ BRILLIANT — A strong, accurate move involving a sound sacrifice.':
        classification==='Best'?'⭐ BEST — The engine’s top choice or effectively equal to it.':
        classification==='Great'?'GREAT — A particularly strong move.':
        classification==='Excellent'?'EXCELLENT — Very close to the best continuation.':
        classification==='Good'?'GOOD — A reasonable move with only a small evaluation loss.':
        classification==='Inaccuracy'?'INACCURACY — A better move was available; your position became less favourable.':
        classification==='Mistake'?'MISTAKE — This gives the opponent a noticeable advantage.':
        classification==='Blunder'?'BLUNDER — A serious error that substantially worsens your position.':
        classification==='Miss'?'MISSED WIN — You missed a chance to secure a winning advantage.':'Move quality could not be classified reliably.';
      const bestText=best?'Better continuation: '+best.san+' ('+best.from+' → '+best.to+'). ':'No legal best move was returned. ';
      const swingText='Evaluation (White perspective): '+label(beforeScore)+' → '+label(afterScore)+'. ';
      if(best)showAnalysisArrow(best.from,best.to);
      const why=best?'The opponent’s best reply after your move is '+best.from+' → '+best.to+'.':'';
      analysisEvalByPly[analysisGame.history().length]=afterScore;renderAnalysisMoves();
      out.textContent='YOUR MOVE — '+analysisExplainMove(move)+'\n\n'+classText+'\n'+lossText+'\n'+swingText+bestText+why;
      analysisEngine.onmessage=engineMessage;
    };
    const engineMessage=e=>{
      if(id!==analysisRequestId)return;
      const line=String(e.data||'');
      if(line.startsWith('info ')&&line.includes(' score ')){
        const sc=parseScore(line,phase==='before'?beforeTurn:sideToMove);if(sc){lastScore=sc;if(phase==='after'){analysisEvalByPly[analysisGame.history().length]=sc;renderAnalysisEval();}}
      }
      if(line.startsWith('bestmove ')){
        const uci=line.trim().split(/\s+/)[1];
        if(phase==='before'){
          beforeScore=lastScore;phase='after';lastScore=null;
          analysisEngine.postMessage('position fen '+afterFen);
          analysisEngine.postMessage('go depth 17');
        }else{
          afterScore=lastScore;afterBest=uci&&uci!=='(none)'?uci:null;finish();
        }
      }
    };
    analysisEngine.onmessage=engineMessage;
    analysisEngine.postMessage('ucinewgame');
    analysisEngine.postMessage('position fen '+beforeFen);
    analysisEngine.postMessage('go depth 17');
  }
  function analysisSquareClick(sq){
    const p=analysisGame.get(sq);
    if(analysisSelected){
      if(sq===analysisSelected){analysisSelected=null;renderAnalysisBoard();return;}
      const chosen=analysisGame.moves({square:analysisSelected,verbose:true}).find(m=>m.to===sq);
      if(chosen){const beforeFen=analysisGame.fen(),mover=analysisGame.turn();const move=analysisGame.move({from:analysisSelected,to:sq,promotion:'q'});analysisLastMove={from:move.from,to:move.to};analysisViewPly=analysisGame.history().length;analysisSelected=null;renderAnalysisBoard();renderAnalysisMoves();analyzeAnalysisPosition(move,beforeFen,mover);return;}
    }
    analysisSelected=p&&p.color===analysisGame.turn()?sq:null;renderAnalysisBoard();
  }
  function resetAnalysisBoard(){
    if(analysisSearchHandler&&engine)engine.removeEventListener('message',analysisSearchHandler);
    analysisRequestId++;analysisSearchHandler=null;analysisGame=new Chess('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');analysisViewPly=0;analysisEvalByPly=[{kind:'cp',value:0}];clearAnalysisArrow();analysisSelected=null;analysisLastMove=null;renderAnalysisBoard();renderAnalysisMoves();
    $('analysis-explain').textContent='New analysis started. White moves first—select a piece, then its destination square.';
  }
  $('new-analysis')?.addEventListener('click',resetAnalysisBoard);
  $('analysis-prev')?.addEventListener('click',()=>{if(analysisViewPly>0){analysisViewPly--;analysisSelected=null;clearAnalysisArrow();renderAnalysisBoard();renderAnalysisEval();analysisViewNavigation();$('analysis-explain').textContent='Viewing move '+analysisViewPly+' of '+analysisGame.history().length+'. This is view-only; your current position is unchanged.';}});
  $('analysis-next')?.addEventListener('click',()=>{if(analysisViewPly<analysisGame.history().length){analysisViewPly++;analysisSelected=null;clearAnalysisArrow();renderAnalysisBoard();renderAnalysisEval();analysisViewNavigation();$('analysis-explain').textContent=analysisViewPly===analysisGame.history().length?'Back to the current position. You can continue playing moves.':'Viewing move '+analysisViewPly+' of '+analysisGame.history().length+'. This is view-only; your current position is unchanged.';}});
  $('analysis-reset')?.addEventListener('click',resetAnalysisBoard);
  $('analysis-undo')?.addEventListener('click',()=>{const m=analysisGame.undo();if(m){analysisEvalByPly.length=analysisGame.history().length+1;analysisRequestId++;analysisViewPly=analysisGame.history().length;analysisLastMove=null;analysisSelected=null;renderAnalysisBoard();renderAnalysisMoves();$('analysis-explain').textContent='Last move undone. Continue exploring the position.';}});
  let analysisDragStart=null;
  if(analysisBoard){
    analysisBoard.addEventListener('pointerdown',e=>{
      const el=e.target.closest('.analysis-square');if(!el)return;
      const from=el.dataset.square,p=analysisGame.get(from);
      if(!p||p.color!==analysisGame.turn())return;
      analysisDragStart={pointerId:e.pointerId,from,x:e.clientX,y:e.clientY,moved:false};
      e.preventDefault();
    });
    document.addEventListener('pointermove',e=>{
      if(!analysisDragStart||e.pointerId!==analysisDragStart.pointerId)return;
      if(Math.hypot(e.clientX-analysisDragStart.x,e.clientY-analysisDragStart.y)>6)analysisDragStart.moved=true;
      if(analysisDragStart.moved)e.preventDefault();
    },{passive:false});
    document.addEventListener('pointerup',e=>{
      if(!analysisDragStart||e.pointerId!==analysisDragStart.pointerId)return;
      const drag=analysisDragStart;analysisDragStart=null;
      if(!drag.moved)return;
      const under=document.elementFromPoint(e.clientX,e.clientY);
      const target=under?.closest?.('.analysis-square');
      if(target&&analysisBoard.contains(target)&&target.dataset.square!==drag.from){
        analysisSuppressClick=true;
        analysisSquareClick(drag.from);
        analysisSquareClick(target.dataset.square);
        window.setTimeout(()=>{analysisSuppressClick=false;},450);
      }
      e.preventDefault();
    },{passive:false});
    document.addEventListener('pointercancel',()=>{analysisDragStart=null;});
    renderAnalysisBoard();renderAnalysisMoves();
  }

  $('review').addEventListener('click',runReview);
  $('level').addEventListener('change',()=>{ $('ai-level-label').textContent='Level '+level(); say('Stockfish search depth updated for the next move.'); });
  $('cancel-promotion').addEventListener('click',()=>{pendingPromotion=null;$('promotion-modal').hidden=true;clearSelection();render();});

  // App navigation: each play mode gets its own entry while sharing the same stable game engine.
  function navigateView(name, resetMode=true){
    const views={home:'home-view',online:'play-view',bot:'play-view',pvp:'play-view',history:'history-view',analysis:'analysis-view',settings:'settings-view',info:'info-view'};
    document.querySelectorAll('.app-view').forEach(v=>v.classList.remove('active'));
    const target=document.getElementById(views[name]||'home-view');if(target)target.classList.add('active');
    document.querySelectorAll('[data-nav]').forEach(b=>b.classList.toggle('active',b.dataset.nav===name));
    const modes={online:'online',bot:'ai',pvp:'pvp'};
    if(name==='history')renderLocalHistory();
    if(modes[name]){
      const mode=modes[name],changed=$('game-mode').value!==mode;
      $('game-mode').value=mode;
      $('play-title').textContent=name==='online'?'Play Online':name==='pvp'?'Play PvP':'Play vs Bot';
      $('opponent-name').textContent=name==='online'?'Online opponent':name==='pvp'?'Local Player 2':'ChessVerse AI';
      $('ai-status').textContent=name==='online'?'Live multiplayer':name==='pvp'?'Local two-player game':'Stockfish opponent';
      if(resetMode&&changed)newGame();
      else {gameMode=mode;syncOnlinePanel();}
    }
    window.scrollTo({top:0,behavior:'smooth'});
  }
  document.querySelectorAll('[data-nav]').forEach(el=>el.addEventListener('click',e=>{
    e.preventDefault();navigateView(el.dataset.nav,true);
  }));
  const boardTheme=$('board-theme'),pieceStyle=$('piece-style'),showCoords=$('show-coordinates'),showLegal=$('show-legal');
  function applyBoardSettings(){
    if(boardTheme){boardEl.classList.remove('theme-classic','theme-wood','theme-blue','theme-mono');boardEl.classList.add('theme-'+boardTheme.value);}
    document.body.classList.toggle('piece-flat',pieceStyle?.value==='flat');
    document.body.classList.toggle('hide-coords',!!showCoords&&!showCoords.checked);
    document.body.classList.toggle('hide-legal',!!showLegal&&!showLegal.checked);
  }
  [boardTheme,pieceStyle,showCoords,showLegal].forEach(el=>el&&el.addEventListener('change',applyBoardSettings));
  if($('settings-flip'))$('settings-flip').addEventListener('click',()=>{$('flip-board').click();});
  applyBoardSettings();

  $('ai-level-label').textContent='Level '+level();
  syncSoundButton(); resetClock(); initEngine(); initOnlineAuth(); render(); syncOnlinePanel();
})();