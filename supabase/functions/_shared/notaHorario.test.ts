// node --experimental-strip-types supabase/functions/_shared/notaHorario.test.ts
import assert from 'node:assert/strict';
import { notaDeHorario, notaDeFechamentos, rotuloDia, somaDias, type ExcecaoAgenda } from './notaHorario.ts';

let casos = 0;
function caso(nome: string, fn: () => void) {
  fn();
  casos++;
  console.log(`ok - ${nome}`);
}

// Loja que abre todo dia (domingo até 14h), como a DSC. Brasil sem horário de
// verão: 19:53Z = 16:53 em Brasília.
const ABRE_TODO_DIA = {
  timezone: 'America/Sao_Paulo',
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
const SEM_DOMINGO = {
  ...ABRE_TODO_DIA,
  business_hours: { ...ABRE_TODO_DIA.business_hours, sun: { open: false } },
};
const QUINTA_1653 = new Date('2026-12-24T19:53:00Z');
const MOTIVO = 'a loja está fechada para as festas de fim de ano e volta a abrir na segunda-feira, 28/12';
const fechado = (date: string, note: string | null = MOTIVO): ExcecaoAgenda =>
  ({ date, closed: true, start_time: null, end_time: null, note });

caso('sem feriado: segue o horário semanal', () => {
  const n = notaDeHorario(ABRE_TODO_DIA, null, null, QUINTA_1653);
  assert.match(n, /agora sao 16:53/);
  assert.match(n, /A loja fecha as 18:00\. Se oferecer hoje, so horario depois de 16:53/);
});

caso('feriado hoje: fechada, com o motivo, e não oferece hoje', () => {
  const n = notaDeHorario(ABRE_TODO_DIA, null, fechado('2026-12-24'), QUINTA_1653);
  assert.match(n, /A loja esta FECHADA hoje \(a loja está fechada para as festas/);
  assert.match(n, /NAO ofereca visita para hoje/);
  assert.doesNotMatch(n, /fecha as 18:00/);
});

caso('feriado hoje sem motivo escrito: não deixa parênteses vazios', () => {
  const n = notaDeHorario(ABRE_TODO_DIA, null, fechado('2026-12-24', '  '), QUINTA_1653);
  assert.match(n, /FECHADA hoje\. NAO/);
});

caso('evento hoje manda mais que o feriado (igual ao feirão antes)', () => {
  const n = notaDeHorario(ABRE_TODO_DIA, { nome: 'Feirão', hora_inicio: '09:00', hora_fim: '21:00' }, fechado('2026-12-24'), QUINTA_1653);
  assert.match(n, /Hoje e dia de Feirão e a loja esta ABERTA, fecha as 21:00/);
});

caso('domingo que normalmente não abre, com horário especial: abre no horário da exceção', () => {
  const domingo11h = new Date('2026-12-27T14:00:00Z'); // 11:00 em Brasília
  const especial: ExcecaoAgenda = { date: '2026-12-27', closed: false, start_time: '10:00', end_time: '13:00', note: null };
  assert.match(notaDeHorario(SEM_DOMINGO, null, null, domingo11h), /A loja NAO abre hoje/);
  const n = notaDeHorario(SEM_DOMINGO, null, especial, domingo11h);
  assert.doesNotMatch(n, /NAO abre hoje/);
  assert.match(n, /A loja fecha as 13:00\. Se oferecer hoje, so horario depois de 11:00/);
});

caso('horário especial já encerrado: hoje acabou', () => {
  const domingo14h = new Date('2026-12-27T17:00:00Z'); // 14:00 em Brasília
  const especial: ExcecaoAgenda = { date: '2026-12-27', closed: false, start_time: '10:00', end_time: '13:00', note: null };
  assert.match(notaDeHorario(SEM_DOMINGO, null, especial, domingo14h), /A loja fechou as 13:00/);
});

caso('horário especial sem horas: os mesmos padrões da agenda (09:00 às 18:00)', () => {
  const especial: ExcecaoAgenda = { date: '2026-12-24', closed: false, start_time: null, end_time: null, note: null };
  assert.match(notaDeHorario(ABRE_TODO_DIA, null, especial, QUINTA_1653), /A loja fecha as 18:00/);
});

caso('DSC no Natal: lista os dias fechados depois de hoje, motivo uma vez, avisa que amanhã fecha', () => {
  const n = notaDeFechamentos(
    [fechado('2026-12-24'), fechado('2026-12-25'), fechado('2026-12-26'), fechado('2026-12-27')],
    '2026-12-24',
  );
  assert.ok(n);
  assert.match(n, /FECHADA nestes dias: sex 25\/12, sab 26\/12, dom 27\/12 \(a loja está fechada/);
  assert.equal(n.split('festas de fim de ano').length - 1, 1, 'motivo só uma vez');
  assert.match(n, /AMANHA esta fechado/);
  assert.doesNotMatch(n, /qui 24\/12/, 'hoje vai na nota de horário, não aqui');
});

caso('fora de ordem no banco: sai em ordem de data', () => {
  const n = notaDeFechamentos([fechado('2026-12-27'), fechado('2026-12-25')], '2026-12-24');
  assert.match(n ?? '', /sex 25\/12, dom 27\/12/);
});

caso('fechado mais pra frente: não fala de amanhã', () => {
  const n = notaDeFechamentos([fechado('2026-12-31'), fechado('2027-01-01')], '2026-12-24');
  assert.match(n ?? '', /qui 31\/12, sex 01\/01/);
  assert.doesNotMatch(n ?? '', /AMANHA/);
});

caso('motivos diferentes: cada dia com o seu', () => {
  const n = notaDeFechamentos([fechado('2026-12-25', 'Natal'), fechado('2027-01-01', 'Ano Novo')], '2026-12-24');
  assert.match(n ?? '', /sex 25\/12 \(Natal\), sex 01\/01 \(Ano Novo\)\./);
});

caso('sem dia fechado pela frente (ou só horário especial): nada', () => {
  assert.equal(notaDeFechamentos([], '2026-12-24'), null);
  assert.equal(notaDeFechamentos([fechado('2026-12-24')], '2026-12-24'), null, 'só hoje');
  assert.equal(notaDeFechamentos([{ date: '2026-12-26', closed: false, start_time: '09:00', end_time: '12:00' }], '2026-12-24'), null);
});

caso('datas: rótulo e soma atravessando o ano', () => {
  assert.equal(rotuloDia('2026-12-28'), 'seg 28/12');
  assert.equal(rotuloDia('2027-01-01'), 'sex 01/01');
  assert.equal(somaDias('2026-12-31', 1), '2027-01-01');
  assert.equal(somaDias('2026-12-24', 10), '2027-01-03');
});

console.log(`\n${casos} casos passaram`);
