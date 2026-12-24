// Feriados que o sistema pergunta à loja se ela abre: o aviso que aparece uma
// semana antes (views/AvisoFeriado.jsx). A resposta vira uma exceção de agenda
// (schedule_exceptions), que é o que o bot, a Agenda e a tela de Configurações
// já respeitam — nenhuma regra nova de horário nasce aqui.
//
// Nacionais são calculados (fixos + os que dependem da Páscoa). Estaduais e
// municipais mudam de lugar pra lugar e por lei local: ficam nas tabelas
// abaixo, casadas pelo endereço da loja. Só entra o que tem fonte oficial —
// dia errado aqui vira pergunta errada pro lojista.

export const DIAS_DE_ANTECEDENCIA = 7;

const iso = (d) => d.toISOString().slice(0, 10);
const dataUTC = (ano, mes, dia) => new Date(Date.UTC(ano, mes - 1, dia));
const somaDiasUTC = (d, n) => { const r = new Date(d); r.setUTCDate(r.getUTCDate() + n); return r; };

/** Soma dias a uma data AAAA-MM-DD (só calendário, sem fuso). */
export function somaDiasIso(dataIso, dias) {
  return iso(somaDiasUTC(new Date(`${dataIso}T12:00:00Z`), dias));
}

/** Hoje (AAAA-MM-DD) no fuso da loja. Um stand em Lisboa vira o dia antes. */
export function hojeNoFuso(tz = 'America/Sao_Paulo', agora = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(agora);
}

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher, calendário gregoriano). */
export function pascoa(ano) {
  const a = ano % 19;
  const b = Math.floor(ano / 100);
  const c = ano % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return dataUTC(ano, mes, dia);
}

// Nacionais fixos. 20/11 é nacional desde a Lei 14.759/2023.
const FIXOS = [
  ['01-01', 'Ano Novo'],
  ['04-21', 'Tiradentes'],
  ['05-01', 'Dia do Trabalho'],
  ['09-07', 'Independência'],
  ['10-12', 'Nossa Senhora Aparecida'],
  ['11-02', 'Finados'],
  ['11-15', 'Proclamação da República'],
  ['11-20', 'Dia da Consciência Negra'],
  ['12-25', 'Natal'],
];

// Não são feriado, mas muita loja fecha ou muda o horário: vale perguntar.
const VESPERAS = [
  ['12-24', 'Véspera de Natal'],
  ['12-31', 'Véspera de Ano Novo'],
];

// Estaduais, por UF. SP: 9 de julho (Lei estadual 9.497/1997).
const ESTADUAIS = {
  SP: [['07-09', 'Revolução Constitucionalista']],
};

// Municipais, por "cidade-UF" (minúsculo, sem acento).
//
// Itapetininga (DSC): 17/07 é o que os calendários de feriado listam como
// municipal; a lei da cidade não foi achada, e a Assembleia de SP fala em 5/11
// como aniversário histórico. Entra assim mesmo, a pedido (24/12/2026): o
// aviso só PERGUNTA, e se a data não valer a loja responde "abre normal".
const MUNICIPAIS = {
  'itapetininga-SP': [['07-17', 'Aniversário de Itapetininga']],
};

const UFS = new Set(['AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO']);

const semAcento = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/**
 * Cidade e UF a partir do endereço livre da loja ("..., Itapetininga - SP,
 * 18207-320"). Pega o ÚLTIMO "Cidade - UF" / "Cidade/UF" com UF válida.
 */
export function localDaLoja(endereco) {
  const texto = String(endereco ?? '');
  const re = /(?:^|,)\s*([^,\d]+?)\s*[-–/]\s*([A-Za-z]{2})\b/g;
  let achado = null;
  for (const m of texto.matchAll(re)) {
    const uf = m[2].toUpperCase();
    if (UFS.has(uf)) achado = { cidade: m[1].trim(), uf };
  }
  return achado ?? { cidade: null, uf: null };
}

