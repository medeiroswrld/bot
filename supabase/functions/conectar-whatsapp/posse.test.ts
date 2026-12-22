// Roda com: node --experimental-strip-types supabase/functions/conectar-whatsapp/posse.test.ts
// Nenhum teste aqui fala com a Meta nem com o banco: o fetch é de mentira.
import assert from 'node:assert/strict';
import { ID_META, numeroEstaNaWaba, numeroEhDeOutraLoja, entraComoPrincipal } from './posse.ts';

const GRAPH = 'https://graph.facebook.com/v25.0';
const WABA  = '100000000000001';
const MEU   = '200000000000001';
const ALHEIO = '299999999999999';

interface Pedido { url: string; auth: string }
let pedidos: Pedido[] = [];
// Cada chamada consome a próxima resposta da fila.
const meta = (...respostas: Array<{ status?: number; corpo?: unknown; estoura?: boolean }>) => {
  const fila = [...respostas];
  return (async (url: string | URL | Request, init?: RequestInit) => {
    pedidos.push({ url: String(url), auth: String((init?.headers as Record<string, string>)?.Authorization ?? '') });
    const r = fila.shift() ?? { status: 500, corpo: {} };
    if (r.estoura) throw new Error('rede caiu');
    return new Response(typeof r.corpo === 'string' ? r.corpo : JSON.stringify(r.corpo ?? {}), { status: r.status ?? 200 });
  }) as typeof fetch;
};

// ── ID_META ─────────────────────────────────────────────────────────────────
for (const bom of [WABA, MEU, '12345']) assert.ok(ID_META.test(bom));
for (const ruim of ['', 'abc', '123/../456', 'me', '1234', '12345?x=1', ' 123456', '123456 ', '12345\n']) {
  assert.equal(ID_META.test(ruim), false, `"${ruim}" não é id da Meta`);
}

// ── numeroEstaNaWaba ────────────────────────────────────────────────────────

// Número da própria WABA: passa, e o pedido vai pra WABA certa com o token certo.
pedidos = [];
assert.equal(
  await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta({ corpo: { data: [{ id: '200000000000000' }, { id: MEU }] } })),
  'sim',
);
assert.equal(pedidos.length, 1);
assert.equal(pedidos[0].url, `${GRAPH}/${WABA}/phone_numbers?fields=id&limit=100`);
assert.equal(pedidos[0].auth, 'Bearer tok');

// O ataque: WABA própria, phone_number_id de outra loja.
assert.equal(
  await numeroEstaNaWaba(GRAPH, WABA, ALHEIO, 'tok', meta({ corpo: { data: [{ id: MEU }] } })),
  'nao',
);
// WABA sem número nenhum.
assert.equal(await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta({ corpo: { data: [] } })), 'nao');
// Id que só COMEÇA igual não conta.
assert.equal(
  await numeroEstaNaWaba(GRAPH, WABA, '20000', 'tok', meta({ corpo: { data: [{ id: MEU }] } })),
  'nao',
);
// A Meta às vezes manda id como número.
assert.equal(
  await numeroEstaNaWaba(GRAPH, WABA, '2000001', 'tok', meta({ corpo: { data: [{ id: 2000001 }] } })),
  'sim',
);

// Paginação: o número está na segunda página.
pedidos = [];
assert.equal(
  await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta(
    { corpo: { data: [{ id: '200000000000009' }], paging: { cursors: { after: 'CURSOR+1' }, next: 'https://x' } } },
    { corpo: { data: [{ id: MEU }] } },
  )),
  'sim',
);
assert.equal(pedidos.length, 2);
assert.ok(pedidos[1].url.endsWith('&after=CURSOR%2B1'));
// Cursor sem `next` é a última página: não pede de novo.
pedidos = [];
assert.equal(
  await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta(
    { corpo: { data: [{ id: '200000000000009' }], paging: { cursors: { after: 'FIM' } } } },
  )),
  'nao',
);
assert.equal(pedidos.length, 1);
// Paginação que nunca acaba para no teto em vez de rodar pra sempre.
pedidos = [];
const infinita = Array.from({ length: 50 }, () => (
  { corpo: { data: [{ id: '200000000000009' }], paging: { cursors: { after: 'X' }, next: 'https://x' } } }
));
assert.equal(await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta(...infinita)), 'nao');
assert.equal(pedidos.length, 20);

// Falhas: nenhuma delas pode virar "sim".
assert.equal(await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta({ status: 400, corpo: { error: { message: 'x' } } })), 'falhou');
assert.equal(await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta({ status: 403, corpo: {} })), 'falhou');
assert.equal(await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta({ estoura: true })), 'falhou');
assert.equal(await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta({ corpo: 'isto não é json' })), 'falhou');
assert.equal(await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta({ corpo: { sem_data: true } })), 'falhou');
// Falha na SEGUNDA página também.
assert.equal(
  await numeroEstaNaWaba(GRAPH, WABA, MEU, 'tok', meta(
    { corpo: { data: [], paging: { cursors: { after: 'A' }, next: 'https://x' } } },
    { status: 500, corpo: {} },
  )),
  'falhou',
);
// Ids fora do formato nem chegam a virar pedido à Meta.
pedidos = [];
assert.equal(await numeroEstaNaWaba(GRAPH, '123/../me', MEU, 'tok', meta({ corpo: { data: [{ id: MEU }] } })), 'falhou');
assert.equal(await numeroEstaNaWaba(GRAPH, WABA, 'abc', 'tok', meta({ corpo: { data: [{ id: 'abc' }] } })), 'falhou');
assert.equal(await numeroEstaNaWaba(GRAPH, WABA, MEU, '', meta({ corpo: { data: [{ id: MEU }] } })), 'falhou');
assert.equal(pedidos.length, 0);

// ── numeroEhDeOutraLoja ─────────────────────────────────────────────────────
assert.equal(numeroEhDeOutraLoja(null, 'loja-a'), false, 'número novo');
assert.equal(numeroEhDeOutraLoja(undefined, 'loja-a'), false);
assert.equal(numeroEhDeOutraLoja({ user_id: 'loja-a', principal: true }, 'loja-a'), false, 'reconexão');
assert.equal(numeroEhDeOutraLoja({ user_id: 'loja-b', principal: true }, 'loja-a'), true, 'sequestro');
assert.equal(numeroEhDeOutraLoja({ user_id: null, principal: false }, 'loja-a'), true, 'linha sem dono não é desta loja');

// ── entraComoPrincipal ──────────────────────────────────────────────────────
// Reconexão mantém o que era, nos dois sentidos, não importa quantos números haja.
assert.equal(entraComoPrincipal({ user_id: 'a', principal: true }, false), true, 'reconectar o principal não rebaixa');
assert.equal(entraComoPrincipal({ user_id: 'a', principal: false }, true), false, 'reconectar o adicional não promove');
assert.equal(entraComoPrincipal({ user_id: 'a', principal: null }, true), false);
// Número novo: principal só se for o primeiro da loja.
assert.equal(entraComoPrincipal(null, true), true);
assert.equal(entraComoPrincipal(null, false), false);

console.log('posse: ok');
