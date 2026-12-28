// ---------- Porta de entrada da Edge Function "jogo" ----------
// Confere quem está pedindo, carrega o personagem do banco, executa a ação
// com as MESMAS regras do jogo e grava o resultado. O navegador nunca grava progresso.

// todas as regiões do mundo, montadas uma vez
const ZONAS_DADOS = {};
for (const id of Object.keys(ZONAS)) {
  const mapa = gerarZona(id).mapa;
  ZONAS_DADOS[id] = { mapa, monstros: listaMonstros(mapa, id), veios: listaVeios(mapa, id) };
}

// Cada conta joga em um lugar só: quem entra por último recebe a posse, gravada em todos os personagens da conta.
// O lugar antigo continua aberto, mas o servidor passa a recusar o que ele pedir.
async function entrarMundo(admin, user, pid, dados) {
  const sessao = dados?.sessao;
  if (typeof sessao !== 'string' || !/^[\w-]{16,64}$/.test(sessao)) return responder({ erro: 'Entrada inválida. Recarregue a página.' }, 400);
  for (let i = 0; i < 4; i++) {
    const { data, error } = await admin.from('personagens').select('*').eq('user_id', user.id);
    const fichas = (error ? [] : data || []).map((l) => REGRAS.normalizar(l)), p = fichas.find((f) => f.id === pid);
    if (error) return responder({ erro: 'Falha de conexão. Tente de novo.' }, 500);
    if (!p) return responder({ erro: 'Personagem não encontrado.' }, 404);
    const agora = Date.now(), envios = REGRAS.enviarReino(p, agora, true);
    for (const f of fichas) { f.estado_servidor.sessao = sessao; ACOES.encerrarAbandonada(f, Date.now()); REGRAS.anotarPresenca(f, Date.now()); }
    try { await salvarPX(admin, null, 0, null, fichas); } catch (_) { continue; } // o outro lugar gravou no meio: lê de novo
    const [aparelho, reino] = await Promise.all([aparelhoPX(user.id), reinoPX(admin, p.id, envios, agora).catch(() => null)]);
    return responder({ resposta: { ids: fichas.map((f) => f.id), aparelho, reino }, personagem: dadosPX(p, true) });
  }
  return responder({ erro: 'Não consegui entrar agora. Tente de novo.' }, 409);
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  // o navegador guarda esta permissão em vez de perguntar antes de cada ação (cada um tem seu teto; no Chrome são 2 horas)
  'Access-Control-Max-Age': '86400',
};