/** Feriados (e vésperas) de um ano, em ordem, um por dia. */
export function feriadosDoAno(ano, { uf = null, cidade = null } = {}) {
  const lista = [];
  const add = (quando, nome, tipo) => lista.push({
    data: typeof quando === 'string' ? `${ano}-${quando}` : iso(quando), nome, tipo,
  });

  for (const [md, nome] of FIXOS) add(md, nome, 'nacional');
  for (const [md, nome] of VESPERAS) add(md, nome, 'vespera');

  const p = pascoa(ano);
  add(somaDiasUTC(p, -48), 'Carnaval (segunda)', 'facultativo');
  add(somaDiasUTC(p, -47), 'Carnaval (terça)', 'facultativo');
  add(somaDiasUTC(p, -2), 'Sexta-feira Santa', 'nacional');
  add(somaDiasUTC(p, 60), 'Corpus Christi', 'facultativo');

  if (uf) for (const [md, nome] of ESTADUAIS[uf] ?? []) add(md, nome, 'estadual');
  const chave = cidade && uf ? `${semAcento(cidade)}-${uf}` : null;
  if (chave) for (const [md, nome] of MUNICIPAIS[chave] ?? []) add(md, nome, 'municipal');

  // Dois motivos no mesmo dia (um municipal que cai num nacional): fica o
  // primeiro, que é o nacional — a pergunta é uma só.
  const vistos = new Set();
  return lista
    .filter((f) => (vistos.has(f.data) ? false : (vistos.add(f.data), true)))
    .sort((a, b) => a.data.localeCompare(b.data));
}

const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * Horário normal da loja naquele dia da semana; null se ela não abre.
 * Sem business_hours (loja antiga) usa os campos legados.
 */
export function horarioDoDia(settings, dataIso) {
  const bh = settings?.business_hours;
  const dia = DOW[new Date(`${dataIso}T12:00:00Z`).getUTCDay()];
  if (bh && typeof bh === 'object') {
    const h = bh[dia];
    if (!h?.open) return null;
    return { inicio: String(h.start || '09:00'), fim: String(h.end || '18:00') };
  }
  return {
    inicio: String(settings?.business_hours_start || '09:00'),
    fim: String(settings?.business_hours_end || '18:00'),
  };
}

/**
 * Feriados de hoje até `dias` à frente que ainda precisam de resposta: a loja
 * normalmente abre nesse dia da semana e não há exceção marcada na data.
 * Feriado num dia em que a loja já fecha não tem o que perguntar.
 */
export function feriadosParaPerguntar({ hojeIso, settings, respondidas = new Set(), dias = DIAS_DE_ANTECEDENCIA }) {
  const ate = somaDiasIso(hojeIso, dias);
  const local = localDaLoja(settings?.address);
  const anoHoje = Number(hojeIso.slice(0, 4));
  const anos = anoHoje === Number(ate.slice(0, 4)) ? [anoHoje] : [anoHoje, anoHoje + 1];
  return anos
    .flatMap((a) => feriadosDoAno(a, local))
    .filter((f) => f.data >= hojeIso && f.data <= ate)
    .filter((f) => !respondidas.has(f.data))
    .filter((f) => horarioDoDia(settings, f.data) !== null);
}

/**
 * A linha de schedule_exceptions para a resposta. "Abre normal" também vira
 * exceção (com o horário de sempre): é ela que marca a pergunta como
 * respondida pra qualquer pessoa da loja, em qualquer aparelho, e aparece na
 * lista de Exceções e Feriados das Configurações pra quem quiser mudar.
 */
export function excecaoParaResposta(feriado, resposta, settings) {
  if (resposta === 'fechada') {
    return {
      date: feriado.data, closed: true, start_time: null, end_time: null,
      note: `a loja está fechada neste dia (${feriado.nome})`,
    };
  }
  const h = horarioDoDia(settings, feriado.data) ?? { inicio: '09:00', fim: '18:00' };
  return {
    date: feriado.data, closed: false, start_time: h.inicio, end_time: h.fim,
    note: `${feriado.nome}: abre no horário normal`,
  };
}

const DIAS_LONGOS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];

/** "2027-01-01" → "Sexta, 01/01". */
export function rotuloData(dataIso) {
  const d = new Date(`${dataIso}T12:00:00Z`);
  return `${DIAS_LONGOS[d.getUTCDay()]}, ${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** "hoje", "amanhã", "daqui a 5 dias". */
export function quantoFalta(hojeIso, dataIso) {
  const dias = Math.round((Date.parse(`${dataIso}T12:00:00Z`) - Date.parse(`${hojeIso}T12:00:00Z`)) / 86_400_000);
  if (dias <= 0) return 'hoje';
  if (dias === 1) return 'amanhã';
  return `daqui a ${dias} dias`;
}
