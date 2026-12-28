// Conversões da Meta: o que é regra, separado de quem chama.
//
// Uma loja não configura nada. Ao conectar o WhatsApp, a mesma autorização cria
// o dataset da conta dela; o cron faz o mesmo pelas que já estavam conectadas.
//
//   ligarConversoes   cria ou recupera o dataset da WABA e grava a situação
//   classificarErro   separa "este evento é ruim" de "esta conta não pode enviar"
//   podeTentar        conta barrada espera, em vez de falhar a cada 10 minutos
//
// Doc: developers.facebook.com/documentation/ads-commerce/conversions-api/business-messaging

export const GRAPH_CAPI = 'https://graph.facebook.com/v27.0';

export type Situacao = 'novo' | 'ok' | 'app_sem_acesso' | 'sem_permissao' | 'token_invalido' | 'temporario';
export type TipoDeErro = Exclude<Situacao, 'novo' | 'ok'> | 'evento';

/** Barrada, a conta só tenta de novo depois disto. */
export const ESPERA_BARRADA_MS = 6 * 60 * 60 * 1000;

/** Aplicativo ainda sem acesso: uma tentativa por dia. Para liberar, a Meta pede
 *  menos de 15% de erro nas últimas 500 chamadas, e cada recusa entra na conta.
 *  Liberou? O "tentar agora" do painel não espera. */
export const ESPERA_SEM_ACESSO_MS = 24 * 60 * 60 * 1000;

const APP_SEM_ACESSO = new Set([3, 270, 294]);
const SEM_PERMISSAO  = new Set([10, 200, 299]);
const TEMPORARIO     = new Set([1, 2, 4, 17, 32, 341, 613]);

export function classificarErro(httpStatus: number, corpo: string): { tipo: TipoDeErro; detalhe: string } {
  let erro: { message?: string; code?: number; error_subcode?: number; is_transient?: boolean } = {};
  try { erro = JSON.parse(corpo)?.error ?? {}; } catch { /* resposta não-JSON */ }
  const codigo = Number(erro.code ?? 0);
  const detalhe = String(erro.message ?? corpo ?? '').slice(0, 300) || `HTTP ${httpStatus}`;

  if (APP_SEM_ACESSO.has(codigo)) return { tipo: 'app_sem_acesso', detalhe };
  if (codigo === 190 || httpStatus === 401) return { tipo: 'token_invalido', detalhe };
  // (#100)/33: "não existe ou falta permissão". A Meta não diz qual dos dois.
  if (SEM_PERMISSAO.has(codigo) || (codigo === 100 && erro.error_subcode === 33)) {
    return { tipo: 'sem_permissao', detalhe };
  }
  if (erro.is_transient === true || TEMPORARIO.has(codigo) || httpStatus === 429 || httpStatus >= 500 || !codigo) {
    return { tipo: 'temporario', detalhe };
  }
  return { tipo: 'evento', detalhe };
}

export function podeTentar(conta: { situacao?: string | null; verificado_em?: string | null } | null | undefined, agora = Date.now()): boolean {
  if (!conta || !['app_sem_acesso', 'sem_permissao', 'token_invalido'].includes(String(conta.situacao))) return true;
  const quando = Date.parse(String(conta.verificado_em ?? ''));
  const espera = conta.situacao === 'app_sem_acesso' ? ESPERA_SEM_ACESSO_MS : ESPERA_BARRADA_MS;
  return !Number.isFinite(quando) || agora - quando >= espera;
}

/** A Meta recusa evento que aconteceu há mais de 7 dias. É a idade do EVENTO,
 *  não a do clique: venda de hoje vale mesmo com clique de dois meses atrás. A
 *  hora de folga é para o evento não vencer no caminho.
 *  Doc: conversions-api/using-the-api, "Event Transaction Time". */
export const VALIDADE_MS = (7 * 24 - 1) * 60 * 60 * 1000;
export const corteDeValidade = (agora = Date.now()): string => new Date(agora - VALIDADE_MS).toISOString();

/** Datasets com chave própria, gerada pela loja no Gerenciador de Eventos: o
 *  nome do segredo, nunca a chave. Serve enquanto a Meta não libera o
 *  aplicativo; sem o segredo, vale a autorização do WhatsApp da loja. */
