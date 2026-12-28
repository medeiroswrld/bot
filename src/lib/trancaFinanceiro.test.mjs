// node src/lib/trancaFinanceiro.test.mjs
import assert from 'node:assert/strict';
import {
  limparSenha, mensagemDaTentativa, expirou, deveRenovar, comCusto, custoParaGravar,
  limiteLocal, camposDeCusto, estadoDaResposta, estadoDoErro, fechar, visaoDaTranca,
  relogioValendo, ultimaRenovacaoDe, ESTADO_INICIAL,
} from './trancaFinanceiro.js';

let ok = 0;
const caso = (nome, fn) => {
  try { fn(); ok++; console.log(`  ok  ${nome}`); }
  catch (e) { console.error(`  FALHA ${nome}\n`, e); process.exitCode = 1; }
};

const agora = new Date('2026-12-28T12:00:00Z');
const daqui = (min) => new Date(agora.getTime() + min * 60_000);

caso('a senha fica só com os dígitos, até 6, como texto', () => {
  assert.equal(limparSenha(' 012 345 '), '012345');
  assert.equal(limparSenha('1234567'), '123456');
});

caso('mensagens de tentativa', () => {
  assert.equal(mensagemDaTentativa({ ok: false, restam: 3 }, agora), 'Senha errada. Você ainda pode tentar 3 vezes.');
  assert.equal(mensagemDaTentativa({ ok: false, restam: 1 }, agora), 'Senha errada. Você ainda pode tentar 1 vez.');
  assert.equal(mensagemDaTentativa({ ok: false, restam: 0, bloqueado_ate: '2026-12-28T12:14:10Z' }, agora), 'Muitas tentativas. Tente de novo em 15 minutos.');
  assert.equal(mensagemDaTentativa({ ok: false, bloqueado_ate: '2026-12-28T12:00:30Z' }, agora), 'Muitas tentativas. Tente de novo em 1 minuto.');
  assert.equal(mensagemDaTentativa({ ok: false, motivo: 'nova_invalida' }, agora), 'Escolha outra senha. Essa é fácil de adivinhar.');
  assert.equal(mensagemDaTentativa(null, agora), 'Sem conexão. Tente de novo.');
});

caso('na troca de senha, bloqueio e senha errada usam as mesmas frases', () => {
  assert.equal(mensagemDaTentativa({ ok: false, motivo: 'bloqueado', restam: 0, bloqueado_ate: '2026-12-28T12:15:00Z' }, agora), 'Muitas tentativas. Tente de novo em 15 minutos.');
  assert.equal(mensagemDaTentativa({ ok: false, motivo: 'atual_errada', restam: 2, bloqueado_ate: null }, agora), 'Senha errada. Você ainda pode tentar 2 vezes.');
});

caso('relógio atrasado do computador não promete mais que os 15 minutos do bloqueio', () => {
  assert.equal(mensagemDaTentativa({ ok: false, bloqueado_ate: '2026-12-28T15:00:00Z' }, agora), 'Muitas tentativas. Tente de novo em 15 minutos.');
});

caso('vencimento e renovação', () => {
  assert.equal(expirou('2026-12-28T11:59:59Z', agora), true);
  assert.equal(expirou('2026-12-28T12:00:01Z', agora), false);
  assert.equal(expirou(null, agora), true);
  assert.equal(deveRenovar(0, 4 * 60_000), false);
  assert.equal(deveRenovar(0, 5 * 60_000), true);
});

caso('o limite local fica entre 1 e 30 minutos de agora', () => {
  assert.deepEqual(limiteLocal(daqui(10).toISOString(), agora), daqui(10));
  assert.deepEqual(limiteLocal(daqui(-5).toISOString(), agora), daqui(1));
  assert.deepEqual(limiteLocal(daqui(180).toISOString(), agora), daqui(30));
  assert.deepEqual(limiteLocal(null, agora), daqui(30));
});

caso('a última renovação é deduzida do que falta, para quem recarregou no fim do prazo', () => {
  assert.equal(deveRenovar(ultimaRenovacaoDe(daqui(2)), agora.getTime()), true);
  assert.equal(deveRenovar(ultimaRenovacaoDe(daqui(29)), agora.getTime()), false);
});

caso('o carro ganha o custo guardado', () => {
  assert.equal(comCusto({ id: 'a', purchase_price: null }, { a: { valor: 48000, observacoes: 'x' } }).purchase_price, 48000);
  assert.equal(comCusto({ id: 'a', purchase_price: null }, { a: { valor: 48000, observacoes: 'x' } }).purchase_notes, 'x');
  assert.equal(comCusto({ id: 'a', purchase_price: 10 }, {}).purchase_price, 10); // antes da 141
});

