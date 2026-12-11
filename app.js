/* Meu Caixa — telas. Depende de Logic (logic.js) e DB (db.js). */
(function () {
  const L = Logic;
  const hoje0 = new Date();
  const estado = {
    ano: hoje0.getFullYear(),
    mes: hoje0.getMonth() + 1,
    lancs: [], fixos: [], excecoes: [],
    filtroTipo: null, soPendentes: false,
    tela: 'mes', // 'mes' | 'previsao' | 'juros' | 'meta'
    espaco: 'privado', // 'privado' | 'juntos'
    juntosErro: '', juntosMsg: '',
    juros: { inicial: '1000,00', aporte: '200,00', taxa: '10', taxaPor: 'ano', prazo: '10', prazoEm: 'anos' },
    jurosCarregado: false,
    cfg: { saldoInicial: 0, saldoDefinido: false },
    persistente: true,
  };

  // helper para criar elementos (usa textContent: nada de HTML injetado)
  function h(tag, props, ...filhos) {
    const el = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => {
      if (k === 'class') el.className = v;
      else if (k === 'onclick') {
        // trava contra toque duplo: enquanto a ação (que espera o banco ou a nuvem) não termina, novos toques são ignorados
        el.addEventListener('click', (ev) => {
          if (el.dataset.ocupado) { ev.preventDefault(); ev.stopPropagation(); return; }
          const r = v(ev);
          if (r && typeof r.then === 'function') {
            el.dataset.ocupado = '1'; el.setAttribute('aria-busy', 'true');
            const fim = () => { delete el.dataset.ocupado; el.removeAttribute('aria-busy'); };
            r.then(fim, fim);
          }
        });
      } else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
    });
    filhos.flat().forEach((f) => {
      if (f == null || f === false) return;
      el.append(f.nodeType ? f : document.createTextNode(f));
    });
    return el;
  }

  const classeSinal = (c) => (c < 0 ? 'neg' : '');
  const excId = (fixoId, mes) => fixoId + '|' + mes;
  const excDe = (fixoId, mes) =>
    estado.excecoes.find((e) => e.id === excId(fixoId, mes)) || { id: excId(fixoId, mes), fixoId, mes };

  // Lançamentos avulsos + ocorrências dos fixos. Expande até o mês mais distante que importa:
  // o mês exibido, o mês de hoje, ou o último mês com fixo já marcado como pago.
  function todos() {
    const chaveVista = L.chaveMes(estado.ano, estado.mes);
    let ate = chaveVista > L.hojeISO().slice(0, 7) ? chaveVista : L.hojeISO().slice(0, 7);
    estado.excecoes.forEach((e) => { if (e.status === 'pago' && e.mes > ate) ate = e.mes; });
    return L.todosLancamentos(estado.lancs, estado.fixos, estado.excecoes, ate);
  }

  // No dia do vencimento, o que estava pendente vira pago sozinho (o dinheiro sai da conta nesse dia).
  async function autoPagar() {
    if (DB.espaco() === 'juntos' && Juntos.st.offline) return false; // sem internet não dá para gravar
    const hoje = L.hojeISO();
    if (!estado.cfg.autoPagoDesde) { // primeira vez: só vale para datas daqui pra frente
      await DB.salvarConfig('autoPagoDesde', hoje);
      estado.cfg.autoPagoDesde = hoje;
    }
    const r = L.vencidosPendentes(estado.lancs, estado.fixos, estado.excecoes, hoje, estado.cfg.autoPagoDesde);
    for (const l of r.lancs) { l.status = 'pago'; await DB.salvarLancamento(l); }
    for (const x of r.fixos) {
      const e = excDe(x.fixoId, x.mes); e.status = 'pago'; await DB.salvarExcecao(e);
      if (!estado.excecoes.includes(e)) estado.excecoes.push(e);
    }
    return r.lancs.length + r.fixos.length > 0;
  }

  const juntosPronto = () => Nuvem.logado() && Juntos.pronto();
  async function recarregar() {
    if (estado.espaco === 'juntos' && Nuvem.logado()) {
      const ap = document.getElementById('app');
      const minha = (estado.cargaId = (estado.cargaId || 0) + 1);
      if (ap && !ap.children.length) {
        ap.append(h('div', { style: 'padding:32px 16px;text-align:center' },
          h('p', { class: 'nota' }, 'Carregando o Juntos…'),
          h('button', { type: 'button', style: 'margin-top:16px', onclick: async () => { estado.espaco = 'privado'; estado.cargaId++; await DB.salvarConfig('espaco', 'privado'); await recarregar(); } }, 'Abrir o Privado')));
      }
      // trava de segurança: o Juntos tem no máximo 15 s para responder
      let relogio;
      const limite = new Promise((_, rej) => { relogio = setTimeout(() => rej(new Error('O Juntos não respondeu a tempo (etapa: ' + Juntos.passo() + ').')), 15000); });
      try { await Promise.race([Juntos.carregar(), limite]); estado.juntosErro = ''; }
      catch (e) { estado.juntosErro = e.message + (e.status === 406 || e.status === 404 ? ' (o banco ainda não liberou o schema "meucaixa" na API do Supabase.)' : ''); }
      finally { clearTimeout(relogio); }
      if (estado.cargaId !== minha) return; // o usuário já escolheu outra coisa
    }
    DB.usarEspaco(estado.espaco === 'juntos' ? 'juntos' : 'privado');
    // se outro recarregamento começar enquanto este lê o banco, este é descartado:
    // senão o mais lento terminaria por último e desenharia uma lista velha por cima da nova
    const vez = (estado.recSeq = (estado.recSeq || 0) + 1);
    const lancs = await DB.listarLancamentos();
    const fixos = await DB.listarFixos();
    const excecoes = await DB.listarExcecoes();
    const cfg = await DB.lerConfig();
    if (vez !== estado.recSeq) return;
    Object.assign(estado, { lancs, fixos, excecoes, cfg });
    if (await autoPagar()) {
      if (vez !== estado.recSeq) return;
      estado.lancs = await DB.listarLancamentos();
      estado.excecoes = await DB.listarExcecoes();
    }
    if (vez !== estado.recSeq) return;
    if (estado.agrupar === undefined) estado.agrupar = estado.cfg.visao === 'categorias';
    if (!estado.jurosCarregado) {
      if (estado.cfg.juros) Object.assign(estado.juros, estado.cfg.juros);
      estado.jurosCarregado = true;
    }
    desenhar();
  }

  function mudarMes(delta) {
    let m = estado.mes + delta, a = estado.ano;
    if (m < 1) { m = 12; a--; }
    if (m > 12) { m = 1; a++; }
    estado.mes = m; estado.ano = a;
    desenhar();
  }

  async function alternarPago(l) {
    const novo = l.status === 'pago' ? 'pendente' : 'pago';
    if (l.fixo) {
      const e = excDe(l.fixoId, l.mes);
      e.status = novo;
      await DB.salvarExcecao(e);
    } else {
      l.status = novo;
      if (novo === 'pendente') l.manualPendente = true; else delete l.manualPendente; // desmarcou de propósito: não paga sozinho
      await DB.salvarLancamento(l);
    }
    await recarregar();
  }

  // ---------- ícones de traço (SVG), na cor do texto ----------
  const ICO = {
    ajustes: ['M12 15a3 3 0 100-6 3 3 0 000 6z', 'M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z'],
    esq: ['M15 18l-6-6 6-6'], dir: ['M9 18l6-6-6-6'], baixo: ['M6 9l6 6 6-6'],
    mais: ['M12 5v14', 'M5 12h14'],
    sobe: ['M7 17L17 7', 'M8 7h9v9'], desce: ['M7 7l10 10', 'M17 8v9H8'],
    repetir: ['M17 2l4 4-4 4', 'M3 11V9a3 3 0 013-3h15', 'M7 22l-4-4 4-4', 'M21 13v2a3 3 0 01-3 3H3'],
    check: ['M5 12l5 5L20 7'],
    escudo: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z', 'M9 12l2 2 4-4'],
    documento: ['M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z', 'M14 3v5h5', 'M9 13h6', 'M9 17h6'],
  };
  function ico(nome, cls) {
    const NS = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', 'ico' + (cls ? ' ' + cls : ''));
    ICO[nome].forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); });
    return s;
  }
  // saldo grande: centavos menores, sinal visível
  function dinheiroHeroi(c) {
    const p = L.partesBRL(c);
    return h('div', { class: 'heroi-v ' + (c < 0 ? 'neg' : '') },
      h('span', { class: 'sr' }, L.formatBRL(c)),
      p.sinal ? h('span', { class: 'heroi-sinal', 'aria-hidden': 'true' }, '−') : null,
      h('span', { class: 'heroi-moeda', 'aria-hidden': 'true' }, p.moeda), h('span', { class: 'heroi-reais', 'aria-hidden': 'true' }, p.reais), h('span', { class: 'heroi-cent', 'aria-hidden': 'true' }, p.centavos));
  }
  // selos de uma linha: fixo (ícone de repetição), parcela 3/10, pendente
  function selos(l) {
    return [
      l.fixo ? h('span', { class: 'selo selo-fixo' }, ico('repetir'), 'Fixo') : null,
      l.parcelaTotal ? h('span', { class: 'selo' }, l.parcela + '/' + l.parcelaTotal) : null,
      l.status === 'pendente' ? h('span', { class: 'selo selo-pend' }, 'Pendente') : null,
    ].filter(Boolean);
  }
  const abrirItem = (l) => (l.fixo ? abrirFormularioFixo(l) : l.grupoId ? abrirFormularioParcela(l) : abrirFormulario(l));

  // ---------- tela principal ----------
  function desenhar() {
    document.getElementById('app').className = (estado.tela === 'mes' || !estado.tela) ? 'tela-mes' : '';
    if (estado.tela !== 'juros' && estado.espaco === 'juntos' && !juntosPronto()) desenharJuntosSetup();
    else if (estado.tela === 'meta') desenharMeta();
    else desenharBase();
    if (estado.tela !== 'juros') injetarSeletor();
  }

  function desenharBase() {
    if (estado.tela === 'previsao') { desenharPrevisao(); return; }
    if (estado.tela === 'juros') { desenharJuros(); return; }
    if (estado.tela === 'analise') { desenharAnalise(); return; }
    const { ano, mes, cfg } = estado;
    const t = todos();
    const atual = L.saldoAtual(cfg, t);
    const previsto = L.saldoPrevistoFimMes(cfg, t, ano, mes);
    const r = L.resumoMes(t, ano, mes);
    const doMes = L.doMes(t, ano, mes);
    const itens = L.filtrar(doMes, estado.filtroTipo, estado.soPendentes);
    const bal = L.balancoMes(r);
    const alternarTipo = (tipo) => { estado.filtroTipo = estado.filtroTipo === tipo ? null : tipo; desenhar(); };
    const rotuloBalanco = (v) => (v > 0 ? 'positivo' : v < 0 ? 'negativo' : 'zerado');
    const classeBalanco = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');

    const hojeISO = L.hojeISO();
    const mesDeHoje = L.chaveMes(ano, mes) === hojeISO.slice(0, 7);
    const variacao = r.receitaPaga - r.despesaPaga; // o que já entrou menos o que já saiu neste mês
    const aPagar = doMes.filter((l) => l.status === 'pendente' && l.tipo === 'despesa');
    const aReceber = doMes.filter((l) => l.status === 'pendente' && l.tipo === 'receita');
    const somaV = (xs) => xs.reduce((s, l) => s + l.valor, 0);
    const bloco = (cls, ativo, rotulo, valor, sub, onclick, cor) => h('button', { class: 'bloco ' + cls + (ativo ? ' on' : ''), 'aria-pressed': String(ativo), onclick },
      h('span', { class: 'bloco-rot' }, h('span', { class: 'dot', style: 'background:' + cor }), rotulo),
      h('span', { class: 'bloco-v' }, valor),
      h('span', { class: 'bloco-sub' }, sub));

    // próximos vencimentos: pendentes de hoje até 30 dias (só olhando o mês de hoje)
    let proximos = null;
    if (mesDeHoje) {
      const lim = new Date(hoje0); lim.setDate(lim.getDate() + 30);
      const limISO = L.chaveMes(lim.getFullYear(), lim.getMonth() + 1) + '-' + String(lim.getDate()).padStart(2, '0');
      const lista = L.todosLancamentos(estado.lancs, estado.fixos, estado.excecoes, limISO.slice(0, 7))
        .filter((l) => l.status === 'pendente' && l.data >= hojeISO && l.data <= limISO)
        .sort((a, b) => (a.data < b.data ? -1 : a.data > b.data ? 1 : 0)).slice(0, 4);
      const quando = (iso) => {
        const dif = Math.round((new Date(iso + 'T12:00') - new Date(hojeISO + 'T12:00')) / 864e5);
        if (dif === 0) return 'Hoje';
        if (dif === 1) return 'Amanhã';
        return iso.slice(8, 10) + ' ' + L.MESES[+iso.slice(5, 7) - 1].slice(0, 3).toLowerCase();
      };
      if (lista.length) {
        proximos = h('section', { class: 'cartao prox' },
          h('h2', { class: 'cartao-tit' }, 'Próximos vencimentos'),
          ...lista.map((l) => h('button', { class: 'prox-linha', onclick: () => abrirItem(l) },
            h('span', { class: 'prox-dia' + (quando(l.data) === 'Hoje' ? ' hoje' : '') }, quando(l.data)),
            h('span', { class: 'prox-meio' }, h('span', { class: 'prox-desc' }, l.descricao), h('span', { class: 'prox-selos' }, ...selos(l).filter((x) => !x.classList.contains('selo-pend')))),
            h('span', { class: 'valor ' + (l.tipo === 'receita' ? 'pos' : 'neg') }, (l.tipo === 'receita' ? '+' : '−') + L.formatBRL(l.valor)))));
      }
    }

    const semSaldo = !estado.cfg.saldoDefinido;
    const colResumo = h('div', { class: 'col-resumo' },
      !estado.persistente && h('div', { class: 'aviso' }, 'Este navegador não está guardando dados: o que você lançar some ao fechar a página.'),
      semSaldo && h('section', { class: 'cartao convite' },
        h('div', { class: 'convite-txt' }, h('strong', {}, 'Qual é o seu saldo hoje?'), h('span', {}, 'Informe uma vez e o app calcula o resto.')),
        h('button', { class: 'btn-acao', onclick: abrirAjustes }, 'Informar saldo')),
      estado.persistente && avisoBackup(),

      h('section', { class: 'heroi' },
        h('div', { class: 'heroi-rot' }, 'Saldo atual'),
        dinheiroHeroi(atual),
        mesDeHoje && (r.receitaPaga || r.despesaPaga)
          ? h('div', { class: 'heroi-var ' + (variacao < 0 ? 'neg' : 'pos') }, ico(variacao < 0 ? 'desce' : 'sobe'), (variacao < 0 ? '−' : '+') + L.formatBRL(Math.abs(variacao)), h('span', { class: 'heroi-var-txt' }, ' neste mês'))
          : null,
        h('div', { class: 'heroi-prev' }, 'Previsto no fim do mês ', h('span', { class: 'valor ' + classeSinal(previsto) }, L.formatBRL(previsto)))),

      h('div', { class: 'blocos' },
        bloco('b-rec', estado.filtroTipo === 'receita', 'Entradas', L.formatBRL(r.receitaPaga), 'de ' + L.formatBRL(r.receitaPrevista), () => alternarTipo('receita'), 'var(--entrada)'),
        bloco('b-des', estado.filtroTipo === 'despesa', 'Saídas', L.formatBRL(r.despesaPaga), 'de ' + L.formatBRL(r.despesaPrevista), () => alternarTipo('despesa'), 'var(--saida)'),
        bloco('b-pend', estado.soPendentes, 'A pagar', L.formatBRL(somaV(aPagar)),
          aPagar.length + (aPagar.length === 1 ? ' pendente' : ' pendentes') + (aReceber.length ? ' · ' + aReceber.length + ' a receber' : ''),
          () => { estado.soPendentes = !estado.soPendentes; desenhar(); }, 'var(--pendente)')),

      proximos,
      cartaoBalanco(L.composicaoMes(doMes), rotuloBalanco, classeBalanco),
      cartaoOrcamento(doMes, t));

    const colLista = h('div', { class: 'col-lista' },
      h('div', { class: 'cab-lista' },
        h('h2', {}, 'Lançamentos' + (doMes.length ? ' (' + itens.length + (itens.length !== doMes.length ? ' de ' + doMes.length : '') + ')' : '')),
        h('div', { class: 'chips' },
          h('button', { class: 'chip' + (estado.soPendentes ? '' : ' on'), onclick: () => { estado.soPendentes = false; desenhar(); } }, 'Todos'),
          h('button', { class: 'chip' + (estado.soPendentes ? ' on' : ''), onclick: () => { estado.soPendentes = true; desenhar(); } }, 'Pendentes'))),
      h('div', { class: 'seg' },
        h('button', { class: estado.agrupar ? '' : 'on neutro', onclick: () => trocarVisao(false) }, 'Lista'),
        h('button', { class: estado.agrupar ? 'on neutro' : '', onclick: () => trocarVisao(true) }, 'Por categoria')),
      itens.length
        ? (estado.agrupar ? visaoCategorias(itens) : h('div', { class: 'lista' }, itens.map(linhaItem)))
        : h('div', { class: 'lista' }, h('div', { class: 'vazio' },
          doMes.length ? 'Nenhum lançamento com esse filtro.' : 'Nada lançado neste mês.\nToque no + para começar.')));

    const app = document.getElementById('app');
    app.replaceChildren(...[
      h('div', { class: 'topo' },
        h('button', { class: 'icone', 'aria-label': 'Ajustes', onclick: abrirAjustes }, ico('ajustes')),
        h('div', { class: 'topo-mes' },
          h('button', { class: 'icone', 'aria-label': 'Mês anterior', onclick: () => mudarMes(-1) }, ico('esq')),
          h('div', { class: 'mes' }, L.MESES[mes - 1] + (ano !== hoje0.getFullYear() ? ' ' + ano : '')),
          h('button', { class: 'icone', 'aria-label': 'Próximo mês', onclick: () => mudarMes(1) }, ico('dir'))),
        h('div', { style: 'width:44px' })),
      h('div', { class: 'grade-mes' }, colResumo, colLista),
      h('button', { class: 'fab', 'aria-label': 'Novo lançamento', onclick: () => { if (estado.espaco === 'juntos' && Juntos.st.offline) { toast('Sem internet: para lançar no Juntos, volte a ficar online.'); return; } abrirFormulario(null); } }, ico('mais')),
      barraInferior()
    ].filter(Boolean));
  }

  // ---------- orçamento por categoria ----------
  function cartaoOrcamento(doMes, todosItens) {
    const limites = estado.cfg.orcamentos || {};
    const o = L.orcamentoMes(doMes, limites);
    const editar = () => abrirOrcamento(todosItens);
    if (!o.linhas.length) {
      return h('div', { class: 'caixa orc' },
        h('h2', { class: 'cartao-tit' }, 'Orçamento do mês'),
        h('p', { class: 'nota', style: 'margin:8px 0 12px' }, 'Defina quanto quer gastar por categoria e acompanhe aqui, durante o mês.'),
        h('div', { class: 'acoes' }, h('button', { type: 'button', onclick: editar }, 'Definir limites')));
    }
    const aviso = o.estouradas
      ? h('div', { class: 'orc-aviso neg' }, o.estouradas === 1 ? '1 categoria passou do limite' : o.estouradas + ' categorias passaram do limite')
      : o.atencao ? h('div', { class: 'orc-aviso' }, o.atencao === 1 ? '1 categoria perto do limite' : o.atencao + ' categorias perto do limite') : null;
    return h('div', { class: 'caixa orc' },
      h('h2', { class: 'cartao-tit' }, 'Orçamento do mês'),
      h('div', { class: 'orc-total' }, L.formatBRL(o.totalGasto) + ' ', h('span', { class: 'sub' }, 'de ' + L.formatBRL(o.totalLimite))),
      aviso,
      ...o.linhas.map((x) => h('div', { class: 'orc-linha ' + x.estado },
        h('div', { class: 'orc-topo' },
          h('span', {}, h('span', { class: 'dot', style: 'background:' + x.cor }), x.nome),
          h('span', { class: 'orc-v' }, L.formatBRL(x.gasto) + ' / ' + L.formatBRL(x.limite))),
        h('div', { class: 'orc-barra', role: 'progressbar', 'aria-valuenow': Math.min(x.pct, 100), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': x.nome },
          h('div', { class: 'orc-in', style: 'width:' + Math.min(100, Math.max(x.gasto > 0 ? 2 : 0, x.pct)) + '%' })),
        h('div', { class: 'orc-sub' }, x.restante >= 0 ? 'Restam ' + L.formatBRL(x.restante) : 'Passou ' + L.formatBRL(-x.restante)))),
      o.semLimite > 0 ? h('div', { class: 'orc-sem' }, 'Sem limite: ' + L.formatBRL(o.semLimite) + ' em outras categorias') : null,
      h('div', { class: 'acoes', style: 'margin-top:12px' }, h('button', { type: 'button', onclick: editar }, 'Editar limites')));
  }

  function abrirOrcamento(todosItens) {
    const limites = estado.cfg.orcamentos || {};
    const cats = L.CATEGORIAS.filter((c) => c.id !== 'poupanca');
    const campos = {};
    const erro = h('div', { class: 'erro', role: 'alert' });
    const linhas = cats.map((c) => {
      const inp = h('input', { type: 'text', inputmode: 'decimal', placeholder: 'sem limite', value: limites[c.id] ? L.valorParaInput(limites[c.id]) : '', 'aria-label': 'Limite de ' + c.nome });
      campos[c.id] = inp;
      return h('label', { class: 'orc-campo' }, h('span', {}, h('span', { class: 'dot', style: 'background:' + c.cor }), c.nome), inp);
    });
    let fechar;
    const sugerir = () => {
      const m = L.mediaGastos(todosItens, estado.ano, estado.mes, 3);
      const ids = Object.keys(m).filter((id) => campos[id] && !campos[id].value.trim());
      ids.forEach((id) => { campos[id].value = L.valorParaInput(m[id]); });
      erro.className = 'nota'; erro.textContent = ids.length ? 'Preenchi ' + ids.length + (ids.length === 1 ? ' categoria' : ' categorias') + ' com a média dos últimos 3 meses. Ajuste como quiser.' : 'Sem histórico dos últimos 3 meses para sugerir (ou todos já estão preenchidos).';
    };
    const salvar = async () => {
      const novo = {};
      for (const c of cats) {
        const txt = campos[c.id].value.trim();
        if (!txt) continue;
        const v = L.parseValor(txt);
        if (!(v >= 0)) { erro.className = 'erro'; erro.textContent = 'Valor inválido em ' + c.nome + '.'; return; }
        if (v > 0) novo[c.id] = v;
      }
      try {
        await DB.salvarConfig('orcamentos', novo); estado.cfg.orcamentos = novo; fechar(); desenhar();
      } catch (e) { erro.className = 'erro'; erro.textContent = e.message; }
    };
    fechar = abrirFolha([
      h('h3', {}, 'Limites do mês'),
      h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Quanto você quer gastar por categoria em cada mês. Deixe em branco o que não quiser limitar. Conta o que já foi pago e o que ainda está pendente.' + (DB.espaco() === 'juntos' ? ' Vale para o Juntos e os dois veem.' : '')),
      h('div', { class: 'acoes', style: 'margin-bottom:10px' }, h('button', { type: 'button', onclick: sugerir }, 'Sugerir pela média dos últimos 3 meses')),
      h('div', { class: 'orc-campos' }, ...linhas),
      erro,
      h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: salvar }, 'Salvar'), h('button', { type: 'button', onclick: () => fechar() }, 'Cancelar')),
    ]);
  }

  async function trocarVisao(agrupar) {
    estado.agrupar = agrupar;
    await DB.salvarConfig('visao', agrupar ? 'categorias' : 'lista');
    estado.cfg.visao = agrupar ? 'categorias' : 'lista';
    desenhar();
  }

  // despesas agrupadas por categoria (toque abre) + receitas num grupo só
  function visaoCategorias(itens) {
    estado.abertas = estado.abertas || new Set();
    const despesas = itens.filter((l) => l.tipo === 'despesa');
    const receitas = itens.filter((l) => l.tipo === 'receita');
    const totalDes = despesas.reduce((s, l) => s + l.valor, 0) || 1;
    const grupos = L.agruparPorCategoria(despesas).map((g) => Object.assign(g, { chave: 'd:' + g.id, sinal: '−' }));
    if (receitas.length) {
      grupos.push({ chave: 'receitas', nome: 'Receitas', cor: '#6fcf9f', itens: receitas, total: receitas.reduce((s, l) => s + l.valor, 0),
        pendentes: receitas.filter((l) => l.status === 'pendente').length, sinal: '+' });
    }
    return h('div', { class: 'grupos' }, grupos.map((g) => {
      const aberto = estado.abertas.has(g.chave);
      const pct = g.sinal === '−' ? Math.round((g.total / totalDes) * 100) : null;
      const pendG = g.itens.filter((l) => l.status === 'pendente');
      const pendTotal = pendG.reduce((s, l) => s + l.valor, 0);
      return h('div', { class: 'grupo' },
        h('div', { class: 'grupo-linha' },
        h('button', { class: 'grupo-cab', 'aria-expanded': String(aberto), onclick: () => { aberto ? estado.abertas.delete(g.chave) : estado.abertas.add(g.chave); desenhar(); } },
          h('span', { class: 'ponto', style: 'background:' + g.cor }),
          h('span', { class: 'grupo-meio' },
            h('span', { class: 'grupo-nome' }, g.nome),
            h('span', { class: 'sub' }, g.itens.length + (g.itens.length === 1 ? ' item' : ' itens') + (g.pendentes ? ' · ' + g.pendentes + ' pendente' + (g.pendentes === 1 ? '' : 's') : ' · tudo pago')),
            pct != null && h('span', { class: 'barra-cat' }, h('span', { style: 'width:' + Math.max(pct, 2) + '%;background:' + g.cor }))),
          h('span', { class: 'grupo-val' }, L.formatBRL(g.total), pct != null && h('span', { class: 'sub' }, pct + '%')),
          h('span', { class: 'seta' + (aberto ? ' aberta' : '') }, ico('baixo'))),
        pendG.length > 0 && h('button', { class: 'pagar-cat', 'aria-label': (g.sinal === '+' ? 'Receber' : 'Pagar') + ' tudo de ' + g.nome,
          onclick: () => confirmarPagarTudo(g, pendG, pendTotal) }, ico('check'), (g.sinal === '+' ? 'Receber' : 'Pagar') + ' ' + pendG.length)),
        aberto && h('div', { class: 'grupo-corpo' }, g.itens.map(linhaItem)));
    }));
  }

  // ---------- balanço do mês: gráfico redondo ----------
  function svgEl(tag, attrs, txt) {
    const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
    if (txt != null) e.textContent = txt;
    return e;
  }

  // anel dividido em receitas (verde) e despesas (vermelho), proporcional ao valor previsto do mês.
  // tom claro = ainda pendente, tom cheio = já pago/recebido
  function donutSVG(c) {
    const R = 42, C = 2 * Math.PI * R;
    const svg = svgEl('svg', { viewBox: '0 0 120 120', role: 'img', 'aria-label': 'Receitas ' + c.pctRec + '% e despesas ' + c.pctDes + '% do mês' });
    svg.append(svgEl('circle', { cx: 60, cy: 60, r: R, fill: 'none', stroke: 'var(--borda)', 'stroke-width': 12 }));
    const total = c.totalRec + c.totalDes;
    let acumulado = 0;
    [[c.recPago, 'var(--entrada)', 1], [c.recPend, 'var(--entrada)', 0.4], [c.desPago, 'var(--saida)', 1], [c.desPend, 'var(--saida)', 0.4]].forEach(([v, cor, op]) => {
      if (!v || !total) return;
      const len = (v / total) * C;
      svg.append(svgEl('circle', {
        cx: 60, cy: 60, r: R, fill: 'none', stroke: cor, 'stroke-opacity': op, 'stroke-width': 12,
        'stroke-dasharray': len + ' ' + (C - len), 'stroke-dashoffset': -acumulado, transform: 'rotate(-90 60 60)',
      }));
      acumulado += len;
    });
    return svg;
  }

  // o buraco do anel é pequeno: números mais longos usam fonte menor para não encostar no anel
  const tamanhoCentro = (txt) => (txt.length <= 10 ? 15 : txt.length <= 12 ? 13 : 11);

  function cartaoBalanco(c, rotuloBalanco, classeBalanco) {
    const itens = (n) => n + (n === 1 ? ' item' : ' itens');
    const vazio = c.nRec + c.nDes === 0;
    const linha = (cor, nome, n, valor, pct) => h('div', { class: 'leg' },
      h('span', { class: 'dot', style: 'background:' + cor }),
      h('div', {},
        h('div', { class: 'p' }, nome + ' · ' + itens(n)),
        h('div', { class: 'v2' }, L.formatBRL(valor) + (vazio ? '' : ' · ' + pct + '%'))));
    return h('div', { class: 'caixa balanco' },
      h('h2', { class: 'cartao-tit' }, 'Balanço do mês'),
      h('div', { class: 'balanco-corpo' },
        h('div', { class: 'donut' },
          donutSVG(c),
          h('div', { class: 'centro' },
            h('div', { class: 'rot' }, 'Previsto'),
            h('div', { class: 'valc ' + classeBalanco(c.balancoPrevisto), style: 'font-size:' + tamanhoCentro(L.formatBRL(c.balancoPrevisto)) + 'px' }, L.formatBRL(c.balancoPrevisto)),
            h('div', { class: 'rot' }, vazio ? 'sem lançamentos' : rotuloBalanco(c.balancoPrevisto)))),
        h('div', { class: 'legenda' },
          linha('var(--entrada)', 'Receitas', c.nRec, c.totalRec, c.pctRec),
          linha('var(--saida)', 'Despesas', c.nDes, c.totalDes, c.pctDes))),
      h('div', { class: 'realizado' },
        h('span', {}, 'Já realizado (pago/recebido)'),
        h('span', { class: classeBalanco(c.balancoConsolidado) }, L.formatBRL(c.balancoConsolidado))),
      !vazio && h('div', { class: 'p', style: 'margin-top:6px' }, 'Tom claro no gráfico = ainda pendente'));
  }

  // ---------- lembrete de backup ----------
  // os dados ficam só neste aparelho: depois de uns lançamentos, lembra de exportar (nunca feito ou há mais de 30 dias)
  function diasSemBackup() {
    const u = estado.cfg.ultimoBackup;
    if (!u) return null;
    return Math.floor((new Date(L.hojeISO() + 'T12:00:00') - new Date(u + 'T12:00:00')) / 86400000);
  }
  function avisoBackup() {
    const dias = diasSemBackup();
    const temDados = estado.lancs.length + estado.fixos.length >= 5;
    if (!temDados || (dias !== null && dias <= 30)) return null;
    return h('button', { class: 'lembrete', onclick: abrirAjustes }, ico('escudo'),
      h('span', {}, dias === null ? 'Faça um backup dos seus dados' : 'Último backup há ' + dias + ' dias'),
      h('span', { class: 'lembrete-acao' }, dias === null ? 'Fazer' : 'Atualizar'));
  }

  // ---------- calculadora de juros compostos ----------
  const pct2 = (x) => x.toFixed(2).replace('.', ',') + '%';
  const tamanhoGrande = (txt) => (txt.length <= 13 ? 40 : txt.length <= 16 ? 32 : 26);

  function graficoJuros(r) {
    const W = 360, H = 200, topo0 = 18, base = 28;
    const pts = r.serie.slice(1);
    const max = Math.max(...pts.map((p) => p.total), 1);
    const y = (v) => topo0 + (1 - v / max) * (H - topo0 - base);
    const slot = W / pts.length, bw = Math.min(slot * 0.7, 28);
    const cada = Math.ceil(pts.length / 8); // no máximo ~8 rótulos no eixo
    const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'grafico', role: 'img', 'aria-label': 'Evolução do valor investido e dos juros' });
    svg.append(svgEl('line', { x1: 0, x2: W, y1: y(0), y2: y(0), stroke: '#555', 'stroke-width': 1 }));
    pts.forEach((p, i) => {
      const x = i * slot + (slot - bw) / 2;
      const inv = svgEl('rect', { x, y: y(p.investido), width: bw, height: Math.max(y(0) - y(p.investido), 0), fill: '#e6b04b' });
      const jur = svgEl('rect', { x, y: y(p.total), width: bw, height: Math.max(y(p.investido) - y(p.total), 0), fill: '#6fcf9f' });
      inv.append(svgEl('title', {}, L.textoPrazo(p.mes) + ' · investido ' + L.formatBRL(p.investido)));
      jur.append(svgEl('title', {}, L.textoPrazo(p.mes) + ' · juros ' + L.formatBRL(p.juros)));
      svg.append(inv, jur);
      if (i % cada === 0 || i === pts.length - 1) {
        svg.append(svgEl('text', { x: x + bw / 2, y: H - 8, 'text-anchor': 'middle', 'font-size': 10, fill: '#8c9f96' }, L.rotuloMeses(p.mes)));
      }
    });
    const ult = pts.length - 1, xu = ult * slot + (slot - bw) / 2;
    svg.append(svgEl('text', { x: xu + bw, y: y(pts[ult].total) - 5, 'text-anchor': 'end', 'font-size': 10, 'font-weight': 600, fill: '#ecefe8' }, 'R$ ' + L.compacto(pts[ult].total)));
    return svg;
  }

  function resultadoJuros(j) {
    const vazioZero = (t) => (String(t).trim() === '' ? 0 : L.parseValor(t));
    const inicial = vazioZero(j.inicial), aporte = vazioZero(j.aporte);
    const taxa = L.parsePercentual(j.taxa), prazo = parseInt(j.prazo, 10);
    const erro = (msg) => [h('div', { class: 'alerta neg-bg' }, msg)];
    if (inicial === null) return erro('Valor inicial inválido.');
    if (aporte === null) return erro('Aporte mensal inválido.');
    if (taxa === null || taxa < 0 || taxa > 1000) return erro('Informe a taxa entre 0% e 1000%.');
    if (!(prazo >= 1) || (j.prazoEm === 'anos' ? prazo > 100 : prazo > 1200)) return erro('Informe o prazo de 1 mês até 100 anos.');
    if (inicial + aporte === 0) return erro('Informe um valor inicial ou um aporte mensal.');

    const r = L.simularJuros({ inicial, aporte, taxa, taxaPor: j.taxaPor, prazo, prazoEm: j.prazoEm });
    if (!Number.isSafeInteger(r.final) || r.final > 1e15) return erro('Resultado grande demais para calcular. Reduza a taxa ou o prazo.');

    const txtFinal = L.formatBRL(r.final);
    return [
      h('div', { class: 'hero', style: 'padding-top:4px' },
        h('div', { class: 'rotulo' }, 'Valor final em ' + L.textoPrazo(r.n)),
        h('div', { class: 'grande pos', style: 'font-size:' + tamanhoGrande(txtFinal) + 'px' }, txtFinal),
        h('div', { class: 'prev' }, j.taxaPor === 'ano'
          ? 'Taxa equivalente: ' + pct2(r.taxaMensal * 100) + ' ao mês'
          : 'Taxa equivalente: ' + pct2(r.taxaAnual * 100) + ' ao ano')),
      h('div', { class: 'duplo' },
        h('div', { class: 'caixa' },
          h('div', { class: 't' }, h('span', { class: 'dot', style: 'background:#e6b04b;margin-top:0' }), 'Total investido'),
          h('div', { class: 'v' }, L.formatBRL(r.investido))),
        h('div', { class: 'caixa' },
          h('div', { class: 't' }, h('span', { class: 'dot', style: 'background:var(--verde);margin-top:0' }), 'Juros ganhos'),
          h('div', { class: 'v pos' }, L.formatBRL(r.juros)),
          h('div', { class: 'p' }, Math.round(r.pctJuros) + '% do valor final'))),
      h('div', { class: 'caixa', style: 'margin-bottom:20px' },
        h('div', { class: 't', style: 'margin-bottom:6px' }, 'Evolução do patrimônio'),
        graficoJuros(r),
        h('div', { class: 'legenda-graf' },
          h('span', {}, h('span', { class: 'dot', style: 'background:#e6b04b;display:inline-block;margin:0 6px 0 0' }), 'Investido'),
          h('span', {}, h('span', { class: 'dot', style: 'background:var(--verde);display:inline-block;margin:0 6px 0 0' }), 'Juros'))),
      h('h2', {}, 'Período a período'),
      h('div', { class: 'lista' }, r.serie.slice(1).map((p) => h('div', { class: 'item' },
        h('div', { class: 'meio' },
          h('div', { class: 'desc' }, L.textoPrazo(p.mes)),
          h('div', { class: 'sub' }, 'Investido ' + L.formatBRL(p.investido) + ' · Juros ' + L.formatBRL(p.juros))),
        h('span', { class: 'lider', 'aria-hidden': 'true' }),
        h('div', { class: 'val' }, L.formatBRL(p.total))))),
    ];
  }

  function desenharJuros() {
    const j = estado.juros;
    const inInicial = h('input', { type: 'text', inputmode: 'decimal', value: j.inicial, placeholder: '0,00' });
    const inAporte = h('input', { type: 'text', inputmode: 'decimal', value: j.aporte, placeholder: '0,00' });
    const inTaxa = h('input', { type: 'text', inputmode: 'decimal', value: j.taxa, placeholder: 'Ex.: 10,5' });
    const inPrazo = h('input', { type: 'text', inputmode: 'numeric', value: j.prazo, placeholder: 'Ex.: 10' });
    const resultado = h('div');
    const btn = (txt, campo, valor) => h('button', { type: 'button', 'data-campo': campo, 'data-valor': valor, onclick: () => { j[campo] = valor; marcar(); atualizar(); } }, txt);
    const botoes = [btn('ao ano', 'taxaPor', 'ano'), btn('ao mês', 'taxaPor', 'mes'), btn('anos', 'prazoEm', 'anos'), btn('meses', 'prazoEm', 'meses')];
    function marcar() { botoes.forEach((b) => { b.className = j[b.dataset.campo] === b.dataset.valor ? 'on neutro' : ''; }); }
    let timer;
    function atualizar() {
      j.inicial = inInicial.value; j.aporte = inAporte.value; j.taxa = inTaxa.value; j.prazo = inPrazo.value;
      clearTimeout(timer);
      timer = setTimeout(() => DB.salvarConfig('juros', Object.assign({}, j)), 400); // lembra a última simulação
      resultado.replaceChildren(...resultadoJuros(j));
    }
    [inInicial, inAporte, inTaxa, inPrazo].forEach((i) => i.addEventListener('input', atualizar));
    marcar(); atualizar();

    document.getElementById('app').replaceChildren(
      h('div', { class: 'topo' }, h('div', { style: 'width:42px' }), h('div', { class: 'mes' }, 'Juros compostos'), h('div', { style: 'width:42px' })),
      h('div', { class: 'caixa', style: 'margin-bottom:16px' },
        h('label', { class: 'campo' }, 'Valor inicial (R$)', inInicial),
        h('label', { class: 'campo' }, 'Aporte mensal (R$)', inAporte),
        h('label', { class: 'campo' }, 'Taxa de juros (%)', inTaxa),
        h('div', { class: 'seg' }, botoes[0], botoes[1]),
        h('label', { class: 'campo' }, 'Prazo', inPrazo),
        h('div', { class: 'seg' }, botoes[2], botoes[3])),
      resultado,
      h('p', { class: 'nota', style: 'margin:10px 4px 0' }, 'Simulação com taxa constante e aporte no fim de cada mês. O resultado é bruto: não desconta imposto de renda, taxas nem inflação, e rentabilidade estimada não garante resultado futuro.'),
      barraInferior()
    );
  }

  function barraInferior() {
    const NS = 'http://www.w3.org/2000/svg';
    const ICONES = {
      mes: ['M4 6h16v14H4z', 'M4 10h16', 'M8 3v4', 'M16 3v4'],
      previsao: ['M3 17l6-6 4 4 8-8', 'M15 7h6v6'],
      meta: ['M12 3a9 9 0 100 18 9 9 0 000-18z', 'M12 8a4 4 0 100 8 4 4 0 000-8z', 'M12 12h.01'],
      analise: ['M4 20h16', 'M7 20V11', 'M12 20V5', 'M17 20v-6'],
      juros: ['M5 19L19 5', 'M7.5 9a1.5 1.5 0 100-3 1.5 1.5 0 000 3z', 'M16.5 18a1.5 1.5 0 100-3 1.5 1.5 0 000 3z'],
    };
    const svg = (tela) => { const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); ICONES[tela].forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); }); return s; };
    const aba = (tela, icone, nome) => h('button', {
      class: 'aba' + (estado.tela === tela ? ' on' : ''),
      'aria-current': estado.tela === tela ? 'page' : null,
      onclick: () => { estado.tela = tela; desenhar(); window.scrollTo(0, 0); },
    }, svg(tela), nome);
    return h('nav', { class: 'barra' }, aba('mes', '▦', 'Mês'), aba('previsao', '↗', 'Previsão'), aba('analise', '▥', 'Análise'), (estado.espaco === 'juntos' && juntosPronto()) ? aba('meta', '◎', 'Meta') : null, aba('juros', '％', 'Juros'));
  }

  // ---------- previsão dos próximos 12 meses ----------
  function graficoSVG(serie) {
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs, txt) => {
      const e = document.createElementNS(NS, tag);
      Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v));
      if (txt != null) e.textContent = txt;
      return e;
    };
    const W = 360, H = 200, topo0 = 22, base = 30;
    const vals = serie.map((x) => x.saldo);
    const max = Math.max(0, ...vals), min = Math.min(0, ...vals);
    const span = (max - min) || 1;
    const y = (v) => topo0 + ((max - v) / span) * (H - topo0 - base);
    const y0 = y(0);
    const slot = W / serie.length, bw = slot * 0.62;

    const svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'grafico', role: 'img', 'aria-label': 'Saldo previsto no fim de cada mês' });
    svg.append(el('line', { x1: 0, x2: W, y1: y0, y2: y0, stroke: '#555', 'stroke-width': 1 }));
    serie.forEach((p, i) => {
      const yv = y(p.saldo), topo = Math.min(yv, y0), alt = Math.max(Math.abs(yv - y0), 1);
      const barra = el('rect', { x: i * slot + (slot - bw) / 2, y: topo, width: bw, height: alt, rx: 3, fill: p.saldo < 0 ? '#ee8470' : '#6fcf9f' });
      barra.append(el('title', {}, L.MESES[p.mes - 1] + ': ' + L.formatBRL(p.saldo)));
      svg.append(barra);
      svg.append(el('text', { x: i * slot + slot / 2, y: p.saldo >= 0 ? topo - 4 : topo + alt + 10, 'text-anchor': 'middle', 'font-size': 9, fill: '#8c9f96' }, L.compacto(p.saldo)));
      svg.append(el('text', { x: i * slot + slot / 2, y: H - 6, 'text-anchor': 'middle', 'font-size': 10, fill: '#8c9f96' }, L.MESES[p.mes - 1].slice(0, 3)));
    });
    return svg;
  }

  // ---------- aba Análise: para onde foi o dinheiro e como os meses evoluíram ----------
  // Cores validadas para a superfície escura (receitas/despesas). Verde e vermelho se confundem para
  // quem tem daltonismo, então nunca dependem só da cor: legenda com + e −, ordem fixa e valores escritos.
  const COR_REC = '#4aa47e', COR_DES = '#c96a3f', COR_SALDO = '#e6b04b';
  function desenharAnalise() {
    const { ano, mes, cfg } = estado;
    const t = todos();
    const g = L.gastosPorCategoria(t, ano, mes);
    // janela de 6 meses: termina no mês de hoje (ou no escolhido, se for depois);
    // se o escolhido for mais antigo que a janela, ela recua até ele. O escolhido só fica destacado.
    const idxSel = ano * 12 + mes - 1, idxHoje = hoje0.getFullYear() * 12 + hoje0.getMonth();
    let idxFim = Math.max(idxSel, idxHoje);
    if (idxSel < idxFim - 5) idxFim = idxSel + 5 > idxHoje ? idxHoje : idxSel + 5;
    const hist = L.historicoMeses(cfg, t, Math.floor(idxFim / 12), (idxFim % 12) + 1, 6);
    const sel = hist.find((p) => p.ano === ano && p.mes === mes);
    const curto = (p) => L.MESES[p.mes - 1].slice(0, 3) + (p.ano !== hoje0.getFullYear() ? '/' + String(p.ano).slice(2) : '');
    const irPara = (p) => { estado.ano = p.ano; estado.mes = p.mes; desenhar(); };

    // 1) para onde foi o dinheiro
    const maior = Math.max(1, ...g.linhas.map((x) => x.total));
    const comparar = (x) => {
      if (x.media == null) return null;
      if (!x.media) return 'novo: não apareceu nos 3 meses anteriores';
      const d = Math.round(((x.total - x.media) / x.media) * 100);
      if (Math.abs(d) < 5) return 'perto da média dos 3 meses anteriores';
      return (d > 0 ? '▲ ' + d + '% acima' : '▼ ' + -d + '% abaixo') + ' da média (' + L.formatBRL(x.media) + ')';
    };
    const cartaoCat = h('div', { class: 'caixa an' },
      h('div', { class: 't' }, 'Para onde foi o dinheiro'),
      h('div', { class: 'an-total' }, L.formatBRL(g.total), ' ', h('span', { class: 'sub' }, 'em despesas')),
      g.mediaTotal != null && g.total ? h('div', { class: 'an-sub' }, 'Média dos 3 meses anteriores: ' + L.formatBRL(g.mediaTotal)) : null,
      g.linhas.length
        ? h('div', { class: 'an-cats' }, ...g.linhas.map((x) => {
            const cmp = comparar(x);
            return h('div', { class: 'an-cat' },
              h('div', { class: 'an-cat-topo' },
                h('span', {}, h('span', { class: 'dot', style: 'background:' + x.cor }), x.nome),
                h('span', { class: 'an-v' }, L.formatBRL(x.total), h('span', { class: 'sub' }, ' · ' + x.pct + '%'))),
              h('div', { class: 'an-trilho', 'aria-hidden': 'true' }, h('div', { class: 'an-barra', style: 'width:' + Math.max(1.5, (x.total / maior) * 100) + '%' })),
              cmp ? h('div', { class: 'an-cmp' }, cmp) : null);
          }))
        : h('p', { class: 'nota', style: 'margin:10px 0 0' }, 'Nenhuma despesa neste mês.'),
      h('p', { class: 'nota', style: 'margin:12px 0 0' }, 'Inclui pagos e pendentes. O "Guardado (meta)" não entra: é dinheiro guardado, não gasto.'));

    // 2) entrou x saiu, 6 meses (colunas agrupadas, uma escala só)
    const cartaoMeses = h('div', { class: 'caixa an' },
      h('div', { class: 't' }, 'Entrou e saiu nos últimos 6 meses'),
      h('div', { class: 'an-leg' },
        h('span', {}, h('i', { class: 'an-quad', style: 'background:' + COR_REC }), '+ Entrou'),
        h('span', {}, h('i', { class: 'an-quad', style: 'background:' + COR_DES }), '− Saiu')),
      graficoColunas(hist, sel, curto, irPara),
      h('div', { class: 'an-leitura', 'aria-live': 'polite' },
        h('strong', {}, L.MESES[sel.mes - 1] + ' ' + sel.ano),
        h('div', { class: 'an-lin' }, h('span', {}, '+ Entrou'), h('span', {}, L.formatBRL(sel.receitas))),
        h('div', { class: 'an-lin' }, h('span', {}, '− Saiu'), h('span', {}, L.formatBRL(sel.despesas))),
        h('div', { class: 'an-lin' }, h('span', {}, '= Sobrou'), h('span', { class: classeSinal(sel.sobra) }, L.formatBRL(sel.sobra) + (sel.pctSobra != null ? ' (' + sel.pctSobra + '% do que entrou)' : '')))),
      h('p', { class: 'nota', style: 'margin:10px 0 0' }, 'Toque numa coluna para ver o mês. O que saiu inclui o "Guardado (meta)".'));

    // 3) saldo no fim de cada mês (linha)
    const cartaoSaldo = h('div', { class: 'caixa an' },
      h('div', { class: 't' }, 'Saldo no fim de cada mês'),
      graficoLinha(hist, sel, curto, irPara),
      h('details', { class: 'an-tabela' },
        h('summary', {}, 'Ver como tabela'),
        h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Mês'), h('th', {}, 'Entrou'), h('th', {}, 'Saiu'), h('th', {}, 'Saldo no fim'))),
          h('tbody', {}, ...hist.map((p) => h('tr', {}, h('td', {}, curto(p)), h('td', {}, L.formatBRL(p.receitas)), h('td', {}, L.formatBRL(p.despesas)), h('td', { class: classeSinal(p.saldoFim) }, L.formatBRL(p.saldoFim))))))));

    document.getElementById('app').replaceChildren(
      h('div', { class: 'topo' },
        h('div', { style: 'width:42px' }),
        h('div', { style: 'display:flex;align-items:center;gap:6px' },
          h('button', { class: 'icone', 'aria-label': 'Mês anterior', onclick: () => mudarMes(-1) }, '‹'),
          h('div', { class: 'mes' }, L.MESES[mes - 1] + (ano !== hoje0.getFullYear() ? ' ' + ano : '')),
          h('button', { class: 'icone', 'aria-label': 'Próximo mês', onclick: () => mudarMes(1) }, '›')),
        h('div', { style: 'width:42px' })),
      cartaoCat, cartaoMeses, cartaoSaldo,
      barraInferior());
  }

  // escala "redonda" para o eixo: 0 até um múltiplo bonito do maior valor
  function escalaBonita(max) {
    if (max <= 0) return { topo: 100000, passo: 50000 };
    const bruto = max / 3, mag = Math.pow(10, Math.floor(Math.log10(bruto)));
    const passo = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((p) => p >= bruto);
    return { topo: Math.ceil(max / passo) * passo, passo };
  }

  function graficoColunas(hist, sel, curto, irPara) {
    const W = 360, H = 190, esq = 40, topo0 = 10, base = 24;
    const { topo, passo } = escalaBonita(Math.max(...hist.map((p) => Math.max(p.receitas, p.despesas))));
    const y = (v) => topo0 + (1 - v / topo) * (H - topo0 - base);
    const slot = (W - esq) / hist.length, bw = Math.min(16, slot * 0.3), gap = 2;
    const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'an-svg', role: 'img', 'aria-label': 'Entrou e saiu por mês: ' + hist.map((p) => curto(p) + ' entrou ' + L.formatBRL(p.receitas) + ', saiu ' + L.formatBRL(p.despesas)).join('; ') });
    for (let v = 0; v <= topo; v += passo) {
      svg.append(svgEl('line', { x1: esq, x2: W, y1: y(v), y2: y(v), class: v === 0 ? 'an-base' : 'an-grade' }));
      svg.append(svgEl('text', { x: esq - 6, y: y(v) + 3, 'text-anchor': 'end', class: 'an-eixo' }, L.compacto(v)));
    }
    const barra = (x, v, cor) => {
      const yt = y(v), alt = Math.max(0, y(0) - yt);
      if (alt < 0.5) return null;
      const r = Math.min(4, alt, bw / 2); // canto arredondado só em cima, preso na base
      return svgEl('path', { d: 'M' + x + ',' + y(0) + 'V' + (yt + r) + 'Q' + x + ',' + yt + ' ' + (x + r) + ',' + yt + 'H' + (x + bw - r) + 'Q' + (x + bw) + ',' + yt + ' ' + (x + bw) + ',' + (yt + r) + 'V' + y(0) + 'Z', fill: cor });
    };
    hist.forEach((p, i) => {
      const cx = esq + i * slot + slot / 2, ativo = p === sel;
      const gp = svgEl('g', { class: 'an-col' + (ativo ? ' on' : ''), role: 'button', tabindex: '0', 'aria-label': L.MESES[p.mes - 1] + ' ' + p.ano });
      gp.append(svgEl('rect', { x: esq + i * slot + 2, y: 0, width: slot - 4, height: H, rx: 8, class: 'an-alvo' }));
      [barra(cx - bw - gap / 2, p.receitas, COR_REC), barra(cx + gap / 2, p.despesas, COR_DES)].forEach((b) => b && gp.append(b));
      gp.append(svgEl('text', { x: cx, y: H - 6, 'text-anchor': 'middle', class: 'an-eixo' + (ativo ? ' on' : '') }, curto(p)));
      gp.addEventListener('click', () => irPara(p));
      gp.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); irPara(p); } });
      svg.append(gp);
    });
    return svg;
  }

  function graficoLinha(hist, sel, curto, irPara) {
    const W = 360, H = 170, esq = 40, dir = 12, topo0 = 14, base = 24;
    const vals = hist.map((p) => p.saldoFim);
    let max = Math.max(...vals), min = Math.min(0, ...vals);
    const e = escalaBonita(Math.max(Math.abs(max), Math.abs(min)));
    const topo = max <= 0 ? 0 : Math.ceil(max / e.passo) * e.passo;
    const fundo = min >= 0 ? 0 : Math.floor(min / e.passo) * e.passo;
    const span = (topo - fundo) || e.passo;
    const y = (v) => topo0 + ((topo - v) / span) * (H - topo0 - base);
    const x = (i) => esq + (hist.length === 1 ? (W - esq - dir) / 2 : (i * (W - esq - dir)) / (hist.length - 1));
    const svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'an-svg', role: 'img', 'aria-label': 'Saldo no fim de cada mês: ' + hist.map((p) => curto(p) + ' ' + L.formatBRL(p.saldoFim)).join('; ') });
    for (let v = fundo; v <= topo + 1; v += e.passo) {
      svg.append(svgEl('line', { x1: esq, x2: W - dir, y1: y(v), y2: y(v), class: v === 0 ? 'an-base' : 'an-grade' }));
      svg.append(svgEl('text', { x: esq - 6, y: y(v) + 3, 'text-anchor': 'end', class: 'an-eixo' }, L.compacto(v)));
    }
    svg.append(svgEl('polyline', { points: hist.map((p, i) => x(i) + ',' + y(p.saldoFim)).join(' '), fill: 'none', stroke: COR_SALDO, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    hist.forEach((p, i) => {
      const ativo = p === sel;
      const gp = svgEl('g', { class: 'an-ponto' + (ativo ? ' on' : ''), role: 'button', tabindex: '0', 'aria-label': L.MESES[p.mes - 1] + ' ' + p.ano + ': ' + L.formatBRL(p.saldoFim) });
      gp.append(svgEl('rect', { x: x(i) - 22, y: 0, width: 44, height: H, class: 'an-alvo' }));
      gp.append(svgEl('circle', { cx: x(i), cy: y(p.saldoFim), r: ativo ? 5 : 4, fill: ativo ? COR_SALDO : 'var(--card)', stroke: COR_SALDO, 'stroke-width': 2 }));
      gp.append(svgEl('text', { x: x(i), y: H - 6, 'text-anchor': 'middle', class: 'an-eixo' + (ativo ? ' on' : '') }, curto(p)));
      if (ativo || i === hist.length - 1) {
        const yt = y(p.saldoFim) - 10;
        gp.append(svgEl('text', { x: Math.min(Math.max(x(i), esq + 30), W - dir - 30), y: yt < 12 ? y(p.saldoFim) + 18 : yt, 'text-anchor': 'middle', class: 'an-rot' }, L.formatBRL(p.saldoFim)));
      }
      gp.addEventListener('click', () => irPara(p));
      gp.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); irPara(p); } });
      svg.append(gp);
    });
    return svg;
  }

  function desenharPrevisao() {
    const serie = L.previsao(estado.cfg, estado.lancs, estado.fixos, estado.excecoes, L.hojeISO().slice(0, 7), 12);
    const rp = L.resumoPrevisao(serie);
    const nomeMes = (p) => L.MESES[p.mes - 1] + '/' + String(p.ano).slice(2);

    document.getElementById('app').replaceChildren(
      h('div', { class: 'topo' }, h('div', { style: 'width:42px' }), h('div', { class: 'mes' }, 'Previsão'), h('div', { style: 'width:42px' })),

      rp.primeiroNegativo
        ? h('div', { class: 'alerta neg-bg' }, 'Atenção: o saldo previsto fica negativo em ' + nomeMes(rp.primeiroNegativo) + '. O ponto mais baixo é ' + L.formatBRL(rp.menor.saldo) + ' em ' + nomeMes(rp.menor) + '.')
        : h('div', { class: 'alerta pos-bg' }, 'Saldo previsto positivo nos próximos 12 meses. O ponto mais baixo é ' + L.formatBRL(rp.menor.saldo) + ' em ' + nomeMes(rp.menor) + '.'),

      h('div', { class: 'duplo' },
        h('div', { class: 'caixa' },
          h('div', { class: 't' }, 'Saldo em ' + nomeMes(rp.final)),
          h('div', { class: 'v ' + classeSinal(rp.final.saldo) }, L.formatBRL(rp.final.saldo))),
        h('div', { class: 'caixa' },
          h('div', { class: 't' }, 'Menor saldo'),
          h('div', { class: 'v ' + classeSinal(rp.menor.saldo) }, L.formatBRL(rp.menor.saldo)),
          h('div', { class: 'p' }, nomeMes(rp.menor)))),

      h('div', { class: 'caixa', style: 'margin-bottom:20px' },
        h('div', { class: 't', style: 'margin-bottom:6px' }, 'Saldo previsto no fim de cada mês (R$)'),
        graficoSVG(serie)),

      h('h2', {}, 'Mês a mês'),
      h('div', { class: 'lista' }, serie.map((p) => h('button', {
        class: 'item',
        onclick: () => { estado.ano = p.ano; estado.mes = p.mes; estado.tela = 'mes'; desenhar(); window.scrollTo(0, 0); },
      },
        h('div', { class: 'meio' },
          h('div', { class: 'desc' }, L.MESES[p.mes - 1] + ' ' + p.ano),
          h('div', { class: 'sub' }, 'Entra ' + L.formatBRL(p.receitas) + ' · Sai ' + L.formatBRL(p.despesas) + ' · Balanço ' + L.formatBRL(p.balanco))),
        h('span', { class: 'lider', 'aria-hidden': 'true' }),
        h('div', { class: 'val ' + classeSinal(p.saldo) }, L.formatBRL(p.saldo))))),
      h('p', { class: 'nota', style: 'margin:10px 4px 0' }, 'Considera seus lançamentos, fixos e parcelas. Gastos que você ainda não lançou não entram. Toque num mês para abri-lo.'),
      barraInferior()
    );
  }

  function linhaItem(l) {
    const pago = l.status === 'pago';
    const sinal = l.tipo === 'receita' ? 1 : -1;
    return h('div', { class: 'item ' + (sinal > 0 ? 'rec' : 'des') + (pago ? '' : ' pendente'), role: 'button', tabindex: '0', onclick: () => (l.fixo ? abrirFormularioFixo(l) : l.grupoId ? abrirFormularioParcela(l) : abrirFormulario(l)) },
      h('button', {
        class: 'check' + (pago ? ' ok' : ''),
        'aria-label': pago ? 'Marcar como pendente' : 'Marcar como pago',
        onclick: (e) => { e.stopPropagation(); alternarPago(l); },
      }, pago ? '✓' : ''),
      h('div', { class: 'meio' },
        h('div', { class: 'desc' }, L.rotulo(l)),
        h('div', { class: 'sub' }, L.formatData(l.data) + (l.fixo ? ' · fixo' : '') + (l.titular ? ' · ' + l.titular : '') + (estado.espaco === 'juntos' && l.autorNome ? ' · ' + l.autorNome : '') + (l.categoria && L.categoriaDe(l.categoria).id && !estado.agrupar ? ' · ' + L.categoriaDe(l.categoria).nome : '') + (pago ? '' : ' · pendente'))),
      h('span', { class: 'lider', 'aria-hidden': 'true' }),
      h('div', { class: 'val ' + (sinal > 0 ? 'pos' : 'neg') }, (sinal > 0 ? '+' : '') + L.formatBRL(sinal * l.valor)));
  }

  // ---------- folha (bottom sheet) ----------
  function abrirFolha(conteudo) {
    const fundo = h('div', { class: 'fundo', onclick: (e) => { if (e.target === fundo) fundo.remove(); } },
      h('div', { class: 'folha' }, conteudo));
    document.body.append(fundo);
    return () => fundo.remove();
  }


  // ---------- categoria ----------
  function campoCategoria(inicial) {
    const sel = h('select', {}, h('option', { value: '' }, 'Sem categoria'),
      ...L.CATEGORIAS.map((c) => h('option', { value: c.id }, c.nome)));
    sel.value = inicial || '';
    const el = h('label', { class: 'campo' }, 'Categoria', sel);
    return { el, sel, valor: () => sel.value || null };
  }

  // marca todos os pendentes de uma lista como pagos; devolve a função que desfaz
  async function pagarTudo(itens) {
    const antes = [];
    for (const l of itens) {
      if (l.status !== 'pendente') continue;
      if (l.fixo) {
        const e = excDe(l.fixoId, l.mes);
        antes.push({ fixo: true, obj: e, status: e.status });
        e.status = 'pago'; await DB.salvarExcecao(e);
      } else {
        const x = estado.lancs.find((y) => y.id === l.id);
        antes.push({ fixo: false, obj: x, status: x.status, manual: x.manualPendente });
        x.status = 'pago'; delete x.manualPendente; await DB.salvarLancamento(x);
      }
    }
    await recarregar();
    return async () => {
      for (const a of antes) {
        if (a.fixo) { if (a.status === undefined) delete a.obj.status; else a.obj.status = a.status; await DB.salvarExcecao(a.obj); }
        else { a.obj.status = a.status; if (a.manual) a.obj.manualPendente = true; await DB.salvarLancamento(a.obj); }
      }
      await recarregar();
    };
  }
  function confirmarPagarTudo(g, pendG, total) {
    const rec = g.sinal === '+';
    let fechar;
    const ok = async () => {
      fechar();
      try {
        const desfazer = await pagarTudo(pendG);
        toast((rec ? 'Recebido: ' : 'Pago: ') + g.nome + ' (' + pendG.length + ')', 'Desfazer', desfazer);
      } catch (e) { toast(e.message || 'Não foi possível salvar.'); }
    };
    fechar = abrirFolha([
      h('h3', {}, (rec ? 'Receber' : 'Pagar') + ' tudo de ' + g.nome + '?'),
      h('p', { class: 'nota', style: 'margin:0 0 12px' }, pendG.length + (pendG.length === 1 ? ' item pendente' : ' itens pendentes') + ' deste mês vão ficar como ' + (rec ? 'recebidos' : 'pagos') + '. Dá para desfazer logo em seguida.'),
      h('div', { class: 'conf-lista' }, ...pendG.map((l) => h('div', { class: 'conf-linha' }, h('span', {}, L.rotulo(l)), h('span', { class: 'valor' }, L.formatBRL(l.valor))))),
      h('div', { class: 'conf-total' }, h('span', {}, 'Total'), h('span', { class: 'valor' }, L.formatBRL(total))),
      h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: ok }, (rec ? 'Receber ' : 'Pagar ') + pendG.length + (pendG.length === 1 ? ' item' : ' itens')), h('button', { type: 'button', onclick: () => fechar() }, 'Cancelar'))]);
  }

  // ---------- campo de valor com somador ----------
  // Botão "Somar" abre uma lista: vai adicionando valores soltos e usa o total no campo.
  function abrirSomador(inValor) {
    let itens = [];
    const atual = L.parseValor(inValor.value);
    if (atual > 0) itens.push(atual);
    const inNovo = h('input', { type: 'text', inputmode: 'decimal', class: 'valor-grande', placeholder: '0,00' });
    const lista = h('div', { class: 'soma-lista' });
    const totalEl = h('div', { class: 'soma-total' });
    const erro = h('div', { class: 'erro' });
    let fechar;
    function desenhar() {
      lista.replaceChildren(...itens.map((v, i) => h('div', { class: 'soma-item' },
        h('span', {}, L.formatBRL(v)),
        h('button', { type: 'button', 'aria-label': 'Remover', onclick: () => { itens.splice(i, 1); desenhar(); inNovo.focus(); } }, '×'))));
      const total = itens.reduce((a, b) => a + b, 0);
      totalEl.textContent = 'Total (' + itens.length + (itens.length === 1 ? ' valor' : ' valores') + '): ' + L.formatBRL(total);
    }
    function adicionar() {
      const v = L.parseValor(inNovo.value);
      if (!v || v <= 0) { if (inNovo.value.trim() !== '') erro.textContent = 'Valor inválido.'; return false; }
      erro.textContent = '';
      itens.push(v); inNovo.value = ''; desenhar(); inNovo.focus();
      return true;
    }
    inNovo.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); adicionar(); } });
    function usar() {
      if (inNovo.value.trim() !== '' && !adicionar()) return; // não perde o que está digitado
      const total = itens.reduce((a, b) => a + b, 0);
      if (!(total > 0)) { erro.textContent = 'Adicione ao menos um valor.'; return; }
      inValor.value = L.valorParaInput(total);
      inValor.dispatchEvent(new Event('input', { bubbles: true }));
      fechar();
    }
    fechar = abrirFolha([
      h('h3', {}, 'Somar valores'),
      h('p', { class: 'nota' }, 'Digite cada valor e toque em Adicionar. No fim, o total vira o valor do lançamento.'),
      h('div', { class: 'soma-linha' }, inNovo, h('button', { type: 'button', class: 'primario', onclick: adicionar }, 'Adicionar')),
      lista, totalEl, erro,
      h('div', { class: 'acoes' }, h('button', { type: 'button', onclick: () => fechar() }, 'Cancelar'),
        h('button', { type: 'button', class: 'primario', onclick: usar }, 'Usar total')),
    ]);
    desenhar();
    setTimeout(() => inNovo.focus(), 50);
  }

  function campoValor(inValor) {
    return h('div', { class: 'campo' },
      h('div', { class: 'valor-topo' }, h('span', {}, 'Valor'),
        h('button', { type: 'button', class: 'somar', onclick: () => abrirSomador(inValor) }, '＋ Somar valores')),
      inValor);
  }

  // confirmação em dois toques, para ações que não têm desfazer
  function doisToques(btn, textoConfirma, acao) {
    if (btn.dataset.confirma !== '1') { btn.dataset.confirma = '1'; btn.dataset.original = btn.textContent; btn.textContent = textoConfirma; return; }
    acao();
  }

  // ---------- novo lançamento (única ou fixa) / editar avulso ----------
  function abrirFormulario(existente) {
    const hoje = L.hojeISO();
    const mesAtualVisivel = L.chaveMes(estado.ano, estado.mes) === hoje.slice(0, 7);
    let tipo = existente ? existente.tipo : 'despesa';
    let repet = 'unica';
    let tocouPago = !!existente;

    const inValor = h('input', { type: 'text', inputmode: 'decimal', class: 'valor-grande', placeholder: '0,00',
      value: existente ? L.valorParaInput(existente.valor) : '' });
    const inDesc = h('input', { type: 'text', value: existente ? existente.descricao : '' });
    const inData = h('input', { type: 'date', value: existente ? existente.data : (mesAtualVisivel ? hoje : L.chaveMes(estado.ano, estado.mes) + '-01') });
    const inPago = h('input', { type: 'checkbox' });
    inPago.checked = existente ? existente.status === 'pago' : L.statusPadrao(inData.value, hoje) === 'pago';
    const txtData = h('span', {}, 'Data');
    const catNovo = campoCategoria(existente && existente.categoria);
    const erro = h('div', { class: 'erro' });
    // parcelado
    let modoParcela = 'parcela';
    const inParcelas = h('input', { type: 'number', inputmode: 'numeric', min: '2', max: '120', value: '2' });
    const previa = h('p', { class: 'nota' });
    const btnDaParcela = h('button', { type: 'button', onclick: () => trocarModo('parcela') }, 'Valor da parcela');
    const btnDoTotal = h('button', { type: 'button', onclick: () => trocarModo('total') }, 'Valor total');
    const blocoParcelas = h('div', { style: 'display:none' },
      h('label', { class: 'campo' }, 'Número de parcelas', inParcelas),
      h('div', { class: 'seg' }, btnDaParcela, btnDoTotal),
      previa);
    const linhaPago = h('label', { class: 'linha' }, inPago, 'Já foi pago/recebido');
    function trocarModo(m) {
      modoParcela = m;
      btnDaParcela.className = m === 'parcela' ? 'on neutro' : '';
      btnDoTotal.className = m === 'total' ? 'on neutro' : '';
      atualizarPrevia();
    }
    function atualizarPrevia() {
      const v = L.parseValor(inValor.value), n = parseInt(inParcelas.value, 10);
      if (!v || !(n >= 2 && n <= 120) || !inData.value) { previa.textContent = ''; return; }
      const ps = L.gerarParcelas({ valor: v, data: inData.value, n, modo: modoParcela });
      const total = ps.reduce((s, x) => s + x.valor, 0);
      previa.textContent = n + ' parcelas de ' + L.formatBRL(ps[0].valor) + ' (total ' + L.formatBRL(total) + '), de '
        + L.formatData(ps[0].data) + ' a ' + L.formatData(ps[n - 1].data) + '/' + ps[n - 1].data.slice(2, 4);
    }
    [inValor, inParcelas, inData].forEach((i) => i.addEventListener('input', atualizarPrevia));
    inData.addEventListener('change', atualizarPrevia);

    inPago.addEventListener('change', () => { tocouPago = true; });
    inData.addEventListener('change', () => {
      if (!tocouPago && repet === 'unica' && inData.value) inPago.checked = L.statusPadrao(inData.value, hoje) === 'pago';
    });

    const btnRec = h('button', { type: 'button', onclick: () => trocarTipo('receita') }, 'Receita');
    const btnDes = h('button', { type: 'button', onclick: () => trocarTipo('despesa') }, 'Despesa');
    function trocarTipo(t) {
      tipo = t;
      btnRec.className = tipo === 'receita' ? 'on receita' : '';
      btnDes.className = tipo === 'despesa' ? 'on despesa' : '';
      inDesc.placeholder = tipo === 'receita' ? 'Ex.: Salário' : 'Ex.: Mercado';
      catNovo.el.style.display = tipo === 'despesa' ? '' : 'none';
    }
    trocarTipo(tipo);

    const btnUnica = h('button', { type: 'button', onclick: () => trocarRepet('unica') }, 'Única');
    const btnFixa = h('button', { type: 'button', onclick: () => trocarRepet('fixa') }, 'Fixa');
    const btnParc = h('button', { type: 'button', onclick: () => trocarRepet('parcelada') }, 'Parcelada');
    function trocarRepet(r) {
      repet = r;
      btnUnica.className = r === 'unica' ? 'on neutro' : '';
      btnFixa.className = r === 'fixa' ? 'on neutro' : '';
      btnParc.className = r === 'parcelada' ? 'on neutro' : '';
      blocoParcelas.style.display = r === 'parcelada' ? '' : 'none';
      linhaPago.style.display = r === 'parcelada' ? 'none' : ''; // parcelas seguem a data: passada = paga, futura = pendente
      txtData.textContent = r === 'fixa' ? 'Primeiro vencimento (repete todo mês até você excluir)'
        : r === 'parcelada' ? 'Data da primeira parcela (as outras seguem mês a mês)' : 'Data';
      // fixo começa pendente: valor e data podem variar, você confirma quando pagar
      if (!tocouPago) inPago.checked = r === 'fixa' ? false : L.statusPadrao(inData.value, hoje) === 'pago';
      if (r === 'parcelada') { trocarModo(modoParcela); atualizarPrevia(); }
    }
    trocarRepet('unica');
    trocarModo('parcela');

    let fechar;
    async function salvar() {
      const valor = L.parseValor(inValor.value);
      if (!valor || valor <= 0) { erro.textContent = 'Informe um valor maior que zero.'; return; }
      if (!inData.value) { erro.textContent = 'Informe a data.'; return; }
      const descricao = inDesc.value.trim() || (tipo === 'receita' ? 'Receita' : 'Despesa');
      const categoria = tipo === 'despesa' ? catNovo.valor() : null;

      if (!existente && repet === 'parcelada') {
        const n = parseInt(inParcelas.value, 10);
        if (!(n >= 2 && n <= 120)) { erro.textContent = 'Informe de 2 a 120 parcelas.'; return; }
        const ps = L.gerarParcelas({ valor, data: inData.value, n, modo: modoParcela });
        if (ps.some((p) => p.valor <= 0)) { erro.textContent = 'O valor total é pequeno demais para esse número de parcelas.'; return; }
        const grupoId = (self.crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2);
        for (const p of ps) {
          await DB.salvarLancamento({ tipo, valor: p.valor, descricao, data: p.data, status: L.statusPadrao(p.data, hoje), grupoId, parcela: p.parcela, parcelaTotal: n, categoria: categoria });
        }
        fechar();
        estado.ano = +inData.value.slice(0, 4); estado.mes = +inData.value.slice(5, 7);
        await recarregar();
        return;
      }

      if (!existente && repet === 'fixa') {
        const inicio = inData.value.slice(0, 7);
        const f = await DB.salvarFixo({ tipo, valor, descricao, dia: +inData.value.slice(8, 10), inicio, fim: null, categoria });
        // 1º vencimento que já chegou e foi deixado como pendente: fica pendente de propósito, não paga sozinho
        if (inPago.checked || inData.value <= hoje) await DB.salvarExcecao({ id: excId(f.id, inicio), fixoId: f.id, mes: inicio, status: inPago.checked ? 'pago' : 'pendente' });
        fechar();
        estado.ano = +inicio.slice(0, 4); estado.mes = +inicio.slice(5, 7);
        await recarregar();
        return;
      }

      const l = existente || {};
      Object.assign(l, { tipo, valor, descricao, data: inData.value, status: inPago.checked ? 'pago' : 'pendente', categoria });
      if (!inPago.checked && inData.value <= hoje) l.manualPendente = true; else delete l.manualPendente;
      await DB.salvarLancamento(l);
      fechar();
      estado.ano = +l.data.slice(0, 4); estado.mes = +l.data.slice(5, 7);
      await recarregar();
    }

    const btnExcluir = existente && h('button', { type: 'button', class: 'perigo', onclick: (e) =>
      doisToques(e.currentTarget, 'Toque de novo para excluir', async () => { await DB.excluirLancamento(existente.id); fechar(); await recarregar(); }) }, 'Excluir');

    fechar = abrirFolha([
      h('h3', {}, existente ? 'Editar lançamento' : 'Novo lançamento'),
      !existente && h('button', { type: 'button', class: 'link-fatura', onclick: () => { fechar(); abrirImportacao(); } }, ico('documento'), 'Importar fatura do cartão (PDF)'),
      h('div', { class: 'seg' }, btnRec, btnDes),
      !existente && h('div', { class: 'seg tres' }, btnUnica, btnFixa, btnParc),
      campoValor(inValor),
      h('label', { class: 'campo' }, 'Descrição', inDesc),
      catNovo.el,
      h('label', { class: 'campo' }, txtData, inData),
      blocoParcelas,
      linhaPago,
      erro,
      h('div', { class: 'acoes' }, btnExcluir, h('button', { type: 'button', class: 'primario', onclick: salvar }, 'Salvar')),
    ]);
    if (!existente) setTimeout(() => { const a = document.activeElement; if (!a || !a.closest || !a.closest('.folha') || a === document.body) inValor.focus(); }, 50);
  }

  // ---------- editar / excluir uma parcela ----------
  function abrirFormularioParcela(l) {
    const grupo = estado.lancs.filter((x) => x.grupoId === l.grupoId);
    const inValor = h('input', { type: 'text', inputmode: 'decimal', class: 'valor-grande', value: L.valorParaInput(l.valor) });
    const inDesc = h('input', { type: 'text', value: l.descricao });
    const inData = h('input', { type: 'date', value: l.data });
    const inPago = h('input', { type: 'checkbox' });
    inPago.checked = l.status === 'pago';
    const catP = campoCategoria(l.categoria);
    const erro = h('div', { class: 'erro' });
    const zona = h('div');
    let fechar;

    function lerCampos() {
      const valor = L.parseValor(inValor.value);
      if (!valor || valor <= 0) { erro.textContent = 'Informe um valor maior que zero.'; return null; }
      if (!inData.value) { erro.textContent = 'Informe a data.'; return null; }
      erro.textContent = '';
      return { valor, descricao: inDesc.value.trim() || l.descricao, data: inData.value, status: inPago.checked ? 'pago' : 'pendente', categoria: catP.valor() };
    }

    async function aplicar(escopo) {
      const c = lerCampos();
      if (!c) { mostrar('botoes'); return; }
      const alvo = estado.lancs.find((x) => x.id === l.id);
      alvo.data = c.data; alvo.status = c.status; // data e "pago" valem só para esta parcela
      alvo.valor = c.valor; alvo.descricao = c.descricao; alvo.categoria = c.categoria;
      if (c.status === 'pendente' && c.data <= L.hojeISO()) alvo.manualPendente = true; else delete alvo.manualPendente;
      await DB.salvarLancamento(alvo);
      if (escopo === 'seguintes') {
        for (const x of grupo.filter((g) => g.parcela > l.parcela)) {
          x.valor = c.valor; x.descricao = c.descricao; x.categoria = c.categoria;
          await DB.salvarLancamento(x);
        }
      }
      fechar(); await recarregar();
    }

    async function salvar() {
      const c = lerCampos();
      if (!c) return;
      if (c.valor === l.valor && c.descricao === l.descricao && c.categoria === (l.categoria || null)) await aplicar('esta');
      else if (grupo.some((g) => g.parcela > l.parcela)) mostrar('escopo');
      else await aplicar('esta');
    }

    async function excluir(escopo) {
      if (escopo === 'esta') {
        await DB.excluirLancamento(l.id);
      } else {
        const apagar = grupo.filter((g) => g.parcela >= l.parcela);
        for (const g of apagar) await DB.excluirLancamento(g.id);
        // as que sobram passam a ser "x de (parcela-1)"
        for (const g of grupo.filter((x) => x.parcela < l.parcela)) { g.parcelaTotal = l.parcela - 1; await DB.salvarLancamento(g); }
      }
      fechar(); await recarregar();
    }

    function mostrar(modo) {
      if (modo === 'escopo') {
        zona.replaceChildren(
          h('p', { class: 'nota' }, 'Aplicar valor e descrição a quais parcelas?'),
          h('div', { class: 'acoes' },
            h('button', { type: 'button', onclick: () => aplicar('esta') }, 'Só esta'),
            h('button', { type: 'button', class: 'primario', onclick: () => aplicar('seguintes') }, 'Esta e as seguintes')),
          h('div', { class: 'acoes', style: 'margin-top:8px' }, h('button', { type: 'button', onclick: () => mostrar('botoes') }, 'Voltar')));
      } else {
        const temSeguintes = grupo.some((g) => g.parcela > l.parcela);
        zona.replaceChildren(
          h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: salvar }, 'Salvar')),
          h('div', { class: 'acoes', style: 'margin-top:8px' },
            h('button', { type: 'button', class: 'perigo', onclick: (e) => doisToques(e.currentTarget, 'Toque de novo', () => excluir('esta')) }, 'Excluir esta'),
            temSeguintes && h('button', { type: 'button', class: 'perigo', onclick: (e) => doisToques(e.currentTarget, 'Toque de novo', () => excluir('seguintes')) }, 'Excluir esta e seguintes')));
      }
    }
    mostrar('botoes');

    fechar = abrirFolha([
      h('h3', {}, 'Parcela ' + l.parcela + ' de ' + l.parcelaTotal),
      campoValor(inValor),
      h('label', { class: 'campo' }, 'Descrição', inDesc),
      catP.el,
      h('label', { class: 'campo' }, 'Data', inData),
      h('label', { class: 'linha' }, inPago, 'Já foi pago/recebido'),
      erro,
      zona,
    ]);
  }

  // ---------- editar uma ocorrência de fixo ----------
  function abrirFormularioFixo(l) {
    const f = estado.fixos.find((x) => x.id === l.fixoId);
    if (!f) return;
    const inValor = h('input', { type: 'text', inputmode: 'decimal', class: 'valor-grande', value: L.valorParaInput(l.valor) });
    const inDesc = h('input', { type: 'text', value: l.descricao });
    const inPago = h('input', { type: 'checkbox' });
    inPago.checked = l.status === 'pago';
    const catF = campoCategoria(f.categoria);
    const erro = h('div', { class: 'erro' });
    const zona = h('div');
    const nomeMes = L.MESES[+l.mes.slice(5, 7) - 1];
    let fechar;

    function lerCampos() {
      const valor = L.parseValor(inValor.value);
      if (!valor || valor <= 0) { erro.textContent = 'Informe um valor maior que zero.'; return null; }
      erro.textContent = '';
      return { valor, descricao: inDesc.value.trim() || f.descricao, status: inPago.checked ? 'pago' : 'pendente' };
    }

    async function salvar() {
      const c = lerCampos();
      if (!c) return;
      if (catF.valor() !== (f.categoria || null)) { f.categoria = catF.valor(); await DB.salvarFixo(f); } // categoria vale para o fixo todo
      if (c.valor === l.valor && c.descricao === l.descricao) { // só mudou o "pago"
        const e = excDe(f.id, l.mes);
        e.status = c.status;
        await DB.salvarExcecao(e);
        fechar(); await recarregar();
      } else {
        mostrar('escopo');
      }
    }

    async function aplicar(escopo) {
      const c = lerCampos();
      if (!c) { mostrar('botoes'); return; }
      if (escopo === 'mes') {
        const e = excDe(f.id, l.mes);
        e.valor = c.valor !== f.valor ? c.valor : null;
        e.descricao = c.descricao !== f.descricao ? c.descricao : null;
        e.status = c.status;
        await DB.salvarExcecao(e);
      } else {
        await aplicarDaquiPraFrente(f, l.mes, c);
      }
      fechar(); await recarregar();
    }

    async function pular() {
      const e = excDe(f.id, l.mes);
      e.pulado = true;
      await DB.salvarExcecao(e);
      fechar(); await recarregar();
    }

    async function encerrar() {
      const pago = l.status === 'pago'; // ocorrência já paga não some: o fixo termina neste mês
      const ultimoMes = pago ? l.mes : L.chaveAnterior(l.mes);
      const doFixo = estado.excecoes.filter((e) => e.fixoId === f.id);
      if (ultimoMes < f.inicio) {
        for (const e of doFixo) await DB.excluirExcecao(e.id);
        await DB.excluirFixo(f.id);
      } else {
        for (const e of doFixo) if (pago ? e.mes > l.mes : e.mes >= l.mes) await DB.excluirExcecao(e.id);
        f.fim = ultimoMes;
        await DB.salvarFixo(f);
      }
      fechar(); await recarregar();
    }

    function mostrar(modo) {
      if (modo === 'escopo') {
        zona.replaceChildren(
          h('p', { class: 'nota' }, 'Aplicar a qual(is) mês(es)?'),
          h('div', { class: 'acoes' },
            h('button', { type: 'button', onclick: () => aplicar('mes') }, 'Só este mês'),
            h('button', { type: 'button', class: 'primario', onclick: () => aplicar('adiante') }, 'Este e os próximos')),
          h('div', { class: 'acoes', style: 'margin-top:8px' }, h('button', { type: 'button', onclick: () => mostrar('botoes') }, 'Voltar')));
      } else {
        zona.replaceChildren(
          h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: salvar }, 'Salvar')),
          h('div', { class: 'acoes', style: 'margin-top:8px' },
            h('button', { type: 'button', class: 'perigo', onclick: (e) => doisToques(e.currentTarget, 'Toque de novo', pular) }, 'Pular este mês'),
            h('button', { type: 'button', class: 'perigo', onclick: (e) => doisToques(e.currentTarget, 'Toque de novo', encerrar) },
              l.status === 'pago' ? 'Encerrar após este mês' : 'Encerrar a partir deste mês')));
      }
    }
    mostrar('botoes');

    fechar = abrirFolha([
      h('h3', {}, 'Fixo · ' + nomeMes),
      campoValor(inValor),
      h('label', { class: 'campo' }, 'Descrição', inDesc),
      l.tipo === 'despesa' && catF.el,
      h('label', { class: 'linha' }, inPago, 'Já foi pago/recebido'),
      erro,
      zona,
    ]);
  }

  // "este e os próximos": o fixo antigo termina no mês anterior e um novo começa neste mês
  async function aplicarDaquiPraFrente(f, chave, c) {
    const futuras = estado.excecoes.filter((e) => e.fixoId === f.id && e.mes >= chave);
    let alvo;
    if (chave === f.inicio) { // é o primeiro mês: basta alterar o próprio fixo
      f.valor = c.valor; f.descricao = c.descricao;
      alvo = await DB.salvarFixo(f);
    } else {
      const fimOriginal = f.fim;
      f.fim = L.chaveAnterior(chave);
      await DB.salvarFixo(f);
      alvo = await DB.salvarFixo({ tipo: f.tipo, valor: c.valor, descricao: c.descricao, dia: f.dia, inicio: chave, fim: fimOriginal, categoria: f.categoria || null });
      for (const e of futuras) { // pagos/pulados dos meses seguintes acompanham o fixo novo
        await DB.excluirExcecao(e.id);
        await DB.salvarExcecao(Object.assign({}, e, { id: excId(alvo.id, e.mes), fixoId: alvo.id }));
      }
    }
    // neste mês vale o valor novo, sem sobras de ajustes antigos
    await DB.salvarExcecao({ id: excId(alvo.id, chave), fixoId: alvo.id, mes: chave, status: c.status });
  }


  // ---------- importar fatura do cartão (PDF do Itaú) ----------
  // O PDF é lido aqui no aparelho (biblioteca pdf.js, na pasta vendor). Nada é enviado para fora.
  async function extrairItensPDF(arquivo) {
    if (self.__extrairItensTeste) return self.__extrairItensTeste(arquivo); // gancho dos testes
    const buf = await arquivo.arrayBuffer();
    const pdfjs = await import('./vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', location.href).href;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    const paginas = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const pg = await doc.getPage(p);
      const tc = await pg.getTextContent();
      paginas.push(tc.items.filter((i) => i.str && i.str.trim()).map((i) => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width })));
    }
    return paginas;
  }

  function abrirImportacao() {
    const hoje = L.hojeISO();
    const memoria = Object.assign({}, estado.cfg.catMemoria || {});
    const zona = h('div');
    const entrada = h('input', { type: 'file', accept: 'application/pdf,.pdf', style: 'display:none' });
    let fechar;

    function mensagem(txt, classe) { zona.replaceChildren(h('p', { class: classe || 'nota' }, txt), botaoEscolher()); }
    const botaoEscolher = () => h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: () => entrada.click() }, 'Escolher o PDF da fatura'));

    entrada.addEventListener('change', async () => {
      const arq = entrada.files && entrada.files[0];
      if (!arq) return;
      zona.replaceChildren(h('p', { class: 'nota' }, 'Lendo a fatura…'));
      try {
        const fat = Fatura.lerFatura(await extrairItensPDF(arq));
        entrada.value = '';
        if (!fat.ok) { mensagem(fat.erro, 'erro'); return; }
        revisar(fat);
      } catch (e) {
        entrada.value = '';
        const senha = e && (e.name === 'PasswordException' || /password/i.test(String(e.message)));
        mensagem(senha ? 'Esse PDF tem senha. Abra no leitor de PDF, salve uma cópia sem senha e tente de novo.' : 'Não consegui ler esse arquivo. Confira se é o PDF da fatura (não uma foto) e se há internet na primeira vez.', 'erro');
      }
    });

    function revisar(fat) {
      const chaves = Fatura.chavesItens(fat);
      const importadas = new Set(estado.lancs.map((l) => l.impKey).filter(Boolean));
      // compras já lançadas à mão: mesmo valor, perto do vencimento; cada lançamento casa com uma compra só
      const usados = new Set();
      const dia = (d) => Date.parse(d + 'T12:00:00Z') / 864e5;
      const linhas = fat.itens.map((it, k) => {
        let dup = null;
        if (importadas.has(chaves[k])) dup = 'importada';
        else if (it.valor > 0) {
          const m = estado.lancs.find((l) => !usados.has(l.id) && !l.impKey && l.tipo === 'despesa' && l.valor === it.valor
            && Math.abs(dia(l.data) - dia(fat.vencimento)) <= 35);
          if (m) { usados.add(m.id); dup = 'lancada'; }
        }
        const sug = Fatura.sugerirCategoria(it, memoria);
        return { it, chave: chaves[k], dup, sel: !dup, cat: sug, sug };
      });
      const titulares = [...new Set(fat.itens.map((i) => i.titular))];
      const resumo = h('div', { class: 'imp-resumo' });
      const lista = h('div', { class: 'imp-lista' });
      const botao = h('button', { type: 'button', class: 'primario' });
      const erro = h('div', { class: 'erro' });
      const chips = h('div', { class: 'chips', style: 'margin:8px 0' });

      const totalSel = () => linhas.filter((x) => x.sel).reduce((s, x) => s + x.it.valor, 0);
      function atualizar() {
        const n = linhas.filter((x) => x.sel).length;
        botao.textContent = n ? 'Importar ' + n + ' · ' + L.formatBRL(totalSel()) : 'Nenhum item marcado';
        botao.disabled = !n;
        chips.replaceChildren(...titulares.filter((t) => t).map((t) => {
          const meus = linhas.filter((x) => x.it.titular === t && !x.dup);
          const todos = meus.length && meus.every((x) => x.sel);
          const soma = linhas.filter((x) => x.it.titular === t).reduce((s, x) => s + x.it.valor, 0);
          return h('button', { type: 'button', class: 'chip' + (todos ? ' on' : ''), onclick: () => { meus.forEach((x) => { x.sel = !todos; }); desenharLista(); atualizar(); } },
            t + ' · ' + L.formatBRL(soma));
        }));
      }
      function desenharLista() {
        lista.replaceChildren(...linhas.map((x) => {
          const cb = h('input', { type: 'checkbox' });
          cb.checked = x.sel;
          cb.addEventListener('change', () => { x.sel = cb.checked; atualizar(); });
          const sel = h('select', { 'aria-label': 'Categoria' }, h('option', { value: '' }, 'Sem categoria'), ...L.CATEGORIAS.map((c) => h('option', { value: c.id }, c.nome)));
          sel.value = x.cat || '';
          sel.addEventListener('change', () => { x.cat = sel.value || null; });
          const neg = x.it.valor < 0;
          const sub = [x.it.data, x.it.titular, x.it.parcela ? 'parcela ' + x.it.parcela + '/' + x.it.parcelaTotal : '',
            neg ? 'estorno' : '', x.dup === 'importada' ? 'já importada antes' : x.dup === 'lancada' ? 'parece já lançada' : ''].filter(Boolean).join(' · ');
          return h('div', { class: 'imp-item' + (x.dup ? ' dup' : '') },
            cb,
            h('div', { class: 'imp-meio' }, h('div', { class: 'imp-desc' }, x.it.desc), h('div', { class: 'sub' }, sub), neg ? null : sel),
            h('div', { class: 'imp-val ' + (neg ? 'pos' : 'neg') }, (neg ? '+' : '') + L.formatBRL(Math.abs(x.it.valor))));
        }));
      }

      const dv = fat.vencimento.split('-').reverse().join('/');
      resumo.replaceChildren(
        h('div', { class: 'imp-cab' }, 'Vencimento ' + dv + (fat.cartaoFinal ? ' · cartão final ' + fat.cartaoFinal : '')),
        h('div', { class: fat.confere ? 'imp-ok' : 'erro' }, fat.confere
          ? '✓ Conferido: as ' + fat.itens.length + ' compras somam ' + L.formatBRL(fat.somaItens) + ', igual ao total da fatura.'
          : '⚠ As compras lidas somam ' + L.formatBRL(fat.somaItens) + ' e a fatura diz ' + (fat.totalLancamentos != null ? L.formatBRL(fat.totalLancamentos) : '—') + '. Confira antes de importar.'),
        h('p', { class: 'nota', style: 'margin:6px 0 0' }, 'Entram como despesas pendentes no dia do vencimento. Desmarque o que não quiser. Toque no nome do titular para marcar ou desmarcar todas as compras dele.'));

      botao.addEventListener('click', async () => {
        const marcados = linhas.filter((x) => x.sel);
        if (!marcados.length) return;
        botao.disabled = true; botao.textContent = 'Importando…';
        try {
          const status = L.statusPadrao(fat.vencimento, hoje);
          for (const x of marcados) {
            const neg = x.it.valor < 0;
            const l = { tipo: neg ? 'receita' : 'despesa', valor: Math.abs(x.it.valor), descricao: x.it.desc + (neg ? ' (estorno)' : ''),
              data: fat.vencimento, status, categoria: neg ? null : x.cat, impKey: x.chave, origem: 'fatura' };
            if (x.it.titular) l.titular = x.it.titular;
            if (x.it.parcela) { l.parcela = x.it.parcela; l.parcelaTotal = x.it.parcelaTotal; }
            await DB.salvarLancamento(l);
            // lembra a categoria escolhida para esse estabelecimento na próxima fatura
            const k = Fatura.chaveMemoria(x.it.desc);
            if (k && !neg && x.cat !== x.sug) memoria[k] = x.cat;
          }
          const chavesMem = Object.keys(memoria);
          if (chavesMem.length > 600) chavesMem.slice(0, chavesMem.length - 600).forEach((k) => delete memoria[k]);
          await DB.salvarConfig('catMemoria', memoria);
          fechar();
          estado.ano = +fat.vencimento.slice(0, 4); estado.mes = +fat.vencimento.slice(5, 7);
          await recarregar();
        } catch (e) {
          erro.textContent = 'Algo deu errado ao importar. Nada foi perdido; tente de novo.';
          botao.disabled = false; atualizar();
        }
      });

      desenharLista(); atualizar();
      zona.replaceChildren(resumo, chips, lista, erro,
        h('div', { class: 'acoes imp-acoes' }, h('button', { type: 'button', onclick: () => fechar() }, 'Cancelar'), botao));
    }

    zona.replaceChildren(
      h('p', { class: 'nota' }, 'Escolha o PDF da fatura do cartão Itaú. A leitura é feita neste aparelho; o arquivo não é enviado para lugar nenhum.'),
      botaoEscolher());
    fechar = abrirFolha([h('h3', {}, 'Importar fatura do cartão'), entrada, zona]);
  }

  // ---------- atualizar o app ----------
  // Apaga só os arquivos guardados do app (cache) e o service worker; o banco com os lançamentos não é tocado.
  const VERSAO_APP = '20';
  async function atualizarApp(btn) {
    btn.textContent = 'Atualizando…'; btn.disabled = true;
    try {
      if (!navigator.onLine) throw new Error('offline');
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const r of regs) await r.unregister();
      }
      if (self.caches) for (const k of await caches.keys()) await caches.delete(k);
      location.reload();
    } catch (e) {
      btn.disabled = false; btn.textContent = 'Sem internet. Tente de novo';
    }
  }

  // ---------- ajustes ----------
  // ---------- gaveta lateral ----------
  function abrirGaveta(titulo, conteudo) {
    const fundo = h('div', { class: 'gaveta-fundo', onclick: (e) => { if (e.target === fundo) fechar(); } });
    const painel = h('aside', { class: 'gaveta', role: 'dialog', 'aria-label': titulo },
      h('div', { class: 'gaveta-topo' }, h('h3', {}, titulo),
        h('button', { class: 'icone', 'aria-label': 'Fechar', onclick: () => fechar() }, '✕')),
      h('div', { class: 'gaveta-corpo' }, conteudo));
    fundo.append(painel);
    const tecla = (e) => { if (e.key === 'Escape') fechar(); };
    function fechar() {
      document.removeEventListener('keydown', tecla);
      fundo.classList.remove('aberta');
      setTimeout(() => fundo.remove(), 180);
    }
    document.addEventListener('keydown', tecla);
    document.body.append(fundo);
    requestAnimationFrame(() => fundo.classList.add('aberta'));
    return fechar;
  }

  // ---------- ajustes ----------
  function abrirAjustes() {
    const inSaldo = h('input', { type: 'text', inputmode: 'decimal', value: L.valorParaInput(estado.cfg.saldoInicial), placeholder: '0,00' });
    const erroSaldo = h('div', { class: 'erro' });
    const msg = h('div', { class: 'aj-msg', role: 'status' });
    const textoUltimoBackup = () => (estado.cfg.ultimoBackup ? 'Último arquivo gerado: ' + estado.cfg.ultimoBackup.split('-').reverse().join('/') : 'Você ainda não gerou nenhum arquivo de backup.');
    const ultimo = h('p', { class: 'nota', style: 'margin:10px 0 0' }, textoUltimoBackup());
    const zonaImport = h('div');
    const caixaTexto = h('textarea', { placeholder: 'Cole aqui o texto do backup.' });
    const entradaArquivo = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' });
    let fechar;
    const aviso = (txt, erro) => { msg.className = 'aj-msg' + (erro ? ' erro' : ' ok'); msg.textContent = txt; };

    async function salvarSaldo() {
      const v = L.parseValor(inSaldo.value);
      if (v == null) { erroSaldo.textContent = 'Valor inválido.'; return; }
      const neg = /^\s*-/.test(inSaldo.value); // aceita saldo negativo se digitar com "-"
      await DB.salvarConfig('saldoInicial', neg ? -v : v);
      await DB.salvarConfig('saldoDefinido', true);
      fechar();
      await recarregar();
    }

    async function gerarArquivo() {
      const json = await DB.exportar();
      await DB.salvarConfig('ultimoBackup', L.hojeISO());
      estado.cfg.ultimoBackup = L.hojeISO();
      ultimo.textContent = textoUltimoBackup();
      desenhar();
      return { json, nome: 'meu-caixa-' + L.hojeISO() + '.json' };
    }

    async function baixar() {
      try {
        const { json, nome } = await gerarArquivo();
        const a = h('a', { href: URL.createObjectURL(new Blob([json], { type: 'application/json' })), download: nome });
        document.body.append(a); a.click(); a.remove();
        aviso('Arquivo ' + nome + ' baixado. Leve para o outro aparelho e use "Carregar arquivo".');
      } catch (e) { aviso('Não consegui gerar o arquivo.', true); }
    }

    async function compartilhar() {
      try {
        const { json, nome } = await gerarArquivo();
        const arq = new File([json], nome, { type: 'application/json' });
        await navigator.share({ files: [arq], title: 'Dados do Meu Caixa' });
        aviso('Arquivo enviado.');
      } catch (e) { if (!e || e.name !== 'AbortError') aviso('Não consegui compartilhar. Use "Baixar arquivo".', true); }
    }

    async function copiar() {
      try { await navigator.clipboard.writeText(await DB.exportar()); aviso('Texto copiado. Cole no outro aparelho em "Colar texto".'); }
      catch (e) { aviso('Não consegui copiar. Use "Baixar arquivo".', true); }
    }

    // ---- receber dados: lê o arquivo, mostra o que tem dentro e pergunta como juntar
    function lerTexto(texto) {
      let d;
      try { d = DB.lerBackup(texto); } catch (e) { zonaImport.replaceChildren(h('p', { class: 'erro' }, e.message + '.')); return; }
      const quando = d.geradoEm ? new Date(d.geradoEm).toLocaleDateString('pt-BR') : null;
      const aqui = estado.lancs.length;
      zonaImport.replaceChildren(
        h('div', { class: 'aj-previa' },
          h('strong', {}, 'Arquivo pronto' + (quando ? ' · gerado em ' + quando : '')),
          h('div', {}, d.lancamentos.length + (d.lancamentos.length === 1 ? ' lançamento · ' : ' lançamentos · ') + (d.fixos || []).length + ((d.fixos || []).length === 1 ? ' fixo' : ' fixos')),
          h('div', { class: 'sub' }, 'Neste aparelho há ' + aqui + (aqui === 1 ? ' lançamento.' : ' lançamentos.'))),
        h('div', { class: 'aj-opcoes' },
          h('button', { type: 'button', class: 'primario', onclick: () => aplicar(texto, 'juntar') }, 'Juntar com o que já tenho aqui'),
          h('p', { class: 'nota', style: 'margin:4px 2px 10px' }, 'Nada se perde. Só não leva junto o que você apagou em um dos aparelhos.'),
          h('button', { type: 'button', class: 'perigo', onclick: (e) => doisToques(e.currentTarget, 'Toque de novo: apaga os dados daqui', () => aplicar(texto, 'substituir')) }, 'Substituir tudo por este arquivo'),
          h('p', { class: 'nota', style: 'margin:4px 2px 0' }, 'Deixa este aparelho igual ao arquivo.')));
    }

    async function aplicar(texto, modo) {
      try { await DB.importar(texto, modo); fechar(); await recarregar(); }
      catch (e) { zonaImport.replaceChildren(h('p', { class: 'erro' }, 'Não consegui importar: ' + e.message)); }
    }

    function receberArquivo(arq) {
      if (!arq) return;
      const leitor = new FileReader();
      leitor.onload = () => lerTexto(String(leitor.result));
      leitor.onerror = () => zonaImport.replaceChildren(h('p', { class: 'erro' }, 'Não consegui abrir esse arquivo.'));
      leitor.readAsText(arq);
    }
    entradaArquivo.addEventListener('change', () => { receberArquivo(entradaArquivo.files[0]); entradaArquivo.value = ''; });

    const zona = h('label', { class: 'aj-zona', tabindex: '0' },
      h('span', { class: 'aj-zona-ic' }, '⤒'),
      h('span', { class: 'aj-zona-t' }, 'Carregar arquivo de dados'),
      h('span', { class: 'sub' }, 'Toque para escolher ou arraste o arquivo para cá'),
      entradaArquivo);
    ['dragenter', 'dragover'].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.add('sobre'); }));
    ['dragleave', 'drop'].forEach((ev) => zona.addEventListener(ev, (e) => { e.preventDefault(); zona.classList.remove('sobre'); }));
    zona.addEventListener('drop', (e) => receberArquivo(e.dataTransfer && e.dataTransfer.files[0]));

    const podeCompartilhar = !!(navigator.canShare && navigator.share && (() => { try { return navigator.canShare({ files: [new File(['{}'], 'a.json', { type: 'application/json' })] }); } catch (e) { return false; } })());

    fechar = abrirGaveta('Ajustes', [
      h('section', { class: 'aj-cartao' },
        h('h4', {}, DB.espaco() === 'juntos' ? 'Saldo inicial do Juntos' : 'Saldo inicial'),
        h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Quanto você tem hoje, somando tudo. Os lançamentos pagos somam ou subtraem a partir dele.'),
        inSaldo, erroSaldo,
        h('div', { class: 'acoes', style: 'margin-top:10px' }, h('button', { type: 'button', class: 'primario', onclick: salvarSaldo }, 'Salvar saldo'))),

      cartaoJuntos(() => fechar()),
      cartaoProtecaoJuntos(),
      cartaoSync(() => fechar()),

      h('section', { class: 'aj-cartao' },
        h('h4', {}, 'Levar dados do Privado para outro aparelho'),
        h('p', { class: 'nota', style: 'margin:0 0 12px' }, (Sync.estado().ativo ? 'Com a sincronização ligada, o Privado já fica guardado na nuvem. Este arquivo serve como backup extra.' : 'Sem a sincronização, os dados do Privado ficam só neste aparelho. Gere um arquivo aqui e carregue no outro. Serve também como backup. O Juntos já fica na nuvem, não precisa disso.')),
        h('div', { class: 'aj-botoes' },
          h('button', { type: 'button', class: 'primario', onclick: baixar }, '⬇  Baixar arquivo'),
          podeCompartilhar && h('button', { type: 'button', onclick: compartilhar }, '↗  Compartilhar')),
        ultimo, msg,
        h('div', { class: 'aj-sep' }),
        zona, zonaImport,
        h('details', { class: 'aj-avancado' },
          h('summary', {}, 'Colar ou copiar como texto'),
          h('div', { class: 'acoes', style: 'margin:8px 0' }, h('button', { type: 'button', onclick: copiar }, 'Copiar texto dos dados')),
          caixaTexto,
          h('div', { class: 'acoes', style: 'margin-top:8px' }, h('button', { type: 'button', onclick: () => caixaTexto.value.trim() && lerTexto(caixaTexto.value) }, 'Ler texto colado')))),

      h('section', { class: 'aj-cartao' },
        h('h4', {}, 'Atualizar o aplicativo'),
        h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Baixa a versão mais recente (precisa de internet). Seus lançamentos não são apagados.'),
        h('div', { class: 'acoes' }, h('button', { type: 'button', onclick: (e) => atualizarApp(e.currentTarget) }, 'Atualizar agora')),
        h('p', { class: 'nota', style: 'margin:10px 0 0' }, 'Versão instalada: ' + VERSAO_APP)),
    ]);
  }

  // ---------- Juntos (espaço compartilhado na nuvem) ----------
  const dataBR = (iso) => iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);
  const mesBR = (ym) => L.MESES[+ym.slice(5, 7) - 1] + '/' + ym.slice(0, 4);

  function toast(txt, rotuloAcao, acao) {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    const t = h('div', { class: 'toast' + (acao ? ' com-acao' : ''), role: 'status' }, h('span', {}, txt),
      acao ? h('button', { type: 'button', class: 'toast-acao', onclick: async () => { t.remove(); await acao(); } }, rotuloAcao) : null);
    document.body.append(t);
    setTimeout(() => t.remove(), acao ? 7000 : 4500);
  }
  addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    if (r && (r.offline || estado.espaco === 'juntos')) { toast(r.message || 'Não foi possível salvar.'); e.preventDefault(); }
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && estado.espaco === 'juntos' && juntosPronto() && !document.querySelector('.fundo, .gaveta-fundo')) recarregar();
  });

  function injetarSeletor() {
    const topo = document.getElementById('app').querySelector('.topo');
    if (!topo) return;
    const b = (q, nome) => h('button', { type: 'button', class: estado.espaco === q ? 'on' : '', 'aria-pressed': estado.espaco === q ? 'true' : 'false', onclick: () => trocarEspaco(q) }, nome);
    topo.after(h('div', { class: 'espacos', role: 'group', 'aria-label': 'Espaço' }, b('privado', 'Privado'), b('juntos', 'Juntos')));
  }
  async function trocarEspaco(q) {
    if (estado.espaco === q) return;
    estado.espaco = q; estado.filtroTipo = null; estado.soPendentes = false;
    if (q === 'privado' && estado.tela === 'meta') estado.tela = 'mes';
    await DB.salvarConfig('espaco', q);
    await recarregar();
  }

  function metaDoJuntos() {
    const esp = Juntos.st.espaco || {};
    const cfg = Juntos.lerConfig();
    return { nome: cfg.metaNome || 'Meta', meta: esp.meta_centavos || null, data: esp.data_meta || null, inicial: cfg.metaInicial || 0 };
  }

  // sem conta ou sem espaço ainda: login / criar
  function desenharJuntosSetup() {
    const conteudo = !Nuvem.logado() ? telaLogin()
      : estado.juntosErro ? h('div', { class: 'caixa' }, h('p', { class: 'erro' }, 'Não consegui carregar o Juntos: ' + estado.juntosErro),
        h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: () => recarregar() }, 'Tentar de novo'), h('button', { type: 'button', onclick: () => trocarEspaco('privado') }, 'Voltar ao Privado')))
      : telaCriarEspaco();
    document.getElementById('app').replaceChildren(
      h('div', { class: 'topo' }, h('button', { class: 'icone', 'aria-label': 'Ajustes', onclick: abrirAjustes }, '⚙'), h('div', { class: 'mes' }, 'Juntos'), h('div', { style: 'width:42px' })),
      h('div', { class: 'cx' }, conteudo), barraInferior());
  }

  function telaLogin() {
    const inEmail = h('input', { type: 'email', autocomplete: 'email', placeholder: 'seu@email.com' });
    const inSenha = h('input', { type: 'password', autocomplete: 'current-password', placeholder: 'Senha (8 ou mais caracteres)' });
    const msg = h('div', { class: 'erro', role: 'alert' });
    const btnEntrar = h('button', { type: 'button', class: 'primario' }, 'Entrar');
    const btnCriar = h('button', { type: 'button' }, 'Criar conta');
    async function ir(criar) {
      msg.className = 'erro'; msg.textContent = '';
      if (!inEmail.value.includes('@') || inSenha.value.length < 6) { msg.textContent = 'Digite o e-mail e a senha.'; return; }
      btnEntrar.disabled = btnCriar.disabled = true;
      try {
        if (criar) {
          const entrou = await Nuvem.cadastrar(inEmail.value, inSenha.value);
          if (!entrou) { msg.className = 'aj-msg ok'; msg.textContent = 'Conta criada. Abra o e-mail que você recebeu, confirme, e depois toque em Entrar.'; btnEntrar.disabled = btnCriar.disabled = false; return; }
        } else await Nuvem.entrar(inEmail.value, inSenha.value);
        estado.juntosErro = '';
        await recarregar();
      } catch (e) { msg.textContent = e.message; btnEntrar.disabled = btnCriar.disabled = false; }
    }
    btnEntrar.addEventListener('click', () => ir(false));
    btnCriar.addEventListener('click', () => ir(true));
    inSenha.addEventListener('keydown', (e) => { if (e.key === 'Enter') ir(false); });
    return h('div', { class: 'caixa' },
      h('h3', { style: 'margin:0 0 6px' }, 'Entrar no Juntos'),
      h('p', { class: 'nota', style: 'margin:0 0 14px' }, 'O Juntos é o caderno que vocês dois usam, com receitas, despesas e a meta da viagem. Os seus lançamentos do Privado continuam só neste aparelho. Precisa de internet.'),
      h('label', { class: 'campo' }, 'E-mail', inEmail),
      h('label', { class: 'campo' }, 'Senha', inSenha),
      msg,
      h('div', { class: 'acoes', style: 'margin-top:10px' }, btnEntrar, btnCriar),
      h('p', { class: 'nota', style: 'margin:12px 0 0' }, 'Se você já tem conta no FocoPro, use o mesmo e-mail e senha. A conta é compartilhada, mas os dados não.'));
  }

  function telaCriarEspaco() {
    const inNome = h('input', { type: 'text', value: 'Nossa casa', maxlength: 60 });
    const inMetaNome = h('input', { type: 'text', value: 'Viagem Europa', maxlength: 60 });
    const inMeta = h('input', { type: 'text', inputmode: 'decimal', placeholder: 'Ex.: 20000,00' });
    const hj = new Date();
    const inData = h('input', { type: 'date', value: (hj.getFullYear() + 1) + '-' + String(hj.getMonth() + 1).padStart(2, '0') + '-' + String(hj.getDate()).padStart(2, '0') });
    const erro = h('div', { class: 'erro', role: 'alert' });
    const criar = async () => {
      const meta = inMeta.value.trim() ? L.parseValor(inMeta.value) : null;
      if (!inNome.value.trim()) { erro.textContent = 'Dê um nome.'; return; }
      if (inMeta.value.trim() && !(meta > 0)) { erro.textContent = 'Meta inválida.'; return; }
      try {
        await Juntos.criar(inNome.value.trim(), meta, meta ? (inData.value || null) : null);
        if (inMetaNome.value.trim()) await Juntos.salvarConfig('metaNome', inMetaNome.value.trim());
        estado.tela = 'mes'; await recarregar();
      } catch (e) { erro.textContent = e.message; }
    };
    return h('div', { class: 'caixa' },
      h('h3', { style: 'margin:0 0 6px' }, 'Criar o Juntos'),
      h('p', { class: 'nota', style: 'margin:0 0 12px' }, 'Se alguém já convidou o seu e-mail, o Juntos aparece sozinho: toque em "Verificar convites". Senão, crie agora e convide a outra pessoa depois, em Ajustes.'),
      h('label', { class: 'campo' }, 'Nome do espaço', inNome),
      h('label', { class: 'campo' }, 'Meta (opcional): nome', inMetaNome),
      h('label', { class: 'campo' }, 'Meta (R$)', inMeta),
      h('label', { class: 'campo' }, 'Data da meta', inData),
      erro,
      h('div', { class: 'acoes', style: 'margin-top:10px' }, h('button', { type: 'button', class: 'primario', onclick: criar }, 'Criar o Juntos'), h('button', { type: 'button', onclick: () => recarregar() }, 'Verificar convites')));
  }

  // aba Meta: o que já foi guardado, calculado dos lançamentos da categoria "Guardado (meta)"
  function desenharMeta() {
    const mt = metaDoJuntos();
    const hoje = L.hojeISO();
    const guardados = L.todosLancamentos(estado.lancs, estado.fixos, estado.excecoes, hoje.slice(0, 7))
      .filter((l) => l.tipo === 'despesa' && l.categoria === 'poupanca' && l.status === 'pago')
      .sort((a, b) => (a.data < b.data ? 1 : -1));
    const r = L.resumoCaixinha(mt.meta, mt.data, guardados.map((l) => ({ user_id: l.autorId || '?', valor_centavos: l.valor, data: l.data })), hoje, mt.inicial);
    const off = Juntos.st.offline;
    const meuId = Nuvem.meuId();
    const nomes = (id) => Juntos.nomeDe(id) + (id === meuId ? ' (você)' : '');
    const linha = (rot, val, cls) => h('div', { class: 'cx-linha' }, h('span', {}, rot), h('strong', { class: cls || '' }, val));

    // 1) quanto já tem
    const barra = h('div', { class: 'cx-barra', role: 'progressbar', 'aria-valuenow': r.pct == null ? null : r.pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('div', { class: 'cx-barra-in', style: 'width:' + (r.pct == null ? 0 : Math.max(r.pct, r.total > 0 ? 2 : 0)) + '%' }));
    const cartaoTotal = h('div', { class: 'caixa' },
      h('div', { class: 'cx-nome' }, mt.nome + ' · já guardado'),
      h('div', { class: 'cx-total' }, L.formatBRL(r.total)),
      barra,
      h('div', { class: 'nota', style: 'margin:6px 0 0' }, r.pct != null ? r.pct + '% de ' + L.formatBRL(r.meta) : 'Defina o valor da meta logo abaixo.'));

    // 2) a meta: definir (se ainda não há) ou resumo
    let cartaoMeta;
    if (!r.meta) {
      const inValor = h('input', { type: 'text', inputmode: 'decimal', placeholder: 'Ex.: 20000,00' });
      const inData = h('input', { type: 'date' });
      const erro = h('div', { class: 'erro', role: 'alert' });
      const definir = async () => {
        const v = L.parseValor(inValor.value);
        if (!(v > 0)) { erro.textContent = 'Digite o valor da meta.'; return; }
        if (!inData.value) { erro.textContent = 'Escolha até quando quer juntar.'; return; }
        try { await Juntos.editar({ meta_centavos: v, data_meta: inData.value }); await recarregar(); } catch (e) { erro.textContent = e.message; }
      };
      cartaoMeta = h('div', { class: 'caixa', style: 'margin-top:14px' },
        h('h4', { style: 'margin:0 0 4px' }, 'Qual é a meta?'),
        h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Com o valor e a data, o app calcula quanto guardar por mês.'),
        h('label', { class: 'campo' }, 'Quanto precisam juntar (R$)', inValor),
        h('label', { class: 'campo' }, 'Até quando', inData),
        erro,
        h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', disabled: !!off, onclick: definir }, 'Definir meta')));
    } else {
      const linhas = [
        linha('Meta', L.formatBRL(r.meta) + (mt.data ? ' até ' + dataBR(mt.data) : '')),
        linha('Já tinha guardado antes do app', L.formatBRL(r.inicial)),
        linha('Guardado pelo app', L.formatBRL(r.total - r.inicial)),
        linha('Falta', L.formatBRL(r.falta)),
      ];
      if (r.porMes != null) linhas.push(linha('Por mês para chegar no prazo', L.formatBRL(r.porMes) + ' (' + r.mesesRestantes + (r.mesesRestantes === 1 ? ' mês)' : ' meses)'), 'pos'));
      if (r.ritmo) linhas.push(linha('Ritmo atual (média mensal)', L.formatBRL(r.ritmo)));
      if (r.chegaEm && r.falta > 0) linhas.push(linha('No ritmo atual, chega em', mesBR(r.chegaEm) + (mt.data ? (r.noPrazo ? ' · dentro do prazo' : ' · depois do prazo') : ''), r.noPrazo ? 'pos' : 'neg'));
      if (r.falta === 0) linhas.push(h('p', { class: 'nota', style: 'margin:8px 0 0' }, 'Meta atingida!'));
      if (!mt.data) linhas.push(h('p', { class: 'nota', style: 'margin:8px 0 0' }, 'Sem data, não dá para calcular o valor por mês. Toque em "Editar meta" e escolha uma data.'));
      cartaoMeta = h('div', { class: 'caixa', style: 'margin-top:14px' },
        h('h4', { style: 'margin:0 0 8px' }, 'A meta'),
        ...linhas,
        h('div', { class: 'acoes', style: 'margin-top:14px' },
          h('button', { type: 'button', class: 'primario', disabled: !!off, onclick: abrirGuardar }, '＋ Guardar na meta'),
          h('button', { type: 'button', disabled: !!off, onclick: () => abrirEditarMeta() }, 'Editar meta'),
          h('button', { type: 'button', disabled: !!off, onclick: abrirInicial }, 'Já tinha guardado')));
    }

    // 3) simulador
    let cartaoSim = null;
    if (r.meta && r.falta > 0) {
      const sim = estado.sim || (estado.sim = { mensal: r.porMes ? L.valorParaInput(r.porMes) : '', taxa: '' });
      const inMensal = h('input', { type: 'text', inputmode: 'decimal', value: sim.mensal, placeholder: 'Ex.: 1500,00' });
      const inTaxa = h('input', { type: 'text', inputmode: 'decimal', value: sim.taxa, placeholder: '0 = sem rendimento' });
      const saida = h('div', { 'aria-live': 'polite' });
      const calcular = () => {
        sim.mensal = inMensal.value; sim.taxa = inTaxa.value;
        const mensal = L.parseValor(inMensal.value) || 0;
        const taxa = L.parsePercentual(inTaxa.value) || 0;
        const x = L.simularMeta({ meta: r.meta, atual: r.total, mensal, taxaAno: taxa, hoje, dataMeta: mt.data });
        const ls = [];
        if (x.meses == null) ls.push(h('p', { class: 'nota', style: 'margin:8px 0 0' }, mensal > 0 ? 'Com esse valor a meta não é atingida em 50 anos.' : 'Digite quanto vão guardar por mês.'));
        else {
          ls.push(linha('Chegam em', mesBR(x.chegaEm) + ' (' + x.meses + (x.meses === 1 ? ' mês)' : ' meses)')));
          if (x.noPrazo != null) {
            const atraso = x.meses - x.mesesRestantes;
            ls.push(linha('Frente ao prazo', x.noPrazo ? 'dentro do prazo' : atraso + (atraso === 1 ? ' mês' : ' meses') + ' depois', x.noPrazo ? 'pos' : 'neg'));
          }
          ls.push(linha('Sai do bolso', L.formatBRL(x.doBolso)));
          if (taxa > 0) ls.push(linha('Rendimento estimado', L.formatBRL(x.rendimento)));
        }
        if (x.precisaPorMes != null) ls.push(linha('Para chegar no prazo' + (taxa > 0 ? ' (com esse rendimento)' : ''), L.formatBRL(x.precisaPorMes) + ' por mês', 'pos'));
        saida.replaceChildren(...ls);
      };
      inMensal.addEventListener('input', calcular); inTaxa.addEventListener('input', calcular);
      cartaoSim = h('div', { class: 'caixa', style: 'margin-top:14px' },
        h('h4', { style: 'margin:0 0 4px' }, 'Simulador'),
        h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Teste quanto guardar por mês. O rendimento é por ano (ex.: 10 para 10% ao ano) e é só uma estimativa, não uma garantia.'),
        h('label', { class: 'campo' }, 'Guardar por mês (R$)', inMensal),
        h('label', { class: 'campo' }, 'Rendimento ao ano (%)', inTaxa),
        saida);
      calcular();
    }

    document.getElementById('app').replaceChildren(
      h('div', { class: 'topo' }, h('button', { class: 'icone', 'aria-label': 'Ajustes', onclick: abrirAjustes }, '⚙'), h('div', { class: 'mes' }, 'Meta'), h('div', { style: 'width:42px' })),
      h('div', { class: 'cx' },
        off ? h('div', { class: 'aviso', style: 'margin-bottom:12px' }, 'Sem conexão: mostrando os dados de ' + new Date(off).toLocaleDateString('pt-BR') + '. Para guardar, volte a ficar online.') : null,
        cartaoTotal,
        cartaoMeta,
        cartaoSim,
        Juntos.st.membros.length ? h('div', { class: 'caixa', style: 'margin-top:14px' }, h('h4', { style: 'margin:0 0 8px' }, 'Quem guardou'),
          ...Juntos.st.membros.map((m) => linha(nomes(m.user_id), L.formatBRL(r.porPessoa[m.user_id] || 0)))) : null,
        h('div', { class: 'caixa', style: 'margin-top:14px' }, h('h4', { style: 'margin:0 0 8px' }, 'Últimos aportes'),
          guardados.length ? guardados.slice(0, 8).map((l) => h('div', { class: 'cx-ap' }, h('div', {}, h('div', {}, l.autorNome || 'Membro'), h('div', { class: 'sub' }, dataBR(l.data) + (l.fixo ? ' · fixo' : ''))), h('div', { class: 'cx-ap-v' }, L.formatBRL(l.valor))))
            : h('p', { class: 'nota', style: 'margin:0' }, 'Nada guardado ainda. Toque em "Guardar na meta" quando depositar.')),
        h('p', { class: 'nota', style: 'margin:14px 4px 0' }, 'Cada valor guardado entra no Juntos como despesa na categoria "Guardado (meta)" e aparece na lista do mês. Para guardar todo mês, crie um lançamento fixo nessa categoria.')),
      barraInferior());
  }

  // quanto os dois já tinham guardado para a meta antes de usar o app
  function abrirInicial() {
    const mt = metaDoJuntos();
    const inValor = h('input', { type: 'text', inputmode: 'decimal', class: 'valor-grande', placeholder: '0,00', value: mt.inicial ? L.valorParaInput(mt.inicial) : '' });
    const erro = h('div', { class: 'erro', role: 'alert' });
    let fechar;
    const salvar = async () => {
      const txt = inValor.value.trim();
      const v = txt ? L.parseValor(txt) : 0;
      if (txt && !(v >= 0)) { erro.textContent = 'Valor inválido.'; return; }
      try { await Juntos.salvarConfig('metaInicial', v || 0); fechar(); await recarregar(); } catch (e) { erro.textContent = e.message; }
    };
    fechar = abrirFolha([
      h('h3', {}, 'Já tinha guardado'),
      h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Quanto os dois já tinham separado para esta meta antes de usar o app (poupança, conta, investimento). Entra no total guardado, mas não aparece em "Quem guardou".'),
      campoValor(inValor), erro,
      h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: salvar }, 'Salvar'), h('button', { type: 'button', onclick: () => fechar() }, 'Cancelar')),
    ]);
    inValor.focus();
  }

  function abrirGuardar() {
    const inValor = h('input', { type: 'text', inputmode: 'decimal', class: 'valor-grande', placeholder: '0,00' });
    const inData = h('input', { type: 'date', value: L.hojeISO() });
    const erro = h('div', { class: 'erro', role: 'alert' });
    let fechar;
    const salvar = async () => {
      const v = L.parseValor(inValor.value);
      if (!(v > 0)) { erro.textContent = 'Digite um valor maior que zero.'; return; }
      try {
        await DB.salvarLancamento({ tipo: 'despesa', valor: v, descricao: 'Guardado: ' + metaDoJuntos().nome, data: inData.value || L.hojeISO(), status: 'pago', categoria: 'poupanca' });
        fechar(); await recarregar();
      } catch (e) { erro.textContent = e.message; }
    };
    fechar = abrirFolha([
      h('h3', {}, 'Guardar na meta'),
      campoValor(inValor),
      h('label', { class: 'campo' }, 'Data', inData),
      erro,
      h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: salvar }, 'Guardar'), h('button', { type: 'button', onclick: () => fechar() }, 'Cancelar')),
    ]);
    inValor.focus();
  }

  function abrirEditarMeta(aoFechar) {
    const esp = Juntos.st.espaco; const mt = metaDoJuntos();
    const inNome = h('input', { type: 'text', value: esp.nome, maxlength: 60 });
    const inMetaNome = h('input', { type: 'text', value: mt.nome === 'Meta' ? '' : mt.nome, maxlength: 60 });
    const inMeta = h('input', { type: 'text', inputmode: 'decimal', value: mt.meta ? L.valorParaInput(mt.meta) : '' });
    const inData = h('input', { type: 'date', value: mt.data || '' });
    const erro = h('div', { class: 'erro', role: 'alert' });
    let fechar;
    const salvar = async () => {
      const meta = inMeta.value.trim() ? L.parseValor(inMeta.value) : null;
      if (!inNome.value.trim()) { erro.textContent = 'Dê um nome.'; return; }
      if (inMeta.value.trim() && !(meta > 0)) { erro.textContent = 'Meta inválida.'; return; }
      try {
        await Juntos.editar({ nome: inNome.value.trim(), meta_centavos: meta, data_meta: inData.value || null });
        await Juntos.salvarConfig('metaNome', inMetaNome.value.trim() || 'Meta');
        fechar(); if (aoFechar) aoFechar(); await recarregar();
      } catch (e) { erro.textContent = e.message; }
    };
    fechar = abrirFolha([
      h('h3', {}, 'Espaço e meta'),
      h('label', { class: 'campo' }, 'Nome do espaço', inNome), h('label', { class: 'campo' }, 'Nome da meta', inMetaNome),
      h('label', { class: 'campo' }, 'Meta (R$)', inMeta), h('label', { class: 'campo' }, 'Data da meta', inData), erro,
      h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: salvar }, 'Salvar'), h('button', { type: 'button', onclick: () => fechar() }, 'Cancelar')),
    ]);
  }


  // cartão do Ajustes: guardar o Privado na nuvem (só a sua conta enxerga)
  function cartaoSync(fecharGaveta) {
    const caixa = h('section', { class: 'aj-cartao' });
    const msg = h('div', { class: 'aj-msg', role: 'status' });
    const dizer = (t, erro) => { msg.className = 'aj-msg ' + (erro ? 'erro' : 'ok'); msg.textContent = t; };
    const haQuanto = (ms) => {
      if (!ms) return 'ainda não sincronizou';
      const m = Math.round((Date.now() - ms) / 60000);
      return m < 1 ? 'agora há pouco' : m < 60 ? 'há ' + m + ' min' : m < 1440 ? 'há ' + Math.round(m / 60) + ' h' : 'há ' + Math.round(m / 1440) + ' dia(s)';
    };
    const refazer = () => caixa.replaceChildren(...conteudo(), msg);
    async function rodar(fn, ok) {
      try { const r = await fn(); refazer(); dizer(typeof ok === 'function' ? ok(r) : ok, false); }
      catch (e) { refazer(); dizer(e.message, true); }
    }
    function conteudo() {
      const e = Sync.estado();
      const itens = [h('h4', {}, 'Sincronizar o Privado')];
      if (!e.logado) {
        itens.push(
          h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Guarda o Privado na nuvem para abrir em qualquer aparelho, mesmo se perder o celular. Só a sua conta enxerga. Para ligar, entre na sua conta.'),
          h('div', { class: 'acoes' }, h('button', { type: 'button', onclick: () => { fecharGaveta(); trocarEspaco('juntos'); } }, 'Entrar na conta')));
        return itens;
      }
      if (!e.ativo) {
        itens.push(
          h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Guarda o Privado na nuvem, só na conta ' + Nuvem.email() + '. Continua funcionando sem internet e sincroniza quando voltar. Nos outros aparelhos, entre na mesma conta e ligue também.'),
          h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Atenção: se o mesmo lançamento foi digitado em dois aparelhos, ele aparece duas vezes depois de juntar. Saldo inicial e configurações ficam os do primeiro aparelho que sincronizar.'),
          h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'primario', onclick: (ev) => { ev.currentTarget.disabled = true; rodar(() => Sync.ligar(), (r) => 'Ligado. Enviados: ' + (r ? r.enviados : 0) + ' · Recebidos: ' + (r ? r.recebidos : 0) + '.'); } }, 'Ligar sincronização')));
        return itens;
      }
      if (e.outraConta) {
        itens.push(
          h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'A sincronização deste aparelho estava ligada em outra conta. Você entrou com ' + Nuvem.email() + '. Nada é enviado até você escolher.'),
          h('div', { class: 'acoes' },
            h('button', { type: 'button', onclick: (ev) => doisToques(ev.currentTarget, 'Toque de novo: enviar o Privado desta conta', () => { Sync.desligar(); return rodar(() => Sync.ligar(), 'Ligado nesta conta.'); }) }, 'Usar esta conta'),
            h('button', { type: 'button', class: 'perigo', onclick: () => { Sync.desligar(); refazer(); } }, 'Desligar')));
        return itens;
      }
      itens.push(
        h('div', { class: 'cx-linha' }, h('span', {}, 'Conta'), h('strong', {}, Nuvem.email())),
        h('div', { class: 'cx-linha' }, h('span', {}, 'Último envio'), h('span', { class: 'sub' }, e.rodando ? 'sincronizando…' : haQuanto(e.ultimo))),
        e.erro && h('p', { class: 'aj-msg erro', style: 'margin:8px 0 0' }, e.erro),
        h('div', { class: 'acoes', style: 'margin-top:10px; flex-direction:column; align-items:stretch' },
          h('button', { type: 'button', class: 'primario', onclick: (ev) => { ev.currentTarget.disabled = true; rodar(() => Sync.sincronizar(), 'Sincronizado.'); } }, 'Sincronizar agora'),
          h('button', { type: 'button', onclick: () => { Sync.desligar(); refazer(); dizer('Desligado. Os dados continuam neste aparelho e a cópia da nuvem fica guardada.', false); } }, 'Desligar'),
          h('button', { type: 'button', class: 'perigo', onclick: (ev) => doisToques(ev.currentTarget, 'Toque de novo para apagar a cópia', async () => { await Nuvem.apagar('p_registros', 'user_id=eq.' + Nuvem.meuId()); Sync.desligar(); refazer(); dizer('Cópia da nuvem apagada. Os dados continuam neste aparelho.', false); }) }, 'Desligar e apagar a cópia da nuvem')));
      return itens;
    }
    Sync.aoMudarEstado(() => { if (caixa.isConnected && !msg.textContent) refazer(); });
    refazer();
    return caixa;
  }

  // cartão do Ajustes: lixeira e cópia do Juntos
  function cartaoProtecaoJuntos() {
    if (!juntosPronto()) return null;
    const msg = h('div', { class: 'aj-msg', role: 'status' });
    const dizer = (t, erro) => { msg.className = 'aj-msg ' + (erro ? 'erro' : 'ok'); msg.textContent = t; };
    const entrada = h('input', { type: 'file', accept: '.json,application/json', style: 'display:none' });
    entrada.addEventListener('change', async () => {
      const arq = entrada.files[0]; entrada.value = '';
      if (!arq) return;
      try {
        const d = Juntos.lerCopia(await arq.text());
        const existentes = new Set(Object.keys(Juntos.TAB).flatMap((n) => Juntos.st.linhas[n].map((r) => r.id)));
        const faltam = d.itens.filter((it) => !existentes.has(it.id)).length;
        let fechar;
        const recuperar = async () => {
          try { const n = await Juntos.restaurarCopia(d); fechar(); dizer(n ? 'Recuperados ' + n + (n === 1 ? ' item.' : ' itens.') : 'Nada para recuperar: tudo já estava lá.', false); await recarregar(); }
          catch (e) { fechar(); dizer(e.message, true); }
        };
        fechar = abrirFolha([
          h('h3', {}, 'Recuperar do arquivo'),
          h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Cópia de "' + (d.espaco || 'Juntos') + '" feita em ' + new Date(d.exportadoEm).toLocaleString('pt-BR') + ', com ' + d.itens.length + ' itens.'),
          h('p', { style: 'margin:0 0 12px' }, faltam ? faltam + (faltam === 1 ? ' item do arquivo não está no Juntos e vai voltar.' : ' itens do arquivo não estão no Juntos e vão voltar.') + ' O que já está lá não muda.' : 'Tudo deste arquivo já está no Juntos. Nada vai mudar.'),
          h('div', { class: 'acoes' },
            faltam ? h('button', { type: 'button', class: 'primario', onclick: recuperar }, 'Recuperar ' + faltam + (faltam === 1 ? ' item' : ' itens')) : null,
            h('button', { type: 'button', onclick: () => fechar() }, faltam ? 'Cancelar' : 'Fechar'))]);
      } catch (e) { dizer(e.message, true); }
    });
    const baixar = async () => {
      try {
        const json = await Juntos.copia();
        const nome = 'meu-caixa-juntos-' + L.hojeISO() + '.json';
        const a = h('a', { href: URL.createObjectURL(new Blob([json], { type: 'application/json' })), download: nome });
        document.body.append(a); a.click(); a.remove();
        dizer('Cópia ' + nome + ' baixada. Guarde num lugar seguro (Google Drive, e-mail).', false);
      } catch (e) { dizer(e.message, true); }
    };
    return h('section', { class: 'aj-cartao' },
      h('h4', {}, 'Proteger o Juntos'),
      h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'O que qualquer um apagar no Juntos fica 30 dias na lixeira. Para ter uma cópia sua, baixe um arquivo de vez em quando (uma vez por mês já ajuda).'),
      h('div', { class: 'acoes', style: 'flex-direction:column;align-items:stretch' },
        h('button', { type: 'button', onclick: async () => { try { await abrirLixeira(); } catch (e) { dizer(e.message, true); } } }, 'Abrir a lixeira'),
        h('button', { type: 'button', onclick: baixar }, '⬇  Baixar cópia do Juntos'),
        h('button', { type: 'button', onclick: () => entrada.click() }, 'Recuperar de uma cópia')),
      entrada, msg);
  }

  async function abrirLixeira() {
    const itens = await Juntos.lixeira();
    const tipoDe = { j_lancamentos: 'Lançamento', j_fixos: 'Fixo/parcelado', j_excecoes: 'Ajuste de um mês de fixo' };
    const lista = h('div', { class: 'lx-lista' });
    let fechar;
    const desenharLista = () => {
      lista.replaceChildren(...(itens.length ? itens.map((it) => {
        const d = it.dados || {};
        const valor = typeof d.valor === 'number' ? L.formatBRL(d.valor) : '';
        const quando = new Date(it.apagado_em);
        return h('div', { class: 'lx-item' },
          h('div', { class: 'meio' },
            h('div', { class: 'desc' }, d.descricao || tipoDe[it.tabela]),
            h('div', { class: 'sub' }, tipoDe[it.tabela] + (valor ? ' · ' + valor : '') + (d.data ? ' · ' + dataBR(d.data) : '')),
            h('div', { class: 'sub' }, 'Apagado por ' + Juntos.nomeDe(it.apagado_por) + ' em ' + quando.toLocaleDateString('pt-BR') + ' ' + quando.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }))),
          h('button', { type: 'button', onclick: async () => {
            try { await Juntos.restaurarItem(it.lid); itens.splice(itens.indexOf(it), 1); desenharLista(); toast('Restaurado.'); await recarregar(); }
            catch (e) { toast(e.message); }
          } }, 'Restaurar'));
      }) : [h('p', { class: 'nota' }, 'A lixeira está vazia.')]));
    };
    desenharLista();
    fechar = abrirFolha([
      h('h3', {}, 'Lixeira do Juntos'),
      h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Itens apagados nos últimos 30 dias. Depois disso somem de vez.'),
      lista,
      h('div', { class: 'acoes', style: 'margin-top:12px' }, h('button', { type: 'button', onclick: () => fechar() }, 'Fechar'))]);
  }

  // cartão do Ajustes: conta, pessoas, convite, meta
  function cartaoJuntos(fecharGaveta) {
    if (!Nuvem.logado()) return null;
    const caixa = h('section', { class: 'aj-cartao' });
    const msg = h('div', { class: 'aj-msg', role: 'status' });
    const dizer = (t, erro) => { msg.className = 'aj-msg ' + (erro ? 'erro' : 'ok'); msg.textContent = t; };
    const refazer = () => caixa.replaceChildren(...conteudo());
    async function agir(fn, ok) {
      try { await fn(); await Juntos.carregar(); if (ok) estado.juntosMsg = ok; refazer(); dizer(ok || '', false); if (estado.espaco === 'juntos') { await recarregar(); } }
      catch (e) { dizer(e.message, true); }
    }
    function conteudo() {
      const esp = Juntos.st.espaco;
      const itens = [h('h4', {}, 'Juntos'), h('p', { class: 'nota', style: 'margin:0 0 10px' }, 'Conectado como ' + Nuvem.email() + '.')];
      if (esp) {
        const eu = Juntos.st.membros.find((m) => m.user_id === Nuvem.meuId()) || {};
        const inConvite = h('input', { type: 'email', placeholder: 'e-mail de quem vai entrar' });
        const inNome = h('input', { type: 'text', value: eu.nome || '', maxlength: 30, placeholder: 'Seu nome' });
        itens.push(
          h('div', { class: 'cx-linha' }, h('span', {}, 'Espaço'), h('strong', {}, esp.nome)),
          ...Juntos.st.membros.map((m) => h('div', { class: 'cx-linha' }, h('span', {}, (m.nome || 'Membro') + (m.user_id === Nuvem.meuId() ? ' (você)' : '')), h('span', { class: 'sub' }, m.papel === 'dono' ? 'criou o espaço' : 'membro'))),
          ...Juntos.st.convites.map((v) => h('div', { class: 'cx-linha' }, h('span', {}, v.email), h('button', { type: 'button', class: 'link', onclick: () => agir(() => Juntos.apagarConvite(v.id), 'Convite removido.') }, 'remover convite'))),
          h('div', { style: 'margin-top:10px' }, inConvite, h('div', { class: 'acoes', style: 'margin-top:8px' }, h('button', { type: 'button', onclick: () => { if (!inConvite.value.includes('@')) { dizer('E-mail inválido.', true); return; } agir(() => Juntos.convidar(inConvite.value), 'Convite criado. A pessoa abre o Meu Caixa, toca em Juntos e entra com esse e-mail.'); } }, 'Convidar por e-mail'))),
          h('div', { class: 'aj-sep' }),
          h('label', { class: 'campo' }, 'Seu nome no Juntos', inNome),
          h('div', { class: 'acoes' },
            h('button', { type: 'button', onclick: () => inNome.value.trim() && agir(() => Juntos.renomear(inNome.value.trim()), 'Nome salvo.') }, 'Salvar nome'),
            h('button', { type: 'button', onclick: () => abrirEditarMeta(refazer) }, 'Espaço e meta')));
      }
      itens.push(msg, h('div', { class: 'aj-sep' }),
        h('div', { class: 'acoes' }, h('button', { type: 'button', class: 'perigo', onclick: (e) => doisToques(e.currentTarget, 'Toque de novo para sair', async () => { fecharGaveta(); Juntos.sair(); estado.espaco = 'privado'; if (estado.tela === 'meta') estado.tela = 'mes'; await DB.salvarConfig('espaco', 'privado'); await recarregar(); }) }, 'Sair da conta')));
      return itens;
    }
    refazer();
    return caixa;
  }

  // ---------- início ----------
  (async function iniciar() {
    const r = await DB.init();
    estado.persistente = r.persistente;
    const c0 = await DB.lerConfig();
    if (c0.espaco === 'juntos' && Nuvem.logado()) estado.espaco = 'juntos';
    Sync.aoReceber = async () => { if (estado.espaco !== 'juntos' && !document.querySelector('.fundo')) await recarregar(); };
    await recarregar();
    Sync.iniciar();
  })();
})();
