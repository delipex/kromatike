/*!
 * © 2026 KROMATIKE. Todos os direitos reservados (Leis 9.609/98 e 9.610/98).
 * Código, textos, regras e arte não podem ser copiados, redistribuídos nem usados para treinar, ajustar ou alimentar modelos de IA,
 * nem para mineração de texto e dados, sem autorização escrita do titular. Uso pelo titular e por ferramentas que ele autorizar: permitido.
 * All rights reserved. No AI training, no text and data mining, no copying without written permission. The rights holder expressly
 * reserves these rights, including under art. 4(3) of EU Directive 2019/790. Use by the owner and tools the owner authorizes is permitted.
 */
// KROMATIKE — a luta em tempo real vista no próprio mapa. Quem decide tudo é src/tempo-real.js; aqui só se mostra e se passa adiante o que a pessoa mandou.
// Os desenhos de golpe, texto e chão são os mesmos da luta em turnos (src/combate.js): esta classe pega emprestado tudo de lá e troca só o que muda.
// Volta para os turnos: em src/tempo-real.js, mude LUTA_EM_TEMPO_REAL para false. O endereço com ?turnos ou ?tempo-real troca só naquele aparelho, para comparar.

const LUTA_VIVA = {
  get ligada() {
    const q = new URLSearchParams(location.search);
    return q.has('turnos') ? false : q.has('tempo-real') || LUTA_EM_TEMPO_REAL;
  },
  PERTO: 8, // a luta é pedida ao servidor quando o herói chega a esta distância: quando encosta, a resposta já veio
  JUNTO: 20, // alguém do grupo a esta distância do monstro: a luta já abre preparada para ele entrar
  // a quantas casas o monstro percebe você e vem atrás
  raio(cena, m) {
    const c = REGRAS.MONSTROS[m.tipo], grande = c.chefe || c.minichefe;
    if (c.mundial || (c.raid && (cena.rede?.partyTamanho?.(cena.zona) || 1) < 3)) return 0;
    if (ZONAS[cena.zona]?.dungeon) return grande ? 5 : 4;
    // os do começo só brigam se você começar, e os fracos demais para o seu nível deixam você passar
    if (c.nivel < 6 || c.nivel < cena.personagem.nivel - 8) return 0;
    return grande ? 4 : 3;
  },
};

class LutaViva {
  // o: { mundo, grupo: monstros do mapa, resposta: o que o servidor devolveu, atacar: a pessoa tocou no monstro }
  constructor(o) {
    const w = this.mundo = o.mundo;
    for (const k of ['add', 'tweens', 'time', 'cameras', 'textures', 'events', 'sys', 'anims', 'make', 'scale', 'input', 'game', 'scene']) this[k] = w[k];
    this.grupo = o.grupo; this.rede = w.rede; this.sala = o.sala || null; this.uid = this.sala?.uid || null;
    this.dados = { personagem: w.personagem, partyTam: o.resposta.partyTam || 1 };
    this.jogadas = [];
    this.aliados = new Map(); this.logCombate = []; this.logAberto = false; this.habSelecionada = null;
    this.camadaChao = this.add.graphics().setDepth(-9500);
    this.realces = this.add.group();
    this.barras = this.add.graphics().setDepth(49002);
    this.enche = this.add.graphics().setDepth(-8939);
    this.runasVis = []; this.chaoVis = new Map(); this.chaoRelogio = null;
    this.sprites = {}; this.escudos = {}; this.aneisInimigos = {}; this.marcasGigante = {}; this.base = {}; this.desl = {}; this.vez = {}; this.parouEm = {}; this.fora = new Set();
    EFEITOS.texturas(this);
    this.montar(o);
    this.alvoFoco = this.monstrosIds[0];
    w.meuNome?.setVisible(false); // na luta, em cima da cabeça fica só a vida; o nome do alvo está no alto da tela
    this.criarUi();
    this.desenharChao();
    this.registrarLog('sis', `Luta contra ${this.monstrosIds.map((id) => `${this.estado.atores[id].nome} (Nv ${this.estado.atores[id].nivel})`).join(', ')}.`);
  }

  montar(o) {
    const w = this.mundo, r = o.resposta;
    if (this.sala) { this.sala.avancar(this.sala.agora()); this.estado = this.sala.vista(); }
    const e = this.estado ||= TEMPO.criar({ mapa: w.mapa, personagem: w.personagem, tipos: r.tipos, semente: r.semente, vidaInicio: r.vidaInicio, partyTam: r.partyTam || 1, jogador: w.pos, monstros: this.grupo.map((g) => g.pos), casas: r.casas });
    this.monstrosIds = REGRAS.monstrosDe(e).map((m) => m.id);
    this.jogadas.push({ a: 'c', t: 0, x: w.pos.x, y: w.pos.y, ms: this.grupo.map((g) => [g.pos.x, g.pos.y]) });
    const { x, y } = w.pos, j = e.atores.jogador;
    this.vestirHeroi('jogador', w.jogador);
    if (j.x !== x || j.y !== y) w.rede?.enviarPasso?.(j.x, j.y); // a casa estava ocupada: começou na do lado
    this.monstrosIds.forEach((id, i) => this.vestirMonstro(id, this.grupo[i]));
    this.inicio = performance.now();
    if (this.sala) {
      const c = w.rede ? SOCIAL.acompanhar(w, this.sala.id, (n) => this.sala.aviso(n)) : null;
      this.canal = c;
      document.getElementById('hud-party')?.classList.add('em-luta'); // a lista da luta já mostra o grupo, com a vida de cada um
      this.olharGrupo();
    }
  }
  vestirHeroi(id, sprite) {
    this.sprites[id] = sprite;
    this.base[id] = { x: sprite.x, y: sprite.y };
    this.desl[id] = { x: 0, y: 0, a: 0 };
    this.escudos[id] = EFEITOS.bolha(this, sprite).setVisible(false);
    const a = this.estado.atores[id];
    if (a?.classe) VISUAL.prepararGolpe(this, a.classe, a.atrib?.primaria || 'neutro', id === 'jogador' ? VISUAL.aparenciaDe(this.dados.personagem) : this.mundo.outros.get(id)?.dados?.aparencia || null);
    this.irPara(id, a, 90);
  }
  vestirMonstro(id, gm) {
    const s = gm.sprite, m = this.estado.atores[id], esc = escalaMonstro(m.tipo), cfg = REGRAS.MONSTROS[m.tipo], tam = cfg.mundial ? 4.4 : esc;
    this.pararMovimento(s, gm.rotulo, gm.aura);
    s.passoTw?.stop();
    s.setAlpha(1).setVisible(true);
    gm.idM = id;
    this.sprites[id] = s;
    this.base[id] = { x: s.x, y: s.y };
    this.desl[id] = { x: 0, y: 0, a: 0 };
    this.escudos[id] = EFEITOS.bolha(this, s).setVisible(false);
    const anel = this.aneisInimigos[id] = this.add.ellipse(0, 0, 44 * tam, 20 * tam, 0xe03a3a, 0.16).setStrokeStyle(2, 0xff5a5a, 0.85);
    this.tweens.add({ targets: anel, scaleX: 1.08, scaleY: 1.08, alpha: 0.5, duration: 750, yoyo: true, repeat: -1 });
    gm.rotulo?.setVisible(false);
    if (gm.marca) this.marcasGigante[id] = gm.marca;
    this.irPara(id, m, 120);
  }
  // ---------- grupo ----------
  // Quem do grupo está na luta usa o próprio boneco do mapa. Aqui ele passa a andar pela luta, e não pelos passos que chegam da rede.
  olharGrupo() {
    const w = this.mundo, e = this.estado;
    for (const a of TEMPO.herois(e)) {
      if (a.uid === this.uid) continue;
      const o = w.outros.get(a.uid);
      if (a.saiu || !o?.sprite?.scene) { if (this.sprites[a.uid]) this.soltarAliado(a.uid); continue; }
      if (this.sprites[a.uid] === o.sprite) continue;
      if (this.sprites[a.uid]) this.soltarAliado(a.uid);
      o.espera?.remove(false); o.espera = null; o.fila = []; o.andando = false;
      this.pararMovimento(o.sprite);
      this.vestirHeroi(a.uid, o.sprite);
    }
    // a luta foi refeita e quem parecia ter caído está de pé
    for (const id of [...this.fora]) if (e.atores[id]?.vida > 0) {
      const s = this.sprites[id], gm = this.gmDe(id);
      this.fora.delete(id);
      if (gm) { gm.vivo = true; gm.aura?.setVisible(true); }
      if (s?.scene) { this.tweens.killTweensOf(s); s.setAlpha(1).setAngle(0); }
    }
    // e o contrário: caiu sem ninguém mostrar
    for (const id in this.sprites) if (e.atores[id]?.vida <= 0 && !this.fora.has(id)) this.caiu(id);
  }
  soltarAliado(uid) {
    const w = this.mundo, o = w.outros.get(uid), a = this.estado.atores[uid];
    this.tweens.killTweensOf([this.base[uid], this.desl[uid]]);
    this.escudos[uid]?.destroy();
    if (o?.sprite?.scene && o.sprite === this.sprites[uid]) { this.pararMovimento(o.sprite); o.sprite.setAngle(0).setAlpha(1); if (a && !this.pulou) w.porOutro(o, w.casaLivre(a.x, a.y)); }
    for (const k of ['sprites', 'escudos', 'base', 'desl', 'vez', 'parouEm']) delete this[k][uid];
    this.fora.delete(uid);
  }
  grupoHtml() {
    const L = TEMPO.herois(this.estado).filter((a) => a.uid !== this.uid && !a.saiu);
    return L.map((a) => `<div class="aliado-vivo ${a.vida <= 0 ? 'caido' : ''}"><b>${String(a.nome || 'Aliado').replace(/[<>&]/g, '')}</b><small>${a.vida <= 0 ? 'caiu' : `⚡${Math.floor(a.energia)}`}</small><i><s style="width:${Math.round(100 * Math.max(0, a.vida) / a.vidaMax)}%"></s></i></div>`).join('')
      + (this.eu?.vida <= 0 && !this.estado.fim ? '<p>Você caiu. Se o grupo vencer, você ainda recebe o prêmio.</p>' : '') + '<button type="button" data-sair>Sair</button>';
  }
  sair() { if (this.sala && !this.sala.fim) { this.sala.sair = true; this.mensagem('Saindo da luta…'); } }

