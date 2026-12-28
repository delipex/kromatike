/*!
 * © 2026 KROMATIKE. Todos os direitos reservados (Leis 9.609/98 e 9.610/98).
 * Código, textos, regras e arte não podem ser copiados, redistribuídos nem usados para treinar, ajustar ou alimentar modelos de IA,
 * nem para mineração de texto e dados, sem autorização escrita do titular. Uso pelo titular e por ferramentas que ele autorizar: permitido.
 * All rights reserved. No AI training, no text and data mining, no copying without written permission. The rights holder expressly
 * reserves these rights, including under art. 4(3) of EU Directive 2019/790. Use by the owner and tools the owner authorizes is permitted.
 */
// KROMATIKE — luta em tempo real, no próprio mapa.
// Aqui fica só o RELÓGIO da luta: quem anda, quem bate e quando. A conta do dano, das cores e dos efeitos é a de src/regras.js,
// a mesma da luta em turnos. O MESMO código roda no navegador (que mostra a luta) e no servidor (que refaz e confere).
// O tempo anda em passos de TICK milissegundos e todo sorteio sai da semente: com as mesmas jogadas nos mesmos instantes, o resultado é o mesmo.

// O INTERRUPTOR. true: as lutas do mapa são em tempo real. false: volta tudo para a luta em turnos, sem mexer em mais nada (ver docs/LUTA-EM-TEMPO-REAL.md).
const LUTA_EM_TEMPO_REAL = false;

