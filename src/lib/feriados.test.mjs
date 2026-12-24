// node src/lib/feriados.test.mjs
import assert from 'node:assert/strict';
import {
  pascoa, feriadosDoAno, localDaLoja, feriadosParaPerguntar, excecaoParaResposta,
  horarioDoDia, rotuloData, quantoFalta, hojeNoFuso, somaDiasIso,
} from './feriados.js';

let casos = 0;
function caso(nome, fn) {
  fn();
  casos++;
  console.log(`ok - ${nome}`);
}

const iso = (d) => d.toISOString().slice(0, 10);

// Loja como a DSC: abre todo dia, domingo até 14h.
const TODO_DIA = {
  address: 'R. Exemplo, 100 - Centro, Itapetininga - SP, 18200-000',
  business_hours: {
    mon: { open: true, start: '08:30', end: '18:00' },
    tue: { open: true, start: '08:30', end: '18:00' },
    wed: { open: true, start: '08:30', end: '18:00' },
    thu: { open: true, start: '08:30', end: '18:00' },
    fri: { open: true, start: '08:30', end: '18:00' },
    sat: { open: true, start: '08:30', end: '18:00' },
    sun: { open: true, start: '09:00', end: '14:00' },
  },
};
const SEM_DOMINGO = { ...TODO_DIA, business_hours: { ...TODO_DIA.business_hours, sun: { open: false } } };

caso('Páscoa em anos conhecidos', () => {
  assert.equal(iso(pascoa(2024)), '2024-03-31');
  assert.equal(iso(pascoa(2025)), '2025-04-20');
  assert.equal(iso(pascoa(2026)), '2026-04-05');
  assert.equal(iso(pascoa(2027)), '2027-03-28');
});

caso('2027 em SP: móveis certos, estadual de 9/7, sem dia repetido, em ordem', () => {
  const f = feriadosDoAno(2027, { uf: 'SP', cidade: 'Itapetininga' });
  const por = Object.fromEntries(f.map((x) => [x.data, x]));
  assert.equal(por['2027-02-08'].nome, 'Carnaval (segunda)');
  assert.equal(por['2027-02-09'].nome, 'Carnaval (terça)');
  assert.equal(por['2027-03-26'].nome, 'Sexta-feira Santa');
  assert.equal(por['2027-05-27'].nome, 'Corpus Christi');
  assert.equal(por['2027-07-09'].tipo, 'estadual');
  assert.equal(por['2027-11-20'].nome, 'Dia da Consciência Negra');
  assert.equal(por['2027-12-31'].tipo, 'vespera');
  assert.equal(new Set(f.map((x) => x.data)).size, f.length, 'um por dia');
  assert.deepEqual(f.map((x) => x.data), [...f.map((x) => x.data)].sort());
});

caso('municipal de Itapetininga só pra loja de lá, casado pelo endereço', () => {
  const daqui = feriadosDoAno(2027, { uf: 'SP', cidade: 'Itapetininga' }).find((x) => x.data === '2027-07-17');
  assert.equal(daqui?.tipo, 'municipal');
  assert.equal(daqui?.nome, 'Aniversário de Itapetininga');
  assert.ok(!feriadosDoAno(2027, { uf: 'SP', cidade: 'Sorocaba' }).some((x) => x.data === '2027-07-17'));
  // Cidade escrita com acento ou caixa diferente no endereço continua casando.
  assert.ok(feriadosDoAno(2027, { uf: 'SP', cidade: 'ITAPETININGA' }).some((x) => x.data === '2027-07-17'));
  const pergunta = feriadosParaPerguntar({ hojeIso: '2027-07-12', settings: TODO_DIA });
  assert.ok(pergunta.some((x) => x.data === '2027-07-17'), 'a DSC recebe a pergunta');
});

caso('fora de SP: sem o 9 de julho', () => {
  assert.ok(!feriadosDoAno(2027, { uf: 'MG', cidade: 'Uberaba' }).some((x) => x.data === '2027-07-09'));
  assert.ok(!feriadosDoAno(2027).some((x) => x.data === '2027-07-09'));
});

caso('cidade e UF a partir do endereço livre', () => {
  assert.deepEqual(localDaLoja('R. Av. 5 de Novembro, 825 - Vila Nastri, Itapetininga - SP, 18207-320'),
    { cidade: 'Itapetininga', uf: 'SP' });
  assert.deepEqual(localDaLoja('Rua X, 10, Centro, Sorocaba/SP'), { cidade: 'Sorocaba', uf: 'SP' });
  assert.deepEqual(localDaLoja('Av. Brasil 100 - Centro'), { cidade: null, uf: null });
  assert.deepEqual(localDaLoja(null), { cidade: null, uf: null });
});