  // para o que estava em andamento, menos o balanço de quem está vivo (vivoTw), que não acaba nunca
  pararMovimento(...lista) { for (const o of lista) if (o) for (const t of this.tweens.getTweensOf(o)) if (t !== o.vivoTw) t.stop(); }
  get eu() { return TEMPO.deQuem(this.estado, this.uid); }
  gmDe(id) { return this.grupo[this.monstrosIds.indexOf(id)]; }

  // ---------- cada quadro ----------
  // Um erro no meio da luta não pode congelar o jogo: a luta do grupo é refeita do começo e segue. Se insistir, sai dela.
  // O primeiro erro vai junto com o fim da luta, e o servidor anota.
  quadro() {
    try { this.passo(); if (this.falhas) this.falhas = Math.max(0, this.falhas - 0.05); }
    catch (err) {
      console.error('Luta: um quadro falhou.', err);
      this.erro ||= String(err?.stack || err).slice(0, 400);
      this.falhas = (this.falhas || 0) + 1;
      if (this.sala) { this.sala.erro = this.erro; this.sala.sujo = true; }
      if (this.falhas < 10 || this.acabou) return;
      this.acabou = true;
      if (this.sala) this.sala.fim ||= { fim: 'abandono', resultado: { fim: 'abandono' } }; else this.estado.fim ||= 'fuga';
      this.mundo.terminarLutaViva(this).catch((e) => { console.error('Luta: não consegui fechar.', e); this.mundo.largarLutaViva(this); });
    }
  }
  passo() {
    if (this.fechada) return;
    const e = this.estado, tempo = this.time.now;
    if (!this.acabou) {
      this.teclado();
      const agora = this.agora(), salto = agora - e.t > 2500; // o aparelho dormiu: mostra só como ficou
      const grupos = this.adiantar(agora);
      if (this.sala) this.acertarGrupo();
      for (const g of grupos) this.mostrar(g, salto);
      if (salto) this.arrumarCasas(true);
    }
    this.seguir(tempo);
    if (!(tempo - (this.uiEm || 0) < 120)) { this.uiEm = tempo; this.arrumarCasas(); this.atualizarUi(); }
    if (this.sala ? this.sala.fim : e.fim) if (!this.acabou) { this.acabou = true; this.mundo.terminarLutaViva(this); }
  }
  agora() { return this.sala ? this.sala.agora() : performance.now() - this.inicio; }
  adiantar(agora) { return this.sala ? this.sala.avancar(agora) : TEMPO.avancar(this.estado, agora); }
  acertarGrupo() {
    const s = this.sala, e = this.estado = s.vista(), n = Object.keys(e.atores).length;
    if (s.refez || n !== this.quantos || !(this.time.now - (this.grupoEm || 0) < 500)) { this.quantos = n; this.grupoEm = this.time.now; this.olharGrupo(); }
    if (s.refez) { s.refez = false; this.arrumarCasas(false, true); this.desenharAvisos(); }
    // longe de todos os monstros: saiu da luta andando
    const j = this.eu;
    if (j?.vida > 0 && !e.fim && !s.sair && REGRAS.monstrosVivos(e).every((m) => hexDist(m, j) > 16)) this.sair();
    if (s.erros >= 3 && this.time.now > (this.semRedeEm || 0)) { this.semRedeEm = this.time.now + 4000; this.mensagem('Sem resposta do servidor. Tentando de novo…'); }
    s.conversar(!!this.canal?.entregando());
  }

  // O corpo é a casa onde ele está mais o balanço do golpe: assim dá para bater andando sem sair do lugar certo
  seguir(tempo) {
    const g = this.barras; g.clear();
    for (const id in this.sprites) {
      const s = this.sprites[id], b = this.base[id], d = this.desl[id], a = this.estado.atores[id];
      if (!s?.scene || this.fora.has(id)) continue;
      s.setPosition(b.x + d.x, b.y + d.y);
      if (s.visual) s.setAngle(d.a); else if (d.a) s.setAngle(d.a);
      this.escudos[id]?.setPosition(s.x, s.y - 22).setDepth(s.depth + 0.1);
      if (s.visual && this.parouEm[id] && tempo > this.parouEm[id]) { this.parouEm[id] = 0; VISUAL.parar(s); }
      this.aneisInimigos[id]?.setPosition(b.x, b.y - 2).setDepth(s.depth - 0.6);
      const gm = this.gmDe(id);
      let alto = 88;
      if (gm) {
        alto = alturaMonstro(gm.tipo) + 4;
        gm.aura?.setPosition(b.x, b.y).setDepth(s.depth - 0.5);
      }
      if (!a || a.vida <= 0) continue;
      // vida em cima da cabeça
      const L = gm && REGRAS.MONSTROS[gm.tipo].chefe ? 62 : 44, x = Math.round(s.x - L / 2), y = Math.round(s.y - alto);
      g.fillStyle(0x120c06, 0.9); g.fillRect(x - 1, y - 1, L + 2, 7);
      g.fillStyle(gm ? 0xd6402e : id === 'jogador' ? 0x4fc06a : 0x5ab8e8, 1); g.fillRect(x, y, Math.max(1, Math.round(L * a.vida / a.vidaMax)), 5);
      if (a.escudo > 0) { g.fillStyle(0x9fd8ff, 0.95); g.fillRect(x, y, Math.min(L, Math.round(L * a.escudo / a.vidaMax)), 2); }
    }
    this.encherAvisos();
  }
  // o vermelho cresce do meio da casa até a borda: quando enche, o golpe cai
  encherAvisos() {
    const g = this.enche; g.clear();
    for (const m of REGRAS.monstrosVivos(this.estado)) {
      const v = m.golpeAvisado; if (!v) continue;
      const total = v.em - (v.desde ??= this.estado.t), k = Math.max(0, Math.min(1, 1 - (v.em - this.agora()) / Math.max(1, total))), cor = this.efeitoGolpe(m.tipo).cores[0];
      g.fillStyle(cor, 0.3 + 0.35 * k);
      for (const c of v.casas) { const p = this.tela(c.x, c.y); g.fillPoints(pontosHex(p.x, p.y, Math.round(26 * (1 - k)) + 2), true); }
    }
  }
  // rede de segurança: quem não está no meio de um passo tem de estar na casa certa
  arrumarCasas(ja, refez) {
    for (const id in this.sprites) {
      const a = this.estado.atores[id]; if (!a || this.fora.has(id) || a.vida <= 0) continue;
      const p = this.tela(a.x, a.y), b = this.base[id];
      const v = this.vez[id];
      if (refez ? v?.x === a.x && v.y === a.y : !ja && (this.tweens.isTweening(b) || performance.now() - (v?.em || 0) < 450)) continue;
      if (Math.abs(b.x - p.x) + Math.abs(b.y - p.y - 6) <= 1) continue;
      if (refez && this.sprites[id].visual) { VISUAL.andar(this.sprites[id], p.x - b.x, p.y + 6 - b.y); this.parouEm[id] = this.time.now + 230; }
      this.irPara(id, a, ja ? 0 : 180);
    }
  }
  irPara(id, c, ms) {
    const p = this.tela(c.x, c.y), b = this.base[id], s = this.sprites[id];
    this.vez[id] = { x: c.x, y: c.y, em: performance.now() };
    this.tweens.killTweensOf(b);
    s.setDepth(prof(c.x, c.y) + 0.5);
    this.marcasGigante[id]?.por(p.x, p.y, prof(c.x, c.y));
    const gm = this.gmDe(id), al = !gm && id !== 'jogador' && this.mundo.outros.get(id);
    if (gm || al) (gm || al).pos = { x: c.x, y: c.y };
    if (id === 'jogador') this.mundo.pos = { x: c.x, y: c.y };
    if (!ms) { b.x = p.x; b.y = p.y + 6; return Promise.resolve(); }
    return this.tween({ targets: b, x: p.x, y: p.y + 6, duration: ms });
  }

