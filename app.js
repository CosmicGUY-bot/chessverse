(() => {
  const boardEl=document.getElementById('board');
  if(!boardEl || typeof Chess==='undefined'){if(boardEl) boardEl.innerHTML='<p>Chess library could not load. Check your connection and refresh.</p>';return;}
  const game=new Chess();
  const pieces={w:{k:'♔',q:'♕',r:'♖',b:'♗',n:'♘',p:'♙'},b:{k:'♚',q:'♛',r:'♜',b:'♝',n:'♞',p:'♟'}};
  let selected=null, legal=[], flipped=false, thinking=false, lastMove=null, history=[];
  const $=id=>document.getElementById(id);
  const level=() => Number($('level').value);
  const say=t=>$('notice').textContent=t;
  const files='abcdefgh';
  function render(){
    boardEl.innerHTML='';
    const ranks=flipped?[1,2,3,4,5,6,7,8]:[8,7,6,5,4,3,2,1];
    const cols=flipped?[7,6,5,4,3,2,1,0]:[0,1,2,3,4,5,6,7];
    ranks.forEach(rank=>cols.forEach(file=>{
      const sq=files[file]+rank,p=game.get(sq),btn=document.createElement('button');
      btn.type='button';btn.className='square '+(((file+rank)%2===0)?'light':'dark');
      btn.setAttribute('role','gridcell');btn.setAttribute('aria-label',sq+(p?' '+(p.color==='w'?'white ':'black ')+p.type:' empty'));
      if(selected===sq)btn.classList.add('selected');
      if(lastMove&&(lastMove.from===sq||lastMove.to===sq))btn.classList.add('last');
      const target=legal.find(m=>m.to===sq);if(target)btn.classList.add(game.get(sq)?'capture':'legal');
      if(p){const span=document.createElement('span');span.textContent=pieces[p.color][p.type];span.className=p.color==='w'?'piece-white':'piece-black';btn.appendChild(span);}
      if((!flipped&&rank===1)||(flipped&&rank===8)){const c=document.createElement('i');c.className='coords';c.textContent=files[file];btn.appendChild(c);}
      btn.addEventListener('click',()=>onSquare(sq));boardEl.appendChild(btn);
    }));
    $('turn-status').textContent=game.game_over()?'Game finished':(game.turn()==='w'?'Your turn — White':'AI thinking / Black');
    $('game-state').textContent=game.game_over()?'FINISHED':(thinking?'THINKING':'IN PLAY');
    renderMoves();
  }
  function renderMoves(){
    const list=game.history();if(!list.length){$('moves').innerHTML='<p class="empty">Moves will appear here.</p>';return;}
    let html='';for(let i=0;i<list.length;i+=2)html+='<div class="move-line"><span>'+((i/2)+1)+'.</span><span>'+(list[i]||'')+'</span><span>'+(list[i+1]||'')+'</span></div>';
    $('moves').innerHTML=html;$('moves').scrollTop=$('moves').scrollHeight;
  }
  function onSquare(sq){
    if(thinking||game.game_over()||game.turn()!=='w')return;
    const p=game.get(sq);
    if(selected&&legal.some(m=>m.to===sq)){
      const move=game.move({from:selected,to:sq,promotion:'q'});if(move){lastMove=move;selected=null;legal=[];render();if(game.game_over()){finish();return;}window.setTimeout(aiMove,180);return;}
    }
    if(p&&p.color==='w'){selected=sq;legal=game.moves({square:sq,verbose:true});}
    else{selected=null;legal=[];}
    render();
  }
  function aiMove(){
    if(game.game_over())return;
    thinking=true;$('ai-status').textContent='Choosing a move…';render();
    const moves=game.moves({verbose:true});
    if(!moves.length){thinking=false;finish();return;}
    // Until the Stockfish worker is configured, use a legal-move fallback with a small capture/check preference.
    const scored=moves.map(m=>({m,score:(m.captured?3:0)+(m.san.includes('+')?2:0)+(m.san.includes('#')?100:0)+Math.random()*1.4}));
    scored.sort((a,b)=>b.score-a.score);
    const pool=scored.slice(0,Math.max(1,7-level()));
    const chosen=pool[Math.floor(Math.random()*pool.length)].m;
    const move=game.move({from:chosen.from,to:chosen.to,promotion:'q'});
    if(move)lastMove=move;
    thinking=false;$('ai-status').textContent='Computer opponent';render();
    if(game.game_over())finish();else say('Your move. Look for checks, captures and safe squares.');
  }
  function finish(){
    const msg=game.in_checkmate()?(game.turn()==='w'?'Checkmate — AI wins.':'Checkmate — you win!'):game.in_draw()?'Draw game.':'Game over.';
    say(msg);$('ai-status').textContent='Game complete';render();
  }
  function newGame(){game.reset();selected=null;legal=[];lastMove=null;thinking=false;$('ai-status').textContent='Computer opponent';$('review-output').innerHTML='<span class="empty">Finish a game or select Review game to see your move list.</span>';say('New game started. You play White.');render();}
  $('new-game').addEventListener('click',newGame);
  $('flip-board').addEventListener('click',()=>{flipped=!flipped;render();});
  $('undo').addEventListener('click',()=>{if(thinking)return;game.undo();if(game.turn()==='b')game.undo();selected=null;legal=[];lastMove=null;render();say('Last turn undone.');});
  $('hint').addEventListener('click',()=>{if(game.game_over()||game.turn()!=='w'||thinking){say('Hints are available on your turn.');return;}const all=game.moves({verbose:true});if(!all.length)return;const pick=all.find(m=>m.captured)||all.find(m=>m.san.includes('+'))||all[0];selected=pick.from;legal=all.filter(m=>m.from===pick.from);render();say('Try '+pick.from+' to '+pick.to+'. This is a simple legal-move suggestion, not engine analysis.');});
  $('copy-pgn').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(game.pgn());say('PGN copied to clipboard.');}catch(e){say('Clipboard access unavailable in this browser.');}});
  $('review').addEventListener('click',()=>{const h=game.history();$('review-output').innerHTML=h.length?h.map((m,i)=>'<span class="review-item">'+(i+1)+'. '+m+'</span>').join(''):'<span class="empty">No moves to review yet.</span>';});
  $('level').addEventListener('change',()=>{$('ai-level-label').textContent='Level '+level();say('Difficulty setting updated. The current fallback opponent does not yet use Stockfish engine strength.');});
  $('ai-level-label').textContent='Level '+level();render();
})();