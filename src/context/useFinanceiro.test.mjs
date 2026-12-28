// node src/context/useFinanceiro.test.mjs
//
// Roda o hook de verdade, com o React de verdade, contra um banco de mentira.
// A regra conferida em TODA renderização: trancado, não há valor na memória.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// O cliente do Supabase lê variáveis do Vite, que não existem no node.
registerHooks({
  resolve(especificador, contexto, proximo) {
    if (especificador.endsWith('lib/supabase.js')) {
      return { url: 'data:text/javascript,export const supabase = globalThis.__supabase;', shortCircuit: true };
    }
    return proximo(especificador, contexto);
  },
});

// O mínimo de navegador para o React montar um componente que não desenha nada.
const documento = Object.assign(new EventTarget(), { nodeType: 9, activeElement: null, visibilityState: 'visible' });
globalThis.document = documento;
globalThis.window = Object.assign(new EventTarget(), { document: documento, HTMLIFrameElement: class {} });
const sessao = new Map();
globalThis.sessionStorage = {
  getItem: (k) => sessao.get(k) ?? null,
  setItem: (k, v) => sessao.set(k, v),
  removeItem: (k) => sessao.delete(k),
};
console.error = () => {}; // as falhas simuladas não precisam aparecer

const esperar = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const LINHAS = {
  financial_entries: [{ id: 'l1', valor: 900 }],
  recurring_expenses: [{ id: 'f1', valor: 500, ativo: true, dia: 5, categoria: 'Aluguel' }],
  carros_custo: [{ car_id: 'c1', valor: 48000, observacoes: 'nota' }],
};

let banco;
const novoBanco = (opcoes) => ({
  temSenha: true, aberto: false, estadoFalha: 0, trancarFalha: false, buscas: 0, leituras: 0, custoErro: null,
  chamadas: [], demoras: {}, ...opcoes,
});
const quantas = (funcao) => banco.chamadas.filter((c) => c === funcao).length;
const falhaDeRede = { data: null, error: { code: '', message: 'Failed to fetch' } };

const RPC = {
  financeiro_estado: () => {
    if (banco.estadoFalha > 0) { banco.estadoFalha -= 1; return falhaDeRede; }
    const aberto = !banco.temSenha || banco.aberto;
    const expira = banco.temSenha && aberto ? new Date(Date.now() + 600_000).toISOString() : null;
    return { data: { tem_senha: banco.temSenha, aberto, expira_em: expira }, error: null };
  },
  financeiro_abrir: () => { banco.aberto = true; return { data: { ok: true, restam: 5 }, error: null }; },
  financeiro_trancar: () => {
    if (banco.trancarFalha) return falhaDeRede;
    banco.aberto = false;
    return { data: null, error: null };
  },
};

// Como o banco: fechado, a leitura volta vazia.
const consulta = (tabela) => {
  let linha = null;
  const filtros = {};
  const q = {
    // A leitura de um carro só, antes de salvar a ficha.
    maybeSingle: async () => {
      await esperar(10);
      banco.leituras += 1;
      if (banco.custoErro) return { data: null, error: banco.custoErro };
      const visiveis = !banco.temSenha || banco.aberto ? LINHAS[tabela] : [];
      return { data: visiveis.find((l) => l.car_id === filtros.car_id) ?? null, error: null };
    },
    select: () => q, eq: (coluna, valor) => { filtros[coluna] = valor; return q; }, order: () => q, single: () => q, update: (l) => { linha = l; return q; },
    insert: ([l]) => { linha = l; return q; },
    then: (certo, errado) => esperar(20).then(() => {
      if (linha) return { data: { id: `novo-${Math.random()}`, ...linha }, error: null };
      banco.buscas += 1;
      return { data: !banco.temSenha || banco.aberto ? LINHAS[tabela] : [], error: null };
    }).then(certo, errado),
  };
  return q;
};

globalThis.__supabase = {
  // `demoras`: por função, quanto a resposta de cada chamada ainda demora depois
  // de o banco ter feito o trabalho. 'nunca' é o pedido que se perdeu no caminho.
  rpc: async (funcao) => {
    const meu = banco;
    meu.chamadas.push(funcao);
    const demora = meu.demoras[funcao]?.shift();
    if (demora === 'nunca') return new Promise(() => {});
    await esperar(10);
    const resposta = RPC[funcao]();
    if (demora) await esperar(demora);
    return resposta;
  },
  from: consulta,
};

const { createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { useFinanceiro } = await import('./useFinanceiro.js');

const vazamentos = [];
const semValores = (f) => f.financialEntries.length === 0 && f.recurringExpenses.length === 0
  && Object.keys(f.custos).length === 0;

async function montar() {
  const tela = { atual: null };
  const container = {
    nodeType: 1, nodeName: 'DIV', tagName: 'DIV', namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: documento, addEventListener() {}, removeEventListener() {},
  };
  const addToast = () => {};
  function Tela() {
    tela.atual = useFinanceiro({ userId: 'loja-a', addToast });
    if (tela.atual.tranca.trancado && !semValores(tela.atual)) vazamentos.push(tela.atual);
    return null;
  }
  const raiz = createRoot(container);
  raiz.render(createElement(Tela));
  tela.desmontar = () => raiz.unmount();
  await esperar(5);
  return tela;
}

// A mesma sequência de cargas do login, no AppContext.
const cargaDoLogin = async (tela) => {
  await tela.atual.fetchFinancialEntries('loja-a');
  await tela.atual.fetchRecurringExpenses('loja-a');
  await tela.atual.fetchCustos('loja-a');
};

const trancadoESemValores = (tela) => {
  assert.equal(tela.atual.tranca.trancado, true);
  assert.deepEqual(
    [tela.atual.financialEntries, tela.atual.recurringExpenses, tela.atual.custos], [[], [], {}],
  );
};
const abertoComValores = (tela) => {
  assert.equal(tela.atual.tranca.trancado, false);
  assert.equal(tela.atual.financialEntries.length, 1);
  assert.equal(tela.atual.recurringExpenses.length, 1);
  assert.equal(tela.atual.custos.c1?.valor, 48000);
};

let ok = 0;
const caso = async (nome, fn) => {
  sessao.clear();
  vazamentos.length = 0;
  const telas = [];
  const abrirTela = async () => { const t = await montar(); telas.push(t); return t; };
  try {
    await fn(abrirTela);
    assert.equal(vazamentos.length, 0, 'houve renderização trancada com valores na memória');
    ok++; console.log(`  ok  ${nome}`);
  } catch (e) {
    console.log(`  FALHA ${nome}\n      ${e.message.split('\n').join('\n      ')}`);
    process.exitCode = 1;
  }
  telas.forEach((t) => t.desmontar());
  await esperar(100);
};

// Abre com a senha e tranca enquanto a primeira busca ainda está no ar.
const abrirETrancarNoMeio = async (abrirTela, trancarFalha) => {
  banco = novoBanco({ trancarFalha });
  const tela = await abrirTela();
  await esperar(60);
  await tela.atual.abrir('012345');
  await esperar(5);
  await tela.atual.trancar();
  await esperar(200);
  return tela;
};

await caso('a leitura do estado falhou no login: a carga não põe nada na memória', async (abrirTela) => {
  banco = novoBanco({ aberto: true, estadoFalha: 1 });
  const tela = await abrirTela();
  await esperar(40);
  await cargaDoLogin(tela);
  await esperar(20);
  trancadoESemValores(tela);
});

await caso('trancou na primeira busca e o trancar falhou no banco', async (abrirTela) => {
  const tela = await abrirETrancarNoMeio(abrirTela, true);
  trancadoESemValores(tela);
});

await caso('depois o foco voltou e o banco trancou: continua sem valores', async (abrirTela) => {
  const tela = await abrirETrancarNoMeio(abrirTela, true);
  banco.trancarFalha = false;
  window.dispatchEvent(new Event('focus'));
  await esperar(100);
  assert.equal(banco.aberto, false);
  trancadoESemValores(tela);
});

await caso('recarregou com o trancar pendente e o banco ainda aberto', async (abrirTela) => {
  sessao.set('amply-trancar-pendente', 'loja-a');
  banco = novoBanco({ aberto: true, trancarFalha: true });
  const tela = await abrirTela();
  await esperar(60);
  await cargaDoLogin(tela);
  await esperar(20);
  trancadoESemValores(tela);
  banco.trancarFalha = false;
  window.dispatchEvent(new Event('focus'));
  await esperar(100);
  assert.equal(banco.aberto, false);
  trancadoESemValores(tela);
});

await caso('trancou na primeira busca e o banco trancou na hora', async (abrirTela) => {
  const tela = await abrirETrancarNoMeio(abrirTela, false);
  trancadoESemValores(tela);
});

await caso('loja sem senha: a primeira leitura falha, a segunda abre COM os valores', async (abrirTela) => {
  banco = novoBanco({ temSenha: false, estadoFalha: 1 });
  const tela = await abrirTela();
  await esperar(40);
  await cargaDoLogin(tela);
  trancadoESemValores(tela);
  window.dispatchEvent(new Event('focus'));
  await esperar();
  abertoComValores(tela);
});

await caso('tentar de novo: a loja sem senha sai do sem conexão e abre com os valores', async (abrirTela) => {
  banco = novoBanco({ temSenha: false, estadoFalha: 2 });
  const tela = await abrirTela();
  await esperar(60);
  assert.equal(tela.atual.tranca.semConexao, true);
  await tela.atual.lerEstado(); // falha outra vez
  await esperar(20);
  assert.equal(tela.atual.tranca.semConexao, true);
  await tela.atual.lerEstado();
  await esperar();
  assert.equal(tela.atual.tranca.semConexao, false);
  abertoComValores(tela);
});

await caso('loja sem senha, conexão normal: termina com valores e não fica buscando', async (abrirTela) => {
  banco = novoBanco({ temSenha: false });
  const tela = await abrirTela();
  await cargaDoLogin(tela);
  await esperar();
  abertoComValores(tela);
  const buscas = banco.buscas;
  assert.ok(buscas <= 6, `buscou ${buscas} vezes`);
  await esperar();
  assert.equal(banco.buscas, buscas);
});

await caso('recarregou aberto, com a carga chegando antes do estado', async (abrirTela) => {
  banco = novoBanco({ aberto: true });
  const rpc = globalThis.__supabase.rpc;
  globalThis.__supabase.rpc = async (f) => { await esperar(150); return rpc(f); };
  try {
    const tela = await abrirTela();
    await cargaDoLogin(tela);
    await esperar(300);
    abertoComValores(tela);
  } finally {
    globalThis.__supabase.rpc = rpc;
  }
});

await caso('lançar as fixas e salvar despesa depois de trancar não repõe nada', async (abrirTela) => {
  banco = novoBanco({ aberto: true, trancarFalha: true });
  const tela = await abrirTela();
  await esperar(60);
  await cargaDoLogin(tela);
  await esperar();
  abertoComValores(tela);
  const antes = tela.atual; // as funções que a tela já tinha em mãos
  const lancando = antes.lancarFixasDoMes('2027-01');
  const salvando = antes.saveRecurringExpense({ categoria: 'Luz', valor: 100 });
  await esperar(5);
  await tela.atual.trancar();
  await lancando;
  await salvando;
  // Começadas já trancadas.
  await tela.atual.addFinancialEntry({ tipo: 'despesa', categoria: 'Luz', valor: 100 });
  await antes.lancarFixasDoMes('2027-02');
  await tela.atual.saveRecurringExpense({ categoria: 'Água', valor: 80 });
  await esperar();
  trancadoESemValores(tela);
});

// ── Senha criada com a aba já aberta ────────────────────────────────────────
const lojaSemSenhaAberta = async (abrirTela) => {
  banco = novoBanco({ temSenha: false });
  const tela = await abrirTela();
  await cargaDoLogin(tela);
  await esperar();
  abertoComValores(tela);
  return tela;
};
const voltarParaAba = () => {
  document.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
};
// Adianta só o relógio que conta o minuto entre uma conferência e outra.
const minutosDepois = async (minutos, fn) => {
  const agora = Date.now;
  Date.now = () => agora() + minutos * 60_000;
  try { await fn(); } finally { Date.now = agora; }
};

await caso('criaram a senha com a aba aberta: o foco volta e ela tranca sem valores', async (abrirTela) => {
  const tela = await lojaSemSenhaAberta(abrirTela);
  banco.temSenha = true;
  window.dispatchEvent(new Event('focus'));
  await esperar();
  trancadoESemValores(tela);
  assert.equal(tela.atual.tranca.temSenha, true);
  assert.equal(tela.atual.tranca.semConexao, false);
  // E a senha abre, como em qualquer loja trancada.
  assert.equal((await tela.atual.abrir('012345')).ok, true);
  await esperar();
  abertoComValores(tela);
});

await caso('a tela voltou a aparecer (sem evento de foco): também tranca', async (abrirTela) => {
  const tela = await lojaSemSenhaAberta(abrirTela);
  banco.temSenha = true;
  documento.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  await esperar(50);
  assert.equal(quantas('financeiro_estado'), 1, 'escondida, a aba não confere');
  documento.visibilityState = 'visible';
  document.dispatchEvent(new Event('visibilitychange'));
  await esperar();
  trancadoESemValores(tela);
});

await caso('usar o Financeiro também percebe a senha nova', async (abrirTela) => {
  const tela = await lojaSemSenhaAberta(abrirTela);
  banco.temSenha = true;
  await tela.atual.usou();
  await esperar(20);
  trancadoESemValores(tela);
});

await caso('a conferência falhou: a loja sem senha segue aberta, com os valores', async (abrirTela) => {
  const tela = await lojaSemSenhaAberta(abrirTela);
  const { tranca } = tela.atual;
  banco.temSenha = true;
  banco.estadoFalha = 1;
  window.dispatchEvent(new Event('focus'));
  await esperar();
  assert.equal(quantas('financeiro_estado'), 2);
  abertoComValores(tela);
  assert.equal(tela.atual.tranca, tranca);
  // Passado o minuto, confere de novo e aí tranca.
  await minutosDepois(2, async () => {
    window.dispatchEvent(new Event('focus'));
    await esperar();
  });
  trancadoESemValores(tela);
});

await caso('loja sem senha, muitos focos no mesmo minuto: uma leitura, nada buscado, nada pisca', async (abrirTela) => {
  const tela = await lojaSemSenhaAberta(abrirTela);
  const { buscas } = banco;
  const antes = tela.atual;
  for (let i = 0; i < 20; i += 1) {
    voltarParaAba();
    tela.atual.usou();
    await esperar(5);
  }
  await esperar();
  assert.equal(quantas('financeiro_estado'), 2, 'a do login e mais uma');
  assert.equal(banco.buscas, buscas);
  assert.equal(tela.atual, antes, 'renderizou de novo sem nada ter mudado');
  await minutosDepois(2, async () => {
    voltarParaAba();
    await esperar();
  });
  assert.equal(quantas('financeiro_estado'), 3);
  assert.equal(tela.atual, antes);
});

await caso('criaram a senha e esta sessão já está liberada: fica aberta e não busca de novo', async (abrirTela) => {
  const tela = await lojaSemSenhaAberta(abrirTela);
  const { buscas } = banco;
  banco.temSenha = true;
  banco.aberto = true;
  window.dispatchEvent(new Event('focus'));
  await esperar();
  abertoComValores(tela);
  assert.equal(tela.atual.tranca.temSenha, true);
  assert.equal(banco.buscas, buscas);
});

// ── Pedidos que se cruzam ───────────────────────────────────────────────────

await caso('a resposta atrasada do primeiro trancar não esvazia a área que a pessoa abriu', async (abrirTela) => {
  sessao.set('amply-trancar-pendente', 'loja-a');
  banco = novoBanco({ aberto: true, demoras: { financeiro_trancar: [400] } });
  const tela = await abrirTela();
  await esperar(60);
  trancadoESemValores(tela);
  window.dispatchEvent(new Event('focus')); // o segundo trancar, que responde logo
  await esperar(50);
  assert.equal(quantas('financeiro_trancar'), 2);
  assert.equal((await tela.atual.abrir('012345')).ok, true);
  await esperar();
  abertoComValores(tela);
  await esperar(400); // agora chega a do primeiro
  abertoComValores(tela);
});

await caso('o estado que chega durante a conferência da senha não tranca o que ela abriu', async (abrirTela) => {
  banco = novoBanco({ aberto: true, trancarFalha: true });
  const tela = await abrirTela();
  await esperar();
  await tela.atual.trancar(); // não chegou ao banco: fica pendente
  banco.trancarFalha = false;
  banco.demoras = { financeiro_estado: [40], financeiro_abrir: [120] };
  const trancares = quantas('financeiro_trancar');
  tela.atual.lerEstado();
  const { ok: abriu } = await tela.atual.abrir('012345');
  await esperar();
  assert.equal(abriu, true);
  assert.equal(quantas('financeiro_trancar'), trancares, 'mandou trancar no meio da conferência');
  assert.equal(banco.aberto, true);
  abertoComValores(tela);
});

await caso('o trancar que nunca responde: "Sem conexão" depois do limite, e a próxima tentativa abre', async (abrirTela) => {
  banco = novoBanco({ aberto: true, demoras: { financeiro_trancar: ['nunca'] } });
  const tela = await abrirTela();
  await esperar();
  abertoComValores(tela);
  tela.atual.trancar();
  await esperar(20);
  // Os 5 segundos do limite passam em 80 ms.
  const relogio = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...resto) => relogio(fn, ms === 5000 ? 80 : ms, ...resto);
  try {
    const travou = esperar(1000).then(() => 'travou');
    const tentativa = tela.atual.abrir('012345');
    assert.equal(await Promise.race([tentativa, esperar(40).then(() => 'esperando')]), 'esperando');
    assert.deepEqual(await Promise.race([tentativa, travou]), { ok: false, mensagem: 'Sem conexão. Tente de novo.' });
    assert.equal(quantas('financeiro_abrir'), 0, 'não pode abrir com um trancar no ar');
    assert.equal(quantas('financeiro_trancar'), 2, 'o trancar vai de novo');
    trancadoESemValores(tela);
    assert.equal((await tela.atual.abrir('012345')).ok, true);
    await esperar();
    abertoComValores(tela);
    assert.equal(banco.aberto, true);
  } finally {
    globalThis.setTimeout = relogio;
  }
});