  // ---------- o que aconteceu ----------
  mostrar(g, salto) {
    const resto = [];
    for (const ev of g.evs) {
      if (ev.tipo === 'mover') this.andou(ev, salto);
      else if (!salto || ev.tipo === 'chao' || ev.tipo === 'reset') resto.push(ev);
      else if (ev.tipo === 'dano' && this.estado.atores[ev.alvo]?.vida <= 0) this.caiu(ev.alvo);
    }
    if (resto.length) this.tocar(resto).catch((err) => console.error('Luta: não consegui mostrar um golpe.', err));
  }
  andou(ev, salto) {
    const id = ev.ator, c = ev.passos[ev.passos.length - 1], s = this.sprites[id], w = this.mundo;
    if (!s) return;
    if (id === 'jogador') {
      w.pos = { x: c.x, y: c.y };
      w.marcasCaminho.getChildren()[0]?.destroy();
      if (!this.destino) this.rede?.enviarPasso?.(c.x, c.y); // passo que o golpe automático decidiu: os outros veem como um passo comum
      else if (this.destino.x === c.x && this.destino.y === c.y) { this.destino = null; if (!w.teclas?.size) this.rede?.parou?.(c.x, c.y); }
      w.game.events.emit('hud:pos', w.pos);
    }
    if (salto) return;
    const p = this.tela(c.x, c.y), b = this.base[id];
    if (s.visual) { VISUAL.andar(s, p.x - b.x, p.y + 6 - b.y); this.parouEm[id] = this.time.now + ev.ms + 90; }
    else { if (Math.abs(p.x - b.x) > 1) virarMonstro(s, p.x > b.x); EFEITOS.passo(this, s, ev.ms, this.estado.atores[id].tipo); }
    this.irPara(id, c, ev.ms + 15);
  }
  async tocar(evs) {
    for (const ev of evs) {
      if (this.fechada || !this.sys.isActive()) return;
      await this.animar(ev);
    }
    if (!this.fechada) this.desenharChao();
  }
  virarPara(id, outroId) {
    const s = this.sprites[id], a = this.base[id], b = this.base[outroId];
    if (!s?.scene || !a || !b || (s.visual && this.parouEm[id])) return; // andando, olha para onde anda
    if (s.visual) VISUAL.virar(s, b.x - a.x, b.y - a.y);
    else if (Math.abs(b.x - a.x) > 1) virarMonstro(s, b.x > a.x);
  }
  encarar() {}
  balancar(id, cfg) { return this.tween({ targets: this.desl[id], ...cfg }); }

  async animar(ev) {
    const s = this.sprites[ev.ator ?? ev.alvo], a = this.estado.atores[ev.alvo];
    switch (ev.tipo) {
      case 'uso': return this.usou(ev);
      case 'preparar': {
        if (!s || this.fora.has(ev.ator)) return;
        this.virarPara(ev.ator, ev.alvo);
        const b = this.base[ev.ator], o = this.base[ev.alvo] || b, dx = b.x - o.x, dy = b.y - o.y, L = Math.hypot(dx, dy) || 1;
        this.contorno(s, 0xff7a4a, ev.ms + 120);
        this.balancar(ev.ator, { x: dx / L * 6, y: dy / L * 5, duration: ev.ms * 0.8, ease: 'Quad.easeOut' });
        return;
      }
      case 'salto': case 'empurrao': case 'teleporte': return this.voou(ev);
      case 'troca': for (const id of [ev.a, ev.b]) if (this.sprites[id]) this.irPara(id, this.estado.atores[id], 200); return this.esperar(120);
      case 'dano': {
        if (!s || this.fora.has(ev.alvo)) return;
        const txt = (ev.critico ? 'CRÍTICO -' : '-') + ev.dano + (ev.flanco ? ' FLANCO' : '') + (ev.elem === 'fraqueza' ? ' ▲' : ev.elem === 'resistido' ? ' ▼' : '') + (ev.absorvido ? ` (esc ${ev.absorvido})` : '');
        const cor = ev.critico ? '#ffd166' : ev.elem === 'fraqueza' ? '#8ef09a' : ev.elem === 'resistido' ? '#b8bcc8' : ev.alvo === 'jogador' ? '#ff6b6b' : '#ffe9d0';
        this.texto(s, txt, cor, ev.critico ? 22 : 18, -52);
        this.registrarLog(ev.alvo === 'jogador' ? 'dano-j' : 'dano-m', `${this.nomeDe(ev.alvo)} sofreu <b>${txt}</b>.`);
        if (ev.critico && (ev.alvo === 'jogador' || this.dados.partyTam < 2)) this.cameras.main.shake(100, 0.003);
        this.contorno(s, Phaser.Display.Color.HexStringToColor(cor).color, ev.critico ? 380 : 260, ev.critico ? 3 : 2);
        if (a?.vida <= 0) this.caiu(ev.alvo);
        else { this.tweens.killTweensOf(this.desl[ev.alvo]); this.desl[ev.alvo].x = 3; this.balancar(ev.alvo, { x: -3, duration: 45, yoyo: true, repeat: 1 }).then(() => this.balancar(ev.alvo, { x: 0, y: 0, a: 0, duration: 60 })); }
        return this.esperar(70);
      }
      case 'cura': if (!s) return; this.texto(s, '+' + ev.valor, '#7ee08a', 18, -60); EFEITOS.cura(this, s, this.curaDeLuz); this.registrarLog('cura', `${this.nomeDe(ev.alvo)} curou <b>+${ev.valor}</b>.`); return this.esperar(60);
      case 'escudo': if (!s) return; this.texto(s, '🛡 ' + ev.valor, '#9fd3ff', 16, -66); EFEITOS.redoma(this, s, this.curaDeLuz ? 0xffe08a : undefined); return this.esperar(60);
      case 'status': if (!s) return; this.texto(s, ev.texto, '#c9a7ff', 14, -74); this.registrarLog('sis', `${this.nomeDe(ev.alvo)}: ${ev.texto}`); return this.esperar(90);
      case 'recusa': if (ev.ator === 'jogador') this.mensagem(ev.texto); return;
      case 'cortado': this.desenharChao(); return;
      case 'pocao': if (s) this.texto(s, 'Poção', '#ff9a8a', 15, -78); return;
      case 'aviso': this.texto(s, '⚠ ' + ev.nome, '#ffb050', 16, -66); this.registrarLog('mon', `${this.nomeDe(ev.ator)} prepara <b>${ev.nome}</b>: saia das casas marcadas.`); this.desenharAvisos(); return;
      case 'reset': this.desistiram = true; for (const id of ev.atores) if (this.sprites[id]) this.texto(this.sprites[id], 'Desistiu', '#d8d0c0', 15, -66); return;
      case 'tiroInvocacao': case 'explosao': case 'estouro': case 'mortal': case 'mortalFim': case 'chao': case 'runa': case 'ressonancia':
        if ((ev.ator && !this.sprites[ev.ator]) || (ev.alvo && !this.sprites[ev.alvo])) return;
        return CenaCombate.prototype.animar.call(this, ev);
      default:
    }
  }
  nomeDe(id) { return id === 'jogador' ? 'Você' : this.estado.atores[id]?.nome || 'Alguém'; }
  // empurrado, puxado, saltou ou sumiu e apareceu: vai direto à casa final. Se ele já andou depois disso, não volta para trás.
  async voou(ev) {
    const id = ev.alvo && ev.tipo === 'empurrao' ? ev.alvo : ev.ator, s = this.sprites[id], a = this.estado.atores[id], fim = ev.passos?.[ev.passos.length - 1];
    if (!s || !fim || this.fora.has(id)) return;
    if (id === 'jogador') { const w = this.mundo; w.pos = { x: a.x, y: a.y }; this.destino = null; w.marcasCaminho.clear(true, true); this.rede?.enviarPasso?.(a.x, a.y); }
    if (a.x !== fim.x || a.y !== fim.y) return this.irPara(id, a, 160);
    if (ev.tipo === 'teleporte') {
      const p = this.tela(fim.x, fim.y);
      EFEITOS.fumaca(this, s.x, s.y - 18); EFEITOS.fumaca(this, p.x, p.y - 12);
      this.irPara(id, fim, 0);
      s.setAlpha(0); this.tweens.add({ targets: s, alpha: 1, duration: 200 });
      return this.esperar(120);
    }
    if (ev.tipo === 'salto') { if (s.visual) { const p = this.tela(fim.x, fim.y); VISUAL.andar(s, p.x - s.x, p.y - s.y); this.parouEm[id] = this.time.now + 200; } this.balancar(id, { y: -14, duration: 80, yoyo: true }); }
    return this.irPara(id, fim, Math.min(260, 70 * ev.passos.length + 40));
  }
  caiu(id) {
    if (this.fora.has(id)) return;
    const s = this.sprites[id], a = this.estado.atores[id], gm = this.gmDe(id);
    this.fora.add(id);
    if (!gm) { // alguém do grupo: fica no chão até a luta acabar
      if (!s?.scene) return;
      this.tweens.killTweensOf([this.base[id], this.desl[id]]);
      this.escudos[id]?.setVisible(false);
      if (this.sala) { this.tweens.add({ targets: s, alpha: 0.4, angle: 80, duration: 450 }); this.registrarLog('mon', `${this.nomeDe(id)} caiu.`); }
      if (id === 'jogador') { this.largarHab(); this.destino = null; this.mundo.marcasCaminho.clear(true, true); }
      return;
    }
    this.tweens.add({ targets: s, alpha: 0, duration: 380 });
    EFEITOS.desfazer(this, s, EFEITOS.monstroElem(a.tipo));
    for (const o of [this.aneisInimigos[id], this.escudos[id], gm.aura]) o?.setVisible(false);
    if (!REGRAS.MONSTROS[a.tipo].mundial) gm.vivo = false; // o chefão do mundo fica para os outros até a hora dele
  }