const CHAVE_DO_DATASET: Record<string, string> = {
  '1796887088093428': 'META_CAPI_TOKEN_DSC',
};
export function chaveDoDataset(datasetId: string | null | undefined, ler: (nome: string) => string | undefined): string {
  const nome = CHAVE_DO_DATASET[String(datasetId ?? '')];
  return nome ? String(ler(nome) ?? '').trim() : '';
}

/** O corpo que a Meta espera para o canal WhatsApp. */
export function montarEvento(ev: {
  id: string; event_name: string; event_time: string; valor?: number | string | null; moeda?: string | null;
}, waba: string, clid: string): Record<string, unknown> {
  return {
    event_name: ev.event_name,
    // Segundos, não milissegundos: em ms o evento cai a 50 mil anos no futuro.
    event_time: Math.floor(new Date(ev.event_time).getTime() / 1000),
    action_source: 'business_messaging',
    messaging_channel: 'whatsapp',
    event_id: ev.id,
    // NÃO mandar page_id: a Meta valida o campo e recusa o evento inteiro
    // (subcode 2804065) se não for a página ligada ao dataset. No WhatsApp o
    // par é dataset + WABA, e o ctwa_clid faz o resto.
    user_data: { whatsapp_business_account_id: waba, ctwa_clid: clid },
    ...(ev.valor != null ? { custom_data: { currency: ev.moeda ?? 'BRL', value: Number(ev.valor) } } : {}),
  };
}

export interface Resultado { ok: boolean; situacao: Situacao; datasetId: string | null; detalhe: string | null }

/** Pede à Meta o dataset da WABA. Se já existe um, ela devolve o mesmo. */
export async function pedirDataset(wabaId: string, token: string, buscar: typeof fetch = fetch): Promise<Resultado> {
  if (!/^\d{5,30}$/.test(wabaId)) return { ok: false, situacao: 'sem_permissao', datasetId: null, detalhe: 'WABA em formato inválido' };
  if (!token) return { ok: false, situacao: 'token_invalido', datasetId: null, detalhe: 'loja sem token do WhatsApp' };
  try {
    const r = await buscar(`${GRAPH_CAPI}/${wabaId}/dataset`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    const corpo = await r.text();
    if (r.ok) {
      let id = '';
      try { id = String(JSON.parse(corpo)?.id ?? ''); } catch { /* cai no erro abaixo */ }
      if (/^\d+$/.test(id)) return { ok: true, situacao: 'ok', datasetId: id, detalhe: null };
      return { ok: false, situacao: 'temporario', datasetId: null, detalhe: 'a Meta respondeu sem o id do dataset' };
    }
    const { tipo, detalhe } = classificarErro(r.status, corpo);
    // Aqui não há evento: recusa que não é passageira é falta de permissão.
    return { ok: false, situacao: tipo === 'evento' ? 'sem_permissao' : tipo, datasetId: null, detalhe };
  } catch (e) {
    return { ok: false, situacao: 'temporario', datasetId: null, detalhe: e instanceof Error ? e.message : String(e) };
  }
}

/** Liga as conversões de uma conta do WhatsApp. Nunca lança: conectar o
 *  WhatsApp não pode falhar por causa de anúncio. */
export async function ligarConversoes(
  // deno-lint-ignore no-explicit-any
  admin: any, alvo: { userId: string; wabaId: string; token: string }, buscar: typeof fetch = fetch,
): Promise<Resultado> {
  const r = await pedirDataset(alvo.wabaId, alvo.token, buscar);
  try {
    const { error } = await admin.from('capi_contas').upsert({
      waba_id: alvo.wabaId,
      user_id: alvo.userId,
      situacao: r.situacao,
      detalhe: r.detalhe,
      verificado_em: new Date().toISOString(),
      // Falhou agora? O dataset que já existia continua valendo. E `ligado`
      // fica de fora sempre: quem desligou foi o administrador.
      ...(r.datasetId ? { dataset_id: r.datasetId } : {}),
    }, { onConflict: 'waba_id' });
    if (error) console.error('[capi] não gravei a situação da conta:', error.message);
  } catch (e) {
    console.error('[capi] não gravei a situação da conta:', e instanceof Error ? e.message : String(e));
  }
  return r;
}
