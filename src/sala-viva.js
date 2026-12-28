/*!
 * © 2026 KROMATIKE. Todos os direitos reservados (Leis 9.609/98 e 9.610/98).
 * Código, textos, regras e arte não podem ser copiados, redistribuídos nem usados para treinar, ajustar ou alimentar modelos de IA,
 * nem para mineração de texto e dados, sem autorização escrita do titular. Uso pelo titular e por ferramentas que ele autorizar: permitido.
 * All rights reserved. No AI training, no text and data mining, no copying without written permission. The rights holder expressly
 * reserves these rights, including under art. 4(3) of EU Directive 2019/790. Use by the owner and tools the owner authorizes is permitted.
 */
// KROMATIKE — a luta do grupo em tempo real, no lado de cada aparelho.
// Todos têm o mesmo começo e a mesma lista de ordens (src/tempo-real.js), então cada um refaz a mesma luta sozinho. O servidor só carimba e repassa ordens.
// O que eu mando vale na minha tela na hora. A ordem de um aliado chega com um pequeno atraso: a luta volta àquele instante e é refeita até agora, sem ninguém notar.
class SalaViva {
  // o: { resposta: o que o servidor devolveu ao abrir ou entrar, ida: ms que a resposta levou, uid, mapa, pedir(dados) → resposta ou { erro } }
  constructor({ resposta: r, ida = 200, uid, mapa, pedir, relogio = () => performance.now() }) {
    Object.assign(this, { id: r.sala, uid, pedir, relogio, casas: TEMPO.grade(mapa), e0: r.e0, t0: r.t0, membros: r.membros, quem: r.quem });
    this.certas = []; this.longe = new Map(); this.n = 0; // ordens que o servidor já carimbou, sem buraco no meio
    this.minhas = []; this.i = r.i || 0; // as minhas que ele ainda não confirmou
    this.vistos = []; this.zero = this.alvoZero = null; this.ida = Infinity;
    this.enviouEm = -1e9; this.ouviuEm = relogio(); this.erros = 0; this.fim = null; this.pediuFim = 0; this.sair = false;
    this.acertar(r, ida);
    this.receber(r);
    this.recomecar();
  }

  // ---------- relógio ----------
  // A luta corre no relógio do servidor. A melhor medida é a da resposta mais rápida; a diferença entra aos poucos, para o tempo nunca dar um pulo.
  acertar(r, ida) {
    if (!(ida <= this.ida * 1.15 + 5)) { this.ida *= 1.02; return; }
    this.ida = Math.min(ida, this.ida * 1.02);
    this.alvoZero = this.relogio() - (r.agora - r.t0 + ida / 2);
    if (this.zero == null || Math.abs(this.zero - this.alvoZero) > 1500) this.zero = this.alvoZero;
  }
  agora() {
    const r = this.relogio(), passou = Math.max(0, r - (this.olhou || r)), d = this.alvoZero - this.zero;
    this.olhou = r;
    if (d) this.zero += Math.sign(d) * Math.min(Math.abs(d), passou * 0.1);
    return r - this.zero;
  }

