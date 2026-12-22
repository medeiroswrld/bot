// O segundo fator também vale nas edge functions.
//
// ── Por que isto existe ────────────────────────────────────────────────────
//
// As funções autenticadas conferem QUEM é o usuário (auth.getUser) e depois
// trabalham com a service_role, que ignora a RLS. Só que a senha sozinha já
// rende um JWT válido — de nível `aal1`. Pra quem ligou a verificação em duas
// etapas, esse token não devia abrir nada: no banco quem segura é a policy
// `exige_2fa` (migration 136); aqui, onde a RLS não alcança, é este arquivo.
//
// A regra é a mesma de public.mfa_ok():
//
//   sessão aal2                         → passa
//   conta sem fator VERIFICADO          → passa (é a maioria; nada muda pra ela)
//   conta com fator verificado em aal1  → 401
//
// CHAME SEMPRE DEPOIS do getUser. Este arquivo só LÊ o claim `aal` do token,
// não confere assinatura nem validade — quem faz isso é o Auth, no getUser.
// Um `aal2` forjado num token inválido morre lá, antes de chegar aqui.
//
// Chamadas de servidor (service_role, cron) não passam por aqui: elas não têm
// usuário, e cada função já as separa antes do getUser.

export type SituacaoMfa = 'ok' | 'pendente' | 'indisponivel';

function tokenDoPedido(req: Request): string {
  return (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
}

/** O claim `aal` do JWT, ou '' se não der pra ler. */
export function aalDoToken(token: string): string {
  try {
    const meio = String(token ?? '').split('.')[1] ?? '';
    if (!meio) return '';
    // JWT usa base64url, sem preenchimento; o atob quer base64 comum.
    const b64 = meio.replace(/-/g, '+').replace(/_/g, '/');
    const cheio = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(cheio), (c) => c.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes));
    return typeof claims?.aal === 'string' ? claims.aal : '';
  } catch {
    return '';
  }
}

interface Dependencias {
  url?: string;
  chaveServico?: string;
  buscar?: typeof fetch;
}

/**
 * A sessão deste token cumpre o 2FA da conta?
 *
 * Os fatores vêm do endpoint de administração do Auth — o mesmo que o
 * `auth.admin.mfa.listFactors({ userId })` do supabase-js chama. Direto por
 * fetch porque as funções usam versões diferentes do supabase-js e este
 * arquivo não deve amarrar nenhuma.
 *
 * Se a consulta falhar devolve 'indisponivel', e quem chama RECUSA. Liberar na
 * dúvida seria repetir aqui o defeito que este arquivo veio consertar. Sessão
 * já em aal2 nem faz a consulta.
 */
export async function situacaoMfa(
  token: string,
  userId: string,
  deps: Dependencias = {},
): Promise<SituacaoMfa> {
  if (aalDoToken(token) === 'aal2') return 'ok';

  const url    = (deps.url ?? Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
  const chave  = (deps.chaveServico ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim();
  const buscar = deps.buscar ?? fetch;
  if (!url || !chave || !userId) return 'indisponivel';

  try {
    const r = await buscar(`${url}/auth/v1/admin/users/${encodeURIComponent(userId)}/factors`, {
      headers: { Authorization: `Bearer ${chave}`, apikey: chave },
    });
    if (!r.ok) return 'indisponivel';
    const corpo = await r.json();
    const fatores = Array.isArray(corpo) ? corpo : corpo?.factors;
    if (!Array.isArray(fatores)) return 'indisponivel';
    return fatores.some((f) => f?.status === 'verified') ? 'pendente' : 'ok';
  } catch {
    return 'indisponivel';
  }
}

/**
 * Para as funções chamadas pelo CRM: devolve a resposta de recusa, ou null se
 * pode seguir.
 *
 *   const { data: { user } } = await cliente.auth.getUser(jwt);
 *   if (!user) return json({ error: 'Não autenticado' }, 401);
 *   const semMfa = await exigeMfa(req, user.id, CORS);
 *   if (semMfa) return semMfa;
 */
export async function exigeMfa(
  req: Request,
  userId: string,
  cors: Record<string, string> = {},
): Promise<Response | null> {
  const situacao = await situacaoMfa(tokenDoPedido(req), userId);
  if (situacao === 'ok') return null;

  const headers = { ...cors, 'Content-Type': 'application/json' };
  if (situacao === 'pendente') {
    console.warn(`[exigeMfa] RECUSADO: sessão aal1 de conta com 2FA ativo (${userId})`);
    return new Response(
      JSON.stringify({ error: 'Confirme a verificação em duas etapas para continuar.', code: 'mfa_required' }),
      { status: 401, headers },
    );
  }
  console.error(`[exigeMfa] não consegui consultar os fatores de ${userId}; recusando por segurança`);
  return new Response(
    JSON.stringify({ error: 'Não consegui confirmar a verificação em duas etapas. Tente de novo.', code: 'mfa_unavailable' }),
    { status: 503, headers },
  );
}
