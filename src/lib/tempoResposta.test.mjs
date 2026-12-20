// node src/lib/tempoResposta.test.mjs
import assert from 'node:assert/strict';
import {
  fmtMin, mediana, montarRanking, resumirEsperas, estaEsperando, SEM_NOME, LIMITE_ESPERANDO_MIN,
} from './tempoResposta.js';

let ok = 0;
const caso = (nome, fn) => {
  try { fn(); ok++; console.log(`  ok  ${nome}`); }
  catch (e) { console.error(`  FALHA ${nome}\n`, e); process.exitCode = 1; }
};

const resp = (atendente, minutos) => ({ atendente, desfecho: 'respondida', minutos, minutos_reais: minutos });

caso('fmtMin', () => {
  assert.equal(fmtMin(null), '—');
  assert.equal(fmtMin(0.4), 'menos de 1 min');
  assert.equal(fmtMin(4.4), '4 min');
  assert.equal(fmtMin(60), '1h');
  assert.equal(fmtMin(95), '1h 35min');
  assert.equal(fmtMin(119.6), '2h');           // arredonda antes de partir em h/min
  assert.equal(fmtMin('12.0'), '12 min');      // numeric do Postgres chega como texto
});

caso('mediana', () => {
  assert.equal(mediana([]), null);
  assert.equal(mediana([5]), 5);
  assert.equal(mediana([1, 100, 3]), 3);
  assert.equal(mediana([1, 2, 3, 4]), 2.5);
});

caso('ranking: mediana menor primeiro; poucas respostas sem posição', () => {
  const r = montarRanking([
    resp('Ana', 2), resp('Ana', 3), resp('Ana', 40),
    resp('Bruno', 1), resp('Bruno', 8), resp('Bruno', 9),
    resp('Carla', 1),
  ]);
  assert.deepEqual(r.map((l) => [l.nome, l.posicao]), [['Ana', 1], ['Bruno', 2], ['Carla', null]]);
  assert.equal(r[0].mediana, 3);
  assert.equal(r[0].ate5, 67);
  assert.equal(r[0].maisLenta, 40);
});

caso('ranking: empate na mediana desempata por % em até 5 min', () => {
  const r = montarRanking([
    resp('Ana', 4), resp('Ana', 6), resp('Ana', 6),
    resp('Bruno', 4), resp('Bruno', 4), resp('Bruno', 6), resp('Bruno', 6), resp('Bruno', 6),
  ]);
  // mediana dos dois = 6; Bruno tem 40% em até 5, Ana 33%.
  assert.deepEqual(r.map((l) => l.nome), ['Bruno', 'Ana']);
});

caso('ranking: devolvidas e esperando não entram na mediana', () => {
  const r = montarRanking([
    resp('Ana', 2), resp('Ana', 2), resp('Ana', 2),
    { atendente: 'Ana', desfecho: 'devolvida', minutos: 15, minutos_reais: 15 },
    { atendente: 'Ana', desfecho: 'esperando', minutos: 90, minutos_reais: 90 },
    { atendente: 'Ana', desfecho: 'descartada', minutos: 300, minutos_reais: 300 },
  ]);
  assert.equal(r[0].mediana, 2);
  assert.equal(r[0].maisLenta, 2);
  assert.equal(r[0].devolvidas, 1);
  assert.equal(r[0].esperando, 1);
  assert.equal(r[0].respondidas, 3);
});

caso('ranking: "Sem identificação" nunca ganha posição e vai por último', () => {
  const r = montarRanking([
    resp(null, 1), resp(null, 1), resp(null, 1), resp(null, 1),
    resp('Ana', 9), resp('Ana', 9), resp('Ana', 9),
  ], [{ nome: 'Zeca', funcao: 'Vendedor' }]);
  assert.deepEqual(r.map((l) => [l.nome, l.posicao]), [['Ana', 1], ['Zeca', null], [SEM_NOME, null]]);
});

caso('ranking: nome da equipe e da conversa casam sem diferenciar maiúscula/espaço', () => {
  const r = montarRanking([resp('rodrigo ', 3), resp('RODRIGO', 4), resp('Rodrigo', 5)], [{ nome: 'Rodrigo' }]);
  assert.equal(r.length, 1);
  assert.equal(r[0].nome, 'Rodrigo');
  assert.equal(r[0].respondidas, 3);
  assert.equal(r[0].posicao, 1);
});

caso('ranking: equipe com item quebrado não derruba a tela', () => {
  const r = montarRanking([], [null, {}, { nome: '' }, { nome: 42 }, { nome: 'Ana' }]);
  assert.deepEqual(r.map((l) => l.nome), ['Ana']);
});

caso('esperando há mais de 3 dias some de "agora"', () => {
  assert.equal(estaEsperando({ desfecho: 'esperando', minutos_reais: 60 }), true);
  assert.equal(estaEsperando({ desfecho: 'esperando', minutos_reais: LIMITE_ESPERANDO_MIN + 1 }), false);
  assert.equal(estaEsperando({ desfecho: 'respondida', minutos_reais: 1 }), false);
});

caso('resumo da equipe', () => {
  const s = resumirEsperas([
    resp('Ana', 2), resp('Bruno', 10), resp(null, 4),
    { desfecho: 'devolvida' }, { desfecho: 'descartada' }, { desfecho: 'descartada' },
  ]);
  assert.deepEqual(s, { respondidas: 3, mediana: 4, ate5: 67, devolvidas: 1, descartadas: 2 });
  assert.deepEqual(resumirEsperas([]), { respondidas: 0, mediana: null, ate5: null, devolvidas: 0, descartadas: 0 });
});

console.log(`\n${ok} casos ok`);
