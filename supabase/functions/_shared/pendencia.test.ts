// node --experimental-strip-types supabase/functions/_shared/pendencia.test.ts
import assert from 'node:assert/strict';
import { assumiramDurante, botMudo, notaDePendencia, resgateRepetido, statusDepoisDoEco } from './pendencia.ts';

let casos = 0;
function caso(nome: string, fn: () => void) { fn(); casos++; console.log(`ok - ${nome}`); }

caso('só fica mudo quando alguém ASSUMIU', () => {
  assert.equal(botMudo('human'), true);
  for (const s of ['bot', 'pending', 'closed', null, undefined]) assert.equal(botMudo(s), false, String(s));
});
caso('pendente: avisa o modelo que a equipe já foi chamada', () => {
  assert.equal(notaDePendencia('bot'), null);
  assert.match(notaDePendencia('pending') ?? '', /CONTINUA atendendo/);
  assert.match(notaDePendencia('pending') ?? '', /JA foi avisada/);
});
caso('pendente: não avisa a equipe de novo pela mesma promessa, mas reclamação sim', () => {
  assert.equal(resgateRepetido('pending', 'bot prometeu confirmar com a equipe'), true);
  assert.equal(resgateRepetido('pending', 'segunda negativa de estoque na mesma conversa'), true);
  assert.equal(resgateRepetido('pending', 'cliente reclamou do atendimento'), false);
  assert.equal(resgateRepetido('pending', 'bot mandou o cliente pra outro canal'), false);
  assert.equal(resgateRepetido('bot', 'bot prometeu confirmar com a equipe'), false);
});
caso('assumiram enquanto o bot escrevia: a resposta não sai', () => {
  assert.equal(assumiramDurante('whatsapp', { status: 'human', atendente: null }), true); // botão Assumir, antes do nome
  assert.equal(assumiramDurante('whatsapp', { status: 'pending', atendente: null }), false);
  assert.equal(assumiramDurante('instagram', { status: 'human', atendente: null }), false); // eco de foto nossa
  assert.equal(assumiramDurante('instagram', { status: 'human', atendente: 'Rui' }), true);
  assert.equal(assumiramDurante('whatsapp', null), false);
});
caso('o bot não toma de volta a conversa que alguém assumiu', () => {
  assert.equal(statusDepoisDoEco('whatsapp', { status: 'human', atendente: null }, false), null);
  assert.equal(statusDepoisDoEco('instagram', { status: 'human', atendente: 'Rui' }, false), null);
  assert.equal(statusDepoisDoEco('instagram', { status: 'human', atendente: null }, false), 'bot');
  assert.equal(statusDepoisDoEco('instagram', { status: 'human', atendente: null }, true), 'pending');
  assert.equal(statusDepoisDoEco('instagram', { status: 'pending' }, true), null);
});
console.log(`\n${casos} casos passaram`);
