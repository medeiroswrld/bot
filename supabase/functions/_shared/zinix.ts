// Regras da integração com a Zinix — puras (sem banco, sem fetch, sem Deno),
// testáveis com `node --experimental-strip-types` (ver zinix.test.ts).
//
// Contrato: https://zinix.com.br/api/openapi.yml (v1.4.2, lido em 02/12/2026).
// O corpo de POST /simulations tem additionalProperties:false em TODOS os
// níveis — um campo a mais e a Zinix devolve 400. Por isso o pedido é montado
// campo a campo aqui, e nunca com spread de objeto do banco.

export const ZINIX_BASE = 'https://saas.zinix.com.br/v1';

export type VeiculoZinix = {
  type: 'car' | 'motorcycle';
  brand_code: string; brand_name: string;
  model_code: string; model_name: string;
  version_code: string; version_name: string;
  manufacture_year: number; model_year: number;
  zero_km: boolean;
};

export type FichaParaZinix = {
  nome_completo: string; cpf: string; sexo: 'male' | 'female'; data_nascimento: string;
  email: string; telefone: string; uf: string; cidade: string; tem_cnh: boolean;
  valor_veiculo: number; valor_entrada: number; prazos: number[];
};

// Celular do WhatsApp vem com 55 na frente; a Zinix quer DDD + número (10 a 13
// dígitos aceitos, mas o C6 só analisa com celular de 9 dígitos).
export function telefoneParaZinix(telefone: string): string {
  let d = String(telefone ?? '').replace(/\D/g, '');
  if (d.length >= 12 && d.startsWith('55')) d = d.slice(2);
  return d;
}

// Devolve a lista do que impede o envio. Vazia = pode mandar.
export function problemasDoPedido(f: Partial<FichaParaZinix>, v: Partial<VeiculoZinix> | null): string[] {
  const p: string[] = [];
  if (!f.nome_completo || f.nome_completo.trim().length < 3) p.push('nome completo');
  if (!f.cpf || !/^\d{11}$/.test(f.cpf)) p.push('CPF');
  if (f.sexo !== 'male' && f.sexo !== 'female') p.push('sexo');
  if (!f.data_nascimento) p.push('data de nascimento');
  if (!f.email) p.push('e-mail');
  const tel = telefoneParaZinix(f.telefone ?? '');
  if (tel.length < 10 || tel.length > 13) p.push('celular');
  if (!f.uf || !/^[A-Z]{2}$/.test(f.uf)) p.push('UF');
  if (!f.cidade || f.cidade.trim().length < 2) p.push('cidade');
  if (typeof f.tem_cnh !== 'boolean') p.push('CNH');
  const valor = Number(f.valor_veiculo);
  if (!(valor >= 1000)) p.push('valor do carro');
  const entrada = Number(f.valor_entrada);
  if (!(entrada >= 0)) p.push('entrada');
  else if (valor >= 1000 && entrada >= valor) p.push('entrada menor que o valor do carro');
  if (!f.prazos?.length || f.prazos.some((n) => n < 1 || n > 84)) p.push('prazos');
  if (!v) p.push('versão do carro no catálogo da Zinix');
  else {
    for (const k of ['brand_code', 'brand_name', 'model_code', 'model_name', 'version_code', 'version_name'] as const) {
      if (!String(v[k] ?? '').trim()) { p.push('versão do carro no catálogo da Zinix'); break; }
    }
    if (v.version_code && !/^[A-Za-z0-9._-]+$/.test(v.version_code)) p.push('código da versão');
    if (!v.manufacture_year || !v.model_year || v.model_year < v.manufacture_year) p.push('anos do carro (modelo ≥ fabricação)');
  }
  return [...new Set(p)];
}

const centavos = (reais: number) => Math.round(Number(reais) * 100);

export function montarPedido(legalEntityId: string, f: FichaParaZinix, v: VeiculoZinix) {
  return {
    legal_entity_id: legalEntityId,
    applicant: {
      document: f.cpf,
      name: f.nome_completo.trim(),
      gender: f.sexo,
      birth_date: f.data_nascimento,
      email: f.email,
      phone: telefoneParaZinix(f.telefone),
      state: f.uf,
      city: f.cidade.trim(),
      has_driver_license: f.tem_cnh,
    },
    vehicle: {
      type: v.type,
      brand_code: String(v.brand_code), brand_name: String(v.brand_name),
      model_code: String(v.model_code), model_name: String(v.model_name),
      version_code: String(v.version_code), version_name: String(v.version_name),
      manufacture_year: Number(v.manufacture_year),
      model_year: Number(v.model_year),
      zero_km: Boolean(v.zero_km),
    },
    terms: {
      asset_value_cents: centavos(f.valor_veiculo),
      down_payment_cents: centavos(f.valor_entrada),
      installments: [...new Set(f.prazos)].sort((a, b) => a - b).slice(0, 12),
    },
  };
}

