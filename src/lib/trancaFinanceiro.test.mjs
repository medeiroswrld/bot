// node src/lib/trancaFinanceiro.test.mjs
import assert from 'node:assert/strict';
import {
  limparSenha, mensagemDaTentativa, expirou, deveRenovar, comCusto, custoParaGravar,
  limiteLocal, camposDeCusto, estadoDaResposta, estadoDoErro, fechar, visaoDaTranca,
  relogioValendo, ultimaRenovacaoDe, ESTADO_INICIAL,
  SEM_CONEXAO, telaDoPortao, mantemSenha, conferirSenhasNovas, semCusto, temCusto, pedeCustoNaVenda,
  desempenhoSemCusto, notaSemLucro,
  viuOCusto, deveCompletarCusto, edicaoVista, digitouCusto, edicaoSemVer,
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
  assert.deepEqual(v, { temSenha: false, aberto: true, trancado: false, carregando: false, semConexao: false, expiraEm: null, fechouSozinho: false });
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

caso('o portão mostra um de quatro estados', () => {
  const tela = (estado) => telaDoPortao(visaoDaTranca(estado));
  assert.equal(tela(ESTADO_INICIAL), 'carregando');
  assert.equal(tela(estadoDoErro({ code: '42501' })), 'semConexao');
  assert.equal(tela(estadoDaResposta({ tem_senha: true, aberto: false }, agora)), 'senha');
  assert.equal(tela(estadoDaResposta({ tem_senha: true, aberto: true }, agora)), 'aberto');
  assert.equal(tela(estadoDaResposta({ tem_senha: false, aberto: true }, agora)), 'aberto'); // loja sem senha
});

caso('só a falta de conexão mantém a senha digitada', () => {
  assert.equal(mensagemDaTentativa(null, agora), SEM_CONEXAO);
  assert.equal(mantemSenha(SEM_CONEXAO), true);
  assert.equal(mantemSenha('Senha errada.'), false);
  assert.equal(mantemSenha(''), false);
});

caso('as senhas novas precisam ser iguais', () => {
  assert.equal(conferirSenhasNovas('012345', '012345'), null);
  assert.equal(conferirSenhasNovas('012345', '012346'), 'As senhas novas não são iguais.');
});

caso('o carro perde os campos de custo, e o resto fica', () => {
  const carro = { id: 'a', price: 10, custo_informado: true, purchase_price: 5, purchase_notes: 'n' };
  assert.deepEqual(semCusto(carro), { id: 'a', price: 10, custo_informado: true });
  assert.equal(carro.purchase_price, 5); // não muda o original
  assert.equal(semCusto(null), null);
  assert.equal(temCusto(carro), true);
  assert.equal(temCusto({ purchase_notes: 'n' }), true);
  assert.equal(temCusto(semCusto(carro)), false);
  assert.equal(temCusto({ purchase_price: null, purchase_notes: null }), false);
  assert.equal(temCusto(null), false);
  // Sem as chaves, a gravação não toca no que está guardado.
  assert.deepEqual(camposDeCusto(semCusto(carro), undefined, false), {});
});

caso('a venda só pergunta o custo de quem não tem', () => {
  assert.equal(pedeCustoNaVenda({}), true);
  assert.equal(pedeCustoNaVenda({ purchase_price: 0 }), true);
  assert.equal(pedeCustoNaVenda({ custo_informado: true }), false); // trancado: sabe que há
  assert.equal(pedeCustoNaVenda({ purchase_price: '50' }), false); // antes da 141
});

caso('relatório por carro pedido trancado não guarda margem nem custo', () => {
  assert.deepEqual(
    desempenhoSemCusto({ car_id: 'c', price: 9, purchase_price: 5, margem: 4 }),
    { car_id: 'c', price: 9, purchase_price: null, margem: null },
  );
});

caso('por que o lucro não aparece: trancado por senha, ou ainda não se sabe', () => {
  const nota = (estado) => notaSemLucro(visaoDaTranca({ ...ESTADO_INICIAL, carregando: false, ...estado }));
  assert.equal(nota({ aberto: true }), ''); // loja sem senha
  assert.equal(nota({ temSenha: true, aberto: true }), '');
  assert.equal(nota({ temSenha: true }), 'só com o Financeiro aberto');
  assert.equal(nota({ erro: true }), 'ainda não carregou');
  assert.equal(notaSemLucro(visaoDaTranca(ESTADO_INICIAL)), 'ainda não carregou');
});

caso('a ficha só viu o custo se foi preenchida aberta e com ele carregado', () => {
  assert.equal(viuOCusto(false, guardado), true);
  assert.equal(viuOCusto(true, guardado), false);
  assert.equal(viuOCusto(false, undefined), false);
});

caso('aberta trancada, ou antes de o custo chegar: completa só o que ninguém mexeu', () => {
  const ficha = { visto: false, mexeu: false, trancado: false, guardado };
  assert.equal(deveCompletarCusto(ficha), true);
  assert.equal(deveCompletarCusto({ ...ficha, trancado: true }), false); // aberta trancada, ainda trancada
  assert.equal(deveCompletarCusto({ ...ficha, guardado: undefined }), false); // o custo ainda não chegou
  assert.equal(deveCompletarCusto({ ...ficha, mexeu: true }), false); // já digitou: fica sem ver até fechar
  assert.equal(deveCompletarCusto({ ...ficha, visto: true }), false);
});

caso('quem viu: observação igual à guardada não vai, e limpar apaga', () => {
  assert.deepEqual(edicaoVista({ price: 1, purchase_price: 48000, purchase_notes: 'nota' }, guardado, true), { purchase_price: 48000 });
  assert.deepEqual(edicaoVista({ purchase_notes: 'nota' }, guardado, false), {}); // trancou no meio do salvar
  assert.deepEqual(edicaoVista({ purchase_notes: 'nota nova' }, guardado, true), { purchase_notes: 'nota nova' });
  assert.deepEqual(edicaoVista(vazios, guardado, true), { purchase_price: 0, purchase_notes: '' });
});

caso('quem não viu nunca apaga', () => {
  for (const dados of [vazios, { purchase_price: '0', purchase_notes: '' }, { purchase_price: null, purchase_notes: null }, {}]) {
    assert.equal(digitouCusto(dados), false);
    assert.deepEqual(edicaoSemVer(dados, guardado), {});
    assert.deepEqual(edicaoSemVer(dados, null), {});
  }
});

caso('quem não viu junta a observação e não troca o custo', () => {
  const dados = { purchase_price: '100', purchase_notes: 'pneu novo' };
  assert.equal(digitouCusto(dados), true);
  assert.deepEqual(edicaoSemVer(dados, guardado), { purchase_notes: 'nota\npneu novo' });
  assert.deepEqual(edicaoSemVer(dados, null), { purchase_price: 100, purchase_notes: 'pneu novo' });
  assert.deepEqual(edicaoSemVer(dados, { valor: null, observacoes: 'só nota' }), { purchase_price: 100, purchase_notes: 'só nota\npneu novo' });
  assert.deepEqual(edicaoSemVer(dados, { valor: 10, observacoes: null }), { purchase_notes: 'pneu novo' });
});

console.log(`\n${ok} casos ok`);