caso('custo para gravar', () => {
  assert.equal(custoParaGravar('', true), 0);      // dono apagou
  assert.equal(custoParaGravar('', false), null);  // equipe deixou em branco
  assert.equal(custoParaGravar(undefined, true), null);
  assert.equal(custoParaGravar(null, true), null);
  assert.equal(custoParaGravar('48000.5', false), 48000.5);
});

const guardado = { valor: 48000, observacoes: 'nota' };
const vazios = { purchase_price: '', purchase_notes: '' };

caso('custo que não foi carregado nunca é apagado numa edição comum', () => {
  assert.deepEqual(camposDeCusto(vazios, undefined, true), { purchase_price: null, purchase_notes: null });
  assert.deepEqual(camposDeCusto({ purchase_price: null, purchase_notes: null }, guardado, true), { purchase_price: null, purchase_notes: null });
});

caso('dono que viu e limpou o campo apaga', () => {
  assert.deepEqual(camposDeCusto(vazios, guardado, true), { purchase_price: 0, purchase_notes: '' });
});

caso('trancado não apaga nada', () => {
  assert.deepEqual(camposDeCusto(vazios, guardado, false), { purchase_price: null, purchase_notes: null });
});

caso('só a parte que tinha valor guardado pode ser apagada', () => {
  assert.deepEqual(camposDeCusto(vazios, { valor: null, observacoes: 'nota' }, true), { purchase_price: null, purchase_notes: '' });
  assert.deepEqual(camposDeCusto(vazios, { valor: 10, observacoes: null }, true), { purchase_price: 0, purchase_notes: null });
});

caso('o que foi digitado segue, e campo ausente não entra', () => {
  assert.deepEqual(camposDeCusto({ purchase_price: '50', purchase_notes: 'n' }, undefined, false), { purchase_price: 50, purchase_notes: 'n' });
  assert.deepEqual(camposDeCusto({ price: 1 }, guardado, true), {});
});

caso('antes de o banco responder, está trancado', () => {
  const v = visaoDaTranca(ESTADO_INICIAL);
  assert.equal(v.carregando, true);
  assert.equal(v.trancado, true);
});

caso('loja sem senha fica aberta e sem prazo', () => {
  const v = visaoDaTranca(estadoDaResposta({ tem_senha: false, aberto: true, expira_em: null }, agora));
  assert.deepEqual(v, { temSenha: false, aberto: true, trancado: false, carregando: false, expiraEm: null, fechouSozinho: false });
  assert.equal(relogioValendo(estadoDaResposta({ tem_senha: false, aberto: true }, agora)), false);
});

caso('loja com senha: aberta tem prazo, trancada não', () => {
  const aberta = estadoDaResposta({ tem_senha: true, aberto: true, expira_em: daqui(10).toISOString() }, agora);
  assert.equal(visaoDaTranca(aberta).trancado, false);
  assert.deepEqual(aberta.expiraEm, daqui(10));
  assert.equal(relogioValendo(aberta), true);
  const trancada = estadoDaResposta({ tem_senha: true, aberto: false, expira_em: null }, agora);
  assert.equal(visaoDaTranca(trancada).trancado, true);
  assert.equal(trancada.expiraEm, null);
  assert.equal(relogioValendo(trancada), false);
});

caso('banco sem a 140 é loja sem senha; outro erro mantém trancado', () => {
  assert.equal(visaoDaTranca(estadoDoErro({ code: 'PGRST202' })).trancado, false);
  const outro = estadoDoErro({ code: '42501' });
  assert.equal(outro.erro, true);
  assert.equal(visaoDaTranca(outro).trancado, true);
  assert.equal(visaoDaTranca(outro).carregando, false);
});

caso('fechar tira o prazo e diz se foi sozinho', () => {
  const aberta = estadoDaResposta({ tem_senha: true, aberto: true, expira_em: daqui(10).toISOString() }, agora);
  const v = visaoDaTranca(fechar(aberta, true));
  assert.equal(v.trancado, true);
  assert.equal(v.expiraEm, null);
  assert.equal(v.fechouSozinho, true);
});

caso('zero ou menos só apaga o que foi carregado, como o campo vazio', () => {
  for (const zero of ['0', 0, '-1']) {
    assert.equal(custoParaGravar(zero, false), null);
    assert.equal(custoParaGravar(zero, true), 0);
    assert.deepEqual(camposDeCusto({ purchase_price: zero }, undefined, true), { purchase_price: null }); // não carregado
    assert.deepEqual(camposDeCusto({ purchase_price: zero }, guardado, false), { purchase_price: null }); // trancado
    assert.deepEqual(camposDeCusto({ purchase_price: zero }, guardado, true), { purchase_price: 0 });
  }
});

console.log(`\n${ok} casos ok`);