function responder(corpo, status = 200) {
  return new Response(JSON.stringify(corpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

// Torre do Prisma: uma linha por personagem e por semana, só com o andar mais alto. Quem chegou primeiro fica na frente.
async function anotarTorrePX(admin, p) {
  const t = p.estado_servidor.torre, linha = { semana: t.semana, personagem: p.id, andar: t.recorde, nivel: p.nivel, em: new Date(t.em).toISOString() };
  for (let i = 0; i < 2; i++) {
    const { error } = await admin.from('torre').upsert(linha);
    if (!error) return;
    console.error('ranking da torre não gravado', error.message);
  }
}
async function podioTorrePX(admin, semana) {
  const { data } = await admin.from('torre').select('personagem').eq('semana', semana).order('andar', { ascending: false }).order('em').limit(3);
  return data && data.map((l) => l.personagem);
}

// O reino recupera a cor: uma linha por personagem e por semana, com o total de pinceladas dele. Mandar de novo não conta duas vezes.
async function reinoPX(admin, quem, envios, agora) {
  const s = REGRAS.semanaDoReino(agora);
  let r = null;
  for (const e of envios) for (let i = 0; i < 2; i++) {
    const { data, error } = await admin.rpc('px_reino_somar', { s: e.semana, quem, n: e.pontos, atual: s });
    if (!error) { r = data; break; }
    console.error('pinceladas não gravadas', error.message);
  }
  return r || (await admin.rpc('px_reino', { s })).data || null;
}

// Sessões privadas. O cliente envia apenas intenção e versão observada.
function dadosPX(p, pos=false) {
  return Object.fromEntries(ACOES.CAMPOS.filter(k=>pos||!['zona','x','y'].includes(k)).map(k=>[k,p[k]]));
}
async function salvarPX(admin,id,v,s,fichas,pos=false) {
  const {error}=await admin.rpc('px_salvar',{sala:id,versao_atual:v,conteudo:s,
    fichas:fichas.map(p=>({id:p.id,user_id:p.user_id,revisao_px:p.revisao_px,...dadosPX(p,pos)}))});
  if(error) throw Object.assign(Error('Progresso alterado em outra ação. Atualize e tente novamente.'),{paraJogador:true,conflito:true});
}
function exigirPX(ok,msg='Pedido inválido.') { if(!ok) throw Object.assign(Error(msg),{paraJogador:true}); }
function heroiPX(e,id) {
  const atual=e.atores.jogador;
  if(atual.uid===id) return atual;
  const novo=e.atores[id];
  exigirPX(novo?.uid===id);
  atual.id=atual.uid;
  e.atores[atual.id]=atual;
  delete e.atores[id];
  novo.id='jogador';
  e.atores.jogador=novo;
  return novo;
}
function turnoPX(s,ctx) {
  const e=s.arena, ordem=s.ordem;
  const vivos=()=>ordem.filter(id=>Object.values(e.atores).some(a=>a.uid===id && a.vida>0));
  const prox=vivos().find(id=>ordem.indexOf(id)>ordem.indexOf(s.ativo));
  REGRAS.passarTurno(e,!!prox);
  if(!prox && !e.fim && vivos().length) {
    // Guarda e ameaça são avaliadas por monstro, antes da IA escolher o ataque.
    heroiPX(e,vivos()[0]);
    const rodada=REGRAS.turnoMonstro(e,ctx.rnd);
    for(const ev of rodada.eventos||[]) if(ev.tipo==='uso') {
      (s.efeitos ||= []).push({de:ev.ator,x:ev.x,y:ev.y,nome:ev.nome||'Ataque',v:s.sequencia});
    }
    for(const a of Object.values(e.atores)) if(a.uid) a.ameaca=Math.round((a.ameaca||0)*0.60);
    if(!e.fim) REGRAS.passarTurno(e);
  }
  s.ativo=prox||vivos()[0];
  if(!s.ativo && !e.fim) e.fim='derrota';
  if(!e.fim) heroiPX(e,s.ativo);
  s.ate=ctx.agora+45000;
}
// Manda a jogada pronta para quem está na luta, no lugar de cada um vir ler a sala. Quem escuta: supabase/etapa19.sql.
// Vai sem segurar a resposta; se um aviso se perder, o jogo lê a sala. Prêmio e ficha nunca passam por aqui.
function avisarLutaPX(id,v,s,agora) {
  if(s.tipo!=='party' || !(s.arena || s.fim)) return;
  mandarAvisoPX(id,s.fim?{v,fim:true}:{v,agora,ativo:s.ativo,ate:s.ate,ordem:s.ordem,efeitos:s.efeitos||[],arena:s.arena});
}
function mandarAvisoPX(id,payload) {
  const envio=fetch(Deno.env.get('SUPABASE_URL')+'/realtime/v1/api/broadcast',{
    method:'POST',headers:{apikey:segredoPX,'Content-Type':'application/json'},signal:AbortSignal.timeout(4000),
    body:JSON.stringify({messages:[{topic:'px-luta-'+id,event:'e',payload,private:true}]}),
  }).then(r=>{if(!r.ok)console.error('aviso da luta não saiu',r.status);}).catch(err=>console.error('aviso da luta não saiu',err?.message));
  globalThis.EdgeRuntime?.waitUntil?.(envio);
}
// ---------- luta do grupo em tempo real (src/tempo-real.js) ----------
// A luta é o começo dela mais a lista de ordens, com a hora de cada uma. A cada toque o servidor carimba a ordem e avisa os outros;
// a luta inteira só é refeita aqui quando alguém diz que acabou, ou quando alguém sai.
// A linha da luta é lida a cada toque, por isso é pequena: só quem está nela e as últimas ordens. O começo, quem entrou depois e as ordens
// antigas ficam em "peças", linhas à parte que nunca mudam e só são lidas por quem entra e no fim.
const VIVA_LEVE=['jogar','ler','fim'], VIVA_CHEIA=36, VIVA_FICAM=12; // estes três não precisam da ficha; e com quantas ordens a lista é esvaziada, e quantas ficam
async function vivaPX(admin,p,d,ctx) {
  const leve=VIVA_LEVE.includes(d.op);
  for(let i=0;;i++) {
    const soltar=[];
    try { return await umaVivaPX(admin,i && !leve?await relerPX(admin,p):p,d,{...ctx,agora:Date.now(),vez:i,soltar}); }
    catch(e) {
      if(!e?.conflito || i>=8) throw e; // dois tocaram ao mesmo tempo: lê de novo e põe a ordem atrás da que chegou antes
    } finally { for(const f of soltar) await f(); }
    await new Promise(ok=>setTimeout(ok,10+Math.random()*30*(i+1)));
  }
}
const daquiAPouco=(ms)=>new Date(Date.now()+ms).toISOString();
async function guardarPecaPX(admin,dados) {
  const id=crypto.randomUUID(), {error}=await admin.from('prizmax_salas').insert({id,dados:{tipo:'peca',convites:[],...dados},expira:daquiAPouco(3600000)});
  exigirPX(!error,'Falha de conexão.');
  return id;
}
// Dois do grupo encostam no mesmo monstro no mesmo instante: só um abre a luta. O outro espera um pouquinho e entra nela.
async function travarPX(admin,chave) {
  const h=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(chave)))].map(b=>b.toString(16).padStart(2,'0')).join('');
  const id=[h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-'), tabela=()=>admin.from('prizmax_salas');
  const {error}=await tabela().insert({id,dados:{tipo:'trava',convites:[]},expira:daquiAPouco(5000)});
  if(!error) return ()=>tabela().delete().eq('id',id);
  await tabela().delete().eq('id',id).lt('expira',new Date().toISOString()); // sobrou de um pedido que morreu no meio
  throw Object.assign(Error('Progresso alterado em outra ação. Atualize e tente novamente.'),{paraJogador:true,conflito:true});
}
// O que apareceu no aparelho não bateu com a conta do servidor: fica anotado por uma semana, com a luta inteira, para dar para refazer e achar a causa.
async function anotarFalhaPX(admin,id,dados) {
  try {
    const {data}=await admin.from('prizmax_salas').select('id').contains('dados',{tipo:'falha'}).limit(30);
    if((data||[]).length>=30 || JSON.stringify(dados).length>400000) return;
    console.error('luta diferente no aparelho',id);
    await admin.from('prizmax_salas').insert({id,dados:{tipo:'falha',convites:[],em:Date.now(),...dados},expira:daquiAPouco(7*86400000)}); // a mesma falha não entra duas vezes: o código é o mesmo
  } catch(e) { console.error('falha não anotada',e?.message); }
}
async function relerPX(admin,p) {
  const {data,error}=await admin.from('personagens').select('*').eq('id',p.id).maybeSingle();
  exigirPX(!error,'Falha de conexão.');
  exigirPX(data,'Personagem indisponível.');
  return REGRAS.normalizar(data);
}
async function lerVivaPX(admin,id,agora) {
  exigirPX(typeof id==='string' && /^[a-f0-9-]{36}$/i.test(id));
  const {data,error}=await admin.from('prizmax_salas').select('versao,expira,dados').eq('id',id).maybeSingle();
  exigirPX(!error,'Falha de conexão.');
  exigirPX(data && Date.parse(data.expira)>agora && data.dados.tipo==='viva','A luta acabou.');
  return {s:data.dados,v:data.versao};
}
async function umaVivaPX(admin,p,d,ctx) {
  const u=p.id, agora=ctx.agora, CAMPO=TEMPO.AJ;
  let op=d.op, id=d.sala, s, v=0, fichas=[], gravar=false, novas=0;
  const membro={id:p.id,nome:p.nome,nivel:p.nivel,classe:p.classe}, dentro=()=>Object.keys(s.membros).filter(k=>!s.saidas?.[k]);
  const mapaDe=(b)=>ZONAS[b.zona].dungeon?gerarZona(b.zona,b.sementeDungeon||0).mapa:ctx.zonas[b.zona].mapa;
  const tique=()=>Math.floor((agora-s.t0)/TEMPO.TICK);
  const nova=(q)=>{ s.jog.push({n:++s.n,u:s.convites.indexOf(u),...q}); novas++; gravar=true; }; // u: o lugar dele na lista de convidados
  // peças que já passaram por aqui neste pedido
  const pecas=new Map(), semFicha=({j,...q})=>q, guardar=async(o)=>{ const k=await guardarPecaPX(admin,o); pecas.set(k,o); return k; };
  // todas as ordens depois de "desde", com a ficha de quem entrou; e, se pedir, o começo da luta
  const ordens=async(desde,comeco)=>{
    const velhas=(s.arq||[]).filter(a=>a.ate>desde), chegou=(s.chegou||[]).filter(c=>c.n>desde);
    const faltam=[...(comeco && !s.e0?[s.ini]:[]),...velhas.map(a=>a.id),...chegou.map(c=>c.id)].filter(k=>!pecas.has(k));
    if(faltam.length) {
      const {data,error}=await admin.from('prizmax_salas').select('id,dados').in('id',faltam);
      exigirPX(!error,'Falha de conexão.');
      exigirPX(data.length===faltam.length,'A luta acabou.');
      for(const q of data) pecas.set(q.id,q.dados);
    }
    if(comeco) s.e0 ||= pecas.get(s.ini).e0;
    return [...velhas.flatMap(a=>pecas.get(a.id).jog),...s.jog].filter(q=>q.n>desde)
      .map(q=>q.a==='e' && !q.j?{...q,j:pecas.get(chegou.find(c=>c.n===q.n).id).j}:q);
  };
  const refeita=async()=>{
    const L=(await ordens(0,true)).map(q=>({...q,u:s.convites[q.u]})).sort(TEMPO.emOrdem), e=TEMPO.abrir(s.e0,TEMPO.grade(mapaDe(s.b)));
    TEMPO.rodar(e,L,agora-s.t0+CAMPO.ADIANTA);
    return e;
  };
  const falhou=async(deu,o)=>{
    const {jog,...onde}=o, guardada={...s}; Object.assign(s,onde,{jog});
    const L=await ordens(0,true).catch(()=>null), e0=s.e0; s=guardada;
    await anotarFalhaPX(admin,id.slice(0,-1)+s.convites.indexOf(u),{sala:id,quem:s.convites.indexOf(u),b:s.b,grupo:s.convites,semente:s.semente,tipos:s.tipos,viu,deu,e0,jog:L});
  };
  const viu=d.viu && JSON.stringify(d.viu).length<2000?d.viu:null; // como a luta terminou no aparelho dele
  // estava em outra luta do grupo e foi embora dela
  const antiga=['abrir','entrar'].includes(op)?p.estado_servidor.combate:null;
  if(op==='abrir' && antiga?.viva && antiga.zona===d.batalha?.zona) { // a luta abriu, mas a resposta se perdeu no caminho: volta para ela
    const q=await lerVivaPX(admin,antiga.sala,agora).catch(()=>null);
    if(q && !q.s.fim && !q.s.saidas?.[u] && q.s.b.monstros.includes(Number(d.batalha.monstro)) && q.s.b.sementeDungeon===(Number(d.batalha.sementeDungeon)>>>0)) {op='entrar'; id=antiga.sala; ({s,v}=q);}
  }
  if(antiga?.sala && !(op==='entrar' && antiga.sala===id)) {
    exigirPX(antiga.viva || antiga.inicio<agora-1800000,'Batalha de Party em andamento.');
    if(antiga.viva) { await largarVivaPX(admin,p,ctx); p=await relerPX(admin,p); }
  }
  if(op==='abrir') {
    const b=d.batalha||{}, convites=[...new Set([u,...(Array.isArray(d.destinos)?d.destinos:[])])];
    exigirPX(convites.length>=2 && convites.length<=4 && convites.every(x=>typeof x==='string' && /^[a-f0-9-]{36}$/i.test(x)));
    exigirPX(typeof b.zona==='string' && b.zona===p.zona && Array.isArray(b.monstros),'Zona da Party desatualizada.');
    if(ctx.vez<8) ctx.soltar.push(await travarPX(admin,['viva',b.zona,Number(b.sementeDungeon)>>>0,Number(b.monstro)].join(':')));
    // alguém do grupo já está batendo nele: entra na mesma luta
    const {data:abertas,error}=await admin.from('prizmax_salas').select('id,dados').contains('dados',{tipo:'viva',convites:[u]}).gt('expira',new Date(agora).toISOString());
    exigirPX(!error,'Falha de conexão.');
    const mesma=(abertas||[]).find(({dados:o})=>!o.fim && !o.saidas?.[u] && o.b.zona===b.zona && o.b.sementeDungeon===(Number(b.sementeDungeon)>>>0) && o.b.monstros.includes(Number(b.monstro)));
    if(mesma) {op='entrar'; id=mesma.id;}
    else {
      const r=ACOES.executar(p,'iniciarCombate',{...b,vivo:true},{...ctx,participantes:convites.length});
      exigirPX(!r.erro,r.erro);
      id=crypto.randomUUID();
      const c=p.estado_servidor.combate, mapa=mapaDe({zona:c.zona,sementeDungeon:c.sementeRun});
      const raid=c.tipos.map(t=>REGRAS.MONSTROS[t]).find(m=>m.raid && !m.mundial), minimo=raid?raid.minPartyRaid||3:1;
      Object.assign(c,{sala:id,viva:1,partyTam:1});
      const e=TEMPO.criar({mapa,personagem:p,tipos:c.tipos,semente:c.semente,vidaInicio:c.vidaInicio,partyTam:minimo,uid:u,...ACOES.comecoVivo(c,mapa,d.inicio||{})});
      s={tipo:'viva',convites,membros:{[u]:membro},b:{zona:c.zona,sementeDungeon:c.sementeRun,faixaTier:c.faixaTier,mapaV:DUNGEON_V,monstro:r.resposta.indices[0],monstros:r.resposta.indices,centro:c.centro},
        semente:c.semente,casas:c.casas,tipos:c.tipos,t0:agora,e0:TEMPO.guardar(e),jog:[],n:0,vistas:{}};
      gravar=true; fichas=[p];
    }
  }
  if(!s) ({s,v}=await lerVivaPX(admin,id,agora));
  exigirPX(s.convites.includes(u),'Convite inválido.');
  if(!s.fim && op==='entrar' && !s.membros[u]) {
    exigirPX(s.b.zona===p.zona,'Vá até a região da luta.');
    const r=ACOES.executar(p,'iniciarCombate',{...s.b,vivo:true},{...ctx,participantes:4});
    exigirPX(!r.erro,r.erro);
    exigirPX(r.resposta.indices.join()===s.b.monstros.join(),'Você derrotou este monstro agora há pouco.');
    const c=p.estado_servidor.combate, mapa=mapaDe(s.b), {jogador}=ACOES.comecoVivo(c,mapa,d.inicio||{});
    Object.assign(c,{sala:id,viva:1,semente:s.semente});
    s.membros[u]=membro; s.vistas[u]={i:0,t:tique()};
    nova({t:tique(),a:'e',x:jogador.x,y:jogador.y,j:TEMPO.convidado({mapa,personagem:p,casa:s.casas[0],tipo:s.tipos[0],vidaInicio:c.vidaInicio,uid:u})});
    fichas=[p];
  }
  if(!s.saidas?.[u]) exigirPX(s.membros[u],'Você não está nesta luta.');
  const encerrar=async(e)=>{
    s.prova={n:s.n,deu:TEMPO.resumo(e),jog:s.jog.map(semFicha),ini:s.ini,arq:s.arq,chegou:s.chegou};
    s.fim=e.fim; s.resultados={}; s.ranking=REGRAS.rankingDano(e,s.membros); gravar=true;
    const quem=dentro(), {data,error}=quem.length?await admin.from('personagens').select('*').in('id',quem):{data:[]};
    exigirPX(!error,'Falha de conexão.'); // sem as fichas ninguém receberia o prêmio: o aparelho pede de novo
    for(const linha of data||[]) {
      const q=linha.id===u && fichas.includes(p)?p:REGRAS.normalizar(linha), c=q.estado_servidor.combate;
      if(c?.sala!==id) {s.resultados[q.id]={fim:'abandono',xp:0,drops:{},subiu:0,moedas:0}; continue;}
      c.partyTam=quem.length; c.niveis=Object.values(s.membros).map(m=>m.nivel);
      const h=TEMPO.deQuem(e,q.id);
      TEMPO.porNaVez(e,h);
      const parado=e.fim==='vitoria' && !s.vistas[q.id]?.lutou; // entrou e ficou só olhando: não leva prêmio
      const r=ACOES.executar(q,'finalizarCombate',{}, {...ctx,resultadoParty:{estado:(parado || e.fim==='fuga') && h.vida<=0?{...e,fim:'derrota'}:parado?{...e,fim:'fuga'}:e,rnd:TEMPO.sorteio(e)}});
      exigirPX(!r.erro,r.erro);
      s.resultados[q.id]=parado?{...r.resposta,parado:1}:r.resposta;
      if(!fichas.includes(q)) fichas.push(q);
    }
    s.jog=[]; for(const k of ['e0','ini','arq','chegou']) delete s[k];
  };
  if(!s.fim && !s.saidas?.[u]) {
    if(op==='jogar') {
      const agoraT=tique();
      for(const q of (Array.isArray(d.jogadas)?d.jogadas:[]).slice(0,60)) {
        if(!q || !['m','a','h','po','d','x'].includes(q.a) || !Number.isSafeInteger(q.i) || q.i<=(s.vistas[u]?.i||0) || s.n>12000) continue; // já tinha chegado
        const t=Math.max(0,s.vistas[u]?.t||0,agoraT-CAMPO.ATRASO/TEMPO.TICK,Math.min(agoraT+CAMPO.ADIANTA/TEMPO.TICK,Math.floor(Number(q.t))||0)), o={t,i:q.i,a:q.a};
        for(const k of ['x','y']) if(Number.isInteger(q[k])) o[k]=q[k];
        for(const k of ['id','alvo']) if(typeof q[k]==='string') o[k]=q[k].slice(0,40);
        nova(o);
        s.vistas[u]={i:q.i,t,lutou:s.vistas[u]?.lutou||(q.a==='a'||q.a==='h'?1:0)};
      }
    } else if(op==='fim' || op==='sair') {
      const e=await refeita();
      if(!e.fim && op==='fim' && viu?.n===s.n && e.t>=viu.r?.t) await falhou(TEMPO.resumo(e),{jog:s.jog});
      if(e.fim) await encerrar(e);
      else if(op==='sair') {
        nova({t:Math.max(tique(),s.vistas[u]?.t||0),a:'s'});
        TEMPO.entrada(e,u,{a:'s'});
        const h=TEMPO.deQuem(e,u), minha=p.estado_servidor.combate?.sala===id;
        const r=!minha?{resposta:{fim:'abandono',xp:0,drops:{},subiu:0,moedas:0}}:ACOES.executar(p,'finalizarCombate',{}, {...ctx,resultadoParty:{estado:{...e,fim:h.vidaAoSair>0?'fuga':'derrota',atores:{jogador:{...h,vida:h.vidaAoSair}}},rnd:ctx.rnd}});
        exigirPX(!r.erro,r.erro);
        (s.saidas ||= {})[u]=r.resposta;
        if(minha) fichas=[p];
        if(e.fim) await encerrar(e);
      }
    }
  }
  if(gravar) {
    const ultimas=s.jog.slice(-Math.min(VIVA_FICAM,novas+3)); // as que acabaram de chegar e mais três, para o caso de um aviso se perder
    if(s.e0 && !s.ini) s.ini=await guardar({e0:s.e0});
    for(const q of s.jog) if(q.j && !s.chegou?.some(c=>c.n===q.n)) (s.chegou ||= []).push({n:q.n,id:await guardar({j:q.j})});
    if(s.jog.length>VIVA_CHEIA) {
      const jog=s.jog.splice(0,s.jog.length-VIVA_FICAM);
      (s.arq ||= []).push({ate:jog[jog.length-1].n,id:await guardar({jog:jog.map(semFicha)})});
    }
    const {e0,...linha}=s;
    await salvarPX(admin,id,v,{...linha,jog:s.jog.map(semFicha)},fichas); v++;
    mandarAvisoPX(id,s.fim?{v,fim:true}:{v,n:s.n,agora,jog:ultimas.map((q,i)=>q.a==='e' && (!q.j || i<ultimas.length-1)?{n:q.n,falta:1}:q)});
  }
  if(s.fim && s.prova && !s.saidas?.[u] && viu && (viu.erro || (viu.n===s.prova.n && !TEMPO.igual(viu.r,s.prova.deu)))) await falhou(s.prova.deu,s.prova);
  const fim=s.saidas?.[u]?s.saidas[u].fim:s.fim, comeco=['abrir','entrar'].includes(op) && !fim, desde=comeco?0:Number(d.desde)||0;
  const jog=fim?[]:await ordens(desde,comeco);
  const resposta={sala:id,v,n:s.n,agora,t0:s.t0,jog,...(d.m===Object.keys(s.membros).length?{}:{membros:s.membros}),fim:fim||null,
    ...(fim?{resultado:s.saidas?.[u]||s.resultados?.[u]||{fim:'abandono'},ranking:s.saidas?.[u]?null:s.ranking}:{}),
    ...(comeco?{e0:s.e0,quem:s.convites,semente:s.semente,casas:s.casas,tipos:s.tipos,indices:s.b.monstros,i:s.vistas[u]?.i||0,nova:v===1}:{})};
  const eu=fichas.find(q=>q.id===u)||(fim?await relerPX(admin,p):null);
  return responder({resposta,personagem:eu?dadosPX(eu):{}});
}
async function largarVivaPX(admin,p,ctx) {
  const id=p.estado_servidor.combate.sala;
  for(let i=0;;i++) {
    try { await umaVivaPX(admin,p,{op:'sair',sala:id},{...ctx,agora:Date.now()}); return; }
    catch(e) {
      const denovo=e?.conflito || !e?.paraJogador || /conexão/.test(e.message);
      if(denovo && i>=8) throw e;
      if(denovo) await new Promise(ok=>setTimeout(ok,10+Math.random()*30*(i+1))); // os outros estão jogando: tenta de novo
      p=await relerPX(admin,p);
      if(p.estado_servidor.combate?.sala!==id) return;
      if(!denovo) {delete p.estado_servidor.combate; await salvarPX(admin,null,0,null,[p]); return;} // a sala não existe mais: solta o personagem
    }
  }
}
async function sessaoPX(admin,p,d,ctx) {
  const u=p.id, agora=ctx.agora, op=d.op;
  const nova=['party','troca'].includes(op);
  const id=nova?crypto.randomUUID():d.sala;
  let v=0,s,gravar=true,fichas=[];
  const membro={id:p.id,nome:p.nome,aparencia:d.aparencia||p.aparencia||null,cor:d.cor||null};
  if(nova) {
    const convites=[...new Set([u,...(Array.isArray(d.destinos)?d.destinos:[])])];
    exigirPX(convites.length>=2 && convites.length<=(op==='troca'?2:4) && convites.every(x=>typeof x==='string' && /^[a-f0-9-]{36}$/i.test(x)));
    s={tipo:op,convites,membros:{[u]:membro},ate:agora+(op==='troca'?120000:20000),ofertas:{},ok:{}};
    if(op==='party') {
      const b=d.batalha;
      exigirPX(b && typeof b.zona==='string' && b.zona===p.zona && Array.isArray(b.monstros) && b.monstros.length<=3,'Zona da Party desatualizada.');
      s.b={zona:b.zona,monstros:b.monstros.map(Number),centro:{x:Number(b.centro?.x),y:Number(b.centro?.y)},sementeDungeon:Number(b.sementeDungeon)||0,faixaTier:Number(b.faixaTier)||0,mapaV:Number(b.mapaV)||0};
      const prova=ACOES.executar(structuredClone(p),'iniciarCombate',s.b,{...ctx,participantes:convites.length});
      exigirPX(!prova.erro,prova.erro);
    }
  } else {
    const {data,error:falhaSala}=await admin.from('prizmax_salas').select('*').eq('id',id).maybeSingle();
    exigirPX(!falhaSala,'Falha de conexão.');
    exigirPX(data && Date.parse(data.expira)>agora,'Sala expirada.');
    s=data.dados; v=data.versao;
    exigirPX(s.convites.includes(u) && (!s.membros[u] || s.membros[u].id===p.id),'Convite inválido.');
    if(op==='entrar') exigirPX(s.tipo===d.tipo,'Tipo de convite inválido.');
    if(!s.membros[u]) {
      exigirPX(op==='entrar' && !s.fim && !s.arena && agora<s.ate,'Convite encerrado.');
      if(s.tipo==='party') exigirPX(s.b.zona===p.zona && s.b.sementeDungeon===(Number(d.sementeDungeon)||0) && s.b.faixaTier===(Number(d.faixaTier)||0),'Entre na mesma zona e faixa da Party.');
      if(s.tipo==='party' && ZONAS[s.b.zona]?.dungeon) exigirPX(Number(d.mapaV)===DUNGEON_V,'As dungeons mudaram numa atualização. Feche o jogo e abra de novo.');
      s.membros[u]=membro;
    } else gravar=false;
  }
  if(s.saidas?.[u])return responder({resposta:{sala:id,v,fim:'abandono',resultado:s.saidas[u]},personagem:dadosPX(p)});
  const ids=s.convites.filter(x=>s.membros[x]&&!s.saidas?.[x]);
  async function carregar(){
    const {data}=await admin.from('personagens').select('*').in('id',ids.map(x=>s.membros[x].id));
    return ids.map(x=>{
      const linha=data?.find(q=>q.id===s.membros[x].id);
      exigirPX(linha,'Personagem indisponível.');
      return REGRAS.normalizar(linha);
    });
  }
  if(!s.fim && op==='cancelar' && !s.arena) {s.fim='Cancelado'; gravar=true;}
  if(!s.fim && s.tipo==='troca') {
    // o banco guarda os campos em outra ordem: compara o conteúdo, não a ordem
    const emOrdem=(v)=>v && typeof v==='object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,emOrdem(v[k])])) : v;
    const mesmaPeca=(a,b)=>JSON.stringify(emOrdem(a))===JSON.stringify(emOrdem(b));
    const livre=(q,it)=>it && !Object.values(q.equipados).includes(it.id) && !it.vinculado && !it.intransferivel && !it.missao;
    if(agora>s.ate) {s.fim='Troca expirada'; gravar=true;}
    else if(['ofertar','confirmar'].includes(op)) {
      exigirPX(ids.length===2 && d.v===v,'A oferta mudou. Confira os itens.');
      gravar=true;
      if(op==='ofertar') {
        const itens=[...new Set(d.itens)].map(k=>p.inventario.itens.find(it=>it.id===k));
        exigirPX(itens.length<=6 && itens.every(it=>livre(p,it)),'Selecione até seis equipamentos livres.');
        s.ofertas[u]=itens; s.ok={};
      } else {
        exigirPX(ids.every(x=>s.ofertas[x]?.length),'Os dois precisam oferecer itens.');
        s.ok[u]=true;
        if(ids.every(x=>s.ok[x])) {
          fichas=await carregar();
          for(const q of fichas) {
            const aberta=q.estado_servidor.combate;
            if(aberta && agora-aberta.inicio>1800000) {delete q.estado_servidor.combate;} // luta esquecida não trava a troca
            exigirPX(!q.estado_servidor.combate,(q.nome||'Um dos jogadores')+' ainda está em batalha.');
            const sair=s.ofertas[q.id], entrar=s.ofertas[ids.find(x=>x!==q.id)];
            for(const it of sair) {
              const real=q.inventario.itens.find(a=>a.id===it.id);
              exigirPX(livre(q,real) && mesmaPeca(real,it),'Item alterado. Refazer oferta.');
            }
            exigirPX(REGRAS.itensNaMochila(q)-sair.length+entrar.length<=REGRAS.MAX_MOCHILA,'Falta espaço na mochila.');
            q.inventario.itens=q.inventario.itens.filter(i=>!sair.some(a=>a.id===i.id));
            for(const it of entrar) q.inventario.itens.push({...it,id:crypto.randomUUID()});
          }
          s.fim='Troca concluída';
        }
      }
    }
  }
  if(!s.fim && s.tipo==='party') {
    if(!s.arena && (ids.length===s.convites.length || agora>=s.ate)) {
      gravar=true;
      const grupo=await carregar();
      if(grupo.length<2) s.fim='Nenhum aliado entrou a tempo na sala.';
      else if(new Set(grupo.map(q=>q.user_id)).size!==grupo.length) s.fim='A Party exige personagens de contas diferentes.';
      s.ordem=ids; s.ativo=ids[0];
      for(const [i,q] of grupo.entries()) {
        if(s.fim) break;
        if(q.zona!==s.b.zona || q.estado_servidor.combate?.sala && q.estado_servidor.combate.inicio>agora-1800000) {s.fim='Participante indisponível.';break;}
        const r=ACOES.executar(q,'iniciarCombate',s.b,{...ctx,participantes:ids.length});
        if(r.erro) {s.fim=r.erro;break;}
        const c=q.estado_servidor.combate;
        c.sala=id; c.niveis=grupo.map(x=>x.nivel);
        if(!i) s.inicio=r.resposta;
        if(c.monstros.join()!==s.inicio.indices?.join() && i) {s.fim='Os monstros já foram derrotados por um participante.';break;}
        if(!i) {s.inicio.indices=c.monstros; s.b.monstros=c.monstros.map(k=>Number(k.split(':').pop()));}
        c.semente=s.inicio.semente;
        const mapa=ZONAS[c.zona].dungeon?gerarZona(c.zona,c.sementeRun).mapa:ctx.zonas[c.zona].mapa;
        const e=REGRAS.criarCombate(mapa,c.centro,q,c.tipos,c.semente,c.vidaInicio,ids.length);
        const j=e.atores.jogador;
        j.uid=q.id;
        if(!i) s.arena=e;
        else {
          const vaga=REGRAS.vagaPerto(s.arena,s.arena.atores.jogador);
          j.id=q.id;
          if(vaga) {j.x=vaga.x; j.y=vaga.y;}
          else {
            j.x=3; j.y=5+[0,-1,1,-2][i];
            s.arena.casas[j.y][j.x]=0;
            s.arena.casas[j.y][4]=0;
          }
          s.arena.atores[q.id]=j;
        }
      }
      if(!s.fim) {s.inicio.ordem=ids; fichas=grupo; s.ate=agora+45000; s.limite=agora+(s.inicio && REGRAS.MONSTROS[s.inicio.tipo]?.mundial?2700000:1500000);}
      else delete s.arena;
    } else if(s.arena) {
      const e=s.arena;
      s.sequencia=v+1;
      if(agora>s.limite || (op==='cancelar' && ids.length===1)) {e.fim='abandono';gravar=true;}
      else if(op==='cancelar') {
        const j=heroiPX(e,u), minha=p.estado_servidor.combate?.sala===id;
        const saida=!minha?{resposta:{fim:'abandono',xp:0,drops:{},subiu:0,moedas:0}}:ACOES.executar(p,'finalizarCombate',{}, {...ctx,resultadoParty:{estado:{fim:'abandono',atores:{jogador:j}},rnd:ctx.rnd}});
        exigirPX(!saida.erro,saida.erro);
        (s.saidas ||= {})[u]=saida.resposta;
        j.vida=0; j.saiu=true;
        ids.splice(ids.indexOf(u),1);
        if(minha) fichas.push(p);
        gravar=true;
        if(s.ativo===u) turnoPX(s,ctx);
        else heroiPX(e,s.ativo);
        s.ordem=s.ordem.filter(x=>x!==u);
        if(!s.ordem.some(k=>Object.values(e.atores).some(a=>a.uid===k && a.vida>0))) e.fim='derrota';
      }
      else if(agora>=s.ate) {turnoPX(s,ctx); gravar=true;}
      else if(op==='jogar') {
        exigirPX(s.ativo===u && d.v===v,'Aguarde a vez ou atualize a rodada.');
        const a=d.acao, destino={x:d.x,y:d.y};
        const j=heroiPX(e,u);
        gravar=true;
        if(a==='p') turnoPX(s,ctx);
        else {
          const antes=e.stats.danoCausado, hp=j.vida;
          const r=a==='d'?REGRAS.usarDefesa(e,'jogador'):a==='po'?REGRAS.usarPocao(e,'jogador'):
            a==='m' && Number.isInteger(d.x) && Number.isInteger(d.y) && d.x>=0 && d.y>=0 && d.x<e.tamanho && d.y<e.tamanho?REGRAS.mover(e,'jogador',destino):
            a==='h' && j.habilidades.includes(d.hab)?REGRAS.usarHabilidade(e,'jogador',d.hab,destino,ctx.rnd):null;
          exigirPX(r && !r.erro,r?.erro);
          const dano=Math.max(0,e.stats.danoCausado-antes);
          if(a==='h' || a==='d') j.agiu=(j.agiu||0)+1;
          j.ameaca=(j.ameaca||0)+dano+Math.max(0,j.vida-hp)*0.5;
          if(a==='h' || a==='d' || a==='po'){
            const hab=a==='h'?REGRAS.HABILIDADES[d.hab]:null;
            if(hab?.nome==='Provocação ardente') j.provocou=e.turno;
            (s.efeitos ||= []).push({de:u,x:hab?d.x:j.x,y:hab?d.y:j.y,nome:hab?.nome||(a==='po'?'Poção':'Guarda'),cor:hab?.cor,v:v+1});
          }
          if(!e.fim && j.vida<=0) turnoPX(s,ctx);
        }
      }
      if(e.fim) {
        s.fim=e.fim; s.resultados={};
        // quem perdeu o registro desta luta não pode travar o prêmio dos outros
        const todos=await carregar(), restantes=todos.filter(q=>q.estado_servidor.combate?.sala===id);
        for(const q of todos) if(!restantes.includes(q)) s.resultados[q.id]={fim:'abandono',xp:0,drops:{},subiu:0,moedas:0};
        fichas.push(...restantes);
        for(const q of restantes) {
          heroiPX(e,q.id);
          const r=ACOES.executar(q,'finalizarCombate',{}, {...ctx,resultadoParty:{estado:e,rnd:ctx.rnd}});
          exigirPX(!r.erro,r.erro); s.resultados[q.id]=r.resposta;
        }
      }
    }
  }
  if(s.efeitos) s.efeitos=s.efeitos.slice(-8);
  if(gravar) {await salvarPX(admin,id,v,s,fichas); v++; avisarLutaPX(id,v,s,agora);}
  const eu=fichas.find(q=>q.id===u)||p;
  if(s.arena) heroiPX(s.arena,u);
  const resposta={sala:id,v,mudou:gravar,efeitos:(s.efeitos||[]).filter(f=>f.v>(d.v??v)),tipo:s.tipo,membros:s.membros,ate:s.ate,agora,ativo:s.ativo,
    ofertas:s.ofertas,ok:s.ok,fim:s.saidas?.[u]?'abandono':s.fim,resultado:s.saidas?.[u]||s.resultados?.[u],inicio:s.inicio?{...s.inicio,ordem:s.ordem}:undefined,indices:s.b?.monstros,
    arena:s.arena && (v!==d.v||s.fim||op==='entrar')?s.arena:undefined};
  return responder({resposta,personagem:s.fim||fichas.length||s.arena && op==="entrar"?dadosPX(eu):{}});
}

// ---------- Conta: e-mail, pergunta secreta e troca de senha ----------
const CONTA_ANTIGA_PX = '@jogadores.reino'; // e-mail interno de quem criou conta só com usuário
let segredoPX = ''; // chave do servidor, só para carimbar; nunca sai daqui
// endereço visto pela entrada da rede; o que o próprio navegador escreve não vale quando ela informa o real
const ipPX = (req) => (req.headers.get('cf-connecting-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0] || 'sem-ip').trim().slice(0, 64);
const lerEmailPX = (v) => String(v || '').trim().toLowerCase();
const emailValidoPX = (e) => e.length <= 254 && !e.endsWith(CONTA_ANTIGA_PX) && /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(e);
// maiúscula, acento, ponto e espaço sobrando não contam na resposta
const lerRespostaPX = (v) => String(v || '').slice(0, 200).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hexPX = (b) => [...new Uint8Array(b)].map((n) => n.toString(16).padStart(2, '0')).join('');
async function embaralharPX(texto, sal) {
  const cod = new TextEncoder();
  const chave = await crypto.subtle.importKey('raw', cod.encode(texto), 'PBKDF2', false, ['deriveBits']);
  return hexPX(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: cod.encode(sal), iterations: 100000 }, chave, 256));
}

// Logado: conta antiga ganha e-mail de verdade, e toda conta cadastra a pergunta. Só vale uma vez.
async function protegerConta(admin, user, d) {
  if (user.app_metadata?.pergunta) return responder({ resposta: { email: user.email } });
  const antiga = user.email?.endsWith(CONTA_ANTIGA_PX);
  const email = antiga ? lerEmailPX(d.email) : user.email;
  if (antiga && !emailValidoPX(email)) return responder({ erro: 'Digite um e-mail válido.' }, 400);
  const pergunta = String(d.pergunta || ''), resposta = lerRespostaPX(d.resposta);
  if (!/^[a-z]{3,12}$/.test(pergunta)) return responder({ erro: 'Escolha uma pergunta.' }, 400);
  if (resposta.length < 3) return responder({ erro: 'A resposta precisa de pelo menos 3 letras.' }, 400);
  if (antiga) {
    const { error } = await admin.auth.admin.updateUserById(user.id, { email, email_confirm: true });
    if (error) {
      const usado = error.code === 'email_exists' || /registered|exists/i.test(error.message);
      return responder({ erro: usado ? 'Esse e-mail já está em outra conta.' : 'Não consegui vincular: ' + error.message }, usado ? 409 : 500);
    }
  }
  const sal = hexPX(crypto.getRandomValues(new Uint8Array(16)));
  const { error: e1 } = await admin.from('recuperacao').upsert({ user_id: user.id, email, pergunta, sal, resposta: await embaralharPX(resposta, sal) });
  if (e1) return responder({ erro: 'Não consegui guardar a pergunta. Tente de novo.' }, 500);
  // a marca fica na conta: é por ela que o jogo sabe que não precisa perguntar de novo
  const { error: e2 } = await admin.auth.admin.updateUserById(user.id, { app_metadata: { pergunta: true } });
  if (e2) return responder({ erro: 'Não consegui concluir. Tente de novo.' }, 500);
  return responder({ resposta: { email } });
}

async function carimboPX(texto) {
  const cod = new TextEncoder(), chave = await crypto.subtle.importKey('raw', cod.encode(segredoPX), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hexPX(await crypto.subtle.sign('HMAC', chave, cod.encode(texto)));
}
// Prova de que o dono já jogou neste aparelho. Só serve para os erros dos outros não prenderem o dono: não entra na conta nem dispensa a resposta.
const aparelhoPX = (id) => carimboPX('aparelho|' + id);

async function acharRecuperacao(admin, d, ip) {
  const email = lerEmailPX(d.email);
  if (!emailValidoPX(email)) return { falha: responder({ erro: 'Digite um e-mail válido.' }, 400) };
  const { data, error } = await admin.from('recuperacao').select('*').eq('email', email).maybeSingle();
  if (error) return { falha: responder({ erro: 'Falha no servidor. Tente de novo.' }, 500) };
  if (!data) {
    // 40 e-mails errados por dia em cada rede: ninguém fica testando listas para descobrir quem tem conta
    const { data: vez } = await admin.rpc('px_tentativa', { quem: null, rede: await carimboPX('busca|' + ip), conta: null });
    if (vez?.espera) return { falha: responder({ erro: 'Muitas buscas. Tente de novo mais tarde.' }, 429) };
  }
  if (!data) return { falha: responder({ erro: 'Não achei pergunta secreta para esse e-mail.' }, 404) };
  return { r: data };
}

async function perguntaSecreta(admin, d, ip) {
  const { r, falha } = await acharRecuperacao(admin, d, ip);
  return falha || responder({ resposta: { pergunta: r.pergunta } });
}

// Os erros contam para quem errou (5 = 1 hora; do 10º em diante, 24 horas), não para o e-mail: ninguém prende a conta de outra pessoa.
async function trocarSenha(admin, d, ip) {
  const senha = String(d.senha || ''), email = lerEmailPX(d.email);
  if (senha.length < 8 || senha.length > 64 || !/[A-Za-zÀ-ÿ]/.test(senha) || !/[0-9]/.test(senha) || [email, email.split('@')[0]].includes(senha.toLowerCase())) return responder({ erro: 'A senha nova não segue as regras.' }, 400);
  const { r, falha } = await acharRecuperacao(admin, d, ip);
  if (falha) return falha;
  const conhecido = typeof d.aparelho === 'string' && d.aparelho === await aparelhoPX(r.user_id);
  const quem = await carimboPX(conhecido ? 'dono|' + r.user_id : `quem|${ip}|${r.user_id}`), conta = conhecido ? null : await carimboPX('conta|' + r.user_id);
  // gasta a tentativa antes de conferir: pedidos ao mesmo tempo não ganham chutes de graça
  const { data: vez, error: eg } = await admin.rpc('px_tentativa', { quem, rede: await carimboPX('rede|' + ip), conta });
  if (eg || !vez) return responder({ erro: 'Falha no servidor. Tente de novo.' }, 500);
  if (vez.espera) return responder({ erro: `Muitas respostas erradas. Tente de novo em ${vez.espera > 3600 ? Math.ceil(vez.espera / 3600) + ' horas' : Math.ceil(vez.espera / 60) + ' min'}.` }, 429);
  const n = vez.n, espera = n >= 10 ? 24 : n === 5 ? 1 : 0;
  if (await embaralharPX(lerRespostaPX(d.resposta), r.sal) !== r.resposta) {
    const restam = (n < 5 ? 5 : 10) - n;
    return responder({ erro: espera ? `Resposta errada. Tente de novo em ${espera === 1 ? '1 hora' : '24 horas'}.` : `Resposta errada. ${restam === 1 ? 'Resta 1 tentativa' : `Restam ${restam} tentativas`}.` }, 403);
  }
  const { data: dono } = await admin.auth.admin.getUserById(r.user_id);
  if (dono?.user?.email !== email) return responder({ erro: 'Não achei pergunta secreta para esse e-mail.' }, 404);
  const { error } = await admin.auth.admin.updateUserById(r.user_id, { password: senha });
  await admin.from('recuperacao_limite').delete().in('chave', conta ? [quem, conta] : [quem]);
  if (error) return responder({ erro: /weak|password/i.test(error.message) ? 'O servidor achou essa senha fraca. Escolha outra.' : 'Não consegui trocar a senha. Tente de novo.' }, 400);
  // quem estava dentro com a senha antiga sai agora, em todos os aparelhos
  const { error: es } = await admin.rpc('px_encerrar_sessoes', { dono: r.user_id });
  if (es) console.error('sessões não encerradas', es.message);
  return responder({ resposta: { trocada: true } });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const url = Deno.env.get('SUPABASE_URL');
    // Projetos novos usam SUPABASE_SECRET_KEYS; os antigos, SUPABASE_SERVICE_ROLE_KEY
    let chave = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!chave) {
      try { const ks = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}'); chave = ks.default || Object.values(ks)[0]; } catch (_) { /* sem chaves */ }
    }
    if (!chave) return responder({ erro: 'Servidor sem chave secreta configurada.' }, 500);
    segredoPX = chave;
    const admin = createClient(url, chave, { auth: { persistSession: false } });

    const texto = await req.text();
    if (texto.length > 300000) return responder({ erro: 'Pedido grande demais.' }, 413);
    let corpo; try { corpo = JSON.parse(texto); } catch (_) { return responder({ erro: 'Pedido inválido.' }, 400); }
    const { acao, dados, personagem: pid, sessao } = corpo || {};
    // quem esqueceu a senha ainda não tem sessão: estas duas valem sem login
    if (acao === 'perguntaSecreta') return await perguntaSecreta(admin, dados || {}, ipPX(req));
    if (acao === 'trocarSenha') return await trocarSenha(admin, dados || {}, ipPX(req));

    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: auth } = await admin.auth.getUser(token);
    const user = auth?.user;
    if (!user) return responder({ erro: 'Sessão expirada. Entre de novo.' }, 401);

    if (acao === 'protegerConta') return await protegerConta(admin, user, dados || {});
    // Excluir personagem do lobby (apenas o próprio dono da conta pode excluir)
    if (acao === 'excluirPersonagem') {
      const {data:alvo}=await admin.from('personagens').select('estado_servidor').eq('id',pid).eq('user_id',user.id).maybeSingle();
      const partida=alvo?.estado_servidor?.combate;
      if(partida?.sala && partida.inicio>Date.now()-1800000) return responder({erro:'Termine a Party antes de excluir.'},400);
      if (!pid) return responder({ erro: 'Personagem inválido.' }, 400);
      const { error: erroDel } = await admin.from('personagens').delete().eq('id', pid).eq('user_id', user.id);
      if (erroDel) return responder({ erro: 'Não consegui excluir. Tente de novo.' }, 500);
      return responder({ resposta: { excluido: pid } });
    }
    // Edição única permanente de nick e aparência no lobby
    if (acao === 'editarPersonagem') {
      if (!pid) return responder({ erro: 'Personagem inválido.' }, 400);
      const { data: alvo, error: erroAlvo } = await admin.from('personagens').select('id, nome, aparencia').eq('id', pid).eq('user_id', user.id).maybeSingle();
      if (erroAlvo || !alvo) return responder({ erro: 'Personagem não encontrado.' }, 404);
      if (alvo.aparencia?.editado_uma_vez) return responder({ erro: 'Este personagem já utilizou a edição única.' }, 400);
      const cru = String(dados?.nome || '').normalize('NFD').replace(/[^A-Za-z]/g, ''), nome = cru.charAt(0).toUpperCase() + cru.slice(1).toLowerCase();
      if (!/^[A-Z][a-z]{4,13}$/.test(nome)) return responder({ erro: 'O nick tem de 5 a 14 letras, sem números, acentos ou espaços.' }, 400);
      const apIn = dados?.aparencia || {};
      const sexo = apIn.sexo === 'f' ? 'f' : 'm';
      const pele = typeof apIn.pele === 'string' && /^#[0-9a-fA-F]{6}$/.test(apIn.pele) ? apIn.pele : (alvo.aparencia?.pele || '#e5b896');
      const cabIn = apIn.cabelo || {};
      const cabelo = {
        estilo: typeof cabIn.estilo === 'string' && cabIn.estilo.length <= 24 ? cabIn.estilo : (alvo.aparencia?.cabelo?.estilo || 'curto'),
        cor: typeof cabIn.cor === 'string' && /^#[0-9a-fA-F]{6}$/.test(cabIn.cor) ? cabIn.cor : (alvo.aparencia?.cabelo?.cor || '#4a3426'),
      };
      const aparencia = { sexo, pele, cabelo, editado_uma_vez: true };
      const { data: atualizado, error: erroUpd } = await admin.from('personagens').update({ nome, aparencia }).eq('id', pid).eq('user_id', user.id).select().single();
      if (erroUpd) {
        return responder({ erro: erroUpd.code === '23505' ? 'Esse nome já está em uso.' : 'Erro ao salvar. Tente de novo.' }, erroUpd.code === '23505' ? 409 : 500);
      }
      return responder({ resposta: { personagem: atualizado } });
    }
    if (acao === 'entrarMundo') return await entrarMundo(admin, user, pid, dados);
    // a conta pode ter até 2 personagens: usa o escolhido no lobby (sempre da própria conta)
    // luta do grupo em andamento: a cada toque basta saber de quem é o personagem, sem ler a ficha inteira
    const leve = acao === 'lutaViva' && VIVA_LEVE.includes(dados?.op);
    let consulta = admin.from('personagens').select(leve ? 'id,user_id,sessao:estado_servidor->>sessao' : '*').eq('user_id', user.id);
    if (pid) consulta = consulta.eq('id', pid);
    const { data: linhas, error: erroLer } = await consulta.order('criado_em').limit(1);
    const linha = linhas && linhas[0];
    if (erroLer) return responder({ erro: 'O servidor não respondeu. Tente de novo.' }, 503); // o banco falhou por um instante: o jogo manda de novo, sem perder o prêmio
    if (!linha) return responder({ erro: 'Personagem não encontrado.' }, 404);

    const posse = leve ? linha.sessao : linha.estado_servidor?.sessao;
    if (posse && posse !== sessao) return responder({ erro: 'Sua conta entrou em outro lugar. Recarregue a página para jogar por aqui.', outroLugar: true }, 409);

    let p = leve ? linha : REGRAS.normalizar(linha);
    const ctx = {
      zonas: ZONAS_DADOS,
      agora: Date.now(), rnd: Math.random,
      novaSemente: () => crypto.getRandomValues(new Uint32Array(1))[0],
    };
    if(acao==='sessaoPX') return await sessaoPX(admin,p,dados||{},ctx);
    if(acao==='lutaViva') return await vivaPX(admin,p,dados||{},ctx);
    if(acao==='torre' && dados?.op==='premio') ctx.podioTorre=await podioTorrePX(admin,REGRAS.semanaDaTorre(ctx.agora)-1);
    // o prêmio do reino depende da conta de todos: manda as pinceladas desta pessoa e lê o total antes
    if(acao==='reino') ctx.reino=await reinoPX(admin,p.id,REGRAS.enviarReino(p,ctx.agora,true),ctx.agora);
    const luta=p.estado_servidor.combate;
    if(luta?.sala) {
      // começou outra luta ou foi para outro lugar: larga a do grupo. O resto espera ela acabar.
      if(luta.viva && ['iniciarCombate','teleporte','torre'].includes(acao)) { await largarVivaPX(admin,p,ctx); p = await relerPX(admin,p); }
      else if(luta.inicio>ctx.agora-1800000) return responder({erro:'Batalha de Party em andamento.'},400);
      else delete p.estado_servidor.combate;
    }
    const r = ACOES.executar(p, acao, dados || {}, ctx);
    if (r.erro) return responder({ erro: r.erro }, 400);
    if (r.diferente) await anotarFalhaPX(admin, crypto.randomUUID(), { quem: p.id, ...r.diferente });

    const envios = REGRAS.enviarReino(p, ctx.agora), atualizar = {};
    for (const campo of ACOES.CAMPOS) atualizar[campo] = p[campo];
    await salvarPX(admin,null,0,null,[p],acao==='teleporte'); // só o teleporte muda a região; o resto não pode levar o boneco de volta
    if (r.resposta?.torre?.recorde === true) await anotarTorrePX(admin, p);
    const reino = ctx.reino || (envios.length ? await reinoPX(admin, p.id, envios, ctx.agora).catch(() => null) : null);
    return responder({ personagem: atualizar, resposta: reino ? { ...r.resposta, reino } : r.resposta });
  } catch (e) {
    if (e?.paraJogador) return responder({ erro: e.message }, 500);
    console.error('erro no servidor', e); // o detalhe fica só no registro do servidor
    return responder({ erro: 'Erro no servidor. Tente de novo.' }, 500);
  }
});