caso('DSC em 24/12, com 24 a 27 já marcados: pergunta só da véspera de Ano Novo', () => {
  const respondidas = new Set(['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
  const f = feriadosParaPerguntar({ hojeIso: '2026-12-24', settings: TODO_DIA, respondidas });
  assert.deepEqual(f.map((x) => x.data), ['2026-12-31'], '01/01 está a 8 dias: ainda não');
});

caso('no dia seguinte entra o Ano Novo, atravessando o ano', () => {
  const respondidas = new Set(['2026-12-25']);
  const f = feriadosParaPerguntar({ hojeIso: '2026-12-25', settings: TODO_DIA, respondidas });
  assert.deepEqual(f.map((x) => x.data), ['2026-12-31', '2027-01-01']);
});

caso('feriado de hoje sem resposta: pergunta (o bot precisa saber hoje)', () => {
  const f = feriadosParaPerguntar({ hojeIso: '2026-12-25', settings: TODO_DIA });
  assert.equal(f[0].data, '2026-12-25');
});

caso('feriado num dia em que a loja já não abre: não pergunta', () => {
  // 15/11/2026 é domingo.
  const comDomingo = feriadosParaPerguntar({ hojeIso: '2026-11-10', settings: TODO_DIA });
  const semDomingo = feriadosParaPerguntar({ hojeIso: '2026-11-10', settings: SEM_DOMINGO });
  assert.ok(comDomingo.some((x) => x.data === '2026-11-15'));
  assert.ok(!semDomingo.some((x) => x.data === '2026-11-15'));
});

caso('janela de 7 dias: nem antes, nem depois', () => {
  const f = feriadosParaPerguntar({ hojeIso: '2027-04-13', settings: TODO_DIA });
  assert.deepEqual(f.map((x) => x.data), [], 'Tiradentes (21/04) está a 8 dias');
  assert.deepEqual(feriadosParaPerguntar({ hojeIso: '2027-04-14', settings: TODO_DIA }).map((x) => x.data), ['2027-04-21']);
});

caso('resposta "fechada" vira exceção fechada com o motivo pro bot', () => {
  const r = excecaoParaResposta({ data: '2026-12-31', nome: 'Véspera de Ano Novo' }, 'fechada', TODO_DIA);
  assert.deepEqual(r, {
    date: '2026-12-31', closed: true, start_time: null, end_time: null,
    note: 'a loja está fechada neste dia (Véspera de Ano Novo)',
  });
});

caso('resposta "abre" vira exceção aberta no horário daquele dia da semana', () => {
  const quinta = excecaoParaResposta({ data: '2026-12-31', nome: 'Véspera de Ano Novo' }, 'abre', TODO_DIA);
  assert.equal(quinta.closed, false);
  assert.equal(quinta.start_time, '08:30');
  assert.equal(quinta.end_time, '18:00');
  assert.equal(quinta.note, 'Véspera de Ano Novo: abre no horário normal');
  const domingo = excecaoParaResposta({ data: '2026-11-15', nome: 'Proclamação da República' }, 'abre', TODO_DIA);
  assert.equal(domingo.end_time, '14:00');
});

caso('loja antiga sem horário por dia: usa os campos de antes', () => {
  const antiga = { business_hours: null, business_hours_start: '10:00', business_hours_end: '19:00' };
  assert.deepEqual(horarioDoDia(antiga, '2026-12-31'), { inicio: '10:00', fim: '19:00' });
});

caso('rótulos de data e prazo', () => {
  assert.equal(rotuloData('2027-01-01'), 'Sexta, 01/01');
  assert.equal(rotuloData('2026-12-31'), 'Quinta, 31/12');
  assert.equal(quantoFalta('2026-12-31', '2026-12-31'), 'hoje');
  assert.equal(quantoFalta('2026-12-30', '2026-12-31'), 'amanhã');
  assert.equal(quantoFalta('2026-12-25', '2027-01-01'), 'daqui a 7 dias');
  assert.equal(somaDiasIso('2026-12-31', 1), '2027-01-01');
});

caso('hoje no fuso da loja, não no do navegador', () => {
  // 02:00 UTC do dia 25 ainda é dia 24 em Brasília.
  assert.equal(hojeNoFuso('America/Sao_Paulo', new Date('2026-12-25T02:00:00Z')), '2026-12-24');
  assert.equal(hojeNoFuso('Europe/Lisbon', new Date('2026-12-25T02:00:00Z')), '2026-12-25');
});

console.log(`\n${casos} casos passaram`);