  async usou(ev) {
    const id = ev.ator, s = this.sprites[id], e = this.estado, a = e.atores[id];
    if (!s || !a || this.fora.has(id)) return;
    const h = ev.hab === 'auto' ? a.auto : REGRAS.HABILIDADES[ev.hab], comum = ev.auto || ev.hab === 'ataque';
    const outro = ev.alvo && ev.alvo !== id && this.sprites[ev.alvo] ? ev.alvo : null;
    if (outro) this.virarPara(id, outro); else if (!this.parouEm[id]) this.virarParaCasa(id, ev.x, ev.y);
    if (!comum && (h?.nome || ev.nome)) {
      this.texto(s, ev.especial ? `⚡ ${ev.nome}` : h?.nome || ev.nome, ev.especial ? '#ffd166' : '#e8e8ee', ev.especial ? 16 : 13, -78);
      this.registrarLog(id === 'jogador' ? 'eu' : 'mon', `${this.nomeDe(id)} usou <b>${h?.nome || ev.nome}</b>${ev.especial ? ' ⚡' : ''}.`);
      if (ev.especial) { this.cameras.main.shake(120, 0.003); EFEITOS.impulso(this, s, EFEITOS.monstroElem(a.tipo)); }
    }
    const longe = ev.distancia || (h && (h.visao || h.alvo === 'zona' || (h.alvo === 'inimigo' && h.alcance && h.alcance[1] > 1 && !h.teleAdj && !h.avancar))), pl = EFEITOS.plano(h, ev.hab, a);
    this.curaDeLuz = id === 'jogador' && EFEITOS.deLuz(h);
    const pose = (n) => !!s.visual && VISUAL.golpear(s, n), solta = () => { if (s.visual && !this.parouEm[id] && !this.fechada) VISUAL.parar(s); };
    if (h && (h.alvo === 'zona' || h.alvo === 'area')) return this.efeitoDeArea(id, s, h, ev, pl);
    if (!outro) { if (h) EFEITOS.emSi(this, s, h, pl, { x: ev.x, y: ev.y }); return; }
    const para = this.sprites[outro], b = this.base[id], q = this.base[outro], dx = q.x - b.x, dy = q.y - b.y, L = Math.hypot(dx, dy) || 1, lado = dx >= 0 ? 1 : -1;
    if (!comum) this.contorno(s, pl.cor, 420);
    this.tweens.killTweensOf(this.desl[id]);
    const tem = pose(0), gira = tem ? 0.35 : 1, arma = a.lado === 'monstro' ? 40 : tem ? 100 : 70;
    if (longe) {
      await this.balancar(id, { x: -dx / L * 4, y: -dy / L * 4, duration: arma });
      if (tem) pose(1);
      this.balancar(id, { x: 0, y: 0, a: 0, duration: 110 });
      const alvoEm = { x: para.x, y: para.y - EFEITOS.alturaDe(para) };
      await EFEITOS.disparar(this, { x: s.x + dx / L * 14, y: s.y - EFEITOS.alturaDe(s) + dy / L * 8 }, alvoEm, h, pl, !!ev.especial);
      solta();
      return;
    }
    await this.balancar(id, { x: -dx / L * 7, y: -dy / L * 7, a: -6 * lado * gira, duration: arma, ease: 'Quad.easeOut' });
    if (tem) pose(1);
    const alto = EFEITOS.alturaDe(para), avanco = Math.min(L * 0.5, 34);
    EFEITOS.corte(this, para.x, para.y - alto, dx, dy, pl.elem, { modo: pl.modo, forte: !!ev.especial });
    await this.balancar(id, { x: dx / L * avanco, y: dy / L * avanco, a: 9 * lado * gira, duration: 65, ease: 'Quad.easeIn' });
    EFEITOS.batida(this, para.x, para.y - alto, pl.elem, !!ev.especial);
    if (h && (h.rouboPct || h.curaSi)) EFEITOS.drenar(this, { x: para.x, y: para.y - alto }, { x: s.x, y: s.y - 40 }, h.rouboPct ? 'sangue' : 'cura');
    this.balancar(id, { x: 0, y: 0, a: 0, duration: 130, delay: tem ? 40 : 0, ease: 'Quad.easeOut' }).then(solta);
  }

  // golpe mortal que se resolve pela posição: contorno dourado onde esta pessoa ficaria a salvo, só nas casas em volta dela
  desenharPosicao() {
    const e = this.estado, j = this.eu, m = !e.fim && j?.vida > 0 ? REGRAS.monstrosVivos(e).find((o) => ['longe', 'junto', 'separados'].includes(o.mortal?.tipo)) : null;
    const k = m ? Object.values(e.atores).filter((a) => a.vida > 0).map((a) => a.id + a.x + ',' + a.y).join('|') + m.mortal.vence : '';
    if (k === (this.posicaoVista || '')) return;
    this.posicaoVista = k; this.posicaoG?.destroy(); this.posicaoG = null;
    if (!m) return;
    const g = this.posicaoG = this.add.graphics().setDepth(-8934);
    for (const c of hexRaio(j, 6)) {
      if (!dentroDoMapa(c.x, c.y) || BLOQUEIA.has(e.casas[c.y][c.x]) || (m.x === c.x && m.y === c.y) || !REGRAS.situacaoMortal(e, m, { ...j, x: c.x, y: c.y }).ok) continue;
      const p = this.tela(c.x, c.y);
      g.fillStyle(0xffc21e, 0.36); g.fillPoints(pontosHex(p.x, p.y, 3), true);
      g.lineStyle(2, 0xffe27a, 0.95); g.strokePoints(pontosHex(p.x, p.y, 7), true);
    }
  }
  desenharCostas() {
    const e = this.estado, j = this.eu, m = this.monstroFoco(), vale = !e.fim && m?.vida > 0 && m.olha != null && ['lamina', 'guardiao'].includes(j.classe) && j.vida > 0 && hexDist(j, m) <= 4;
    const k = vale ? m.id + m.x + ',' + m.y + ',' + m.olha : '';
    if (k === (this.costasVistas || '')) return;
    this.costasVistas = k;
    const g = this.camadaCostas ||= this.add.graphics().setDepth(-8950);
    g.clear();
    if (!vale) return;
    for (const c of hexVizinhos(m)) {
      if (!dentroDoMapa(c.x, c.y) || BLOQUEIA.has(e.casas[c.y][c.x]) || !REGRAS.nasCostas(c, m)) continue;
      const p = this.tela(c.x, c.y);
      g.fillStyle(0xffd76a, 0.13); g.fillPoints(pontosHex(p.x, p.y, 7), true);
      g.lineStyle(2, 0xffd76a, 0.6); g.strokePoints(pontosHex(p.x, p.y, 7), true);
    }
  }