const TEMPO = (() => {
  const M = REGRAS.motor, { MONSTROS, HABILIDADES } = REGRAS;
  const N = MAP_SIZE, TICK = 50;
  const R = 6000; // um "turno" das regras vale 6 segundos: recargas, efeitos e venenos contam por ele
  const AJ = {
    PASSO: 200, PASSO_M: 250, CORRE_M: 150, CORRE_APOS: 2500, // tempo de cada casa: herói, monstro e monstro correndo atrás de quem só foge
    CADENCIA: 2000, PARTE_AUTO: 0.4, // golpe repetido: de quanto em quanto tempo, e que parte da força de um turno ele carrega
    REGEN: 0.7, GCD: 600, TRAVA: 300, // energia que volta por turno, respiro entre habilidades e o instante parado depois de bater
    CADENCIA_M: 2000, DANO_M: 1 / 3, DANO_M_CHEFE: 0.25, PREPARO: 450, // monstro: bate a cada 2 s com um terço do golpe de um turno (o chefe, que ainda marca o chão, com um quarto), e arma o braço antes
    AVISO: 1800, AVISO_FORTE: 2000, // do chão marcado até o golpe cair
    FIRME: 9000, // chefe empurrado ou puxado finca o pé por um tempo: sem isso ele nunca alcançaria ninguém
    GELO: 3000, GELO_HEROI: 1600, POCAO: 4000, DEFESA: 4000,
    VOLTA: 10, VOLTA_CHEFE: 12, SEM_ALCANCE: 6000, // até onde o monstro persegue, contado da casa dele, e quanto aguenta apanhar sem ter como chegar
    LIMITE: 900000,
    ATRASO: 900, ADIANTA: 100, // em grupo: quanto uma ordem pode chegar atrasada ao servidor e ainda valer na hora em que foi dada
  };
  const BASICO = { guardiao: 'golpeEscudo', lamina: 'corte', atirador: 'flecha', tecelao: 'fio' };
  const SOLTOS = ['reflexo', 'gelarAtacante', 'invisivel', 'pacto', 'guardaAtiva', 'meiaForca', 'aviso']; // valem um turno a partir da hora em que chegaram

  // ---------- mapa ----------
  let viz = null;
  function vizinhos() {
    if (viz) return viz;
    viz = new Int32Array(N * N * 6).fill(-1);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) hexVizinhos({ x, y }).forEach((v, d) => { if (dentroDoMapa(v.x, v.y)) viz[(y * N + x) * 6 + d] = v.y * N + v.x; });
    return viz;
  }
  // Saída de região não serve de chão durante a luta: ninguém escapa nem é jogado por ela.
  const grade = (mapa) => mapa.map((l) => l.map((v) => (v === T.SAIDA ? T.AGUA : BLOQUEIA.has(v) && !M.bloqueiaPasso(v) ? T.VENDEDOR : v)));
  const marca = new Int32Array(N * N), pai = new Int32Array(N * N), fila = new Int32Array(N * N);
  let vez = 0;
  // Caminho até a primeira casa em que serve(x, y) dá certo. Com "perto", se não houver, vai à casa alcançável mais próxima dele.
  function rota(e, a, serve, { limite = 700, perto = null, atravessa = false } = {}) {
    const V = vizinhos(), ini = a.y * N + a.x;
    vez++;
    if (!atravessa) for (const o of M.vivos(e)) if (o !== a) marca[o.y * N + o.x] = vez;
    for (const k in e.chao) if (e.chao[k].agua || e.chao[k].muro) { const c = M.casaDe(k); marca[c.y * N + c.x] = vez; }
    marca[ini] = vez; pai[ini] = -1; fila[0] = ini;
    let i = 0, f = 1, melhor = -1, menor = perto ? hexDist(a, perto) : 0;
    const volta = (c) => { const L = []; for (; pai[c] >= 0; c = pai[c]) L.push({ x: c % N, y: (c / N) | 0 }); return L.reverse(); };
    while (i < f && i < limite) {
      const c = fila[i++], x = c % N, y = (c / N) | 0;
      if (serve(x, y)) return volta(c);
      if (perto) { const d = hexDist({ x, y }, perto); if (d < menor) { menor = d; melhor = c; } }
      for (let d = 0; d < 6; d++) {
        const v = V[c * 6 + d];
        if (v < 0 || marca[v] === vez || M.bloqueiaPasso(e.casas[(v / N) | 0][v % N])) continue;
        marca[v] = vez; pai[v] = c; fila[f++] = v;
      }
    }
    return melhor >= 0 ? volta(melhor) : null;
  }
  // Da casa (x, y), este golpe pega o alvo?
  function pega(e, a, g, x, y, alvo, curto = 0) {
    const [mi, ma0] = a.lado === 'jogador' ? REGRAS.alcanceReal(a, g) : [a.rt.recuos >= 2 ? 1 : g.alcance[0], g.alcance[1]], ma = Math.max(mi, ma0 - curto), d = hexDist({ x, y }, alvo);
    if (d < mi || d > ma) return false;
    if (!g.visao && !g.linha) return true;
    const ox = a.x, oy = a.y;
    a.x = x; a.y = y;
    const ok = (!g.linha || (hexEmLinha(a, alvo) >= 0 && hexLinha(a, alvo).every((c) => M.livre(e, c.x, c.y, a.id)))) && (!g.visao || REGRAS.temVisao(e, a, alvo));
    a.x = ox; a.y = oy;
    return ok;
  }

  // ---------- começo ----------
  // Mesmo sorteio de mulberry32, com a conta guardada no estado: no grupo ele viaja junto.
  const sorteio = (e) => () => {
    e.sorte = (e.sorte + 0x6d2b79f5) | 0;
    let t = e.sorte;
    t = Math.imul(t ^ (t >>> 15), 1 | t);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  function lugar(e, a, c) {
    const livres = [{ x: c.x, y: c.y }, ...hexRaio(c, 4)].filter((q) => M.livre(e, q.x, q.y, a.id));
    const q = livres.sort((p, o) => hexDist(p, c) - hexDist(o, c))[0] || c;
    a.x = q.x; a.y = q.y;
  }
  function armarHeroi(j) {
    const b = HABILIDADES[BASICO[j.classe]];
    j.auto = { ...b, custo: 0, recarga: 0, empurrar: 0, peso: Math.round(j.energiaMax * AJ.PARTE_AUTO / b.custo / (R / AJ.CADENCIA) * 100) / 100 };
    j.rt = { auto: 0, gcd: 0, livre: 0, rec: {}, b: {}, passos: [], capas: [], ult: -9999, batida: R, alvo: null, persegue: false, rota: null, fila: null, pocao: 0, defesa: 0 };
    j.recargas = {};
  }
  // o: { mapa, personagem, tipos, semente, vidaInicio, partyTam, jogador: casa, monstros: [casa onde estão], casas: [casa de origem] }
  function criar(o) {
    const e = REGRAS.criarCombate(o.mapa, o.monstros[0], o.personagem, o.tipos, o.semente, o.vidaInicio, o.partyTam || 1);
    const armada = Object.values(e.chao).find((c) => c.armadilha);
    Object.assign(e, { tr: 1, t: 0, turno: 1, vez: 'monstro', tamanho: N, origem: { x: 0, y: 0 }, casas: grade(o.mapa), chao: {}, sorte: (o.semente ^ 0x51ed270b) | 0 });
    const j = e.atores.jogador, mons = REGRAS.monstrosDe(e);
    if (o.uid) { j.uid = o.uid; e.minimo = o.partyTam || 1; }
    for (const a of [j, ...mons]) { a.x = -9; a.y = -9; }
    lugar(e, j, o.jogador);
    armarHeroi(j);
    mons.forEach((m, i) => {
      const c = o.monstros[i] || o.monstros[0];
      lugar(e, m, c);
      m.casa = { ...(o.casas?.[i] || c) };
      m.olha = hexDirecao(m, j);
      m.rt = { livre: 0, atq: 600 + i * 300, esp: ((m.recargas.especial || 0) + 0.5) * R, b: {}, capas: [], passos: [], alvo: null, vejo: 0, prep: null, bateu: 0, pode: 0, recuos: 0, ult: -9999 };
      m.recargas = {};
    });
    const rnd = sorteio(e);
    if (armada && mons[0]) {
      const r = rota(e, j, (x, y) => hexDist({ x, y }, mons[0]) <= 1) || [], c = r[1] || r[0];
      if (c) e.chao[c.x + ',' + c.y] = armada;
    }
    const livres = hexRaio(mons[0] || j, 5).filter((c) => M.livre(e, c.x, c.y) && !e.chao[c.x + ',' + c.y] && M.vivos(e).every((a) => hexDist(a, c) >= 2));
    for (let k = 0, postas = []; k < 2 && livres.length; k++) {
      const L = postas.length ? livres.filter((c) => hexDist(c, postas[0]) >= 3) : livres, c = L[Math.floor(rnd() * L.length)];
      if (!c) break;
      e.chao[c.x + ',' + c.y] = { runa: ['poder', 'energia', 'escudo'][Math.floor(rnd() * 3)] };
      postas.push(c);
    }
    return e;
  }

  // ---------- grupo ----------
  // A luta do grupo é o começo mais a lista de ordens, cada uma com a hora dela. Quem tem os dois tem a luta inteira:
  // o servidor guarda só isso, e cada aparelho refaz a mesma luta sozinho, sem baixar o estado a cada golpe.
  // Vai como texto porque o banco troca a ordem dos campos, e a ordem de quem age faz parte do resultado.
  const guardar = (e) => { const { casas, ...resto } = e; return JSON.stringify(resto); };
  const abrir = (texto, casas) => ({ ...JSON.parse(texto), casas });
  // um herói pronto para entrar numa luta que já começou
  function convidado(o) {
    const j = REGRAS.criarCombate(o.mapa, o.casa, o.personagem, [o.tipo], 1, o.vidaInicio, 1).atores.jogador;
    j.uid = j.id = o.uid;
    armarHeroi(j);
    return JSON.stringify(j);
  }
  // Cada um que chega deixa os monstros mais fortes, na mesma conta da luta em turnos: não dá para começar sozinho e chamar gente só para bater
  function chegar(e, q) {
    if (herois(e).some((a) => a.uid === q.u)) return;
    const n = Math.max(e.minimo || 1, herois(e).length), j = JSON.parse(q.j), mais = herois(e).length + 1 > n;
    lugar(e, j, q);
    j.rt.batida = e.t + R;
    e.atores[j.uid] = j;
    for (const m of REGRAS.monstrosDe(e)) {
      const cfg = MONSTROS[m.tipo];
      if (!mais || n > 3) continue;
      m.partyTam = n + 1;
      if (cfg.mundial) continue;
      const k = cfg.raid || cfg.chefe ? 0.35 : 0.6, cresce = (1 + k * n) / (1 + k * (n - 1));
      m.vidaMax = Math.round(m.vidaMax * cresce);
      if (m.vida > 0) m.vida = Math.min(m.vidaMax, Math.max(1, Math.round(m.vida * cresce)));
      m.atrib = { ...m.atrib, multDano: (m.atrib.multDano || 1) * (1 + 0.15 * n) / (1 + 0.15 * (n - 1)) };
    }
  }
  // Leva a luta do grupo até "ate", aplicando as ordens na hora de cada uma. ordens: já na ordem certa (ver emOrdem)
  function rodar(e, ordens, ate) {
    const saida = [];
    for (const q of ordens) {
      if (q.t * TICK > ate) break;
      saida.push(...avancar(e, q.t * TICK));
      if (e.fim) return saida;
      saida.push(...(entrada(e, q.u, q).eventos || []));
    }
    saida.push(...avancar(e, ate));
    return saida;
  }
  const emOrdem = (a, b) => a.t - b.t || (a.n || 1e9) - (b.n || 1e9) || (a.i || 0) - (b.i || 0);

  // Como a luta estava: serve para saber se o aparelho e o servidor viram a mesma coisa
  const resumo = (e) => ({ fim: e.fim || null, t: e.t, v: Object.fromEntries(Object.values(e.atores).map((a) => [a.uid || a.id, a.vida])) });
  const igual = (a, b) => !!a && !!b && a.fim === b.fim && a.t === b.t && !!a.v && Object.keys(b.v).every((k) => a.v[k] === b.v[k]);

  // ---------- quem está na luta ----------
  // Em grupo cada herói tem uid. As regras chamam de "jogador" quem está agindo; aqui ele troca de lugar só durante a ação.
  const herois = (e) => Object.values(e.atores).filter((a) => a.lado === 'jogador').sort((a, b) => ((a.uid || a.id) < (b.uid || b.id) ? -1 : 1));
  const deQuem = (e, uid) => (uid ? Object.values(e.atores).find((a) => a.uid === uid) : e.atores.jogador);
  function porNaVez(e, j) {
    const atual = e.atores.jogador;
    if (atual === j || !j.uid) return;
    delete e.atores[j.id];
    atual.id = atual.uid; e.atores[atual.uid] = atual;
    j.id = 'jogador'; e.atores.jogador = j;
  }
  function comHeroi(e, j, fazer) {
    porNaVez(e, j);
    e.vez = 'jogador';
    const r = fazer();
    e.vez = 'monstro';
    if (r?.eventos) {
      // golpe que empurra não pode fazer o monstro "fugir": a distância que ele voou é descontada do limite
      for (const v of r.eventos) if (v.tipo === 'empurrao' && e.atores[v.alvo]?.lado === 'monstro') { const m = e.atores[v.alvo]; m.rt.empurrado = Math.min(6, (m.rt.empurrado || 0) + v.passos.length); if (REGRAS.MONSTROS[m.tipo].chefe || REGRAS.MONSTROS[m.tipo].raid) m.firmeAte = e.t + AJ.FIRME; }
      fixar(e, r.eventos);
    }
    if (j.uid) porNaVez(e, herois(e).find((a) => a.vida > 0) || j);
    return r;
  }
  // nos avisos para a tela, "jogador" vira o uid de quem era na hora
  function fixar(e, evs) {
    const eu = e.atores.jogador?.uid;
    if (eu) for (const v of evs) for (const k of ['ator', 'alvo', 'a', 'b']) if (v[k] === 'jogador') v[k] = eu;
    return evs;
  }
  const solta = (e, saida, evs, de) => { if (evs.length) saida.push({ t: e.t, de, evs: fixar(e, evs) }); };

  // ---------- efeitos com hora para acabar ----------
  const lentidaoDe = (a) => Math.min(0.6, ((a.lento || 0) + (a.frio || 0)) / Math.max(1, a.energiaMax));
  function cuidar(e, a, t, ev) {
    const r = a.rt, monstro = a.lado === 'monstro', capas = r.capas;
    // escudo: cada camada dura um turno a partir de quando chegou, e o golpe gasta a mais velha primeiro
    let soma = 0;
    for (const c of capas) soma += c[0];
    if (a.escudo > soma) capas.push([a.escudo - soma, t + R]);
    else for (let falta = soma - a.escudo; falta > 0 && capas.length;) { const q = Math.min(falta, capas[0][0]); capas[0][0] -= q; falta -= q; if (capas[0][0] <= 0) capas.shift(); }
    while (capas.length && t >= capas[0][1]) a.escudo = Math.max(0, a.escudo - capas.shift()[0]);
    for (const k of SOLTOS) {
      if (!a[k]) { if (r[k]) delete r[k]; } else if (!r[k]) r[k] = t + R; else if (t >= r[k]) { a[k] = typeof a[k] === 'number' ? 0 : false; delete r[k]; }
    }
    if (a.congelado) {
      if (!r.gelo) { r.gelo = t + (monstro ? AJ.GELO : AJ.GELO_HEROI); r.prep = null; r.rota = null; r.fila = null; } else if (t >= r.gelo) { a.congelado = false; a.banido = false; delete r.gelo; }
    } else if (r.gelo) { delete r.gelo; a.banido = false; }
    if (a.enraizado > 0) { r.preso = Math.max(r.preso || 0, t + a.enraizado * R * 0.75); a.preso = true; a.enraizado = 0; }
    if (a.preso && t >= (r.preso || 0)) { a.preso = false; delete r.preso; }
    if (a.selado > 0) { r.mudo = Math.max(r.mudo || 0, t + a.selado * R); a.semAtaque = true; a.selado = 0; r.prep = null; }
    if (a.semAtaque && t >= (r.mudo || 0)) { a.semAtaque = false; delete r.mudo; }
    if (a.confuso > 0) { r.zonzo = t + a.confuso * R * 0.6; a.confusoAgora = true; a.confuso = 0; }
    if (a.confusoAgora && t >= (r.zonzo || 0)) { a.confusoAgora = false; delete r.zonzo; }
    if (a.cego) { a.cegoAgora = a.cego; r.cego = t + R; a.cego = 0; }
    if (a.cegoAgora && t >= (r.cego || 0)) { a.cegoAgora = 0; delete r.cego; }
    if (a.lentidao > 0) { a.lento = Math.max(a.lento || 0, a.lentidao); a.lentoPX = true; r.lento = t + R; a.lentidao = 0; }
    if (a.lento && t >= (r.lento || 0)) { a.lento = 0; a.lentoPX = false; delete r.lento; }
    if (a.teleportou) { if (!r.tele) r.tele = t + 1500; else if (t >= r.tele) { a.teleportou = false; delete r.tele; } }
    if (a.frio > 0) { if (a.frio !== r.frioV) { r.frioV = a.frio; r.frio = t + R; } else if (t >= r.frio) { a.frio -= 1; r.frioV = a.frio; r.frio = t + R; } } else r.frioV = 0;
    for (const b in a.buffs) { if (!r.b[b]) r.b[b] = t + a.buffs[b] * R; else if (t >= r.b[b]) { delete a.buffs[b]; delete r.b[b]; } }
    for (const b in r.b) if (!a.buffs[b]) delete r.b[b];
    for (const k of ['corrosao', 'rouboTemp', 'reerguer']) if (a[k]) { if (!a[k].ate) a[k].ate = t + a[k].turnos * R; else if (t >= a[k].ate) a[k] = null; }
    if (a.tiroDuplo > 0) { if (!r.tiro) r.tiro = t + a.tiroDuplo * R; else if (t >= r.tiro) { a.tiroDuplo = 0; delete r.tiro; } } else if (r.tiro) delete r.tiro;
    if (a.energiaPX) { a.energia += a.energiaPX; a.energiaPX = 0; }
    a.passosTurno = r.passos.length;
    while (r.passos.length && t - r.passos[0] > 2000) r.passos.shift();
    a.imovelPX = M.veste(a, 19) && t - r.ult >= 1000;

    // cada ferida tem o próprio relógio: a primeira mordida vem um turno depois de pegar
    const morde = (k, tem, fazer) => { if (!tem) { if (r[k]) delete r[k]; return; } if (!r[k]) r[k] = t + R; else if (t >= r[k] && a.vida > 0) { r[k] = t + R; fazer(); } };
    morde('brasa', monstro && a.brasas > 0, () => {
      const q = Math.max(1, Math.round((a.brasaDano || 6) / M.EXPLOSAO * M.BRASA_TURNO * a.brasas));
      M.aplicarDano(e, a, q, ev, { fogo: true });
      if (a.marca) for (const j of M.vivos(e)) if (M.ehJog(j) && M.buff(j, 'cinzas')) j.escudo += q * 3;
    });
    morde('sangue', a.sangramento, () => { const s = a.sangramento; M.aplicarDano(e, a, s.dano * s.pilhas, ev, { sangue: true }); if (--s.turnos <= 0) a.sangramento = null; });
    morde('queima', a.queimadura, () => {
      const q = a.queimadura;
      M.aplicarDano(e, a, q.dano, ev, { fogo: true });
      if (a.vida > 0) M.addBrasas(e, a, 1, ev, q.fonte ? e.atores[q.fonte] : null);
      if (a.queimadura && --a.queimadura.turnos <= 0) a.queimadura = null;
    });
    morde('veneno', a.veneno > 0, () => { M.aplicarDano(e, a, Math.round((a.venenoDano || 2) * a.veneno), ev, { veneno: true }); if (!monstro) a.veneno -= 1; if (a.veneno <= 0) a.venenoDano = 0; });
    morde('atraso', a.danoAtrasado, () => { const d = a.danoAtrasado; a.danoAtrasado = 0; M.aplicarDano(e, a, d, ev, { atraso: true }); });
    for (const g of a.regen) { if (!g.em) g.em = t + R; else if (t >= g.em && a.vida > 0) { M.curar(a, g.valor, ev, e); g.turnos -= 1; g.em = t + R; } }
    if (a.regen.length) a.regen = a.regen.filter((g) => g.turnos > 0);

    if (a.vida > 0) chaoEmbaixo(e, a, t, ev);
    if (t >= (r.batida || (r.batida = R)) && a.vida > 0) { r.batida = t + R; batida(e, a, t, ev); }
  }
  // o que as regras fazem uma vez por turno
  function batida(e, a, t, ev) {
    const r = a.rt, parado = t - r.ult >= R && !a.teleportou;
    if (!monstroEh(a)) {
      if (M.veste(a, 0) && parado) M.curar(a, Math.round(a.vidaMax * 0.03), ev, e);
      if (M.veste(a, 5) && Math.round(t / R) % 3 === 0) for (const m of REGRAS.monstrosVivos(e)) if (hexDist(a, m) === 1) M.addBrasas(e, m, 2, ev, a);
      if (M.veste(a, 13)) {
        const amigo = M.vivos(e).find((o) => o.lado === a.lado && hexDist(a, o) === 1), totem = Object.entries(e.chao).some(([k, c]) => c.invocacao?.lado === a.lado && hexDist(a, M.casaDe(k)) === 1);
        if (amigo || totem) M.curar(a, Math.round(a.vidaMax * 0.03), ev, e);
        if (amigo) M.curar(amigo, Math.round(amigo.vidaMax * 0.03), ev, e);
      }
      if (!a.atacouTurno && a.combo > 0 && --a.combo === 0) a.ultimaCor = null;
      if (a.ameaca) a.ameaca = Math.round(a.ameaca * 0.6);
    }
    a.primeiroGolpe = true; a.correntezaUsada = false; a.atacou = false; a.puxadoPX = null; a.julgouJa = false; a.ressonanciaTurno = false; a.atacouTurno = false;
    if (a.regenPX > 0) { a.regenPX--; M.curar(a, Math.round(a.vidaMax * 0.05), ev, e); }
    if (M.pertoDoEstandarte(e, a)) {
      let v = 5;
      for (const c of Object.values(e.chao)) if (c.estandarte?.lado === a.lado) v = Math.max(v, c.estandarte.cura || 5);
      M.curar(a, v, ev, e);
    }
    const esc = monstroEh(a) ? 1 : (a.atrib?.multCura || 1) * (1 + 0.015 * (a.atrib?.pontosPrim || 0)), viva = Math.round((3 * M.pas(a, 'guardiao_verdete') + 3 * M.pas(a, 'tecelao_verdete')) * esc);
    if (viva) M.curar(a, viva, ev, e);
  }
  const monstroEh = (a) => a.lado === 'monstro';
  const FERE = ['nevoa', 'nuvem', 'fogoFatuo', 'gelo', 'fonte', 'santuario', 'chamas', 'espinho', 'bosque'];
  function chaoEmbaixo(e, a, t, ev) {
    const r = a.rt, c = e.chao[a.x + ',' + a.y], dele = monstroEh(a), jg = e.atores.jogador;
    const muro = dele && hexVizinhos(a).some((v) => e.chao[v.x + ',' + v.y]?.muro);
    if (!muro && !(c && FERE.some((k) => c[k]))) { if (r.chao && t >= r.chao) delete r.chao; return; }
    if (!r.chao) { r.chao = t + 1000; return; }
    if (t < r.chao) return;
    r.chao = t + R;
    if (muro) M.esfriar(e, jg, a, 1, ev, { cor: 'anil' });
    if (!c) return;
    if (dele && c.nevoa) { M.esfriar(e, jg, a, 1, ev, { cor: 'anil' }); M.addVeneno(a, 1, ev, jg, { cor: 'violeta' }); }
    if (dele && c.nuvem) M.addVeneno(a, 1, ev, jg, { cor: 'violeta' });
    if (dele && c.fogoFatuo) { M.aplicarDano(e, a, c.fogoFatuo.dano, ev, { fogo: true }); M.addVeneno(a, 1, ev, jg, { cor: 'violeta' }); }
    if (dele && c.gelo) M.esfriar(e, jg, a, 1, ev, { cor: 'anil' });
    if (!dele && (c.fonte || c.santuario)) M.curar(a, (c.fonte || c.santuario).cura || 4, ev, e);
    if (c.chamas && (dele || c.chamas.lado !== 'jogador') && a.vida > 0) M.aplicarDano(e, a, c.chamas.dano || 4, ev, { fogo: true, por: e.donoChao?.chamas });
    if (c.espinho && c.espinho.lado !== a.lado && a.vida > 0) { M.aplicarDano(e, a, c.espinho.dano || 5, ev, { espinho: true, por: e.donoChao?.espinho }); a.lentidao += 2; }
    if (c.gelo && c.gelo.lado !== a.lado && !dele) a.lentidao += 1;
    if (c.bosque && a.vida > 0) { if (c.bosque.lado === a.lado) M.curar(a, c.bosque.cura || 5, ev, e); else M.addVeneno(a, 2, ev, c.bosque.fonte ? e.atores[c.bosque.fonte] : null); }
  }
  function cuidarChao(e, t, ev) {
    let mudou = false;
    for (const [k, c] of Object.entries(e.chao)) {
      const inv = c.invocacao;
      if (inv && !e.fim) {
        if (!inv.tiro) inv.tiro = t + 800;
        else if (t >= inv.tiro) { inv.tiro = t + R; atirar(e, k, c, ev); }
        if (inv.turnos <= 0 && c.invocacao) { delete c.invocacao; mudou = true; }
      }
      for (const q in c) {
        const v = c[q];
        if (!v || typeof v.turnos !== 'number') continue;
        if (!v.ate) { v.ate = t + v.turnos * R; continue; }
        if (t < v.ate) continue;
        const dono = q === 'invocacao' ? M.donoDa(e, v) : null;
        if (dono && M.buff(dono, 'fenix')) {
          delete dono.buffs.fenix; v.turnos = 3; v.ate = t + 3 * R;
          for (const m of REGRAS.monstrosVivos(e)) if (hexDist(m, M.casaDe(k)) <= 3) { M.fixo(e, dono, m, 14, { cor: 'rubro' }, ev, { explosao: true, por: M.quem(dono) }); M.addBrasas(e, m, 1, ev, dono, { cor: 'rubro' }); }
          continue;
        }
        delete c[q]; mudou = true;
      }
      if (!Object.keys(c).length) { delete e.chao[k]; mudou = true; }
    }
    if (mudou) ev.push({ tipo: 'chao' });
  }
  // Totens e sentinelas atiram uma vez por turno no inimigo mais próximo
  function atirar(e, k, c, ev) {
    const inv = c.invocacao, o = M.casaDe(k), perto = REGRAS.monstrosVivos(e).filter((m) => hexDist(o, m) <= inv.alcance).sort((a, b) => hexDist(o, a) - hexDist(o, b)), m0 = perto[0];
    if (!m0) return;
    const jg = M.donoDa(e, inv), base = Math.round((inv.dano[0] + inv.dano[1]) / 2) * (M.buff(jg, 'alimentar') ? 1.8 : 1);
    ev.push({ tipo: 'tiroInvocacao', de: o, alvo: m0.id, cor: inv.cor });
    for (const m of inv.todos ? perto : [m0, ...(inv.respingo ? REGRAS.monstrosVivos(e).filter((q) => q !== m0 && hexDist(q, m0) === 1) : [])]) {
      M.aplicarDano(e, m, Math.round(base * (1 + (m.marca ? M.SELO : 0)) * REGRAS.fatorElemental(jg, m, inv.hc).mult * (m === m0 || inv.todos ? 1 : 0.6)), ev, { por: M.quem(jg) });
      if (m.vida <= 0) continue;
      if (inv.brasas) M.addBrasas(e, m, inv.brasas, ev, jg, inv.hc);
      if (inv.veneno) M.addVeneno(m, inv.veneno, ev, jg, inv.hc);
    }
    if (inv.unica) inv.turnos = 0;
    if (m0.vida > 0 && inv.queimadura) { m0.queimadura = { ...inv.queimadura }; M.assinar(m0, 'fogo', jg); }
  }

  // ---------- andar ----------
  function passo(e, a, c, ms, saida) {
    const r = a.rt, ev = [{ tipo: 'mover', ator: a.id, passos: [{ x: c.x, y: c.y }], ms }];
    a.x = c.x; a.y = c.y;
    r.livre = e.t + ms; r.ult = e.t; r.passos.push(e.t);
    if (a.aviso) { const d = a.aviso; a.aviso = 0; M.aplicarDano(e, a, d, ev, { atraso: true }); }
    if (a.vida > 0) M.pisar(e, a, ev);
    solta(e, saida, ev, M.quem(a));
    M.verificarFim(e);
  }
  const ritmo = (a, ms) => Math.round(ms / (1 - lentidaoDe(a)) / TICK) * TICK;

  // ---------- herói ----------
  function usar(e, j, id, pos, saida) {
    const t = e.t, r = j.rt, h = id === 'auto' ? j.auto : HABILIDADES[id];
    return comHeroi(e, j, () => {
      j.passosTurno = h.soParado ? (t - r.ult < 1000 ? 1 : 0) : r.passos.length;
      const d0 = e.stats.danoCausado, v0 = j.vida, x0 = j.x, y0 = j.y, res = REGRAS.usarHabilidade(e, 'jogador', id, pos, sorteio(e));
      if (res.erro) return res;
      for (const k of SOLTOS) if (h[k]) delete r[k];
      for (const b in h.buff) delete r.b[b];
      if (h.buffCurado) for (const o of herois(e)) for (const b in h.buffCurado) if (o.rt) delete o.rt.b[b];
      if (id !== 'auto') { if (j.recargas[id]) r.rec[id] = t + j.recargas[id] * R; j.agiu = (j.agiu || 0) + 1; r.gcd = t + AJ.GCD; }
      j.recargas = {};
      j.ameaca = (j.ameaca || 0) + Math.max(0, e.stats.danoCausado - d0) + Math.max(0, j.vida - v0) * 0.5;
      r.livre = Math.max(r.livre, t + AJ.TRAVA);
      if (j.x !== x0 || j.y !== y0) { r.rota = null; r.ult = t; }
      if (res.eventos[0]?.tipo === 'uso') res.eventos[0].auto = id === 'auto';
      fixar(e, res.eventos);
      saida.push({ t, de: M.quem(j), evs: res.eventos });
      return res;
    });
  }
  function agirHeroi(e, j, saida) {
    const t = e.t, r = j.rt;
    if (j.energia < j.energiaMax) j.energia = Math.min(j.energiaMax, j.energia + j.energiaMax * AJ.REGEN * (1 - lentidaoDe(j)) * TICK / R);
    if (j.congelado || t < r.livre) return;
    const andar = (serve, op) => {
      if (j.preso) return false;
      const L = rota(e, j, serve, op);
      if (!L || !L.length) return false;
      passo(e, j, L[0], ritmo(j, AJ.PASSO), saida);
      return true;
    };
    // habilidade pedida: sai assim que der; se o alvo está longe, o herói vai até ele
    if (r.fila) {
      const f = r.fila, h = HABILIDADES[f.id], alvo = f.alvo ? e.atores[f.alvo] : null;
      if (t > f.ate || (f.alvo && !(alvo?.vida > 0))) r.fila = null;
      else if (t >= r.gcd && j.energia >= h.custo) {
        if (alvo && !pega(e, j, h, j.x, j.y, alvo)) { if (!r.rota) { andar((x, y) => pega(e, j, h, x, y, alvo)); return; } }
        else {
          r.fila = null;
          const res = usar(e, j, f.id, alvo ? { x: alvo.x, y: alvo.y } : f.aqui ? { x: j.x, y: j.y } : { x: f.x, y: f.y }, saida);
          if (res.erro) saida.push({ t, de: M.quem(j), evs: [{ tipo: 'recusa', ator: M.quem(j), texto: res.erro }] });
          return;
        }
      }
    }
    if (r.rota) {
      const prox = r.rota[0];
      if (!prox) r.rota = null;
      else if (!j.preso) {
        if (!M.livre(e, prox.x, prox.y, j.id)) { const fim = r.rota[r.rota.length - 1]; r.rota = rota(e, j, (x, y) => x === fim.x && y === fim.y, { limite: 3000, perto: fim }); if (r.rota && !r.rota.length) r.rota = null; return; }
        r.rota.shift();
        if (!r.rota.length) r.rota = null;
        passo(e, j, prox, ritmo(j, AJ.PASSO), saida);
        return;
      } else return;
    }
    let alvo = r.alvo ? e.atores[r.alvo] : null;
    if (!(alvo?.vida > 0)) {
      // o alvo caiu: passa para o mais próximo que ainda está em pé
      alvo = REGRAS.monstrosVivos(e).sort((a, b) => hexDist(a, j) - hexDist(b, j) || (a.id < b.id ? -1 : 1))[0];
      if (!alvo) return;
      if (!r.alvo && !pega(e, j, j.auto, j.x, j.y, alvo)) return;
      r.alvo = alvo.id;
    }
    if (pega(e, j, j.auto, j.x, j.y, alvo)) {
      if (t >= r.auto && t >= r.gcd - AJ.GCD + AJ.TRAVA) { r.auto = t + ritmo(j, AJ.CADENCIA); usar(e, j, 'auto', { x: alvo.x, y: alvo.y }, saida); }
    } else if (r.persegue) andar((x, y) => pega(e, j, j.auto, x, y, alvo));
  }

  // ---------- monstro ----------
  function escolher(e, m) {
    const L = M.vivos(e).filter((a) => a.lado === 'jogador'), cfg = MONSTROS[m.tipo], alc = Math.max(cfg.ataque.alcance[1], cfg.especial ? cfg.especial.alcance[1] : 0);
    const nota = (a) => {
      const d = hexDist(m, a), provoca = a.provocou >= e.turno, firme = a.guardaAtiva && a.classe === 'guardiao';
      const outros = provoca || firme ? 0 : REGRAS.monstrosVivos(e).filter((o) => o !== m && o.rt.alvo === M.quem(a)).length * 35;
      return (provoca ? 1000 : 0) + (firme ? 190 : a.guardaAtiva ? 60 : 0) + (d <= alc + 4 ? 45 : 0) + Math.min(90, Math.sqrt(a.ameaca || 0) * 4.5) - d * 18 - outros - (a.invisivel ? 1500 : 0) - (M.pas(a, 'duelista') ? 30 : 0);
    };
    return L.sort((a, b) => nota(b) - nota(a) || (M.quem(a) < M.quem(b) ? -1 : 1))[0] || null;
  }
  const limiteDe = (cfg) => (cfg.chefe || cfg.minichefe || cfg.raid || cfg.mundial ? AJ.VOLTA_CHEFE : AJ.VOLTA);
  // Puxado para longe demais, ou apanhando sem ter como chegar: o bando desiste, volta para casa e recupera tudo.
  function desistir(e, saida) {
    solta(e, saida, [{ tipo: 'reset', atores: REGRAS.monstrosVivos(e).map((m) => m.id) }]);
    e.fim = 'fuga';
  }
  function agirMonstro(e, m, saida) {
    const t = e.t, r = m.rt, cfg = MONSTROS[m.tipo], atq = cfg.ataque, esp = cfg.especial, ev = [], rnd = sorteio(e);
    m.energia = m.energiaMax; m.relogio = t;
    if (m.furia && !m.enfurecido && m.vida <= m.vidaMax * 0.5) { m.enfurecido = true; ev.push({ tipo: 'status', alvo: m.id, texto: `⚡ FÚRIA! +${Math.round(m.furia * 100)}% dano` }); }
    if (cfg.mundial && e.turno > M.IRA_TURNO && t >= (r.ira || 0)) {
      r.ira = t + R;
      const ira = Math.floor(e.turno - M.IRA_TURNO) * M.IRA_PASSO;
      m.atrib = { ...m.atrib, multDano: Math.round((1 + ira) * 100) / 100 };
      if (ira) ev.push({ tipo: 'status', alvo: m.id, texto: `Ira crescente +${Math.round(ira * 100)}%` });
    }
    if (m.golpeAvisado && t >= m.golpeAvisado.em) estourar(e, m, cfg, esp, ev, rnd);
    if (!e.fim && cfg.mortal && m.vida > 0) {
      if (m.mortal && e.turno >= m.mortal.vence) M.resolverMortal(e, m, ev);
      else if (!m.mortal && !m.golpeAvisado && e.turno >= (m.proximoMortal || M.MORTAL_COMECA)) { M.comecarMortal(e, m, cfg.mortal, ev); if (m.mortal.tipo === 'ilhas') M.abrirIlhas(e, m); m.mortal.em = (m.mortal.vence - 1) * R; }
    }
    solta(e, saida, ev, m.id);
    if (e.fim || m.vida <= 0) return;
    if (t % 500 === 0 && (hexDist(m, m.casa) > limiteDe(cfg) + (r.empurrado || 0) || t - r.pode > AJ.SEM_ALCANCE)) return desistir(e, saida);
    if (m.congelado || m.golpeAvisado || (m.preso && r.alvo)) r.pode = Math.max(r.pode, t - 2000); // sem poder andar não conta como fuga
    if (m.congelado || t < r.livre) return;
    if (m.golpeAvisado && !m.golpeAvisado.solto) return; // parado, juntando força para o golpe marcado
    let j = r.alvo ? herois(e).find((a) => M.quem(a) === r.alvo && a.vida > 0) : null;
    if (!r.prep && (!j || t >= r.vejo)) { j = escolher(e, m); r.alvo = j && M.quem(j); r.vejo = t + 800; }
    if (!j) { r.prep = null; return; }
    const curto = m.cegoAgora || 0, ve = (a) => !a.invisivel || hexDist(m, a) <= 2, cabe = (g, a, x = m.x, y = m.y) => pega(e, m, g, x, y, a, curto);
    // o braço já estava armado: o golpe sai se o alvo não se afastou de verdade
    if (r.prep) {
      if (t < r.prep.em) return;
      r.prep = null;
      if (m.semAtaque || !ve(j) || hexDist(m, j) > Math.max(atq.alcance[0], atq.alcance[1] - curto) + 1 || (atq.visao && !REGRAS.temVisao(e, m, j))) { r.atq = t + 200; return; }
      const g = [{ tipo: 'uso', ator: m.id, hab: 'ataque', nome: atq.nome, x: j.x, y: j.y, alvo: j.id, distancia: atq.alcance[1] > 1 }];
      M.causarDano(e, m, j, atq.dano, rnd, g, { perto: atq.alcance[1] <= 1, distancia: atq.alcance[1] > 1, mult: cfg.chefe || cfg.raid || cfg.mundial ? AJ.DANO_M_CHEFE : AJ.DANO_M });
      m.atacou = true; m.olha = hexDirecao(m, j); r.recuos = 0; r.bateu = r.pode = t; r.livre = t + 250;
      solta(e, saida, g, m.id);
      M.verificarFim(e);
      return;
    }
    if (m.confusoAgora) {
      const op = m.preso ? [] : hexVizinhos(m).filter((c) => M.livre(e, c.x, c.y));
      if (op.length) passo(e, m, op[Math.floor(rnd() * op.length)], ritmo(m, AJ.PASSO_M * 2), saida); else r.livre = t + 500;
      return;
    }
    if (esp && !m.mortal && !m.golpeAvisado && !m.semAtaque && t >= r.esp && ve(j) && cabe(esp, j)) { especial(e, m, cfg, esp, j, saida, rnd); return; }
    // quem atira não gosta de ninguém colado: recua até duas casas, sem se afastar muito de casa, e depois atira de perto mesmo
    const recuar = () => {
      if ((cfg.ia !== 'distancia' && atq.alcance[0] < 2) || m.preso || r.recuos >= 2 || !ve(j) || hexDist(m, j) > 2) return false;
      const c = hexVizinhos(m).filter((q) => M.livre(e, q.x, q.y) && hexDist(q, j) > hexDist(m, j) && hexDist(q, m.casa) <= 5).sort((a, b) => hexDist(b, j) - hexDist(a, j))[0];
      if (c) r.recuos++; else r.recuos = 2;
      if (c) passo(e, m, c, ritmo(m, AJ.PASSO_M), saida);
      return !!c;
    };
    if (hexDist(m, j) < atq.alcance[0] && r.recuos < 2 && recuar()) { r.pode = t; return; }
    if (!m.semAtaque && ve(j) && cabe(atq, j)) {
      r.pode = t;
      if (t >= r.atq) {
        r.atq = t + ritmo(m, AJ.CADENCIA_M);
        r.prep = { em: t + AJ.PREPARO };
        m.olha = hexDirecao(m, j);
        solta(e, saida, [{ tipo: 'preparar', ator: m.id, alvo: j.id, ms: AJ.PREPARO }], m.id);
      } else recuar();
      return;
    }
    if (m.preso) return;
    // quem está escondido só é achado de perto: o monstro procura chegando mais
    const L = rota(e, m, (x, y) => cabe(atq, j, x, y) && (!j.invisivel || hexDist({ x, y }, j) <= 2));
    if (L?.length) { r.pode = t; passo(e, m, L[0], ritmo(m, t - r.bateu > AJ.CORRE_APOS && hexDist(m, j) > 2 ? AJ.CORRE_M : AJ.PASSO_M), saida); return; }
    // caminho tapado por outro monstro não é motivo para desistir
    if (rota(e, m, (x, y) => hexDist({ x, y }, j) <= Math.max(1, atq.alcance[1]), { atravessa: true })) r.pode = t;
    r.livre = t + 250;
  }
  function estourar(e, m, cfg, esp, ev, rnd) {
    const g = m.golpeAvisado, r = m.rt, t = e.t;
    m.golpeAvisado = null;
    r.livre = Math.max(r.livre, t + 300); r.atq = Math.max(r.atq, t + 500);
    if (m.congelado || m.semAtaque || m.banido) { ev.push({ tipo: 'status', alvo: m.id, texto: 'Golpe interrompido!' }, { tipo: 'cortado', ator: m.id }); return; }
    if (esp.avisado.ataca && m.enfurecido && !g.segundo) { r.esp = t + 300; r.emenda = true; }
    if (esp.avisado.ataca && !g.ferido) {
      m.escudo += Math.round(m.vidaMax * (cfg.raid ? M.TERRA_RAID : M.TERRA_CHEFE));
      ev.push({ tipo: 'status', alvo: m.id, texto: 'Ninguém o feriu!' }, { tipo: 'escudo', alvo: m.id, valor: m.escudo });
    }
    ev.push({ tipo: 'estouro', ator: m.id, nome: g.nome, casas: g.casas });
    for (const a of herois(e).filter((o) => o.vida > 0 && g.casas.some((c) => c.x === o.x && c.y === o.y))) {
      const dano = M.causarDano(e, m, a, esp.dano, rnd, ev, { distancia: true, ignoraEscudo: !!esp.ignoraEscudo });
      if (esp.curaPct && dano > 0 && m.vida > 0) M.curar(m, Math.round(dano * esp.curaPct), ev);
      if (a.vida <= 0) continue;
      M.efeitosNoAlvo(e, m, a, esp, ev, 1);
      if (esp.puxar) M.puxar(e, m, a, esp.puxar, ev);
      if (esp.empurrar) M.empurrar(e, m, a, esp.empurrar, ev, esp);
      if (a.rt) { a.rt.rota = null; }
    }
    if (esp.chamasAlvo) { for (const c of g.casas) M.porNoChao(e, c.x, c.y, 'chamas', { turnos: esp.chamasAlvo.turnos, dano: Math.max(4, Math.round(4 * M.escalaDoT(m))) }); ev.push({ tipo: 'chao' }); }
    M.verificarFim(e);
  }
  function especial(e, m, cfg, esp, j, saida, rnd) {
    const t = e.t, r = m.rt, ev = [], emenda = !!r.emenda;
    r.esp = t + (esp.recarga || 3) * R; r.emenda = false; r.prep = null; r.pode = t; m.olha = hexDirecao(m, j);
    if (esp.avisado) {
      const solto = !!(esp.avisado.ataca || esp.avisado.comum || m.enfurecido), casas = M.casasAvisadas(e, m, j, esp.avisado, rnd), ms = esp.avisado.ataca ? AJ.AVISO_FORTE : AJ.AVISO;
      if (esp.curaSi && !emenda) M.curar(m, esp.curaSi, ev);
      if (esp.escudoSi && !emenda) { m.escudo += esp.escudoSi; ev.push({ tipo: 'escudo', alvo: m.id, valor: m.escudo }); }
      if (esp.regen && !emenda) m.regen.push({ ...esp.regen });
      if (esp.reflexo) { m.reflexo = esp.reflexo; ev.push({ tipo: 'status', alvo: m.id, texto: `Espinhos ${Math.round(esp.reflexo * 100)}%` }); }
      m.golpeAvisado = { nome: esp.nome, casas, vez: e.turno, segundo: emenda, em: t + ms, solto };
      M.garantirSaida(e);
      ev.push({ tipo: 'aviso', ator: m.id, nome: esp.nome, casas: m.golpeAvisado.casas, ms });
      r.livre = t + 300; r.atq = Math.max(r.atq, t + 600);
      return solta(e, saida, ev, m.id);
    }
    ev.push({ tipo: 'uso', ator: m.id, hab: 'especial', nome: esp.nome, especial: true, x: j.x, y: j.y, alvo: j.id, distancia: esp.alcance[1] > 1 });
    let dano = 0;
    if (esp.dano && esp.dano[1] > 0) dano = M.causarDano(e, m, j, esp.dano, rnd, ev, { perto: esp.alcance[1] <= 1, distancia: esp.alcance[1] > 1, ignoraEscudo: !!esp.ignoraEscudo });
    if (cfg.raid && m.partyTam >= 3 && esp.dano) for (const o of M.vivos(e)) if (o.lado === 'jogador' && o !== j && hexDist(o, j) <= 2) M.causarDano(e, m, o, esp.dano.map((v) => Math.round(v * M.RAID_ONDA)), rnd, ev, { distancia: true, ignoraEscudo: !!esp.ignoraEscudo });
    if (m.vida > 0) {
      if (esp.curaPct && dano > 0) M.curar(m, Math.round(dano * esp.curaPct), ev);
      if (esp.curaSi) M.curar(m, esp.curaSi, ev);
      if (esp.escudoSi) { m.escudo += esp.escudoSi; ev.push({ tipo: 'escudo', alvo: m.id, valor: m.escudo }); }
      if (esp.reflexo) { m.reflexo = esp.reflexo; ev.push({ tipo: 'status', alvo: m.id, texto: `Espinhos ${Math.round(esp.reflexo * 100)}%` }); }
      if (esp.regen) { m.regen.push({ ...esp.regen }); ev.push({ tipo: 'status', alvo: m.id, texto: 'Regenerando' }); }
    }
    M.efeitosNoAlvo(e, m, j, esp, ev, 1);
    if (esp.chamasAlvo) { const d = Math.max(4, Math.round(4 * M.escalaDoT(m))); for (const c of hexRaio(j, esp.chamasAlvo.raio || 0)) M.porNoChao(e, c.x, c.y, 'chamas', { turnos: esp.chamasAlvo.turnos, dano: d }); ev.push({ tipo: 'chao' }); }
    const x0 = j.x, y0 = j.y;
    if (esp.puxar && j.vida > 0) M.puxar(e, m, j, esp.puxar, ev);
    if (esp.empurrar && j.vida > 0) M.empurrar(e, m, j, esp.empurrar, ev, esp);
    if (esp.trocar && j.vida > 0 && m.vida > 0) { const a = { x: m.x, y: m.y }; m.x = j.x; m.y = j.y; j.x = a.x; j.y = a.y; ev.push({ tipo: 'troca', a: m.id, b: j.id }); M.pisar(e, m, ev); M.pisar(e, j, ev); }
    if (j.rt && (j.x !== x0 || j.y !== y0)) { j.rt.rota = null; j.rt.livre = Math.max(j.rt.livre, t + 250); }
    // o especial ocupa o lugar dos golpes deste turno
    m.atacou = true; r.bateu = t; r.livre = t + 400; r.atq = Math.max(r.atq, t + R * 0.75);
    solta(e, saida, ev, m.id);
    M.verificarFim(e);
  }

  // ---------- o relógio ----------
  function tick(e, saida) {
    const t = (e.t += TICK);
    if (t >= AJ.LIMITE) return desistir(e, saida);
    e.turno = 1 + t / R; e.vez = 'monstro';
    const hs = herois(e), ms = REGRAS.monstrosVivos(e);
    for (const a of hs) a.rodada = e.turno;
    if (t % 200 === 0) { const ev = []; cuidarChao(e, t, ev); solta(e, saida, ev); M.verificarFim(e); }
    for (const a of [...hs, ...ms]) {
      if (e.fim) return;
      if (a.vida <= 0) continue;
      const ev = [];
      cuidar(e, a, t, ev);
      if (ev.length) { solta(e, saida, ev, M.quem(a)); M.verificarFim(e); }
    }
    for (const j of hs) { if (e.fim) return; if (j.vida > 0) agirHeroi(e, j, saida); }
    for (const m of ms) { if (e.fim) return; if (m.vida > 0) agirMonstro(e, m, saida); }
  }
  // Leva a luta até o instante pedido e devolve o que aconteceu: [{ t, de, evs }]
  function avancar(e, ate) {
    const saida = [];
    while (!e.fim && e.t + TICK <= Math.min(ate, AJ.LIMITE)) tick(e, saida);
    return saida;
  }
  // O que a pessoa mandou fazer agora. a: 'm' andar, 'a' atacar um alvo, 'h' habilidade, 'po' poção, 'd' guarda, 'x' parar
  function entrada(e, uid, q) {
    if (q.a === 'e') { if (!e.fim) chegar(e, q); return { eventos: [] }; }
    const j = deQuem(e, uid), saida = [], t = e.t;
    if (!j || e.fim || j.vida <= 0) return { erro: 'A luta acabou.' };
    const r = j.rt, inteiro = (v) => Number.isInteger(v) && v >= 0 && v < N;
    if (q.a === 'm') {
      if (!inteiro(q.x) || !inteiro(q.y)) return { erro: 'Fora do mapa.' };
      if (j.preso) return { erro: 'Enraizado: espere soltar.' };
      const L = rota(e, j, (x, y) => x === q.x && y === q.y, { limite: 4000, perto: q });
      r.fila = null; r.persegue = false; r.rota = L?.length ? L : null;
      return L?.length ? { eventos: saida } : { erro: 'Não dá para chegar lá.' };
    }
    // saiu do grupo: some da luta, e os outros continuam
    if (q.a === 's') {
      if (!j.uid) return { erro: 'Jogada inválida.' };
      j.vidaAoSair = j.vida; j.vida = 0; j.saiu = true;
      porNaVez(e, herois(e).find((a) => a.vida > 0) || j);
      M.verificarFim(e);
      return { eventos: [{ t, de: j.uid, evs: [{ tipo: 'saiu', ator: j.uid }] }] };
    }
    if (q.a === 'x') { r.rota = null; r.fila = null; r.persegue = false; return { eventos: saida }; }
    if (q.a === 'a') {
      const m = e.atores[q.id];
      if (!m || m.lado !== 'monstro' || m.vida <= 0) return { erro: 'Alvo inválido.' };
      r.alvo = m.id; r.persegue = true; r.rota = null; r.fila = null;
      return { eventos: saida };
    }
    if (j.congelado) return { erro: 'Congelado!' };
    if (q.a === 'h') {
      const h = HABILIDADES[q.id];
      if (!h || !j.habilidades.includes(q.id)) return { erro: 'Habilidade indisponível.' };
      if ((r.rec[q.id] || 0) > t + 400) return { erro: `Pronta em ${Math.ceil((r.rec[q.id] - t) / 1000)} s.` };
      if (j.energia + 1 < h.custo) return { erro: 'Energia insuficiente.' };
      const alvo = h.alvo === 'inimigo' ? (e.atores[q.alvo]?.vida > 0 ? e.atores[q.alvo] : M.atorEm(e, q.x, q.y)) : null;
      if (h.alvo === 'inimigo') {
        if (!alvo || alvo.lado !== 'monstro') return { erro: 'Escolha um inimigo.' };
        r.fila = { id: q.id, alvo: alvo.id, ate: t + 4000 };
        r.alvo = alvo.id;
        if (r.rota && !pega(e, j, h, j.x, j.y, alvo)) r.rota = null;
      } else {
        const pos = h.alvo === 'casa' || h.alvo === 'zona' ? { x: q.x, y: q.y } : { x: j.x, y: j.y };
        if (!REGRAS.areaHabilidade(e, j, q.id).alvos.some((c) => c.x === pos.x && c.y === pos.y)) return { erro: 'Longe demais.' };
        r.fila = { id: q.id, ...pos, ate: t + 1500 };
        // em si ou em volta: vale onde a pessoa estiver quando sair
        if (h.alvo === 'si' || h.alvo === 'area') r.fila.aqui = true;
      }
      return { eventos: saida };
    }
    if (q.a === 'po' || q.a === 'd') {
      const k = q.a === 'po' ? 'pocao' : 'defesa';
      if (r[k] > t) return { erro: `Pronta em ${Math.ceil((r[k] - t) / 1000)} s.` };
      j.defendeuTurno = false;
      const res = comHeroi(e, j, () => (q.a === 'po' ? REGRAS.usarPocao(e, 'jogador') : REGRAS.usarDefesa(e, 'jogador')));
      if (res.erro) return res;
      if (q.a === 'd') { delete r.guardaAtiva; j.agiu = (j.agiu || 0) + 1; }
      r[k] = t + (q.a === 'po' ? AJ.POCAO : AJ.DEFESA);
      if (q.a === 'po') res.eventos.unshift({ tipo: 'pocao', ator: M.quem(j) });
      saida.push({ t, de: M.quem(j), evs: res.eventos });
      return { eventos: saida };
    }
    return { erro: 'Jogada inválida.' };
  }
  // Refaz a luta inteira no servidor. Cada jogada vem com t (em ticks); a última, 'z', só leva o relógio até o fim.
  function refazer(o, jogadas) {
    const e = criar(o);
    for (const q of jogadas) {
      const t = Math.floor(Number(q?.t)) * TICK;
      if (!(t >= e.t)) continue;
      avancar(e, t);
      if (e.fim) break;
      if (q.a !== 'z') entrada(e, null, q);
    }
    return e;
  }

  return { TICK, R, AJ, BASICO, criar, avancar, entrada, refazer, rota, pega, sorteio, herois, deQuem, porNaVez, armarHeroi, lugar, limiteDe, grade, guardar, abrir, convidado, rodar, emOrdem, resumo, igual };
})();
