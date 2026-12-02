// Chamada HTTP à Zinix. A chave vem SÓ do secret ZINIX_API_KEY — nunca do
// banco, do front ou do prompt. Nada aqui loga corpo de pedido ou resposta:
// o pedido tem CPF.

import { ZINIX_BASE } from './zinix.ts';

export type RespostaZinix = {
  ok: boolean;
  status: number;
  dados: Record<string, unknown> | null;
  retryAfterS: number | null;
  requestId: string | null;
};

export function zinixConfigurada(): boolean {
  return !!(Deno.env.get('ZINIX_API_KEY') ?? '').trim();
}

export async function chamarZinix(
  metodo: 'GET' | 'POST',
  caminho: string,
  opcoes: { corpo?: unknown; idempotencyKey?: string; timeoutMs?: number } = {},
): Promise<RespostaZinix> {
  const chave = (Deno.env.get('ZINIX_API_KEY') ?? '').trim();
  if (!chave) return { ok: false, status: 0, dados: null, retryAfterS: null, requestId: null };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opcoes.timeoutMs ?? 25_000);
  try {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${chave}`,
      Accept: 'application/json',
    };
    if (opcoes.corpo !== undefined) headers['Content-Type'] = 'application/json';
    if (opcoes.idempotencyKey) headers['Idempotency-Key'] = opcoes.idempotencyKey;

    const r = await fetch(`${ZINIX_BASE}${caminho}`, {
      method: metodo,
      headers,
      body: opcoes.corpo === undefined ? undefined : JSON.stringify(opcoes.corpo),
      signal: ctrl.signal,
    });
    let dados: Record<string, unknown> | null = null;
    try { dados = await r.json(); } catch { dados = null; }
    const ra = Number(r.headers.get('Retry-After'));
    return {
      ok: r.ok,
      status: r.status,
      dados,
      retryAfterS: Number.isFinite(ra) && ra > 0 ? ra : null,
      requestId: (dados?.request_id as string) ?? null,
    };
  } catch (e) {
    // Rede caiu ou estourou o tempo. 599 = "não sabemos o que aconteceu" —
    // num POST, a simulação PODE ter sido criada; a Idempotency-Key cuida do
    // reenvio sem cobrar de novo.
    console.warn('[zinix] falha de rede:', (e as Error)?.name);
    return { ok: false, status: 599, dados: null, retryAfterS: null, requestId: null };
  } finally {
    clearTimeout(timer);
  }
}