// ── A ficha do carro na hora de salvar ──────────────────────────────────────
const digitado = { purchase_price: '100', purchase_notes: 'pneu novo' };

await caso('loja sem senha com a leitura do estado falhando: a observação é somada', async (abrirTela) => {
  banco = novoBanco({ temSenha: false, estadoFalha: 1 });
  const tela = await abrirTela();
  await esperar(60);
  assert.equal(tela.atual.tranca.trancado, true);
  assert.deepEqual(await tela.atual.custoDaEdicao('c1', digitado, false), { purchase_notes: 'nota\npneu novo' });
  trancadoESemValores(tela); // o que foi lido não fica na memória
});

await caso('o trancar não chegou ao banco: a observação é somada', async (abrirTela) => {
  const tela = await abrirETrancarNoMeio(abrirTela, true);
  assert.equal(banco.aberto, true);
  assert.deepEqual(await tela.atual.custoDaEdicao('c1', digitado, false), { purchase_notes: 'nota\npneu novo' });
  trancadoESemValores(tela);
});

await caso('banco trancado: vai só o digitado, e o gatilho soma', async (abrirTela) => {
  banco = novoBanco({});
  const tela = await abrirTela();
  await esperar(60);
  assert.deepEqual(await tela.atual.custoDaEdicao('c1', digitado, false), { purchase_price: 100, purchase_notes: 'pneu novo' });
});

