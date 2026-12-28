// Robôs na luta do grupo em tempo real: quatro aparelhos de mentira, o servidor de verdade (supabase/funcao-entrada.js) e um banco na memória.
// O relógio é simulado, então minutos de luta passam em segundos. Nada aqui fala com o Supabase.
// Uso: node tools/testar-luta.cjs [lutas] [jeito] · jeito: calmo (todos jogam direito) ou nada (cada robô apronta uma)
// GRUPO=4 quantos jogam juntos (sem isso, de 2 a 4) · GUARDA=pasta grava ali as lutas que não bateram · BANCO=0.01 consultas ao banco que falham · IDA=250 atraso de ida em ms · PERDA=0.3 avisos que se perdem · FALHA=0.05 pedidos e respostas que se perdem · SEMENTE=7 repete a mesma bateria
const fs=require('fs'),path=require('path'),{fork}=require('child_process'),{createHash,randomFillSync}=require('crypto');
const RAIZ=path.join(__dirname,'..');process.chdir(RAIZ);
const LUTAS=Number(process.argv[2]||24),CALMO=process.argv[3]==='calmo',env=(k,v)=>process.env[k]===undefined?v:Number(process.env[k]);
const IDA=env('IDA',75),PERDA=env('PERDA',CALMO?0:.1),FALHA=env('FALHA',CALMO?0:.03),BANCO=env('BANCO',CALMO?0:.003),SEMENTE=env('SEMENTE',1),PARTES=env('PARTES',6);

