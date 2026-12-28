import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ETAPAS, MOTIVOS_PERDA, motivoFinal, contarMotivos, itensDaRegra, temVisita, camposDoFunil } from './funil.js';

const falta = (l, v) => itensDaRegra(l, v).filter((i) => !i.feito).map((i) => i.texto);

assert.equal(motivoFinal('Parou de responder'), 'Parou de responder');
assert.equal(motivoFinal('Outro', '  '), '');
assert.equal(motivoFinal('Outro', ' mudou de cidade '), 'Outro: mudou de cidade');
assert.equal(motivoFinal(''), '');
console.log('ok - "Outro" exige explicação, e sem escolha não há motivo');

assert.deepEqual(contarMotivos([
  { status: 'perdido', motivo_perda: 'Outro: a' }, { status: 'perdido', motivo_perda: 'Outro: b' },
  { status: 'perdido', motivo_perda: 'Só pesquisando' }, { status: 'novo', motivo_perda: 'Só pesquisando' },
]), [['Outro', 2], ['Só pesquisando', 1]]);
console.log('ok - motivos somados, só de quem está perdido');

assert.equal(falta({}, false).length, 3);
assert.deepEqual(falta({ car_id: 'c', financial_info: 'à vista' }, false), ['Visita marcada ou simulação pedida']);
assert.deepEqual(falta({ car_id: 'c', trade_in_model: 'Gol' }, true), []);
assert.deepEqual(falta({ car_id: 'c', simulacao_em: '2026-12-27T12:00:00Z' }, false), []);
assert.deepEqual(falta({ simulacao_em: '2026-12-27T12:00:00Z' }, true), ['Carro definido']);
console.log('ok - regra de qualificado');

assert.equal(temVisita({ phone: '5500911110001' }, [{ phone: '(00) 1111-0001', status: 'agendado' }]), true);
assert.equal(temVisita({ phone: '5500911110001' }, [{ phone: '5500911110001', status: 'cancelado' }]), false);
assert.equal(temVisita({ phone: '' }, [{ phone: '', status: 'agendado' }]), false);
console.log('ok - visita achada pelo telefone; cancelada não conta');

// A ordem das etapas na tela e no banco tem que ser a mesma.
const sql = fs.readFileSync(new URL('../../supabase/migrations/139_funil_qualificado.sql', import.meta.url), 'utf8');
const corpo = sql.slice(sql.indexOf('function public.funil_ordem'), sql.indexOf('function public.lead_cumpre_regra'));
const noBanco = [...corpo.matchAll(/when '(\w+)' then (\d+)/g)].sort((a, b) => a[2] - b[2]).map((m) => m[1]);
assert.deepEqual(noBanco, Object.keys(ETAPAS));
console.log('ok - etapas iguais às do banco');

assert.equal(camposDoFunil({}).city, 'Não informada');
assert.equal(new Set(MOTIVOS_PERDA).size, MOTIVOS_PERDA.length);
