// node --experimental-strip-types supabase/functions/_shared/itensDoCarro.test.ts
import assert from 'node:assert/strict';
import { itensInventados, fontesDoAssunto, itensParaOModelo, SEM_ITENS, REGRA_DOS_ITENS } from './itensDoCarro.ts';

let casos = 0;
function caso(nome: string, fn: () => void) { fn(); casos++; console.log(`ok - ${nome}`); }

// Estoque e conversas inventados.
const ONIX = { brand: 'CHEVROLET', model: 'ONIX 1.0 LS', version: null, description: null };
const S10 = { brand: 'CHEVROLET', model: 'S10 LS', version: null, description: 'VIDRO ELÉTRICO 4P\nAR CONDICIONADO\nPNEUS NOVOS' };
const CARROS = [ONIX, S10];
const semFonte = (t: string) => itensInventados(t, []);

caso('pega item afirmado sem estar no cadastro', () => {
  assert.deepEqual(semFonte('O LS vem com ar-condicionado, direção elétrica, vidros e travas elétricas.'), ['ar', 'direção', 'vidros', 'travas']);
  assert.deepEqual(semFonte('Sim, tem ar condicionado de série!'), ['ar']);
  assert.deepEqual(semFonte('Tem ar e direção sim'), ['ar', 'direção']);
  assert.deepEqual(semFonte('Ele tem central multimídia com bluetooth'), ['multimídia', 'bluetooth']);
  assert.deepEqual(semFonte('É único dono e todo revisado'), ['único dono', 'revisões']);
  assert.deepEqual(semFonte('Ele é completinho'), ['completo']);
});
caso('dizer que NÃO tem também é invenção', () => {
  assert.deepEqual(semFonte('Ele não traz câmera de ré'), ['câmera de ré']);
});
caso('perguntar ou dizer que vai confirmar pode', () => {
  for (const t of [
    'Você faz questão de ar condicionado?',
    'Se tem ar e direção eu confirmo com a equipe e já te falo.',
    'Multimídia deixa eu confirmar aqui, não quero te passar errado.',
    'Esse detalhe do ar condicionado não está aqui comigo.',
    'O seu tem ar e direção?',
  ]) assert.deepEqual(semFonte(t), [], t);
});
caso('uma frase que confirma não salva a outra que inventa', () => {
  assert.deepEqual(semFonte('Tem ar condicionado sim. Multimídia eu confirmo com a equipe.'), ['ar']);
});
caso('conversa comum não é barrada', () => {
  for (const t of [
    'O Onix 2020 prata, 62 mil km, câmbio manual, flex, sai por R$ 54.900.',
    'Se quiser passar aqui pra ver de perto, fica à vontade.',
    'Qual a direção da loja? Avenida Central, 100.',
    'Me passa seu nome completo e a entrada.',
    'Pra completar a ficha falta o prazo.',
    'Vou dar uma olhada e já te falo.',
    'Consigo te atender ao ar livre no feirão.',
    'O som da sua mensagem saiu baixo.',
  ]) assert.deepEqual(semFonte(t), [], t);
});
caso('item que está no cadastro passa, o que não está é pego', () => {
  const f = fontesDoAssunto('A S10 tem ar condicionado e vidro elétrico', [], CARROS);
  assert.deepEqual(itensInventados('A S10 tem ar condicionado e vidro elétrico', f), []);
  assert.deepEqual(itensInventados('A S10 tem ar condicionado e multimídia', f), ['multimídia']);
});
caso('o cadastro de um carro não vale pro outro', () => {
  const t = 'O Onix tem ar condicionado';
  assert.deepEqual(itensInventados(t, fontesDoAssunto(t, ['A S10 é 2015'], CARROS)), ['ar']);
});
caso('sem citar o modelo, vale o último carro da conversa', () => {
  const t = 'Tem ar condicionado sim';
  assert.deepEqual(itensInventados(t, fontesDoAssunto(t, ['O Onix é 2020', 'A S10 é 2015'], CARROS)), []);
  assert.deepEqual(itensInventados(t, fontesDoAssunto(t, ['A S10 é 2015', 'O Onix é 2020'], CARROS)), ['ar']);
});
caso('o que a loja escreveu (FAQ, instruções, vendedor) conta como fonte', () => {
  assert.deepEqual(itensInventados('Todos são revisados', ['Todos os carros passam por revisão antes da venda']), []);
});
caso('o modelo recebe o aviso no lugar do vazio', () => {
  assert.equal(itensParaOModelo(null), SEM_ITENS);
  assert.equal(itensParaOModelo('  '), SEM_ITENS);
  assert.equal(itensParaOModelo('Ar condicionado'), 'Ar condicionado');
  assert.equal(itensParaOModelo('x'.repeat(300), 180).length, 181);
  assert.match(REGRA_DOS_ITENS, /cadastro/);
});
console.log(`\n${casos} casos passaram`);