// ---------- divide a bateria entre os núcleos ----------
if(process.env.PARTE===undefined){
  const soma={lutas:0,seg:0,ruins:[],fins:{},erros:{},jeitos:{},gasto:{}},junta=(a,b)=>{for(const k in b)a[k]=(a[k]||0)+b[k]};
  Promise.all(Array.from({length:Math.min(PARTES,LUTAS)},(_,i)=>new Promise(ok=>{
    const f=fork(__filename,process.argv.slice(2),{env:{...process.env,PARTE:i}});let veio=0;
    f.on('message',r=>{veio=1;soma.lutas+=r.lutas;soma.seg+=r.seg;soma.ruins.push(...r.ruins);for(const k of ['fins','erros','jeitos','gasto'])junta(soma[k],r[k])});
    f.on('exit',c=>{if(!veio)soma.ruins.push(`parte ${i} parou com código ${c}`);ok()});
  }))).then(()=>{
    const min=soma.seg/60,g=soma.gasto,kb=v=>Math.round((v||0)/1024/min);
    console.log('fins',soma.fins,'\naprontaram',soma.jeitos,'\nrecusas do servidor',soma.erros);
    console.log(`por minuto de luta: ${Math.round(g.pedidos/min)} pedidos · ${Math.round(g.mensagens/min)} mensagens · lê do banco ${kb(g.leSala)} KB de luta e ${kb(g.lePers)} KB de ficha · respostas ${kb(g.resposta)} KB · avisos ${kb(g.avisos)} KB · grava ${kb(g.grava)} KB`);
    for(const r of soma.ruins)console.log('RUIM',r);
    console.log(soma.ruins.length?`${soma.ruins.length} problemas em ${soma.lutas} lutas`:`Tudo certo em ${soma.lutas} lutas (${min.toFixed(1)} min de jogo).`);
    process.exit(soma.ruins.length?1:0);
  });
}else{

let sorte=(SEMENTE*7919+Number(process.env.PARTE)*104729)>>>0;
Math.random=()=>{sorte=(sorte+0x6d2b79f5)|0;let t=Math.imul(sorte^(sorte>>>15),1|sorte);t=(t+Math.imul(t^(t>>>7),61|t))^t;return ((t^(t>>>14))>>>0)/4294967296};
const entre=(a,b)=>a+Math.random()*(b-a),um=(L)=>L[Math.floor(Math.random()*L.length)];

// ---------- relógio ----------
let agora=1.8e12,fila=[],seq=0;
const depois=(ms,f)=>{const o={em:agora+ms,n:++seq,f};fila.push(o);return o},espera=(ms)=>new Promise(ok=>depois(ms,ok)),pausa=()=>new Promise(ok=>setImmediate(ok));
class Relogio extends Date{constructor(...a){super(...(a.length?a:[agora]))}static now(){return agora}}

// ---------- banco ----------
const T={personagens:[],prizmax_salas:[]},gasto={pedidos:0,mensagens:0,leSala:0,lePers:0,resposta:0,avisos:0,grava:0},problemas=[],erros={};
const contem=(a,b)=>Array.isArray(b)?Array.isArray(a)&&b.every(v=>a.some(w=>contem(w,v))):b&&typeof b==='object'?!!a&&Object.entries(b).every(([k,v])=>contem(a[k],v)):a===b;
// o banco reordena os campos, como o jsonb de verdade
const jsonb=v=>Array.isArray(v)?v.map(jsonb):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort((a,b)=>a.length-b.length||(a<b?-1:1)).filter(k=>v[k]!==undefined).map(k=>[k,jsonb(v[k])])):v;
const coluna=(x,c)=>{const [nome,de]=c.includes(':')?c.split(':'):[c,c],p=de.split(/->>?/);return [nome,p.reduce((o,k)=>o?.[k],x)??null]};
const admin={auth:{async getUser(t){return {data:{user:t?{id:t}:null}}}},from(t){
  const F=[];let op='select',cols='*',dados,limite;
  const roda=async()=>{
    await espera(4);
    if(Math.random()<BANCO)return {data:null,error:{message:'banco fora do ar'}};
    const L=T[t].filter(x=>F.every(f=>f(x)));
    if(op==='insert'){if(T[t].some(x=>x.id===dados.id))return {data:null,error:{message:'duplicado'}};gasto.grava+=JSON.stringify(dados).length;T[t].push({versao:1,...jsonb(dados)});return {data:null,error:null}}
    if(op==='delete'){T[t]=T[t].filter(x=>!L.includes(x));return {data:null,error:null}}
    const r=(limite?L.slice(0,limite):L).map(x=>cols==='*'?x:Object.fromEntries(cols.split(',').map(c=>coluna(x,c))));
    gasto[t==='personagens'?'lePers':'leSala']+=JSON.stringify(r).length;
    return {data:structuredClone(r),error:null};
  };
  const filtro=(f)=>(k,v)=>(F.push(x=>f(x[k],v)),q);
  const q={select:(c)=>(cols=c||'*',q),insert:(d)=>(op='insert',dados=d,q),delete:()=>(op='delete',q),order:()=>q,limit:(n)=>(limite=n,q),eq:filtro((a,b)=>a===b),in:filtro((a,b)=>b.includes(a)),gt:filtro((a,b)=>a>b),lt:filtro((a,b)=>a<b),contains:filtro(contem),
    maybeSingle:async()=>{const r=await roda();return {data:r.data?.[0]||null,error:r.error}},then:(ok,ru)=>roda().then(ok,ru)};
  return q;
},async rpc(nome,{sala,versao_atual,conteudo,fichas}){
  await espera(4);
  if(Math.random()<BANCO)return {error:{message:'banco fora do ar'}};
  const s=sala&&T.prizmax_salas.find(x=>x.id===sala&&x.versao===versao_atual&&Date.parse(x.expira)>agora),pares=fichas.map(f=>[T.personagens.find(p=>p.id===f.id&&p.user_id===f.user_id&&p.revisao_px===f.revisao_px),f]);
  if(pares.some(([p])=>!p)||(sala&&versao_atual!==0&&!s))return {error:{message:'Conflito'}};
  gasto.grava+=JSON.stringify([conteudo,fichas]).length;
  const expira=new Date(agora+(conteudo?.fim?300000:1800000)).toISOString();
  if(sala&&versao_atual===0){T.prizmax_salas=T.prizmax_salas.filter(x=>Date.parse(x.expira)>agora||x.dados.tipo==='falha');T.prizmax_salas.push({id:sala,dados:jsonb(conteudo),versao:1,expira})}
  else if(s)Object.assign(s,{dados:jsonb(conteudo),versao:s.versao+1,expira});
  for(const[p,f]of pares){const r=p.revisao_px;for(const[k,v]of Object.entries(jsonb(f)))if(v!=null)p[k]=v;p.revisao_px=r+1}
  return {error:null};
}};

