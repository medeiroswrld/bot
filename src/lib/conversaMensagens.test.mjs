// node src/lib/conversaMensagens.test.mjs
import assert from 'node:assert/strict';
import {
  POR_PAGINA, juntarMensagens, reaproveitarLinhas, precisaIrProFim, cacheAtrasado,
} from './conversaMensagens.js';

let ok = 0;
const caso = (nome, fn) => { fn(); ok += 1; console.log('ok -', nome); };

const msg = (id, extra = {}) => ({
  id, conversation_id: 'c1', role: 'customer', content: `texto ${id}`,
  created_at: `2026-12-20T10:00:${String(id).padStart(2, '0')}Z`, wa_status: null, ...extra,
});

// ── juntarMensagens ──────────────────────────────────────────────────────────

caso('sem nada na tela, vale a página', () => {
  const pagina = [msg('1'), msg('2')];
  assert.equal(juntarMensagens([], pagina, false), pagina);
});

caso('nada mudou: devolve a MESMA lista (não re-renderiza)', () => {
  const atual = [msg('1'), msg('2')];
  const pagina = [msg('1'), msg('2')]; // objetos novos, mesmo conteúdo
  assert.equal(juntarMensagens(atual, pagina, false), atual);
});

caso('só o visto mudou: troca aquela bolha e reaproveita o resto', () => {
  const atual = [msg('1'), msg('2', { role: 'agent', wa_status: 'sent' })];
  const pagina = [msg('1'), msg('2', { role: 'agent', wa_status: 'read' })];
  const r = juntarMensagens(atual, pagina, false);
  assert.notEqual(r, atual);
  assert.equal(r[0], atual[0]);
  assert.equal(r[1].wa_status, 'read');
});

caso('mensagem do realtime mais nova que a consulta não some', () => {
  const atual = [msg('1'), msg('2'), msg('3')];
  const pagina = [msg('1'), msg('2')]; // consulta saiu antes da 3 chegar
  const r = juntarMensagens(atual, pagina, false);
  assert.deepEqual(r.map((m) => m.id), ['1', '2', '3']);
  assert.equal(r, atual);
});

caso('anteriores carregadas à mão continuam quando a página está cheia', () => {
  const atual = [msg('0'), msg('1'), msg('2')];
  const pagina = [msg('1'), msg('2'), msg('3')];
  assert.deepEqual(juntarMensagens(atual, pagina, true).map((m) => m.id), ['0', '1', '2', '3']);
});

caso('página que não está cheia é a conversa inteira: o que ficou antes saiu do banco', () => {
  const atual = [msg('0'), msg('1'), msg('2')];
  const pagina = [msg('1'), msg('2')];
  assert.deepEqual(juntarMensagens(atual, pagina, false).map((m) => m.id), ['1', '2']);
});

caso('otimista confirmada pelo servidor sai; pendente fica no fim', () => {
  const atual = [msg('1'), msg('opt-1', { role: 'agent', content: 'oi' }), msg('opt-2', { role: 'agent', content: 'tudo bem?' })];
  const pagina = [msg('1'), msg('2', { role: 'agent', content: 'oi' })];
  assert.deepEqual(juntarMensagens(atual, pagina, false).map((m) => m.id), ['1', '2', 'opt-2']);
});

caso('sem nenhum ponto em comum (cache velho demais), a página manda', () => {
  const atual = [msg('1'), msg('2')];
  const pagina = [msg('8'), msg('9')];
  assert.deepEqual(juntarMensagens(atual, pagina, true).map((m) => m.id), ['8', '9']);
});

caso('POR_PAGINA é o teto das consultas', () => {
  assert.equal(POR_PAGINA, 100);
});

// ── reaproveitarLinhas ───────────────────────────────────────────────────────

caso('lista igual vinda do servidor: devolve a anterior', () => {
  const ant = [{ id: 'a', status: 'bot', ficha: { x: 1 } }, { id: 'b', status: 'human', ficha: null }];
  const novas = [{ id: 'a', status: 'bot', ficha: { x: 1 } }, { id: 'b', status: 'human', ficha: null }];
  assert.equal(reaproveitarLinhas(ant, novas), ant);
});

caso('uma conversa mudou: só ela é objeto novo', () => {
  const ant = [{ id: 'a', status: 'bot' }, { id: 'b', status: 'bot' }];
  const novas = [{ id: 'a', status: 'bot' }, { id: 'b', status: 'human' }];
  const r = reaproveitarLinhas(ant, novas);
  assert.notEqual(r, ant);
  assert.equal(r[0], ant[0]);
  assert.equal(r[1].status, 'human');
});

caso('reordenou (mensagem nova sobe a conversa): lista nova, objetos velhos', () => {
  const ant = [{ id: 'a', n: 1 }, { id: 'b', n: 2 }];
  const novas = [{ id: 'b', n: 2 }, { id: 'a', n: 1 }];
  const r = reaproveitarLinhas(ant, novas);
  assert.notEqual(r, ant);
  assert.equal(r[0], ant[1]);
  assert.equal(r[1], ant[0]);
});

caso('coluna a mais ou a menos conta como mudança', () => {
  const ant = [{ id: 'a', status: 'bot' }];
  const novas = [{ id: 'a', status: 'bot', atendente: 'Lucas' }];
  assert.notEqual(reaproveitarLinhas(ant, novas)[0], ant[0]);
});

// ── precisaIrProFim ──────────────────────────────────────────────────────────

const estado = (conv, ultimaId, total) => ({ conv, ultimaId, total });

caso('trocou de conversa: vai pro fim', () => {
  assert.equal(precisaIrProFim(estado('a', '9', 9), estado('b', '3', 3), false, false), true);
});

caso('primeira pintura depois do carregamento: vai pro fim', () => {
  assert.equal(precisaIrProFim(estado('a', null, 0), estado('a', '5', 5), false, false), true);
});

caso('só mudou o visto (mesma última): não mexe', () => {
  assert.equal(precisaIrProFim(estado('a', '5', 5), estado('a', '5', 5), true, false), false);
});

caso('chegou mensagem e estou no fim: acompanha', () => {
  assert.equal(precisaIrProFim(estado('a', '5', 5), estado('a', '6', 6), true, false), true);
});

caso('chegou mensagem e estou lendo lá em cima: não arrasta', () => {
  assert.equal(precisaIrProFim(estado('a', '5', 5), estado('a', '6', 6), false, false), false);
});

caso('eu mandei: vai pro fim mesmo lendo lá em cima', () => {
  assert.equal(precisaIrProFim(estado('a', '5', 5), estado('a', 'opt-1', 6), false, true), true);
});

// ── cacheAtrasado ────────────────────────────────────────────────────────────

caso('sem cache: atrasado', () => {
  assert.equal(cacheAtrasado(undefined, '2026-12-20T10:00:00Z'), true);
});

caso('última do cache é a última da conversa: em dia', () => {
  assert.equal(cacheAtrasado([msg('5')], '2026-12-20T10:00:05.300Z'), false);
});

caso('conversa andou depois do cache: atrasado', () => {
  assert.equal(cacheAtrasado([msg('5')], '2026-12-20T10:05:00Z'), true);
});

console.log(`\n${ok} casos passaram`);
