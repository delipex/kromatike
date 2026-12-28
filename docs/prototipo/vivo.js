// Jogador simulado da luta em tempo real. Mede vitórias, vida que sobra e duração, para comparar com a luta em turnos (luta.js).
const fs=require('fs'),{heroi}=require('./comum.js');process.chdir(require('path').join(__dirname,'../..'));
const [R,T,Z,hexDist,hexVizinhos,gerarZona,listaMonstros]=new Function('Deno',['src/mapa.js','src/regras.js','src/tempo-real.js','src/acoes.js','supabase/funcao-entrada.js'].map(f=>fs.readFileSync(f,'utf8')).join('\n')+';return [REGRAS,TEMPO,ZONAS_DADOS,hexDist,hexVizinhos,gerarZona,listaMonstros];')({serve(){},env:{get(){return ''}}});
const H=R.HABILIDADES,mist=(nv,...cs)=>{const pts=(nv-1)*3,m={};cs.forEach((c,i)=>m[c]=Math.floor(pts/cs.length)+(i<pts%cs.length?1:0));return m};
const lista=(f)=>{const l=[];for(const z of Object.values(Z))for(const m of z.monstros||[]){const c=R.MONSTROS[m.tipo];if(c&&f(c)&&!l.some(x=>x.m.tipo===m.tipo))l.push({z,m})}return l.sort((a,b)=>R.MONSTROS[a.m.tipo].nivel-R.MONSTROS[b.m.tipo].nivel)};
const alvos=(nv)=>({com:lista(c=>!c.raid&&!c.chefe&&!c.minichefe&&Math.abs(c.nivel-nv)<=(nv>=30?6:3)),mini:lista(c=>c.minichefe&&!c.raid&&c.nivel<=nv+3&&c.nivel>=nv-7),che:lista(c=>c.chefe&&!c.raid&&!c.mundial&&c.nivel<=nv+3&&c.nivel>=nv-7),raid:lista(c=>c.raid&&c.nivel<=nv+3&&c.nivel>=nv-11)});
const longe=j=>j.classe==='atirador'||j.classe==='tecelao';
// casa andável a d casas do monstro, para o herói chegar de fora
const chega=(mapa,m,d,s)=>{const L=[];for(let y=Math.max(0,m.y-d);y<=Math.min(83,m.y+d);y++)for(let x=Math.max(0,m.x-d);x<=Math.min(83,m.x+d);x++)if(hexDist({x,y},m)===d&&mapa[y][x]===0)L.push({x,y});return L[s%Math.max(1,L.length)]||{x:m.x+1,y:m.y}};
const media=(d)=>d?(d[0]+d[1])/2:0;
// quanto vale soltar esta habilidade agora, contra o alvo
function nota(e,j,id,m){const h=H[id],est=R.estimarHabilidade(e,j.id,id,m.id)||{},vm=j.vidaMax;let v=0;
 const perto=R.monstrosVivos(e).filter(o=>hexDist(o,h.alvo==='area'?j:m)<=1).length;
 if(est.dano)v+=media(est.dano)*(h.golpes||1)*(h.alvo==='area'?perto:h.alvo==='zona'?Math.max(1,perto):1)/m.vidaMax*1.2;
 const e0=(h.sangramento?h.sangramento.dano*h.sangramento.turnos:0)+(h.queimadura?h.queimadura.dano*h.queimadura.turnos+6:0)+(h.veneno||0)*5+(h.brasas||0)*5+(h.danoAtrasado||0);
 v+=e0*(j.atrib.multDano||1)*(j.atrib.multEfeito||1)/m.vidaMax;
 if(h.invocar)v+=media(h.invocar.dano)*(h.invocar.turnos||3)*(j.atrib.multDano||1)/m.vidaMax*.9;
 if(h.congelar||h.enraizar||h.frio||h.selo||h.cegar||h.confundir)v+=.06;
 if(est.cura){const falta=1-j.vida/vm;v+=falta>.3?Math.min(falta,media(est.cura)/vm)*1.3:0}
 if(est.escudo||h.escudoSi)v+=(j.vida<vm*.85?1:.4)*Math.min(.25,((est.escudo?media(est.escudo):h.escudoSi*(j.atrib.multEscudo||1)))/vm)*.9;
 if(h.buff||h.reflexo||h.copias||h.proximoBonus||h.chao||h.estandarte||h.fonte||h.planta||h.armadilha||h.marcar)v+=.05;
 if(h.regen)v+=(1-j.vida/vm)*.25;
 return v/Math.max(1,h.custo)*(h.alvo==='si'&&!v?0:1)}
