// De quem é este número?
//
// ── Por que isto existe ────────────────────────────────────────────────────
//
// O `phone_number_id` chega do NAVEGADOR, no corpo do pedido. O Embedded Signup
// prova que a loja controla UMA conta da Meta (o `code` vira token) — mas não
// prova que o número informado é dessa conta. Sem conferir, uma loja conectava
// a própria Meta, mandava o `phone_number_id` de OUTRA loja, e o upsert por
// `phone_number_id` trocava o `user_id` da linha: o webhook passava a entregar
// a ela as mensagens dos clientes da outra.
//
// Duas travas, independentes de propósito:
//
//   1. A Meta confirma que o número está na WABA que o token autoriza.
//   2. O nosso banco confirma que o número não está conectado a outra loja.
//
// Este arquivo não fala com o Supabase nem lê variável de ambiente: é só a
// regra, pra poder ser testada sozinha (posse.test.ts).

/** IDs da Meta (WABA, número) são só dígitos. Vão pro caminho da URL da Graph,
 *  então qualquer outra coisa é recusada antes de virar pedido. */
export const ID_META = /^\d{5,30}$/;

export type NumeroNaWaba = 'sim' | 'nao' | 'falhou';

/**
 * O `phoneId` está entre os números da `wabaId`, segundo a Meta, com ESTE token?
 *
 * 'falhou' cobre rede, token sem acesso à WABA, WABA inexistente e resposta
 * fora do formato. Quem chama trata 'falhou' igual a 'nao': na dúvida, não
 * conecta.
 */
export async function numeroEstaNaWaba(
  graph: string,
  wabaId: string,
  phoneId: string,
  accessToken: string,
  buscar: typeof fetch = fetch,
): Promise<NumeroNaWaba> {
  if (!ID_META.test(wabaId) || !ID_META.test(phoneId) || !accessToken) return 'falhou';

  let depois = '';
  // Teto de páginas: uma WABA tem poucos números; 20 × 100 é folga, e o teto
  // impede um laço sem fim se a paginação vier estranha.
  for (let pagina = 0; pagina < 20; pagina++) {
    const url = `${graph}/${wabaId}/phone_numbers?fields=id&limit=100`
      + (depois ? `&after=${encodeURIComponent(depois)}` : '');
    let corpo: { data?: Array<{ id?: unknown }>; paging?: { cursors?: { after?: unknown }; next?: unknown } };
    try {
      const r = await buscar(url, { headers: { Authorization: `Bearer ${accessToken}` } });
      if (!r.ok) return 'falhou';
      corpo = await r.json();
    } catch {
      return 'falhou';
    }
    if (!Array.isArray(corpo?.data)) return 'falhou';
    if (corpo.data.some((n) => n?.id != null && String(n.id) === phoneId)) return 'sim';

    depois = String(corpo?.paging?.cursors?.after ?? '');
    if (!depois || !corpo?.paging?.next) return 'nao';
  }
  return 'nao';
}

export interface LinhaDoNumero { user_id: string | null; principal: boolean | null }

/** O número já está conectado a OUTRA loja? */
export function numeroEhDeOutraLoja(existente: LinhaDoNumero | null | undefined, userId: string): boolean {
  return !!existente && existente.user_id !== userId;
}

/**
 * O número entra como principal?
 *
 * Reconexão do MESMO número mantém o que ele já era — nunca rebaixa (foi o que
 * derrubou a DSC em 24/09: reconectar virava `principal: false`, o trigger não
 * achava mais principal nenhum e zerava o número da loja). Número novo é
 * principal só se a loja ainda não tinha nenhum ativo.
 */
export function entraComoPrincipal(existente: LinhaDoNumero | null | undefined, ehPrimeiro: boolean): boolean {
  return existente ? existente.principal === true : ehPrimeiro;
}