// ---------- servidor e regras de verdade ----------
const ouvintes=new Set();let atender;
const fetchFalso=async(u,{body})=>{for(const m of JSON.parse(body).messages){gasto.mensagens++;for(const o of ouvintes)if(m.topic===o.topico){gasto.mensagens++;gasto.avisos+=JSON.stringify(m).length;if(Math.random()>=PERDA)depois(IDA*entre(.8,1.4),()=>o.f(JSON.parse(JSON.stringify(m.payload))))}}return {ok:true}};
const cripto={randomUUID:()=>{const b=randomFillSync(Buffer.alloc(16)).toString('hex');return `${b.slice(0,8)}-${b.slice(8,12)}-4${b.slice(13,16)}-8${b.slice(17,20)}-${b.slice(20)}`},getRandomValues:(a)=>{for(let i=0;i<a.length;i++)a[i]=Math.random()*4294967296;return a},subtle:{async digest(_,b){return createHash('sha256').update(b).digest()}}};
const quieto={...console,error(...a){const s=a.map(x=>x?.stack||String(x)).join(' ');if(!/^luta diferente/.test(s))problemas.push('erro no servidor: '+s.slice(0,300))}};
const fonte=['src/mapa.js','src/regras.js','src/tempo-real.js','src/acoes.js','supabase/funcao-entrada.js','src/sala-viva.js'].map(f=>fs.readFileSync(f,'utf8')).join('\n');
const [R,TP,Z,Sala,hexDist,DV,ZONAS,gerarZona,listaMonstros]=new Function('Deno','Date','setTimeout','fetch','createClient','crypto','console',fonte+';return [REGRAS,TEMPO,ZONAS_DADOS,SalaViva,hexDist,DUNGEON_V,ZONAS,gerarZona,listaMonstros];')(
  {serve(f){atender=f},env:{get(){return 'http://x'}}},Relogio,(f,ms)=>depois(ms,f),fetchFalso,()=>admin,cripto,quieto);
