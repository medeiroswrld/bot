// Nota de horario pro modelo, entregue como ULTIMA mensagem (nunca no system
// prompt), e o aviso dos dias em que a loja vai estar fechada.
//
// O system prompt so tem a DATA, de proposito: hora muda a cada minuto e
// invalidaria o prompt caching. A suposicao era que computeFreeSlots cobria o
// resto server-side — mas ele so roda quando o modelo CHAMA a tool. Quando o
// bot escreve "quer vir hoje ou amanha?" em texto livre, as 20h, nada valida, e
// ele oferece um dia que ja acabou.
//
// Aqui a hora entra pelo array de mensagens, DEPOIS dos cache breakpoints do
// system prompt e das tools, entao o cache continua valendo.
//
// Feriados e dias especiais marcados pela loja (schedule_exceptions) entram
// aqui pelo mesmo motivo. Antes a nota so lia o horario semanal: com a DSC
// fechada de 24 a 27/12, ela dizia "a loja fecha as 18:00, pode oferecer hoje"
// e nada avisava que sexta, sabado e domingo (abertos no horario semanal)
// estavam fechados. O bot convidaria pro dia 25 em texto livre.

export type ExcecaoAgenda = {
  date: string; // YYYY-MM-DD, no fuso da loja
  closed: boolean;
  start_time?: string | null;
  end_time?: string | null;
  note?: string | null;
};

export type EventoDoDia = { nome: string; hora_inicio: string; hora_fim: string };

const DIAS_CURTOS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'];