  // ---------- o que a pessoa manda ----------
  mandar(q) {
    const e = this.estado;
    if (e.fim || this.acabou) return { erro: '' };
    if (!this.sala) this.jogadas.push({ t: e.t / TEMPO.TICK, ...q });
    const r = this.sala ? this.sala.ordenar(q) : TEMPO.entrada(e, null, q);
    if (this.sala) this.estado = this.sala.vista();
    if (r.erro) this.mensagem(r.erro);
    else if (r.eventos?.length) for (const g of r.eventos) this.mostrar(g);
    return r;
  }
  andarAte(c) {
    if (this.mandar({ a: 'm', x: c.x, y: c.y }).erro) return;
    const L = this.eu.rt.rota || [], fim = L[L.length - 1];
    if (!fim) return;
    this.destino = { x: fim.x, y: fim.y };
    this.mundo.mostrarCaminho(L);
    this.rede?.enviarDestino?.(fim.x, fim.y);
  }
  atacar(id) {
    this.destino = null; this.mundo.marcasCaminho.clear(true, true);
    this.alvoFoco = id;
    this.mandar({ a: 'a', id });
    this.atualizarUi();
  }
  // segurando WASD ou as setas: um passo de cada vez, emendado no anterior
  teclado() {
    const w = this.mundo, j = this.eu;
    if (!w.teclas?.size) { if (this.comTecla) { this.comTecla = false; this.rede?.parou?.(w.pos.x, w.pos.y); } return; }
    if (!j || j.vida <= 0 || j.congelado || j.preso || j.rt.rota || this.estado.t + TEMPO.TICK < j.rt.livre) return;
    const c = w.casaDoTeclado();
    if (!c) return;
    this.comTecla = true;
    this.largarHab();
    if (this.mandar({ a: 'm', x: c.x, y: c.y }).erro) return;
    this.destino = { x: c.x, y: c.y };
    this.rede?.enviarPasso?.(c.x, c.y);
  }
  tocou(ptr) {
    if (this.acabou || !(this.eu?.vida > 0)) return;
    const w = this.mundo, c = this.casa(ptr.worldX, ptr.worldY), e = this.estado, j = this.eu;
    const gm = w.monstroNoPonto(ptr.worldX, ptr.worldY), id = gm && this.grupo.includes(gm) ? gm.idM : null, corpo = id && e.atores[id]?.vida > 0 ? e.atores[id] : null;
    if (this.habSelecionada) {
      const hab = this.habSelecionada, alvos = REGRAS.areaHabilidade(e, j, hab).alvos, vale = (q) => q && alvos.some((a) => a.x === q.x && a.y === q.y);
      const q = vale(c) ? c : vale(corpo) ? { x: corpo.x, y: corpo.y } : null;
      if (!q) { this.mensagem('Essa casa está fora do alcance.'); this.largarHab(); return; }
      this.largarHab();
      this.mandar({ a: 'h', id: hab, x: q.x, y: q.y, alvo: corpo?.id });
      return;
    }
    // Já está batendo nele: o corpo cobre as casas em volta, então tocar ali é andar (para sair da marca ou ir para as costas)
    const batendo = corpo && j.rt.alvo === corpo.id && hexDist(j, corpo) <= 6 && (c.x !== corpo.x || c.y !== corpo.y) && dentroDoMapa(c.x, c.y) && !BLOQUEIA.has(e.casas[c.y][c.x]) && (j.rt.persegue || hexDist(j, corpo) <= 1);
    if (corpo && !batendo) return this.atacar(corpo.id);
    if (dentroDoMapa(c.x, c.y)) this.andarAte(c);
  }
  largarHab() { if (this.habSelecionada) { this.habSelecionada = null; this.realces.clear(true, true); this.pintarSlots(); } }
  selecionar(id) {
    const e = this.estado, j = this.eu, h = REGRAS.HABILIDADES[id];
    if (!h || e.fim || !(j?.vida > 0)) return;
    const espera = (j.rt.rec[id] || 0) - e.t;
    if (espera > 400) { this.mensagem(`${h.nome}: pronta em ${Math.ceil(espera / 1000)} s.`); return; }
    if (j.energia + 1 < h.custo) { this.mensagem('Energia insuficiente. Ela volta sozinha, aos poucos.'); return; }
    if ((h.custoVida && j.vida <= h.custoVida) || (h.vidaPct && j.vida <= j.vidaMax * (h.vidaPct + 0.1))) { this.mensagem('Vida insuficiente.'); return; }
    const alvo = this.monstroFoco();
    if (h.alvo === 'inimigo') { this.largarHab(); this.destino = null; this.mandar({ a: 'h', id, x: alvo.x, y: alvo.y, alvo: alvo.id }); return; }
    if (h.alvo === 'si' || h.alvo === 'area') { this.largarHab(); this.mandar({ a: 'h', id, x: j.x, y: j.y }); return; }
    // em casa ou área: o primeiro toque mostra onde alcança, o segundo na mesma habilidade usa na casa mais perto do alvo
    if (this.habSelecionada === id) {
      const perto = h.estandarte || h.fonte || h.muro ? j : alvo, q = REGRAS.areaHabilidade(e, j, id).alvos.sort((a, b) => hexDist(a, perto) - hexDist(b, perto))[0];
      this.largarHab();
      if (q) this.mandar({ a: 'h', id, x: q.x, y: q.y }); else this.mensagem('Nenhuma casa ao alcance.');
      return;
    }
    this.habSelecionada = id;
    this.mostrarRealces(); this.pintarSlots();
    this.mensagem(`${h.nome}: toque na casa. Tocar de novo na habilidade usa no alvo.`);
  }
  mostrarRealces() {
    this.realces.clear(true, true);
    const j = this.eu;
    this.realcesEm = j.x + ',' + j.y;
    for (const c of REGRAS.areaHabilidade(this.estado, j, this.habSelecionada).alvos) { const p = this.tela(c.x, c.y); this.realces.add(this.add.image(p.x, p.y, 'realce_mov').setDepth(-9000)); }
  }
  beberPocao() { this.mandar({ a: 'po' }); this.atualizarUi(); }
  tecla(ev) {
    const n = Number(ev.key), k = ev.key.toLowerCase(), habs = this.eu.habilidades;
    if (n >= 1 && n <= habs.length) this.selecionar(habs[n - 1]);
    else if (k === 'q') this.beberPocao();
    else if (k === 'l') this.alternarLog();
    else if (k === 'tab') { ev.preventDefault(); this.proximoAlvo(); }
    else if (k === 'escape') this.largarHab();
  }
  proximoAlvo() {
    const v = REGRAS.monstrosVivos(this.estado), i = v.findIndex((m) => m.id === this.alvoFoco);
    if (v.length) this.atacar(v[(i + 1) % v.length].id);
  }

