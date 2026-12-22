// Quem pode chamar cada função.
//
// ── Por que isto existe ────────────────────────────────────────────────────
//
// A chave anon fica no navegador — é pública por desenho. Então o gateway do
// Supabase exigir "um JWT" não protege nada: qualquer pessoa tira a anon do
// JavaScript do site e chama a função. E várias funções usam a service_role
// por dentro e aceitavam do CORPO qual loja, campanha ou conversa mexer, sem
// perguntar quem estava pedindo. Quem soubesse um id disparava a campanha de
// outra loja, fazia o bot responder, gastava o token do WhatsApp dela.
//
// Três tipos de chamador, três portas:
//
//   servidor   — outra edge function (webhook, continuar-campanhas…). Manda
//                `Authorization: Bearer <service_role>`.
//   agendador  — job do pg_cron. Manda `x-cron-secret: <CRON_SECRET>`, lido
//                do Vault no próprio comando do job (migration 131). Aceita
//                também a service_role, pra rodar à mão sem expor o segredo.
//   usuário    — o CRM no navegador. Manda o JWT da sessão; a função confere
//                que o recurso é DESSA loja.
//
// Sem CRON_SECRET configurado, o agendador é recusado. Fecha por padrão: um
// segredo esquecido derruba o job (e o log diz por quê), em vez de deixar a
// porta aberta sem ninguém notar.

import { situacaoMfa } from './exigeMfa.ts';

function tokenDoPedido(req: Request): string {
  return (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
}

// Comparação em tempo constante: `===` em segredo vaza, pelo tempo de
// resposta, quantos caracteres do começo acertaram.
function iguais(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let dif = 0;
  for (let i = 0; i < x.length; i++) dif |= x[i] ^ y[i];
  return dif === 0;
}

export function ehChamadaDoServidor(req: Request): boolean {
  const chave = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '').trim();
  const token = tokenDoPedido(req);
  return !!chave && !!token && iguais(token, chave);
}

export function ehChamadaDoAgendador(req: Request): boolean {
  const segredo  = (Deno.env.get('CRON_SECRET') ?? '').trim();
  const recebido = (req.headers.get('x-cron-secret') ?? '').trim();
  if (segredo && recebido && iguais(recebido, segredo)) return true;
  return ehChamadaDoServidor(req);
}

export interface UsuarioLogado { id: string; email: string }

/** A loja dona da sessão, ou null. Valida o JWT no próprio Auth — não basta
 *  decodificar: um token expirado ou de outro projeto decodifica igual. */
export async function usuarioDoPedido(req: Request): Promise<UsuarioLogado | null> {
  const token = tokenDoPedido(req);
  if (!token) return null;
  const url  = Deno.env.get('SUPABASE_URL') ?? '';
  const anon = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  try {
    const r = await fetch(`${url}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: anon },
    });
    if (!r.ok) return null;
    const u = await r.json();
    if (!u?.id) return null;
    // Senha sozinha (aal1) não vale pra quem ligou a verificação em duas
    // etapas — ver exigeMfa.ts. Devolver null faz quem chama responder 401.
    const mfa = await situacaoMfa(token, String(u.id));
    if (mfa !== 'ok') {
      console.warn(`[autorizacao] RECUSADO: 2FA ${mfa} para ${u.id}`);
      return null;
    }
    return { id: String(u.id), email: String(u.email ?? '') };
  } catch {
    return null;
  }
}

export function recusar(status: 401 | 403, cors: Record<string, string> = {}): Response {
  return new Response(
    JSON.stringify({ error: status === 401 ? 'Não autenticado' : 'Sem permissão para este recurso' }),
    { status, headers: { ...cors, 'Content-Type': 'application/json' } },
  );
}

/** Para as funções do pg_cron: devolve a resposta de recusa, ou null se pode seguir. */
export function exigirAgendador(req: Request, nome: string): Response | null {
  if (ehChamadaDoAgendador(req)) return null;
  console.warn(`[${nome}] RECUSADO: chamada sem x-cron-secret nem chave de serviço`);
  return recusar(401);
}

/** Para as funções que só outra edge function chama. */
export function exigirServidor(req: Request, nome: string): Response | null {
  if (ehChamadaDoServidor(req)) return null;
  console.warn(`[${nome}] RECUSADO: chamada sem a chave de serviço`);
  return recusar(401);
}
