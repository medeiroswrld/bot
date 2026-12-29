// node src/lib/canalCaido.test.mjs
import assert from 'node:assert/strict';
import { canalCaido, ehFalhaDeToken, tokenDoInstagramDesde } from './canalCaido.js';

let ok = 0;
const caso = (nome, fn) => {
  try { fn(); ok++; console.log(`  ok  ${nome}`); }
  catch (e) { console.error(`  FALHA ${nome}\n`, e); process.exitCode = 1; }
};

// Da mais nova para a mais antiga, como a tela busca.
const msg = (min, wa_status, conversation_id = 'c1', wa_error = null) => ({
  created_at: new Date(Date.UTC(2026, 11, 22, 20, 60 - min)).toISOString(),
  wa_status, wa_error, conversation_id,
});
const TOKEN = 'HTTP 401 em https://graph.instagram.com: {"error":{"message":"Invalid OAuth access token","code":190}}';

caso('sem mensagens, canal está bem', () => {
  assert.equal(canalCaido([]), null);
});

caso('token inválido em três envios seguidos derruba o canal, mesmo numa conversa só', () => {
  const r = canalCaido([msg(1, 'failed', 'c1', TOKEN), msg(2, 'failed', 'c1', TOKEN), msg(3, 'failed', 'c1', TOKEN)]);
  assert.equal(r.falhas, 3);
  assert.equal(r.token, true);
  assert.equal(r.desde, msg(3, 'failed').created_at);
});

caso('duas falhas ainda não bastam', () => {
  assert.equal(canalCaido([msg(1, 'failed', 'c1', TOKEN), msg(2, 'failed', 'c2', TOKEN)]), null);
});

caso('falha sem motivo numa conversa só não é canal caído (janela de 24h, número inválido)', () => {
  assert.equal(canalCaido([msg(1, 'failed'), msg(2, 'failed'), msg(3, 'failed'), msg(4, 'failed')]), null);
});

caso('falha sem motivo em conversas diferentes derruba o canal', () => {
  const r = canalCaido([msg(1, 'failed', 'c1'), msg(2, 'failed', 'c2'), msg(3, 'failed', 'c1')]);
  assert.equal(r.falhas, 3);
  assert.equal(r.token, false);
});

caso('um envio bom DEPOIS das falhas limpa o aviso', () => {
  assert.equal(canalCaido([
    msg(1, 'sent', 'c1'), msg(2, 'failed', 'c1', TOKEN), msg(3, 'failed', 'c2', TOKEN), msg(4, 'failed', 'c3', TOKEN),
  ]), null);
});

caso('"desde" é a primeira falha da sequência atual, não uma falha antiga já superada', () => {
  const r = canalCaido([
    msg(1, 'failed', 'c1', TOKEN), msg(2, 'failed', 'c2', TOKEN), msg(3, 'failed', 'c1', TOKEN),
    msg(4, 'delivered', 'c1'), msg(5, 'failed', 'c1', TOKEN),
  ]);
  assert.equal(r.falhas, 3);
  assert.equal(r.desde, msg(3, 'failed').created_at);
});

caso('reconhece os textos de token da Meta e ignora outros motivos', () => {
  assert.equal(ehFalhaDeToken(TOKEN), true);
  assert.equal(ehFalhaDeToken('Error validating access token: Session has expired'), true);
  assert.equal(ehFalhaDeToken('(#131047) Re-engagement message: fora da janela de 24h'), false);
  assert.equal(ehFalhaDeToken(null), false);
});

caso('reconectou depois das falhas: o aviso some sem esperar um envio dar certo', () => {
  const falhas = [msg(1, 'failed', 'c1', TOKEN), msg(2, 'failed', 'c2', TOKEN), msg(3, 'failed', 'c1', TOKEN)];
  assert.notEqual(canalCaido(falhas), null);
  assert.equal(canalCaido(falhas, new Date(Date.UTC(2026, 11, 22, 21, 0)).toISOString()), null);
});

caso('reconectou e voltou a falhar três vezes: o aviso volta, contando só as falhas novas', () => {
  const r = canalCaido([
    msg(1, 'failed', 'c1', TOKEN), msg(2, 'failed', 'c2', TOKEN), msg(3, 'failed', 'c1', TOKEN),
    msg(10, 'failed', 'c1', TOKEN), msg(11, 'failed', 'c1', TOKEN),
  ], msg(5, 'x').created_at);
  assert.equal(r.falhas, 3);
  assert.equal(r.desde, msg(3, 'failed').created_at);
});

caso('uma falha solta logo depois de reconectar não derruba o canal', () => {
  assert.equal(canalCaido([msg(1, 'failed', 'c1', TOKEN), msg(9, 'failed', 'c1', TOKEN), msg(10, 'failed', 'c1', TOKEN)], msg(5, 'x').created_at), null);
});

caso('data de conexão inválida é ignorada, não esconde o aviso', () => {
  const falhas = [msg(1, 'failed', 'c1', TOKEN), msg(2, 'failed', 'c2', TOKEN), msg(3, 'failed', 'c1', TOKEN)];
  assert.notEqual(canalCaido(falhas, 'lixo'), null);
});

caso('token do Instagram: emitido 60 dias antes do vencimento', () => {
  assert.equal(tokenDoInstagramDesde('2027-02-27T13:30:16.000Z'), '2026-12-29T13:30:16.000Z');
  assert.equal(tokenDoInstagramDesde(null), null);
  assert.equal(tokenDoInstagramDesde('lixo'), null);
});

console.log(`\n${ok} casos ok`);