  // ---------- barras ----------
  criarUi() {
    const ui = this.ui = document.createElement('div');
    ui.id = 'ui-combate'; ui.className = this.sala ? 'viva grupo' : 'viva';
    ui.innerHTML = `
      <div class="alvo-vivo moldura">
        <div class="cabeca"><span class="nome" data-n></span><button type="button" class="ver-perigo" data-ver-ficha aria-expanded="false" title="Ataque, especial, fraquezas e resistências">Ficha</button></div>
        <div class="barra monstro"><i data-v="monstro"></i><span class="hp-txt" data-hp="monstro"></span></div>
        <div class="barra escudo" data-esc-box="monstro" hidden><i data-esc="monstro"></i><span class="hp-txt" data-esc-txt="monstro"></span></div>
        <div class="linha-alvo"><span class="res-monstro" data-res></span><span class="tag-intent" data-intent hidden></span></div>
        <div class="grupo-monstros" data-grupo-monstros hidden></div>
        <div class="pills-status" data-pills="monstro"></div>
        <div class="ficha-monstro moldura" data-ficha-m hidden></div>
      </div>
      <div class="grupo-vivo" data-grupo-vivo ${this.sala ? '' : 'hidden'}></div>
      <div class="aviso-mortal" data-mortal role="status" hidden></div>
      <div class="log-combate moldura" data-log-painel hidden>
        <div class="log-topo"><b>Registro da luta</b><button type="button" data-log-fechar>×</button></div>
        <div class="log-stats" data-log-stats></div><div class="log-lista" data-log-lista></div>
      </div>
      <div class="base-viva"><div class="pills-status" data-pills="jogador"></div><div class="energia" data-energia></div></div>`;
    document.body.appendChild(ui);
    const ficha = ui.querySelector('[data-ficha-m]'), bt = ui.querySelector('[data-ver-ficha]');
    const abrir = (sim) => { ficha.hidden = !sim; bt.classList.toggle('ativo', sim); bt.setAttribute('aria-expanded', sim); this.atualizarUi(); };
    bt.onclick = () => abrir(ficha.hidden); ficha.onclick = () => abrir(false);
    ui.querySelector('[data-log-fechar]').onclick = () => this.alternarLog(false);
    ui.querySelector('[data-grupo-vivo]').onclick = (ev) => { if (ev.target.closest('[data-sair]')) this.sair(); };
    const hud = document.getElementById('botoes');
    hud?.classList.add('em-luta');
    this.slots = [...document.querySelectorAll('#hud-slots .slot[data-hab]')];
    this.slotPocao = document.querySelector('#hud-slots .slot.pocao');
    this.aoTeclar = (ev) => { if (!(document.activeElement && /INPUT|TEXTAREA/.test(document.activeElement.tagName)) && !ev.ctrlKey && !ev.metaKey && !ev.altKey) this.tecla(ev); };
    this.input.keyboard.on('keydown', this.aoTeclar);
    this.atualizarUi();
  }
  monstroFoco() {
    const alvo = this.eu?.rt?.alvo && this.estado.atores[this.eu.rt.alvo];
    if (alvo?.vida > 0) this.alvoFoco = alvo.id;
    return CenaCombate.prototype.monstroFoco.call(this);
  }
  // as etiquetas contam em segundos
  quanto(a, k, n) { const ate = a.rt?.b?.[k]; return ate ? Math.max(1, Math.ceil((ate - this.estado.t) / 1000)) + 's' : n * TEMPO.R / 1000 + 's'; }
  comoTurno(a) { return { ...a, selado: a.semAtaque, confuso: a.confusoAgora, cego: a.cegoAgora, lentidao: a.lento || 0 }; }
  mensagem(txt) { if (txt) HUD.aviso(ICONES.limpo ? ICONES.limpo(txt) : txt, 1800); }
  registrarLog(tipo, txt) {
    this.logCombate.push({ t: Math.round(this.estado.t / 1000), tipo, txt });
    if (this.logCombate.length > 60) this.logCombate.shift();
    if (this.logAberto) this.atualizarLogUi();
  }
  atualizarLogUi() {
    const s = this.estado.stats || {}, seg = Math.max(1, this.estado.t / 1000);
    this.ui.querySelector('[data-log-stats]').innerHTML = `<span>⚔ Dano: <b>${s.danoCausado || 0}</b> (${Math.round((s.danoCausado || 0) / seg)}/s)</span><span>💥 Crits: <b>${s.criticos || 0}</b></span><span>🛡 Mitig: <b>${s.danoAbsorvido || 0}</b></span><span>💚 Cura: <b>${s.curaTotal || 0}</b></span>`;
    const l = this.ui.querySelector('[data-log-lista]');
    l.innerHTML = this.logCombate.map((q) => `<div class="log-item ${q.tipo}"><small>${q.t}s</small> ${q.txt}</div>`).join('');
    l.scrollTop = l.scrollHeight;
  }
  pintarSlots() {
    const e = this.estado, j = this.eu;
    for (const b of this.slots) {
      const id = b.dataset.hab, h = REGRAS.HABILIDADES[id], falta = Math.max(0, (j.rt.rec[id] || 0) - e.t), rec = b.querySelector('.rec');
      const txt = falta > 0 ? String(Math.ceil(falta / 1000)) : '';
      if (rec && rec.textContent !== txt) rec.textContent = txt;
      b.classList.toggle('sem', !falta && j.energia < h.custo);
      b.classList.toggle('ativa', this.habSelecionada === id || j.rt.fila?.id === id);
    }
    if (this.slotPocao) {
      const falta = Math.max(0, j.rt.pocao - e.t), rec = this.slotPocao.querySelector('.rec');
      rec.textContent = falta > 0 ? String(Math.ceil(falta / 1000)) : '';
      this.slotPocao.querySelector('.custo').textContent = j.pocoes || 0;
      this.slotPocao.classList.toggle('sem', !(j.pocoes > 0) || j.energia < REGRAS.POCAO.custo || j.vida >= j.vidaMax);
    }
  }
  atualizarUi() {
    const e = this.estado, ui = this.ui, j = this.eu;
    if (!ui || !j || this.fechada) return;
    const mo = this.monstroFoco(), cfg = REGRAS.MONSTROS[mo.tipo], $ = (q) => ui.querySelector(q), pct = (a) => Math.max(0, 100 * a.vida / Math.max(1, a.vidaMax));
    const por = (el, html) => { if (el && el._h !== html) { el._h = html; el.innerHTML = html; } };
    por($('[data-n]'), `${cfg.chefe ? '☠ ' : cfg.minichefe ? '★ ' : ''}${mo.nome} <small>Nv ${mo.nivel}</small>`);
    $('[data-v="monstro"]').style.width = pct(mo) + '%';
    $('[data-hp="monstro"]').textContent = `${mo.vida}/${mo.vidaMax}`;
    const esc = $('[data-esc-box="monstro"]');
    esc.hidden = !(mo.escudo > 0 && mo.vida > 0);
    if (!esc.hidden) { $('[data-esc="monstro"]').style.width = Math.min(100, 200 * mo.escudo / mo.vidaMax) + '%'; $('[data-esc-txt="monstro"]').textContent = `🛡 ${mo.escudo}`; }
    por($('[data-pills="monstro"]'), this.statusPillsHtml(this.comoTurno(mo)));
    por($('[data-pills="jogador"]'), (j.escudo > 0 ? `<span class="st-pill buff">🛡 Escudo ${j.escudo}</span>` : '') + (j.combo >= 2 ? `<span class="st-pill buff">🔥 Combo x${j.combo}</span>` : '') + this.statusPillsHtml(this.comoTurno(j)));
    const cheias = Math.floor(j.energia), total = Math.max(j.energiaMax, cheias);
    $('[data-energia]').classList.toggle('cheia-de', total > 13);
    por($('[data-energia]'), Array.from({ length: total }, (_, i) => `<span class="${i < cheias ? 'cheia' : ''}"></span>`).join('') + `<em>⚡ ${cheias}/${j.energiaMax}</em>`);
    if (this.sala) por($('[data-grupo-vivo]'), this.grupoHtml());
    const g = $('[data-grupo-monstros]');
    g.hidden = this.monstrosIds.length < 2;
    if (!g.hidden) {
      por(g, this.monstrosIds.map((id, i) => { const m = e.atores[id]; return `<button type="button" class="mini-mon ${id === mo.id ? 'foco' : ''} ${m.vida <= 0 ? 'morto' : ''}" data-focar="${id}"><span>${i + 1}. ${m.nome}</span><i><b style="width:${Math.round(pct(m))}%"></b></i></button>`; }).join(''));
      g.querySelectorAll('[data-focar]').forEach((b) => { b.onclick = () => { if (e.atores[b.dataset.focar].vida > 0) this.atacar(b.dataset.focar); }; });
    }
    const COR = { rubro: '#ff7a66', aureo: '#ffe08a', anil: '#8cc4ff', violeta: '#cfa4ff' }, rr = REGRAS.resumoRes(mo.tipo), nome = (c) => REGRAS.INFO_MATIZ[c]?.nome || c;
    por($('[data-res]'), (mo.enfurecido && mo.furia ? `<span class="tag-elem furia">🔥 FÚRIA +${Math.round(mo.furia * 100)}%</span>` : '')
      + rr.fraquezas.map((f) => `<span class="tag-elem forte" title="Fraco contra ${nome(f.cor)}"><i style="color:${COR[f.cor]}">◆</i>▲${f.pct}%</span>`).join('')
      + rr.resistencias.map((f) => `<span class="tag-elem fraco" title="Resiste a ${nome(f.cor)}"><i style="color:${COR[f.cor]}">◆</i>▼${f.pct}%</span>`).join(''));
    const it = $('[data-intent]');
    it.hidden = !mo.golpeAvisado;
    if (mo.golpeAvisado) { it.classList.add('pronto'); it.textContent = `⚠ ${mo.golpeAvisado.nome}: saia da marca`; }
    const chefe = REGRAS.monstrosVivos(e).find((m) => m.mortal), sm = !e.fim && chefe && j.vida > 0 ? REGRAS.situacaoMortal(e, chefe, j) : null, av = $('[data-mortal]');
    av.hidden = !sm;
    if (sm) {
      av.classList.toggle('ok', sm.ok);
      por(av, `<b>☠ ${sm.nome}<i>${Math.max(0, Math.ceil(((chefe.mortal.vence - 1) * TEMPO.R - e.t) / 1000))} s</i></b><span>${sm.txt.replace('Termine a vez numa', 'Fique numa')}</span><em>${sm.ok ? '✔ Você sobrevive' : '✖ Você morre se não cumprir'}</em>`);
    }
    this.desenharPosicao(); this.desenharCostas();
    if (!$('[data-ficha-m]').hidden) por($('[data-ficha-m]'), this.fichaHtml(mo, cfg, rr, nome, COR));
    for (const id in this.escudos) this.escudos[id]?.setVisible(e.atores[id]?.escudo > 0 && e.atores[id].vida > 0 && !this.fora.has(id));
    for (const id of this.monstrosIds) this.aneisInimigos[id]?.setVisible(e.atores[id].vida > 0 && !this.marcasGigante[id] && !this.fora.has(id)).setStrokeStyle(id === mo.id ? 2.5 : 1.3, id === mo.id ? 0xff4444 : 0xd05858, id === mo.id ? 0.95 : 0.6);
    const vida = document.getElementById('hud-vida'), vt = document.getElementById('hud-vida-txt');
    if (vida) { vida.style.width = pct(j) + '%'; vt.textContent = `${j.vida} / ${j.vidaMax}`; }
    if (this.habSelecionada && this.realcesEm !== j.x + ',' + j.y) this.mostrarRealces();
    const s = this.sprites.jogador; if (s?.scene && !this.fora.has('jogador')) { const alfa = j.invisivel ? 0.45 : 1; if (s.alpha !== alfa && !this.tweens.isTweening(s)) s.setAlpha(alfa); }
    this.pintarSlots();
  }
  fichaHtml(mo, cfg, rr, nome, COR) {
    const mult = (mo.atrib?.multDano || 1) * (mo.enfurecido && mo.furia ? 1 + mo.furia : 1), alc = (a) => (a[0] === a[1] ? `${a[1]}` : `${a[0]}–${a[1]}`), L = [], forca = cfg.chefe || cfg.raid || cfg.mundial ? TEMPO.AJ.DANO_M_CHEFE : TEMPO.AJ.DANO_M;
    L.push(['Ataque', cfg.ataque.dano.map((v) => Math.round(v * mult * forca)).join('–') + ' de dano', `alcance ${alc(cfg.ataque.alcance)} · a cada ${TEMPO.AJ.CADENCIA_M / 1000} s`]);
    if (cfg.especial) L.push(['Especial', cfg.especial.nome + (cfg.especial.dano?.[1] ? ` (${cfg.especial.dano.map((v) => Math.round(v * mult)).join('–')})` : ''), `alcance ${alc(cfg.especial.alcance)}${cfg.especial.avisado ? ' · marca o chão antes' : ''}`]);
    if (mo.sozinho) L.push(['Sozinho', 'Luta com tudo', `+${Math.round((mo.sozinho.vida - 1) * 100)}% de vida e +${Math.round((mo.sozinho.dano - 1) * 100)}% de dano`, 'ruim larga']);
    if (cfg.mortal) L.push(['Golpe mortal', cfg.mortal.nome, REGRAS.RESUMO_MORTAL[cfg.mortal.tipo].replace('em 2 rodadas', `em ${2 * TEMPO.R / 1000} segundos`).replace('terminar a rodada', 'ficar').replace('terminar a vez', 'ficar'), 'ruim larga']);
    for (const f of rr.fraquezas) L.push(['Fraco contra', `<i style="color:${COR[f.cor]}">◆</i> ${nome(f.cor)}`, `${f.pct}% a mais`, 'bom']);
    for (const f of rr.resistencias) L.push(['Resiste a', `<i style="color:${COR[f.cor]}">◆</i> ${nome(f.cor)}`, `${f.pct}% a menos`, 'ruim']);
    L.push(['Persegue', `até ${TEMPO.limiteDe(cfg)} casas`, 'longe demais de casa, ele desiste e recupera a vida', 'larga']);
    return `<b>${mo.nome} · Nv ${mo.nivel}</b>` + L.map(([t, v, d, c]) => `<div class="${c || ''}"><small>${t}</small><span>${v}</span><em>${d}</em></div>`).join('');
  }