// op: {esperto: vê o golpe marcado e sai; reacao: ms; mexe: só foge}
function piloto(e,uid,o,rq){const j=T.deQuem(e,uid),r=j.rt,ms=R.monstrosVivos(e);if(!ms.length||j.vida<=0)return;
 const marcado=(c)=>ms.some(m=>m.golpeAvisado&&m.golpeAvisado.casas.some(q=>q.x===c.x&&q.y===c.y));
 o.viu??=new Map();
 for(const m of ms){const g=m.golpeAvisado;if(g&&!o.viu.has(m.id+g.em))o.viu.set(m.id+g.em,{em:e.t+o.reacao,foge:rq()>o.falha})}
 const pode=ms.some(m=>m.golpeAvisado&&o.viu.get(m.id+m.golpeAvisado.em).foge&&e.t>=o.viu.get(m.id+m.golpeAvisado.em).em);
 const alvo=ms.find(m=>m.id===r.alvo)||ms.sort((a,b)=>hexDist(a,j)-hexDist(b,j))[0];
 if(pode&&marcado(j)){if(!r.rota||marcado(r.rota[r.rota.length-1])){const L=T.rota(e,j,(x,y)=>!marcado({x,y}));if(L&&L.length)T.entrada(e,uid,{a:'m',...L[L.length-1]})}return}
 // golpe mortal: cumpre a posição quando dá
 const mb=ms.find(m=>m.mortal);if(mb&&e.t>=(mb.mortal.vence-1)*T.R-2500){const g=mb.mortal;let q=null;
  if(g.tipo==='ilhas')q=g.casas.slice().sort((a,b)=>hexDist(a,j)-hexDist(b,j))[0];
  else if(g.tipo==='longe'||(g.tipo==='separados'))q=(L=>L&&L[L.length-1])(T.rota(e,j,(x,y)=>hexDist({x,y},mb)>=g.meta));
  if(q&&(q.x!==j.x||q.y!==j.y)){if(!r.rota)T.entrada(e,uid,{a:'m',x:q.x,y:q.y});return}
  if(q||g.tipo==='longe')return}
 if(!r.persegue&&!r.rota&&!(pode&&ms.some(m=>m.golpeAvisado)))T.entrada(e,uid,{a:'a',id:alvo.id});
 if(j.vida<j.vidaMax*.35&&j.pocoes>0&&o.pocao)T.entrada(e,uid,{a:'po'});
 if(r.fila||e.t<r.gcd||e.t<(o.dedo||0))return;
 let best=.004,q=null;
 for(const id of j.habilidades){const h=H[id];if((r.rec[id]||0)>e.t||j.energia<h.custo)continue;
  let pos={x:alvo.x,y:alvo.y};if(h.alvo==='inimigo'&&!T.pega(e,j,h,j.x,j.y,alvo))continue;
  if(h.alvo==='area'&&hexDist(j,alvo)>(h.raioArea||1))continue;if(h.alvo==='si'||h.alvo==='area')pos={x:j.x,y:j.y};
  if(h.alvo==='casa'||h.alvo==='zona'){const al=R.areaHabilidade(e,j,id).alvos.sort((a,b)=>hexDist(a,h.estandarte||h.fonte?j:alvo)-hexDist(b,h.estandarte||h.fonte?j:alvo))[0];if(!al||(h.alvo==='zona'&&hexDist(al,alvo)>1))continue;pos=al;if(h.alvo==='casa'&&!h.invocar&&!h.estandarte&&!h.planta&&!h.fonte&&!h.muro&&hexDist(j,alvo)<=(longe(j)?4:1))continue}
  const v=nota(e,j,id,alvo);if(v>best){best=v;q={a:'h',id,...pos,alvo:alvo.id}}}
 if(q){T.entrada(e,uid,q);o.dedo=e.t+(o.pausa||700)}
 else if(o.guarda&&!(r.defesa>e.t)&&j.energia>=5&&j.vida<j.vidaMax*.8)T.entrada(e,uid,{a:'d'})}
const vivo=(p,l,tipos,s,o={},lim=300000)=>{let q=s;const rq=()=>((q=Math.imul(q,1103515245)+12345>>>0)/4294967296);
 const ops={reacao:550,falha:.33,pausa:700,...o},mapa=l.z.mapa,pj=chega(mapa,l.m,l2(p),s),e=T.criar({mapa,personagem:p,tipos,semente:s,vidaInicio:null,partyTam:1,jogador:pj,monstros:tipos.map((_,i)=>i?chega(mapa,l.m,2,s+i*5):l.m)});
 T.entrada(e,null,{a:'a',id:'monstro'});
 while(!e.fim&&e.t<lim){piloto(e,null,ops,rq);T.avancar(e,e.t+T.TICK)}
 const j=e.atores.jogador,ms=R.monstrosDe(e);return{v:e.fim==='vitoria'?1:0,fuga:e.fim==='fuga'?1:0,hp:Math.max(0,j.vida)/j.vidaMax,s:e.t/1000,d:1-ms.reduce((a,m)=>a+m.vida,0)/ms.reduce((a,m)=>a+m.vidaMax,0),e}};
const l2=(p)=>p.classe==='guardiao'||p.classe==='lamina'?4:6;
module.exports={R,T,Z,H,mist,alvos,vivo,piloto,chega,hexDist,heroi:(c,nv,m,r)=>heroi(R,c,nv,m,r)};