await caso('digitou e limpou sem ter visto: nada vai e nada é lido', async (abrirTela) => {
  banco = novoBanco({ aberto: true });
  const tela = await abrirTela();
  await esperar(60);
  assert.deepEqual(await tela.atual.custoDaEdicao('c1', { purchase_price: '', purchase_notes: '' }, false), {});
  assert.equal(banco.leituras, 0);
});

await caso('a leitura falhou: o salvar falha; tabela que não existe vale como sem linha', async (abrirTela) => {
  banco = novoBanco({ aberto: true });
  const tela = await abrirTela();
  await esperar(60);
  banco.custoErro = falhaDeRede.error;
  await assert.rejects(tela.atual.custoDaEdicao('c1', digitado, false), falhaDeRede.error);
  banco.custoErro = { code: 'PGRST205', message: 'Could not find the table' };
  assert.deepEqual(await tela.atual.custoDaEdicao('c1', digitado, false), { purchase_price: 100, purchase_notes: 'pneu novo' });
});

await caso('quem viu não relê, e a observação igual não vai de novo', async (abrirTela) => {
  banco = novoBanco({ aberto: true });
  const tela = await abrirTela();
  await esperar();
  abertoComValores(tela);
  const salvar = tela.atual.custoDaEdicao; // as funções de quando o salvar começou
  await tela.atual.trancar();
  await esperar(20);
  assert.deepEqual(await salvar('c1', { purchase_price: 48000, purchase_notes: 'nota' }, true), { purchase_price: 48000 });
  assert.equal(banco.leituras, 0);
});

await caso('carro que só tem observação: quem não viu soma e informa o custo', async (abrirTela) => {
  const antes = LINHAS.carros_custo;
  LINHAS.carros_custo = [{ car_id: 'c2', valor: null, observacoes: 'só nota' }];
  try {
    banco = novoBanco({ temSenha: false, estadoFalha: 1 });
    const tela = await abrirTela();
    await esperar(60);
    assert.deepEqual(await tela.atual.custoDaEdicao('c2', digitado, false), { purchase_price: 100, purchase_notes: 'só nota\npneu novo' });
  } finally {
    LINHAS.carros_custo = antes;
  }
});

console.log(`\n${ok} casos ok`);
process.exit(process.exitCode ?? 0);