  // ---------- a luta ----------
  copia(e) { const { casas, ...resto } = e; return { ...structuredClone(resto), casas }; }
  recomecar() { this.firme = TEMPO.abrir(this.e0, this.casas); this.firmeN = 0; this.sujo = true; }
  // Leva para a frente o ponto que não muda mais: tudo antes dele já chegou de todo mundo
  firmar(agora) {
    let ate = agora - TEMPO.AJ.ATRASO - 500;
    for (const q of this.minhas) ate = Math.min(ate, (q.t - 1) * TEMPO.TICK);
    ate = Math.floor(ate / TEMPO.TICK) * TEMPO.TICK;
    if (ate - this.firme.t < 1000 || this.firme.fim) return;
    const L = this.certas.filter((q) => !q.firme && q.t * TEMPO.TICK <= ate).sort(TEMPO.emOrdem);
    TEMPO.rodar(this.firme, L, ate);
    for (const q of L) q.firme = true;
    if (L.some((q) => !q.feita)) this.sujo = true; // o aparelho dormiu: estas ainda não passaram pela tela, então a luta da tela recomeça daqui
  }
  // Devolve o que mostrar: [{ t, de, evs }], com o meu herói sempre chamado de "jogador"
  avancar(agora) {
    this.firmar(agora);
    const antes = this.e?.t || 0;
    let grupos;
    if (this.sujo) {
      this.sujo = false; this.refez = true;
      this.e = this.copia(this.firme);
      const L = [...this.certas.filter((q) => !q.firme), ...this.minhas].sort(TEMPO.emOrdem);
      grupos = TEMPO.rodar(this.e, L, Math.max(agora, antes));
      for (const q of L) q.feita = q.t * TEMPO.TICK <= this.e.t;
      grupos = this.soNovos(grupos, antes);
    } else {
      const L = [...this.certas, ...this.minhas].filter((q) => !q.feita && !q.firme).sort(TEMPO.emOrdem);
      grupos = TEMPO.rodar(this.e, L, agora);
      for (const q of L) q.feita = q.t * TEMPO.TICK <= this.e.t;
      this.anotar(grupos);
    }
    return grupos.map((g) => this.meu(g));
  }
  // ao refazer, o que já apareceu na tela não aparece de novo
  marca(v) { return v.tipo + '|' + (v.ator ?? '') + '|' + (v.alvo ?? '') + '|' + (v.hab ?? v.texto ?? ''); }
  anotar(grupos) {
    for (const g of grupos) for (const v of g.evs) if (v.tipo !== 'mover') this.vistos.push({ k: this.marca(v), t: g.t });
    if (this.vistos.length > 400) this.vistos.splice(0, this.vistos.length - 300);
  }
  soNovos(grupos, antes) {
    const velhos = this.vistos, novos = [];
    this.vistos = velhos.filter((q) => q.t <= this.firme.t);
    this.anotar(grupos);
    const sobra = velhos.filter((q) => q.t > this.firme.t - 700);
    for (const g of grupos) {
      if (g.t > antes) { novos.push(g); continue; }
      const evs = g.evs.filter((v) => {
        if (v.tipo === 'mover') return false; // a posição se acerta sozinha
        const k = this.marca(v), i = sobra.findIndex((q) => q.k === k && Math.abs(q.t - g.t) <= 700);
        if (i >= 0) { sobra.splice(i, 1); return false; }
        return g.t > antes - 1500;
      });
      if (evs.length) novos.push({ ...g, evs });
    }
    return novos;
  }
  meu(g) {
    return { ...g, evs: g.evs.map((v) => { const o = { ...v }; for (const k of ['ator', 'alvo', 'a', 'b']) if (o[k] === this.uid) o[k] = 'jogador'; return o; }) };
  }
  // A luta como a tela gosta: eu sou "jogador" e cada aliado fica no código dele. É só um jeito de olhar: a luta de verdade não é tocada.
  vista() {
    const e = this.e, atores = {};
    for (const a of Object.values(e.atores)) atores[a.uid ? (a.uid === this.uid ? 'jogador' : a.uid) : a.id] = a;
    return { ...e, atores };
  }