// Mesma ficha + mesmos dados = mesma chave: clique duplo ou reenvio depois de
// erro de rede devolve a simulação já criada, em vez de criar outra. Dados
// diferentes (outra entrada) = chave nova. Formato aceito: [A-Za-z0-9._:-]{8,128}.
export async function chaveIdempotencia(fichaId: string, pedido: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(pedido));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `amply:${fichaId}:${hex.slice(0, 24)}`;
}

// O que guardar do pedido: tudo menos o documento (o CPF já mora na ficha).
export function pedidoSemCpf(pedido: ReturnType<typeof montarPedido>) {
  return { ...pedido, applicant: { ...pedido.applicant, document: '***' } };
}

export const ESTADOS_FINAIS = new Set(['completed', 'partial', 'failed', 'expired']);

// ── Leitura do resultado ────────────────────────────────────────────────────

export type Proposta = {
  banco: string; parcelas: number; valor_parcela: number; taxa_mensal: number | null;
  taxa_estimada: boolean; cet_anual: number | null; entrada: number | null; financiado: number | null;
};

type ResultadoBanco = {
  bank: string; status: string;
  conditions?: Array<Record<string, unknown>>;
};

// Todas as ofertas válidas, achatadas. A Zinix pede pra não agrupar só pelo
// número de parcelas — um banco pode dar duas ofertas de 48x com entradas
// diferentes, e as duas aparecem.
export function propostas(results: ResultadoBanco[] | null | undefined): Proposta[] {
  const out: Proposta[] = [];
  for (const r of results ?? []) {
    if (r.status !== 'completed') continue;
    for (const c of r.conditions ?? []) {
      // Number(null) é 0: sem esta guarda, oferta sem parcela virava "R$ 0/mês"
      // — a melhor do prazo, e a mais falsa.
      if (c.installment_value_cents == null) continue;
      const parcela = Number(c.installment_value_cents);
      const n = Number(c.installments);
      if (!Number.isFinite(parcela) || parcela <= 0 || !n) continue;
      const fd = (c.financial_details ?? {}) as Record<string, unknown>;
      out.push({
        banco: r.bank,
        parcelas: n,
        valor_parcela: parcela / 100,
        taxa_mensal: c.monthly_rate == null ? null : Number(c.monthly_rate),
        taxa_estimada: c.monthly_rate_estimated === true,
        cet_anual: fd.cet_annually == null ? null : Number(fd.cet_annually),
        entrada: c.down_payment_cents == null ? null : Number(c.down_payment_cents) / 100,
        financiado: c.financed_amount_cents == null ? null : Number(c.financed_amount_cents) / 100,
      });
    }
  }
  return out.sort((a, b) => a.parcelas - b.parcelas || a.valor_parcela - b.valor_parcela);
}

// A melhor (menor parcela) de cada prazo — o que o vendedor costuma mandar.
export function melhorPorPrazo(lista: Proposta[]): Proposta[] {
  const porPrazo = new Map<number, Proposta>();
  for (const p of lista) {
    const atual = porPrazo.get(p.parcelas);
    if (!atual || p.valor_parcela < atual.valor_parcela) porPrazo.set(p.parcelas, p);
  }
  return [...porPrazo.values()].sort((a, b) => a.parcelas - b.parcelas);
}

// ── Erros ───────────────────────────────────────────────────────────────────
//
// Mensagem pro VENDEDOR (o cliente nunca vê erro da Zinix). Diz o que fazer.
export function explicarErroZinix(status: number, codigo?: string, mensagem?: string): string {
  const extra = mensagem ? ` (${mensagem})` : '';
  if (status === 400) return `A Zinix recusou algum dado da ficha${extra}. Confira e tente de novo.`;
  if (status === 401) return 'A chave da Zinix não foi aceita. Fale com o suporte da Amply.';
  if (status === 403) return 'A chave da Zinix não tem permissão para este CNPJ (ou o IP foi bloqueado). Fale com o suporte da Amply.';
  if (status === 402) return 'Acabaram as consultas do plano da Zinix este mês. Simule pelo portal do banco ou fale com o suporte da Amply.';
  if (status === 409) return 'Esta simulação já foi enviada com outros dados. Mude algum dado (ex.: entrada) para mandar de novo.';
  if (status === 422 || codigo === 'legal_entity_not_configured') return `A loja ainda não tem bancos ativos na Zinix${extra}. A habilitação é feita pela equipe da Zinix.`;
  if (status === 429) return 'Muitas consultas em pouco tempo. Espere um minuto e tente de novo.';
  if (status >= 500) return 'A Zinix está fora do ar agora. Tente de novo em alguns minutos.';
  return `A Zinix devolveu um erro inesperado (${status})${extra}.`;
}
