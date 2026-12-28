// node src/lib/conversoes.test.mjs
import assert from 'node:assert/strict';
import { mensagemDoErro, situacaoParaAdmin, situacaoParaLoja } from './conversoes.js';

let casos = 0;
const caso = (nome, fn) => { fn(); casos++; console.log(`ok - ${nome}`); };
const c = (situacao, extra = {}) => ({ ligado: true, situacao, ultimo_envio_em: null, ...extra });

caso('loja sem WhatsApp conectado não vê aviso', () => {
    assert.equal(situacaoParaLoja([]), null);
    assert.equal(situacaoParaLoja(null), null);
});
caso('só pede ação quando a loja pode resolver', () => {
    assert.equal(situacaoParaLoja([c('sem_permissao')]).tom, 'acao');
    assert.equal(situacaoParaLoja([c('token_invalido')]).tom, 'acao');
    assert.equal(situacaoParaLoja([c('app_sem_acesso')]).tom, 'espera');
    assert.equal(situacaoParaLoja([c('novo')]).tom, 'espera');
    assert.equal(situacaoParaLoja([c('ok')]).tom, 'ok');
});
caso('com dois números, vale o que precisa de alguém', () => {
    assert.equal(situacaoParaLoja([c('ok'), c('sem_permissao')]).tom, 'acao');
    assert.equal(situacaoParaLoja([c('ok'), c('app_sem_acesso')]).tom, 'espera');
});
caso('desligado pelo administrador não parece defeito', () => {
    assert.match(situacaoParaLoja([c('ok', { ligado: false })]).texto, /desligado/);
    assert.equal(situacaoParaAdmin(c('app_sem_acesso', { ligado: false })).tom, 'desligado');
});
caso('painel: barrado mostra o motivo e a fila', () => {
    const s = situacaoParaAdmin(c('app_sem_acesso', { na_fila: 12 }));
    assert.equal(s.tom, 'barrado');
    assert.match(s.titulo, /12 evento/);
    assert.equal(situacaoParaAdmin(null).tom, 'nada');
    assert.equal(situacaoParaAdmin(c('ok')).tom, 'ok');
});
caso('erro da Meta vira frase, mesmo com o JSON cortado', () => {
    assert.equal(mensagemDoErro('{"error":{"message":"Invalid id","code":100}}'), 'Invalid id');
    assert.equal(mensagemDoErro('{"error":{"message":"Invalid id","type":"OAu'), 'Invalid id');
    assert.equal(mensagemDoErro('sem ctwa_clid'), 'sem ctwa_clid');
});
console.log(`\n${casos} casos passaram`);