  // ---------- fim ----------
  // Devolve o herói ao mapa na hora: a pessoa já pode andar enquanto o servidor confere a luta
  soltarHeroi() {
    const w = this.mundo, j = this.eu, s = this.sprites.jogador, rota = j.rt.rota;
    this.tweens.killTweensOf([this.base.jogador, this.desl.jogador]);
    s.setAngle(0).setAlpha(1);
    w.pos = { x: j.x, y: j.y };
    w.fila = []; w.marcasCaminho.clear(true, true);
    w.proximoAlvo = rota?.length && j.vida > 0 ? rota[rota.length - 1] : null;
    const p = this.tela(j.x, j.y);
    w.andando = true;
    this.tweens.add({ targets: s, x: p.x, y: p.y + 6, duration: 90, onComplete: () => { if (w.sys.isActive() || w.jogador === s) w.darPasso(); } });
  }
  // Os monstros que sobraram voltam para casa, inteiros
  mandarEmbora() {
    for (const id of this.monstrosIds) {
      const gm = this.gmDe(id), s = this.sprites[id];
      gm.vivo = true;
      if (!s?.scene) continue; // já mudou de região
      this.tweens.killTweensOf([this.base[id], this.desl[id]]);
      this.pararMovimento(s, gm.rotulo, gm.aura);
      const c = gm.casa, p = this.tela(c.x, c.y), ms = 130 * Math.min(14, hexDist(gm.pos, c)) + 60;
      gm.pos = { ...c }; gm.alertado = false;
      s.setAngle(0).setVisible(true);
      if (Math.abs(p.x - s.x) > 1) virarMonstro(s, p.x > s.x);
      this.tweens.add({ targets: s, x: p.x, y: p.y + 4, alpha: 1, duration: ms, onComplete: () => s.scene && s.setDepth(prof(c.x, c.y) + 0.3) });
      gm.rotulo?.setPosition(s.x, s.y - alturaMonstro(gm.tipo) - 8);
      for (const [o, y] of [[gm.rotulo, p.y - alturaMonstro(gm.tipo) - 4], [gm.aura, p.y + 4]]) if (o?.scene) { o.setVisible(true); this.tweens.add({ targets: o, x: p.x, y, duration: ms }); }
      if (gm.aura) gm.aura.setDepth(prof(c.x, c.y) - 0.1);
      gm.marca?.por(p.x, p.y, prof(c.x, c.y));
    }
  }
  fechar() {
    if (this.fechada) return;
    this.fechada = true;
    this.canal?.fechar();
    document.getElementById('hud-party')?.classList.remove('em-luta');
    if (this.sala && this.mundo.sys.isActive()) for (const a of TEMPO.herois(this.estado)) if (this.sprites[a.uid]) this.soltarAliado(a.uid);
    this.input.keyboard?.off('keydown', this.aoTeclar);
    this.limparAvisos();
    this.chaoRelogio?.remove?.(); this.chaoRelogio = null;
    for (const o of [...this.chaoVis.values(), ...this.runasVis, ...Object.values(this.escudos), ...Object.values(this.aneisInimigos), this.camadaChao, this.camadaCostas, this.barras, this.enche, this.posicaoG]) if (o?.scene) { this.tweens.killTweensOf(o); o.destroy(); }
    this.mundo.meuNome?.setVisible(true);
    this.realces.clear(true, true); this.realces.destroy();
    for (const b of [...this.slots, this.slotPocao]) if (b) { b.classList.remove('sem', 'ativa'); const r = b.querySelector('.rec'); if (r) r.textContent = ''; }
    document.getElementById('botoes')?.classList.remove('em-luta');
    for (const o of this.ui.children) o.hidden = true; // a janela só fica se for preciso perguntar algo
  }
}
Object.setPrototypeOf(LutaViva.prototype, CenaCombate.prototype);

