/* Meu Caixa: espaço "Juntos" (o caderno compartilhado, guardado na nuvem).
   Aqui fica só a conversa com o banco e o cache de leitura; as telas estão em app.js.
   Escrever exige internet; ler funciona offline com a última cópia guardada. */
(function (root) {
  'use strict';
  const N = root.Nuvem;
  const CACHE = 'mc_juntos_cache';
  const TAB = { lancamentos: 'j_lancamentos', fixos: 'j_fixos', excecoes: 'j_excecoes' };
  const st = { espaco: null, espacoId: null, membros: [], convites: [], linhas: { lancamentos: [], fixos: [], excecoes: [] }, config: {}, offline: null };

  const zerar = () => { st.espaco = null; st.membros = []; st.convites = []; st.linhas = { lancamentos: [], fixos: [], excecoes: [] }; st.config = {}; st.offline = null; };
  const nomeDe = (uid) => { const m = st.membros.find((x) => x.user_id === uid); return m ? (m.nome || 'Membro') : 'Membro'; };
  const montar = (r) => Object.assign({}, r.dados, { id: r.id, autorId: r.autor_id, autorNome: nomeDe(r.autor_id) });
  const pronto = () => !!(N.logado() && st.espaco);

  function guardarCache() {
    try { localStorage.setItem(CACHE, JSON.stringify({ usuario: N.meuId(), em: Date.now(), espaco: st.espaco, membros: st.membros, convites: st.convites, linhas: st.linhas, config: st.config })); } catch (e) { /* sem espaço: tudo bem */ }
  }
  function lerCache() {
    try {
      const c = JSON.parse(localStorage.getItem(CACHE) || 'null');
      if (!c || c.usuario !== N.meuId() || !c.espaco) return false;
      st.espaco = c.espaco; st.espacoId = c.espaco.id; st.membros = c.membros || []; st.convites = c.convites || []; st.linhas = c.linhas; st.config = c.config || {}; st.offline = c.em;
      return true;
    } catch (e) { return false; }
  }

  let passo = 'início';
  async function carregar() {
    if (!N.logado()) { zerar(); return st; }
    try {
      passo = 'convites';
      await N.rpc('aceitar_convites');
      passo = 'espaço';
      const esp = await N.ler('caixinhas', 'select=*&order=criado_em');
      if (!esp.length) { zerar(); guardarCache(); return st; }
      const atual = esp.find((e) => e.id === st.espacoId) || esp[0];
      const f = 'caixinha_id=eq.' + atual.id;
      passo = 'dados';
      const [membros, convites, lanc, fix, exc, cfg] = await Promise.all([
        N.ler('membros', 'select=*&' + f), N.ler('convites', 'select=*&' + f),
        N.lerTudo(TAB.lancamentos, f), N.lerTudo(TAB.fixos, f), N.lerTudo(TAB.excecoes, f), N.ler('j_config', 'select=*&' + f),
      ]);
      st.espaco = atual; st.espacoId = atual.id; st.membros = membros; st.convites = convites;
      st.linhas = { lancamentos: lanc, fixos: fix, excecoes: exc };
      st.config = {}; cfg.forEach((c) => { st.config[c.chave] = c.valor; });
      st.offline = null; guardarCache(); passo = 'pronto';
    } catch (e) {
      if (e.offline && lerCache()) return st; // sem internet: mostra a última cópia
      throw e;
    }
    return st;
  }

  const exigirOnline = () => { if (st.offline) { const e = new Error('Sem internet: para lançar no Juntos, volte a ficar online.'); e.offline = true; throw e; } if (!st.espaco) throw new Error('Entre no Juntos primeiro.'); };

  const listar = (nome) => st.linhas[nome].map(montar);
  async function salvar(nome, obj) {
    exigirOnline();
    const { id, autorId, autorNome, ...dados } = obj;
    await N.gravar(TAB[nome], { id: obj.id, caixinha_id: st.espaco.id, dados });
    const ls = st.linhas[nome]; const i = ls.findIndex((r) => r.id === obj.id);
    const linha = { id: obj.id, caixinha_id: st.espaco.id, autor_id: i >= 0 ? ls[i].autor_id : N.meuId(), dados };
    if (i >= 0) ls[i] = linha; else ls.push(linha);
    guardarCache();
    return obj;
  }
  async function excluir(nome, id) {
    exigirOnline();
    await N.apagar(TAB[nome], 'id=eq.' + encodeURIComponent(id) + '&caixinha_id=eq.' + st.espaco.id);
    st.linhas[nome] = st.linhas[nome].filter((r) => r.id !== id);
    guardarCache();
  }

  const lerConfig = () => Object.assign({}, st.config);
  async function salvarConfig(chave, valor) {
    exigirOnline();
    await N.gravar('j_config', { caixinha_id: st.espaco.id, chave, valor });
    st.config[chave] = valor; guardarCache();
  }

  // espaço, pessoas e meta
  async function criar(nome, meta, data) {
    const id = await N.rpc('criar_caixinha', { p_nome: nome, p_meta: meta, p_data: data });
    st.espacoId = id; await carregar();
    await salvarConfig('saldoDefinido', true);
  }
  async function editar(campos) { exigirOnline(); await N.mudar('caixinhas', 'id=eq.' + st.espaco.id, campos); Object.assign(st.espaco, campos); guardarCache(); }
  async function convidar(email) { exigirOnline(); const r = await N.criar('convites', { caixinha_id: st.espaco.id, email: email.trim().toLowerCase() }); st.convites.push(r[0]); guardarCache(); }
  async function apagarConvite(id) { exigirOnline(); await N.apagar('convites', 'id=eq.' + id); st.convites = st.convites.filter((c) => c.id !== id); guardarCache(); }
  async function renomear(nome) { exigirOnline(); await N.mudar('membros', 'caixinha_id=eq.' + st.espaco.id + '&user_id=eq.' + N.meuId(), { nome }); const m = st.membros.find((x) => x.user_id === N.meuId()); if (m) m.nome = nome; guardarCache(); }
  // ---- proteção: lixeira (30 dias, guardada pelo banco) e cópia em arquivo ----
  async function lixeira() {
    exigirOnline();
    return N.ler('j_lixeira', 'select=*&caixinha_id=eq.' + st.espaco.id + '&order=apagado_em.desc&limit=300');
  }
  async function restaurarItem(lid) { exigirOnline(); await N.rpc('restaurar_lixeira', { p_lid: lid }); await carregar(); }
  // cópia de tudo do Juntos, lida agora da nuvem
  async function copia() {
    exigirOnline();
    await carregar();
    const itens = [];
    Object.keys(TAB).forEach((nome) => st.linhas[nome].forEach((r) => itens.push({ tabela: TAB[nome], id: r.id, autor_id: r.autor_id, dados: r.dados })));
    return JSON.stringify({ app: 'meu-caixa', tipo: 'juntos-copia', versao: 1, espaco: st.espaco.nome, exportadoEm: new Date().toISOString(),
      membros: st.membros.map((m) => ({ user_id: m.user_id, nome: m.nome })), config: st.config, itens });
  }
  function lerCopia(texto) {
    let d;
    try { d = JSON.parse(texto); } catch (e) { throw new Error('Este arquivo não é uma cópia do Juntos.'); }
    if (!d || d.app !== 'meu-caixa' || d.tipo !== 'juntos-copia' || !Array.isArray(d.itens)) throw new Error('Este arquivo não é uma cópia do Juntos (pode ser um arquivo do Privado).');
    return d;
  }
  // recupera o que falta; o que já existe fica como está (nunca sobrescreve)
  async function restaurarCopia(d) {
    exigirOnline();
    let criados = 0;
    for (let i = 0; i < d.itens.length; i += 500) criados += await N.rpc('restaurar_copia', { p_caixinha: st.espaco.id, p_itens: d.itens.slice(i, i + 500) });
    await carregar();
    return criados;
  }

  function sair() { N.sair(); zerar(); try { localStorage.removeItem(CACHE); } catch (e) {} }

  root.Juntos = { lixeira, restaurarItem, copia, lerCopia, restaurarCopia, TAB, passo: () => passo, st, pronto, carregar, listar, salvar, excluir, lerConfig, salvarConfig, criar, editar, convidar, apagarConvite, renomear, nomeDe, sair };
})(typeof window !== 'undefined' ? window : globalThis);
