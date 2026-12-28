// node --experimental-strip-types supabase/functions/_shared/capi.test.ts
import assert from 'node:assert/strict';
import { chaveDoDataset, classificarErro, corteDeValidade, ESPERA_BARRADA_MS, ESPERA_SEM_ACESSO_MS, ligarConversoes, montarEvento, pedirDataset, podeTentar } from './capi.ts';

let casos = 0;
async function caso(nome: string, fn: () => void | Promise<void>) { await fn(); casos++; console.log(`ok - ${nome}`); }
const erro = (e: Record<string, unknown>) => JSON.stringify({ error: e });
const responde = (status: number, corpo: string) => {
  const pedidos: Array<{ url: string; init: RequestInit }> = [];
  const f = ((url: string, init: RequestInit) => { pedidos.push({ url, init }); return Promise.resolve(new Response(corpo, { status })); }) as unknown as typeof fetch;
  return { f, pedidos };
};

await caso('aplicativo sem liberação não é culpa do evento', () => {
  assert.equal(classificarErro(400, erro({ code: 270, message: '(#270) not allowed for apps with development access level' })).tipo, 'app_sem_acesso');
  assert.equal(classificarErro(400, erro({ code: 270, is_transient: false })).tipo, 'app_sem_acesso');
});
await caso('falta de permissão e token vencido pedem reconexão', () => {
  assert.equal(classificarErro(403, erro({ code: 200 })).tipo, 'sem_permissao');
  assert.equal(classificarErro(400, erro({ code: 100, error_subcode: 33 })).tipo, 'sem_permissao');
  assert.equal(classificarErro(400, erro({ code: 190 })).tipo, 'token_invalido');
});
await caso('evento ruim é definitivo; instabilidade tenta de novo', () => {
  assert.equal(classificarErro(400, erro({ code: 100, error_subcode: 2804065 })).tipo, 'evento');
  assert.equal(classificarErro(500, 'Bad gateway').tipo, 'temporario');
  assert.equal(classificarErro(400, erro({ code: 100, is_transient: true })).tipo, 'temporario');
  assert.equal(classificarErro(429, erro({ code: 80004 })).tipo, 'temporario');
});
await caso('conta barrada espera seis horas; aplicativo sem acesso, um dia', () => {
  const agora = Date.parse('2026-12-27T12:00:00Z');
  const ha = (ms: number) => new Date(agora - ms).toISOString();
  assert.equal(podeTentar({ situacao: 'app_sem_acesso', verificado_em: ha(60_000) }, agora), false);
  assert.equal(podeTentar({ situacao: 'app_sem_acesso', verificado_em: ha(ESPERA_BARRADA_MS) }, agora), false);
  assert.equal(podeTentar({ situacao: 'app_sem_acesso', verificado_em: ha(ESPERA_SEM_ACESSO_MS) }, agora), true);
  assert.equal(podeTentar({ situacao: 'sem_permissao', verificado_em: ha(ESPERA_BARRADA_MS) }, agora), true);
  assert.equal(podeTentar({ situacao: 'temporario', verificado_em: ha(1) }, agora), true);
  assert.equal(podeTentar({ situacao: 'sem_permissao', verificado_em: null }, agora), true);
  assert.equal(podeTentar(null, agora), true);
});
await caso('evento de venda: segundos, valor, e nunca page_id', () => {
  const e = montarEvento({ id: 'ev1', event_name: 'Purchase', event_time: '2026-12-27T12:00:00Z', valor: '58900' }, '1234567', 'clid');
  assert.equal(e.event_time, 1798372800);
  assert.deepEqual(e.custom_data, { currency: 'BRL', value: 58900 });
  assert.deepEqual(e.user_data, { whatsapp_business_account_id: '1234567', ctwa_clid: 'clid' });
  assert.equal('custom_data' in montarEvento({ id: 'x', event_name: 'LeadSubmitted', event_time: '2026-12-27T12:00:00Z' }, '1', 'c'), false);
});
await caso('dataset: usa a WABA e o token no cabeçalho, nunca na URL', async () => {
  const { f, pedidos } = responde(200, '{"id":"998877"}');
  assert.deepEqual(await pedirDataset('1234567', 'tok', f), { ok: true, situacao: 'ok', datasetId: '998877', detalhe: null });
  assert.match(pedidos[0].url, /\/1234567\/dataset$/);
  assert.equal(pedidos[0].init.method, 'POST');
});
await caso('dataset: id estranho nem vira pedido', async () => {
  const { f, pedidos } = responde(200, '{"id":"1"}');
  assert.equal((await pedirDataset('../me', 'tok', f)).ok, false);
  assert.equal((await pedirDataset('1234567', '', f)).situacao, 'token_invalido');
  assert.equal(pedidos.length, 0);
});
await caso('falha não apaga o dataset que já existia, e nunca religa', async () => {
  let gravado: Record<string, unknown> = {};
  const admin = { from: () => ({ upsert: (l: Record<string, unknown>) => { gravado = l; return Promise.resolve({ error: null }); } }) };
  await ligarConversoes(admin, { userId: 'u', wabaId: '1234567', token: 't' }, responde(400, erro({ code: 270 })).f);
  assert.equal(gravado.situacao, 'app_sem_acesso');
  assert.equal('dataset_id' in gravado, false);
  assert.equal('ligado' in gravado, false);
});
await caso('banco fora do ar não derruba a conexão do WhatsApp', async () => {
  const admin = { from: () => { throw new Error('fora'); } };
  assert.equal((await ligarConversoes(admin, { userId: 'u', wabaId: '1234567', token: 't' }, responde(200, '{"id":"55"}').f)).ok, true);
});
await caso('evento vence em 7 dias, com uma hora de folga', () => {
  const agora = Date.parse('2026-01-10T12:00:00Z');
  assert.equal(corteDeValidade(agora), '2026-01-03T13:00:00.000Z');
});
await caso('chave própria vale só no dataset dela, e some se o segredo não existir', () => {
  const ler = (n: string) => (n === 'META_CAPI_TOKEN_DSC' ? ' chave ' : undefined);
  assert.equal(chaveDoDataset('1796887088093428', ler), 'chave');
  assert.equal(chaveDoDataset('55', ler), '');
  assert.equal(chaveDoDataset(null, ler), '');
  assert.equal(chaveDoDataset('1796887088093428', () => undefined), '');
});
console.log(`\n${casos} casos passaram`);