/** "2026-12-25" -> "sex 25/12". Meio-dia UTC: a data nao escorrega de dia. */
export function rotuloDia(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${DIAS_CURTOS[d.getUTCDay()]} ${dd}/${mm}`;
}

/** Soma dias a uma data YYYY-MM-DD (sem fuso: so calendario). */
export function somaDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

function motivoDe(e: ExcecaoAgenda): string {
  return String(e.note ?? '').trim();
}

export function notaDeHorario(
  settings: Record<string, unknown> | null,
  // Dia de feirão abre fora do horário semanal da loja. Sem este parâmetro a
  // nota lê só o business_hours e contradiz a agenda: no domingo de feirão ela
  // diria "a loja NAO abre hoje, nao ofereca visita" enquanto o
  // ver_horarios_disponiveis devolve a tarde inteira livre (a exceção de agenda
  // sobrepõe o horário semanal). O bot recusaria visita no dia mais movimentado
  // do evento, sem erro nenhum aparecendo.
  eventoHoje: EventoDoDia | null = null,
  // Exceção de HOJE marcada pela loja: feriado (fechada) ou horário especial
  // (um domingo que abre). Vale acima do horário semanal, igual no
  // computeFreeSlots — senão a nota e a agenda dizem coisas diferentes.
  excecaoHoje: ExcecaoAgenda | null = null,
  agora: Date = new Date(),
): string {
  // Fuso DA LOJA: e esta hora que impede o bot de oferecer um dia que ja acabou.
  const tz = String(settings?.timezone ?? 'America/Sao_Paulo');
  const hhmm = new Intl.DateTimeFormat('pt-BR', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(agora);

  const DIAS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const diaCurto = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, weekday: 'short',
  }).format(agora).toLowerCase().slice(0, 3);
  const dayKey = DIAS.includes(diaCurto) ? diaCurto : 'mon';

  type DayHours = { open?: boolean; start?: string; end?: string };
  const bh = (settings?.business_hours ?? null) as Record<string, DayHours> | null;
  const hoje = bh?.[dayKey];

  const base = `(sistema: agora sao ${hhmm} no horario de Brasilia.`;

  // Hoje é dia de evento: o horário do evento MANDA, e o "não abre hoje" do
  // horário semanal não vale.
  if (eventoHoje) {
    const abreEv  = String(eventoHoje.hora_inicio || '09:00');
    const fechaEv = String(eventoHoje.hora_fim    || '21:00');
    if (hhmm >= fechaEv) {
      return `${base} Hoje e dia de ${eventoHoje.nome} e a loja fechou as ${fechaEv}. NAO ofereca visita para hoje — hoje ja acabou.)`;
    }
    if (hhmm < abreEv) {
      return `${base} Hoje e dia de ${eventoHoje.nome}: a loja abre as ${abreEv} e fecha as ${fechaEv}. Hoje e possivel, mas so a partir das ${abreEv}.)`;
    }
    return `${base} Hoje e dia de ${eventoHoje.nome} e a loja esta ABERTA, fecha as ${fechaEv}. Se oferecer hoje, so horario depois de ${hhmm} e antes de ${fechaEv}.)`;
  }

  if (excecaoHoje?.closed) {
    const motivo = motivoDe(excecaoHoje);
    return `${base} A loja esta FECHADA hoje${motivo ? ` (${motivo})` : ''}. NAO ofereca visita para hoje; ofereca o proximo dia em que a loja abre. Confirme os horarios com a tool antes de sugerir.)`;
  }

  // Horário especial de hoje (exceção aberta): os mesmos padrões do
  // computeFreeSlots, para a nota e a agenda baterem.
  const especial = excecaoHoje && !excecaoHoje.closed ? excecaoHoje : null;

  if (!especial && bh && !hoje?.open) {
    return `${base} A loja NAO abre hoje. Nao ofereca visita para hoje; ofereca o proximo dia em que a loja abre. Confirme os horarios com a tool antes de sugerir.)`;
  }

  const abre  = especial
    ? String(especial.start_time || '09:00')
    : String(hoje?.start ?? settings?.business_hours_start ?? '09:00');
  const fecha = especial
    ? String(especial.end_time || '18:00')
    : String(hoje?.end ?? settings?.business_hours_end ?? '18:00');

  if (hhmm >= fecha) {
    return `${base} A loja fechou as ${fecha}. NAO ofereca visita para hoje — hoje ja acabou. O mais cedo possivel e amanha.)`;
  }
  if (hhmm < abre) {
    return `${base} A loja abre as ${abre} e fecha as ${fecha}. Hoje ainda e possivel, mas so a partir das ${abre}.)`;
  }
  return `${base} A loja fecha as ${fecha}. Se oferecer hoje, so horario depois de ${hhmm} e antes de ${fecha}.)`;
}

/**
 * Os próximos dias em que a loja vai estar FECHADA (depois de hoje), num aviso
 * só. null quando não há nenhum.
 *
 * Sem isto o "O mais cedo possivel e amanha" da nota de horário manda o bot
 * convidar pra um feriado.
 */
export function notaDeFechamentos(excecoes: ExcecaoAgenda[], hojeIso: string): string | null {
  const futuros = excecoes
    .filter((e) => e.closed && e.date > hojeIso)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!futuros.length) return null;

  const motivos = new Set(futuros.map(motivoDe).filter(Boolean));
  // Um motivo só (o caso comum: um feriado prolongado) vai uma vez no fim; com
  // motivos diferentes, cada dia leva o seu.
  const dias = motivos.size > 1
    ? futuros.map((e) => (motivoDe(e) ? `${rotuloDia(e.date)} (${motivoDe(e)})` : rotuloDia(e.date))).join(', ')
    : futuros.map((e) => rotuloDia(e.date)).join(', ');
  const motivoUnico = motivos.size === 1 ? ` (${[...motivos][0]})` : '';

  const amanha = somaDias(hojeIso, 1);
  const amanhaFechado = futuros.some((e) => e.date === amanha);

  return `(sistema: a loja vai estar FECHADA nestes dias: ${dias}${motivoUnico}. `
    + 'NAO convide o cliente para nenhum deles, nem em texto livre'
    + (amanhaFechado ? ' — AMANHA esta fechado, entao nada de "vem amanha"' : '')
    + '. Antes de citar qualquer dia, confirme com ver_horarios_disponiveis.)';
}