// o piloto automático e os heróis de docs/prototipo/vivo.js, com as regras daqui
let ordemDe=null;const modulo={exports:{}},TT={...TP,entrada:(e,u,q)=>ordemDe?ordemDe(q):TP.entrada(e,u,q)};
const vivo=fs.readFileSync('docs/prototipo/vivo.js','utf8').replace(/const \[R,T,Z,hexDist[\s\S]*?\n(?=const H=)/,'').replace("require('./comum.js')","require('../docs/prototipo/comum.js')").replace(/process\.chdir\([^\n]*?\);/,'');
new Function('module','require','__dirname','R','T','Z','hexDist',vivo)(modulo,require,path.join(RAIZ,'docs/prototipo'),R,TT,Z,hexDist);
const {piloto,mist,heroi,chega}=modulo.exports,CORES={guardiao:['aureo','anil'],lamina:['violeta','rubro'],atirador:['aureo','rubro'],tecelao:['violeta','aureo']};

// ---------- um pedido, com a internet no meio ----------
async function pedir(uid,acao,dados){
  gasto.pedidos++;
  const p=T.personagens.find(x=>x.id===uid);
  await espera(IDA*entre(.8,1.4));
  if(Math.random()<FALHA){await espera(3000);return {erro:'Falha de conexão.',rede:1}} // não chegou
  const r=await atender({method:'POST',headers:{get:h=>/authorization/i.test(h)?'Bearer '+p.user_id:''},text:async()=>JSON.stringify({acao,dados,personagem:uid,sessao:'s'+uid})});
  const tx=await r.text();gasto.resposta+=tx.length;
  if(Math.random()<FALHA){await espera(3000);return {erro:'Falha de conexão.',rede:1}} // valeu, mas a resposta se perdeu
  await espera(IDA*entre(.8,1.4));
  const corpo=JSON.parse(tx);
  if(corpo.erro){erros[corpo.erro]=(erros[corpo.erro]||0)+1;return {erro:corpo.erro}}
  return corpo.resposta;
}
// falhou por um instante: a pessoa toca de novo
const insistir=async(f)=>{let r;for(let i=0;i<12;i++){r=await f();if(!r.rede&&!/conexão|Progresso alterado|não respondeu/.test(r.erro||''))return r;await espera(500)}return r};

const JEITOS=['direito','nervoso','fecha','some','sai','dorme','troca','para'];
async function luta(k){
  const nome=(s)=>`luta ${process.env.PARTE}.${k}: ${s}`,ruim=(s)=>problemas.push(nome(s));
  const nv=um([14,24,34,46,57]),raid=Math.random()<.35,N=env('GRUPO',0)||um([2,3,4,4]),campo=N>2&&Math.random()<.15, // campo: raid de campo, que pede três ou quatro
  classes=['guardiao','lamina','atirador','tecelao'].sort(()=>Math.random()-.5);
  T.personagens=[];T.prizmax_salas=T.prizmax_salas.filter(s=>s.dados.tipo==='falha');ouvintes.clear();
  // uma em cada quatro é numa dungeon, que tem um mapa novo a cada vez
  const lugares={...Z};let semente=0;
  if(Math.random()<.25){semente=1+Math.floor(Math.random()*4e9);for(const z in lugares)delete lugares[z];for(const z in ZONAS)if(ZONAS[z].dungeon){const m=gerarZona(z,semente).mapa;lugares[z]={mapa:m,monstros:listaMonstros(m,z,semente,0)}}}
  const L=[];for(const[z,d]of Object.entries(lugares))(d.monstros||[]).forEach((m,i)=>{const c=R.MONSTROS[m.tipo];if(!c.mundial&&(campo?c.raid:!c.raid&&(raid?(c.chefe||c.minichefe):!c.chefe))&&Math.abs(c.nivel-nv)<=(campo?14:raid?9:5))L.push({z,m,i,c})});
  const al=um(L);if(!al)return luta(k);
  const mapa=lugares[al.z].mapa,vizinhos=lugares[al.z].monstros,outro=vizinhos.findIndex((m,i)=>i!==al.i&&!R.MONSTROS[m.tipo].raid&&hexDist(m,al.m)>6);
  const ids=classes.slice(0,N).map((c,i)=>{const p=heroi(c,nv,mist(nv,...CORES[c]),um(['A','B'])),id=cripto.randomUUID();p.inventario.pocoes=4;(p.estado_servidor||={}).sessao='s'+id;
    T.personagens.push(jsonb({...p,id,user_id:'u'+i,nome:'J'+i,zona:al.z,revisao_px:0}));return id});
  const antes=structuredClone(T.personagens),premios=new Map(ids.map(u=>[u,new Map()])),jeito=ids.map(()=>CALMO?'direito':um(JEITOS)),juntos=!CALMO&&Math.random()<.5;
  const robos=ids.map((uid,i)=>({uid,i,jeito:jeito[i],op:{reacao:550,falha:.33,pausa:800,pocao:true},z:k*31+i,fim:null,quando:entre(2500,20000),aprontou:0}));
  const juntosDele=campo?[]:vizinhos.map((m,i)=>i).filter(i=>i!==al.i&&i!==outro&&!R.MONSTROS[vizinhos[i].tipo].raid&&hexDist(vizinhos[i],al.m)<=3).slice(0,2);
  const batalha={zona:al.z,monstro:al.i,monstros:[al.i,...juntosDele],centro:{x:al.m.x,y:al.m.y},mapaV:DV,sementeDungeon:semente};
  let sala=null;const comeco=agora;
  const anotar=(uid,id,r)=>{const M=premios.get(uid);if(r?.xp>0)M.set(id,r.xp)};
  async function entrar(c,id){
    const ini=chega(mapa,al.m,4+c.i,k+c.i*3),saiu=agora,inicio={x:ini.x,y:ini.y,ms:[al.i,...juntosDele].map(i=>[vizinhos[i].x,vizinhos[i].y])};let foi=saiu;
    const r=await insistir(()=>{foi=agora;return pedir(c.uid,'lutaViva',id?{op:'entrar',sala:id,inicio}:{op:'abrir',batalha,destinos:ids,inicio})});
    if(r.erro||r.fim){if(r.fim)anotar(c.uid,r.sala,r.resultado);c.fim={fim:r.fim||'não entrou',erro:r.erro};return}
    sala||=r.sala;c.sala=r.sala;
    const s=c.s=new Sala({resposta:r,ida:agora-foi,uid:c.uid,mapa,pedir:(d)=>pedir(c.uid,'lutaViva',d),relogio:()=>agora+c.i*1234567});
    c.ouvinte={topico:'px-luta-'+s.id,f:(n)=>{if(c.s===s)s.aviso(n)}};ouvintes.add(c.ouvinte);
    c.prox=agora+c.i*4;c.atacou=false;
  }
  const fechar=(c)=>{ouvintes.delete(c.ouvinte);if(c.s)c.velha=c.s;c.s=null}; // página fechada: ninguém avisa o servidor
  function aprontar(c){
    const s=c.s,t=agora-comeco;
    if(c.jeito==='nervoso'&&Math.random()<.25&&!s.e.fim){ // toca em tudo sem parar
      const j=TP.deQuem(s.e,c.uid),perto=()=>({x:j.x+Math.floor(entre(-6,7)),y:j.y+Math.floor(entre(-6,7))});
      s.ordenar(um([{a:'m',...perto()},{a:'a',id:'monstro'},{a:'a',id:'nada'},{a:'x'},{a:'po'},{a:'d'},{a:'h',id:um(j.habilidades),...perto(),alvo:'monstro'},{a:'h',id:'inventada',x:1,y:1},{a:'m',x:-3,y:999}]));
    }
    if(c.aprontou||t<c.quando)return;
    c.aprontou=1;
    if(c.jeito==='fecha'){const id=c.sala;fechar(c);depois(entre(1500,15000),()=>entrar(c,id))}
    else if(c.jeito==='some'){fechar(c);c.fim={fim:'sumiu'}}
    else if(c.jeito==='sai'){s.sair=true}
    else if(c.jeito==='dorme')c.prox=agora+entre(3000,20000);
    else if(c.jeito==='troca'&&outro>=0){const m=vizinhos[outro];fechar(c);c.trocando=true;
      insistir(()=>pedir(c.uid,'iniciarCombate',{vivo:true,zona:al.z,monstro:outro,monstros:[outro],centro:{x:m.x,y:m.y},mapaV:DV,sementeDungeon:semente})).then(r=>{c.fim={fim:'trocou'};if(r.erro&&!/agora há pouco/.test(r.erro))ruim('não conseguiu trocar de luta: '+r.erro)})}
  }
  function quadro(c){
    const s=c.s;
    if(s.fim){anotar(c.uid,s.id,s.fim.resultado);c.fim={fim:s.fim.resultado.fim,sala:s.fim.fim,parado:s.fim.resultado.parado,erro:s.fim.erro};
      if(c.jeito==='sai'&&!c.voltou){c.voltou=1;const id=s.id;fechar(c);pedir(c.uid,'lutaViva',{op:'entrar',sala:id,inicio:{x:1,y:1}}).then(r=>{if(!r.erro&&!r.fim)ruim('saiu e conseguiu voltar')})}
      else fechar(c);return}
    s.avancar(s.agora());s.refez=false;
    if(!s.e.fim&&c.jeito!=='para'){
      ordemDe=(q)=>s.ordenar(q);
      try{piloto(s.e,c.uid,c.op,()=>((c.z=Math.imul(c.z,1103515245)+12345>>>0)/4294967296))}finally{ordemDe=null}
      if(!c.atacou){c.atacou=true;s.ordenar({a:'a',id:'monstro'})}
    }
    for(const a of Object.values(s.e.atores))if(!Number.isFinite(a.vida)||!Number.isInteger(a.x)){ruim('conta quebrada em '+a.id);c.fim={fim:'quebrou'};fechar(c);return}
    aprontar(c);
    c.s?.conversar(true);
  }
  // o tempo anda até a próxima coisa: um pedido que chega, uma resposta, um quadro na tela de alguém
  const rodar=async(ate,pronto)=>{while(!pronto()&&agora<ate){
    let em=Infinity;for(const c of robos)if(c.s&&!c.fim)em=Math.min(em,c.prox);for(const f of fila)em=Math.min(em,f.em);
    if(em===Infinity){await pausa();continue}
    agora=Math.max(agora,em);
    const v=fila.filter(f=>f.em<=agora).sort((a,b)=>a.em-b.em||a.n-b.n);fila=fila.filter(f=>f.em>agora);for(const f of v)f.f();if(v.length)await pausa();
    for(const c of robos)if(c.s&&!c.fim&&c.prox<=agora){c.prox=agora+entre(28,38);quadro(c)}
  }return pronto()};
  // quem abre e quem chega: às vezes todos encostam no monstro no mesmo instante
  if(juntos)for(const c of robos)depois(entre(0,60),()=>entrar(c,null));
  else{depois(0,()=>entrar(robos[0],null));for(const c of robos.slice(1))depois(400+c.i*900+entre(0,400),()=>entrar(c,sala))}
  if(!await rodar(agora+1100000,()=>robos.every(c=>c.fim)))ruim('não acabou: '+robos.map(c=>`${c.jeito} ${c.fim?.fim||(c.s?'lutando '+c.s.erros:'fora')}`).join(', '));
  const seg=(agora-comeco)/1000;
  // a luta de quem continuou até o fim terminou igual para todos
  const fins=new Set(robos.filter(c=>['direito','nervoso','para','dorme'].includes(c.jeito)&&c.fim?.sala).map(c=>c.fim.sala));
  if(fins.size>1)ruim('finais diferentes: '+robos.map(c=>c.jeito+' '+c.fim?.fim).join(', '));
  if(new Set(robos.map(c=>c.sala).filter(Boolean)).size>1)ruim('o mesmo monstro abriu duas lutas para o grupo');
  for(const c of robos)if(c.fim?.fim==='abandono'&&c.jeito!=='sai')ruim(`${c.jeito} perdeu a luta no meio: ${c.fim.erro||'sem motivo'}`);
  for(const c of robos)if(c.fim?.fim==='não entrou'&&!/acabou|agora há pouco/.test(c.fim.erro||''))ruim(`${c.jeito} não entrou: ${c.fim.erro}`);
  // todo mundo volta e começa outra luta: ninguém pode ficar preso na antiga
  await espera2(65000);
  if(outro>=0)for(const c of robos){const m=vizinhos[outro];if(c.jeito==='troca'&&c.aprontou)continue;let r;
    const feito=insistir(()=>pedir(c.uid,'iniciarCombate',{vivo:true,zona:al.z,monstro:outro,monstros:[outro],centro:{x:m.x,y:m.y},mapaV:DV,sementeDungeon:semente})).then(q=>r=q);await rodar(agora+60000,()=>r);await feito;
    if(r.erro&&!r.rede)ruim(`${c.jeito} ficou preso: ${r.erro}`)}
  // experiência: só a do prêmio, uma vez só
  for(const [i,u] of ids.entries()){const p=R.normalizar(structuredClone(antes[i])),q=T.personagens.find(x=>x.id===u),deve=[...premios.get(u).values()].reduce((a,b)=>a+b,0);
    if(robos[i].jeito==='some'||robos[i].jeito==='troca'||robos[i].fim?.fim==='abandono')continue; // não estava lá para ver quanto ganhou
    R.ganharXp(p,deve);if(p.nivel!==q.nivel||p.xp!==q.xp)ruim(`${robos[i].jeito} (${robos[i].fim?.fim}) deveria ter nível ${p.nivel} e ${p.xp} de XP, mas tem ${q.nivel} e ${q.xp}`)}
  for(const s of T.prizmax_salas)if(s.dados.tipo==='falha'&&!s.contada){s.contada=1;ruim(`aparelho e servidor viram lutas diferentes (${robos[s.dados.quem]?.jeito}): ${JSON.stringify(s.dados.viu).slice(0,300)} x ${JSON.stringify(s.dados.deu).slice(0,300)}`);
    if(process.env.GUARDA){const v=robos[s.dados.quem]?.velha;fs.writeFileSync(path.join(process.env.GUARDA,`falha-${process.env.PARTE}-${k}.json`),JSON.stringify({...s.dados,aparelho:v&&{certas:v.certas,n:v.n,firme:v.firme.t,e0:v.e0===s.dados.e0}}))}}
  return {seg,fins:robos.map(c=>c.fim?.fim),jeito};
  async function espera2(ms){const ate=agora+ms;depois(ms,()=>{});await rodar(ate+1,()=>agora>=ate)}
}
(async()=>{
  const r={lutas:0,seg:0,ruins:problemas,fins:{},erros,jeitos:{},gasto},so=env('SO',-1),n=Math.ceil((LUTAS-Number(process.env.PARTE))/Math.min(PARTES,LUTAS));
  for(let k=0;k<n;k++){const x=await luta(k);r.lutas++;r.seg+=x.seg;for(const f of x.fins)r.fins[f]=(r.fins[f]||0)+1;for(const j of x.jeito)r.jeitos[j]=(r.jeitos[j]||0)+1;if(process.env.CONTA)console.log(process.env.PARTE+'.'+k,x.seg.toFixed(0)+'s',x.jeito.map((j,i)=>j+' '+x.fins[i]).join(', '))}
  process.send(r,()=>process.exit(0));
})().catch(e=>{console.error(e);process.exit(1)});
}
