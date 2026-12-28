// Etapas do funil, regra de "qualificado" e motivos de perda, num lugar só.
//
// Quem DECIDE que o lead está qualificado é o banco (migration 139), pra valer
// igual pro bot, pra agenda e pra equipe. Aqui fica o que a tela mostra.

export const ETAPAS = {
  novo:        { label: 'Novo',           bg: '#eff6ff', color: '#3b82f6', dot: '#3b82f6' },
  atendimento: { label: 'Em Atendimento', bg: '#fff7ed', color: '#d97706', dot: '#f59e0b' },
  qualificado: { label: 'Qualificado',    bg: '#f5f3ff', color: '#6d28d9', dot: '#8b5cf6' },
  agendado:    { label: 'Agendado',       bg: '#ecfeff', color: '#0e7490', dot: '#06b6d4' },
  proposta:    { label: 'Proposta',       bg: '#fef3c7', color: '#b45309', dot: '#d97706' },
  negociacao:  { label: 'Negociação',     bg: '#e0e7ff', color: '#4338ca', dot: '#6366f1' },
  vendido:     { label: 'Vendido',        bg: '#ecfdf5', color: '#059669', dot: '#10b981' },
  perdido:     { label: 'Perdido',        bg: '#fef2f2', color: '#dc2626', dot: '#ef4444' },
};

export const OUTRO_MOTIVO = 'Outro';

export const MOTIVOS_PERDA = [
  'Preço acima do orçamento',
  'Financiamento não aprovado',
  'Comprou em outra loja',
  'Não tinha o carro que queria',
  'Avaliação da troca baixa',
  'Parou de responder',
  'Só pesquisando',
  'Fora da região',
  OUTRO_MOTIVO,
];

/** O texto que vai pro banco, ou '' enquanto falta informar. */
export function motivoFinal(escolhido, texto = '') {
  const livre = String(texto).trim();
  if (!MOTIVOS_PERDA.includes(escolhido)) return '';
  if (escolhido !== OUTRO_MOTIVO) return escolhido;
  return livre ? `${OUTRO_MOTIVO}: ${livre}` : '';
}

/** Motivos de perda do mais comum pro menos. "Outro: ..." conta junto. */
export function contarMotivos(leads) {
  const n = new Map();
  for (const l of leads) {
    if (l.status !== 'perdido') continue;
    const m = String(l.motivo_perda || 'Não informado').split(':')[0];
    n.set(m, (n.get(m) ?? 0) + 1);
  }
  return [...n].sort((a, b) => b[1] - a[1]);
}

const tem = (v) => Boolean(String(v ?? '').trim());

/** Os três itens da regra, com o que já foi cumprido. Igual a lead_cumpre_regra (139). */
export function itensDaRegra(lead, temVisita) {
  const simulou = Boolean(lead?.simulacao_em);
  return [
    { feito: Boolean(lead?.car_id), texto: 'Carro definido' },
    {
      feito: simulou || [lead?.financial_info, lead?.trade_in_model, lead?.trade_in_payment_preference, lead?.trade_in_difference_payment].some(tem),
      texto: 'Pagamento ou troca informado',
    },
    { feito: simulou || Boolean(temVisita), texto: 'Visita marcada ou simulação pedida' },
  ];
}

const fim8 = (p) => {
  const d = String(p ?? '').replace(/\D/g, '');
  return d.length >= 10 ? d.slice(-8) : null;
};

/** Visita não cancelada deste cliente. Compara o telefone como o banco (chave_telefone). */
export function temVisita(lead, visitas) {
  const chave = fim8(lead?.phone);
  return Boolean(chave) && (visitas ?? []).some((v) => v.status !== 'cancelado' && fim8(v.phone) === chave);
}

export const QUEM_QUALIFICOU = {
  regra: 'cumpriu a regra',
  equipe: 'marcado pela equipe',
  venda: 'comprou',
};

/** Colunas da 139 no formato da tela. Sem a migration, vem tudo vazio. */
export function camposDoFunil(l) {
  return {
    car_id: l.car_id || null,
    cidade: l.cidade || '',
    city: l.cidade || 'Não informada',
    prazo_compra: l.prazo_compra || '',
    simulacao_em: l.simulacao_em || null,
    qualificado_em: l.qualificado_em || null,
    qualificado_por: l.qualificado_por || null,
    motivo_perda: l.motivo_perda || '',
  };
}