  // ---------- ordens ----------
  ordenar(q) {
    const o = { ...q, t: this.e.t / TEMPO.TICK, i: ++this.i, u: this.uid, feita: true };
    const r = TEMPO.entrada(this.e, this.uid, o);
    if (r.erro) { this.i--; return r; }
    this.minhas.push(o);
    this.anotar(r.eventos || []);
    return { ...r, eventos: (r.eventos || []).map((g) => this.meu(g)) };
  }
  // o que chegou do servidor, por resposta ou por aviso
  receber(r) {
    if (r.fim) { this.precisaLer = !('resultado' in r); if (r.resultado) this.fim = r; return; }
    if (r.membros) this.membros = r.membros;
    for (const q of r.jog || []) if (q.n > this.n && !q.falta) this.longe.set(q.n, q);
    while (this.longe.has(this.n + 1)) {
      const q = this.longe.get(++this.n);
      this.longe.delete(this.n);
      q.u = this.quem[q.u]; // vem só o lugar dele na lista de convidados
      const k = q.u === this.uid && q.i ? this.minhas.findIndex((o) => o.i === q.i) : -1;
      if (k >= 0) {
        const [o] = this.minhas.splice(k, 1);
        q.feita = o.feita;
        if (o.t !== q.t || this.certas.some((c) => c.t === q.t)) this.sujo = true;
      } else if (this.e && q.t * TEMPO.TICK < this.e.t) this.sujo = true;
      this.certas.push(q);
      if (this.firme && q.t * TEMPO.TICK <= this.firme.t) { this.certas.forEach((c) => { c.firme = false; }); this.recomecar(); } // chegou tarde demais: refaz do começo
    }
    if (r.n > this.n) this.precisaLer = true; // faltou uma no caminho
  }

  // ---------- conversa com o servidor ----------
  // Chamado a cada quadro. "direto": os avisos do servidor estão chegando sozinhos, então quase não é preciso perguntar.
  conversar(direto) {
    if (this.ocupado || this.fim) return;
    const r = this.relogio(), parado = r - this.enviouEm, acabou = this.e.fim;
    if (parado < 250 || (this.erros && parado < Math.min(6000, 500 * 2 ** this.erros))) return;
    let op = null;
    if (this.sair) op = 'sair';
    else if (acabou && !this.minhas.some((q) => !q.enviada)) { // quem está mais acima na lista pergunta primeiro
      const vez = Math.max(0, Object.keys(this.membros).sort().indexOf(this.uid));
      this.viuFim ||= r;
      if (this.precisaLer || r - this.viuFim > 120 + vez * 400) op = 'fim';
    } else {
      this.viuFim = 0;
      if (this.minhas.some((q) => !q.enviada || r - q.enviada > 2500)) op = 'jogar';
      else if (this.precisaLer || r - this.ouviuEm > (direto ? 6000 : 1200)) op = 'ler';
    }
    if (op) this.falar(op);
  }
  async falar(op) {
    this.ocupado = true;
    const saiu = this.enviouEm = this.relogio(), d = { op, sala: this.id, desde: this.n, m: Object.keys(this.membros).length };
    // conta como a luta terminou aqui: se não bater com a conta do servidor, ele anota para a gente achar a causa
    if (this.e.fim && !this.minhas.length) d.viu = { n: this.n, r: TEMPO.resumo(this.e) };
    if (this.erro) (d.viu ||= {}).erro = this.erro;
    if (op === 'jogar') d.jogadas = this.minhas.slice(0, 60).map(({ u, feita, enviada, ...q }) => q);
    const levadas = op === 'jogar' ? this.minhas.slice(0, 60) : [];
    for (const q of levadas) q.enviada = saiu;
    if (op === 'ler') this.precisaLer = false;
    let r;
    try { r = await this.pedir(d); } catch (_) { r = { erro: 'Falha de conexão.' }; }
    this.ocupado = false;
    const voltou = this.relogio();
    if (!r || r.erro) {
      this.erros = Math.min(6, this.erros + 1);
      for (const q of levadas) q.enviada = 0;
      if (/luta acabou|não está nesta luta|outro lugar/i.test(r?.erro || '')) this.fim = { fim: 'abandono', resultado: { fim: 'abandono' } };
      return;
    }
    this.erros = 0; this.ouviuEm = voltou;
    this.acertar(r, voltou - saiu);
    this.receber(r);
    // o que ele não aceitou nem devolveu não vai chegar mais
    if (op === 'jogar' && levadas.some((q) => this.minhas.includes(q))) { this.minhas = this.minhas.filter((q) => !levadas.includes(q)); this.sujo = true; }
  }
  aviso(n) { this.ouviuEm = this.relogio(); this.receber(n); }
}