// ---------- no mapa ----------
Object.assign(CenaMundo.prototype, {
  lutaVivaVale(m) { return LUTA_VIVA.ligada && !!m; },
  // quem do grupo está perto deste monstro: a luta abre para todos eles
  grupoPerto(m) {
    const L = this.rede?.partyLista?.().filter((q) => q.zona === this.zona && !q.ausente) || [];
    const raid = REGRAS.MONSTROS[m.tipo]?.raid && !REGRAS.MONSTROS[m.tipo]?.mundial;
    return raid || L.some((q) => { const o = this.outros.get(q.id); return o && hexDist(o.pos, m.pos) <= LUTA_VIVA.JUNTO; }) ? L.map((q) => q.id) : [];
  },
  // alguém do grupo começou uma luta: guarda qual é, para entrar nela ao chegar perto ou ao tocar no monstro
  chamadoVivo(ev) {
    (this.lutasDoGrupo ||= new Map()).set(ev.salaId, { sala: ev.salaId, zona: ev.zona, semente: ev.sementeDungeon || 0, monstros: ev.monstros || [], nome: ev.nome });
    if (this.emCombate || ev.zona !== this.zona) return;
    const m = this.monstros?.find((o) => o.indice === ev.monstros?.[0]);
    if (m && !this.lutaAbertaCom(m)) return;
    if (m) this.mostrarAviso(`⚔ ${ev.nome} está lutando com ${REGRAS.MONSTROS[m.tipo].nome}. Chegue perto para entrar.`);
  },
  lutaAbertaCom(m) {
    for (const l of this.lutasDoGrupo?.values() || []) if (l.zona === this.zona && l.semente === (this.sementeDungeon || 0) && l.monstros.includes(m.indice)) return l;
    return null;
  },
  // A cada passo: monstro que percebeu você, ou o que você escolheu e já está perto
  vigiarLutas() {
    if (this.emCombate || this.iniciandoCombate || this.finalizandoCombate || this.atravessando || !this.monstros || !LUTA_VIVA.ligada || !this.lutaVivaVale(this.monstros[0])) return;
    const alvo = this.alvoCombate, casa = this.pos.x + ',' + this.pos.y;
    if (this.lutasDoGrupo?.size && !(this.time.now < (this.vigiaGrupoEm || 0))) {
      this.vigiaGrupoEm = this.time.now + 300;
      const forte = REGRAS.vidaAtual(this.personagem, Date.now()) >= REGRAS.atributos(this.personagem).vidaMax * 0.3; // quase sem vida, só entra se tocar no monstro
      if (forte) for (const m of this.monstros) if (m.vivo && hexDist(m.pos, this.pos) <= LUTA_VIVA.PERTO && this.lutaAbertaCom(m)) { this.iniciarLutaViva(m, alvo === m); return; }
    }
    if (alvo?.vivo && hexDist(alvo.pos, this.pos) <= LUTA_VIVA.PERTO) { this.iniciarLutaViva(alvo, true); return; }
    if (this.time.now < (this.vigiaEm || 0) || this.time.now < (this.imuneAggroAte || 0) || this.minerando || this.abrindoBau) return;
    this.vigiaEm = this.time.now + 150;
    for (const m of this.monstros) {
      if (!m.vivo || !m.sprite?.scene || m.recusadoAte > this.time.now) continue;
      const d = hexDist(m.pos, this.pos), raio = d <= 5 ? LUTA_VIVA.raio(this, m) : 0;
      if (!raio || d > raio || (m.semCaminho === casa)) continue;
      const cam = acharCaminho(this.mapa, m.pos, this.pos);
      if (!cam || cam.length > raio + 3) { m.semCaminho = casa; continue; }
      const al = this.add.text(m.sprite.x, m.sprite.y - alturaMonstro(m.tipo) - 18, '!', { fontFamily: '"Jersey 15", system-ui, sans-serif', fontSize: '26px', color: '#ff5a4a', stroke: '#111', strokeThickness: 5 }).setOrigin(0.5, 1).setDepth(51000).setResolution(2);
      this.tweens.add({ targets: al, y: al.y - 16, alpha: 0, duration: 800, onComplete: () => al.destroy() });
      this.iniciarLutaViva(m, false);
      return;
    }
  },
  // Pede a luta ao servidor sem parar de andar. Quando a resposta chega, o relógio começa de onde cada um estiver.
  async iniciarLutaViva(m, atacar) {
    if (this.emCombate || this.iniciandoCombate || this.finalizandoCombate || this.atravessando || !m?.vivo || document.getElementById('px-troca')) return;
    const mundial = !!REGRAS.MONSTROS[m.tipo]?.mundial;
    const aberta = this.lutaAbertaCom(m), destinos = aberta ? [] : this.grupoPerto(m);
    if (!mundial && REGRAS.MONSTROS[m.tipo]?.raid && !aberta && destinos.length < 2) { this.alvoCombate = null; this.marcarAlvo(null); this.lutaRecusada(m); this.mostrarAviso('Raid de campo · reúna 3 ou 4 jogadores nesta região.'); return; }
    this.iniciandoCombate = true; this.chamandoLuta = m;
    const chefe = !!REGRAS.MONSTROS[m.tipo]?.chefe;
    const extras = mundial ? [] : this.monstros.filter((o) => o !== m && o.vivo && !REGRAS.MONSTROS[o.tipo]?.raid && hexDist(o.pos, m.pos) <= 3 && (chefe || !REGRAS.MONSTROS[o.tipo]?.chefe)).sort((a, b) => hexDist(a.pos, m.pos) - hexDist(b.pos, m.pos)).slice(0, 2);
    let grupo = [m, ...extras], r, sala = null;
    try {
      if (this.salvandoBarra) await this.salvandoBarra;
      const batalha = { monstro: m.indice, monstros: grupo.map((x) => x.indice), centro: { ...m.pos }, zona: this.zona, sementeDungeon: this.sementeDungeon || 0, faixaTier: this.faixaDungeon || 0, mapaV: DUNGEON_V };
      if (aberta || destinos.length) {
        const saiu = performance.now(), inicio = { x: this.pos.x, y: this.pos.y, ms: grupo.map((g) => [g.pos.x, g.pos.y]) }, pedir = (d) => SOCIAL.pedir(this, d, 'lutaViva');
        const q = await pedir(aberta ? { op: 'entrar', sala: aberta.sala, inicio } : { op: 'abrir', batalha, destinos, inicio });
        if (aberta && (q.erro || q.fim)) { // já tinha acabado
          this.lutasDoGrupo.delete(aberta.sala);
          if (!/luta acabou/i.test(q.erro || 'luta acabou')) this.mostrarAviso(q.erro);
          if (atacar) this.alvoCombate = m;
          return;
        }
        r = q.erro ? q : { resposta: { ...q, semente: q.semente } };
        if (!q.erro && this.sys?.isActive()) {
          sala = new SalaViva({ resposta: q, ida: performance.now() - saiu, uid: this.personagem.id, mapa: this.mapa, pedir });
          if (q.nova) this.rede.convidarCombateParty({ salaId: q.sala, zona: this.zona, sementeDungeon: this.sementeDungeon || 0, monstroIdx: m.indice, monstros: q.indices, viva: 1 });
        }
      } else r = await SERVIDOR.acao(this, 'iniciarCombate', { vivo: true, ...batalha });
    } finally { this.iniciandoCombate = false; this.chamandoLuta = null; }
    if (!this.sys || !this.sys.isActive() || this.atravessando) return;
    if (!r || r.erro) { this.alvoCombate = null; this.marcarAlvo(null); this.monstroNaoVeio(m, r); return; }
    // o servidor pode deixar de fora quem ainda não voltou
    if (r.resposta.indices) grupo = r.resposta.indices.map((i) => this.monstros.find((o) => o.indice === i)).filter(Boolean);
    this.comecarLutaViva(grupo, r.resposta, atacar || this.alvoCombate === m, { sala });
  },
  comecarLutaViva(grupo, resposta, atacar, mais = {}) {
    const destino = this.proximoAlvo || this.fila[this.fila.length - 1] || null, alvo = this.alvoCombate;
    this.sementeLuta = resposta.semente;
    this.emCombate = true;
    this.fila = []; this.proximoAlvo = null; this.andando = false; this.pararPendente = false; this.alvoCombate = null; this.alvoInteracao = null;
    this.tweens.killTweensOf(this.jogador);
    this.marcasCaminho.clear(true, true);
    this.marcarAlvo(null);
    document.querySelectorAll('.painel-lateral, .modal-detalhe-item:not(.outro-lugar)').forEach((p) => p.remove());
    for (const id of ['convite-combate', 'convite-dungeon', 'modal-prologo', 'modal-natal', 'ui-combate']) document.getElementById(id)?.remove();
    HUD.fecharMapa();
    this.luta = new LutaViva({ mundo: this, grupo, resposta, ...mais });
    this.events.once('shutdown', () => { this.luta?.fechar(); this.luta = null; });
    if (atacar && (!alvo || grupo.includes(alvo))) this.luta.atacar((alvo && alvo.idM) || this.luta.monstrosIds[0]);
    else if (destino) this.luta.andarAte(destino);
    // quem está parado não revida sozinho: senão daria para deixar o personagem caçando sem ninguém jogando
    else if (mais.sala && !resposta.nova) this.luta.mensagem('Você entrou na luta do grupo. Toque no monstro para atacar.');
    else this.luta.mensagem(`${REGRAS.MONSTROS[grupo[0].tipo].nome} viu você. Toque nele para lutar ou saia de perto.`);
    return this.luta;
  },
  // último recurso: tira a luta da tela e devolve o controle do personagem
  largarLutaViva(luta) {
    try { luta.fechar(); } catch (_) { luta.fechada = true; }
    luta.ui?.remove();
    this.luta = null; this.emCombate = this.finalizandoCombate = this.andando = false; this.fila = [];
    this.jogador?.setAngle(0).setAlpha(1);
  },
  async terminarLutaViva(luta) {
    const sala = luta.sala, fim = sala ? sala.fim.resultado.fim : luta.estado.fim, lista = luta.grupo, daqui = this.monstros, espera = (ms) => new Promise((ok) => this.time.delayedCall(ms, ok));
    luta.jogadas.push({ t: luta.estado.t / TEMPO.TICK, a: 'z', viu: { r: TEMPO.resumo(luta.estado), ...(luta.erro ? { erro: luta.erro } : {}) } });
    luta.atualizarUi();
    this.finalizandoCombate = true;
    this.alvoCombate = null;
    let animou;
    if (fim === 'derrota') {
      this.teclas?.clear();
      const s = this.jogador;
      luta.fora.add('jogador');
      this.tweens.killTweensOf(luta.desl.jogador);
      animou = Promise.all([luta.tween({ targets: s, alpha: 0.2, angle: 80, duration: 500 }), espera(1100)]);
      luta.mandarEmbora();
    } else { // já dá para andar enquanto o servidor confere a luta
      if (luta.fora.has('jogador')) { this.tweens.killTweensOf(this.jogador); luta.fora.delete('jogador'); }
      luta.soltarHeroi();
      this.emCombate = false;
      animou = espera(450); // o último golpe ainda está na tela
      if (fim !== 'vitoria') { luta.mandarEmbora(); this.mostrarAviso(sala?.fim.resultado.parado ? 'O grupo venceu, mas só ganha prêmio quem ataca ou usa uma habilidade.' : sala?.sair ? 'Você saiu da luta do grupo.' : 'Longe demais de casa: o monstro desistiu e recuperou toda a vida.', 3200); }
    }
    this.luta = null;
    this.aplicarImunidadeAggro(fim === 'vitoria' ? 2500 : 4000);
    if (sala) this.lutasDoGrupo?.delete(sala.id);
    const envio = sala ? Promise.resolve({ resposta: sala.fim.resultado }) : SERVIDOR.finalizarLuta(this, luta.jogadas, 4);
    await animou;
    luta.fechar();
    let r = await envio;
    while (fim === 'vitoria' && r?.tentar && !SERVIDOR.perdeuPosse && await luta.perguntarGravar()) r = await SERVIDOR.finalizarLuta(this, luta.jogadas, 4);
    luta.ui.remove();
    this.finalizandoCombate = false;
    if (this.monstros === daqui && fim === 'vitoria' && r?.resposta?.fim !== 'vitoria') luta.mandarEmbora(); // o prêmio não saiu: eles não contam como vencidos
    if (fim === 'derrota') this.emCombate = false;
    this.concluirLuta(lista, { fim, ranking: sala?.fim.ranking || null }, r, daqui);
    if (fim === 'derrota' && this.jogador?.scene) this.jogador.setAngle(0).setAlpha(1);
  },
});
