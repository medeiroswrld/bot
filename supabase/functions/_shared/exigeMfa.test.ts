// Roda com: node --experimental-strip-types supabase/functions/_shared/exigeMfa.test.ts
// Nenhum teste aqui fala com o Supabase: o fetch é de mentira.
import assert from 'node:assert/strict';
import { aalDoToken, situacaoMfa } from './exigeMfa.ts';

// Monta um JWT só com o formato (cabeçalho.claims.assinatura). A assinatura não
// importa: quem a confere é o Auth, no getUser, antes do exigeMfa.
const b64url = (o: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (claims: unknown) => `${b64url({ alg: 'HS256' })}.${b64url(claims)}.assinatura`;

// ── aalDoToken ──────────────────────────────────────────────────────────────
assert.equal(aalDoToken(jwt({ sub: 'u', aal: 'aal1' })), 'aal1');
assert.equal(aalDoToken(jwt({ sub: 'u', aal: 'aal2' })), 'aal2');
// Acento nos claims obriga o caminho base64url → UTF-8 a funcionar.
assert.equal(aalDoToken(jwt({ nome: 'João Conceição', aal: 'aal2' })), 'aal2');
assert.equal(aalDoToken(jwt({ sub: 'u' })), '', 'sem claim aal');
assert.equal(aalDoToken(jwt({ aal: 2 })), '', 'aal que não é texto');
for (const lixo of ['', 'abc', 'a.b.c', 'sb_secret_xxxxxxxx', '..', 'a.!!!.c']) {
  assert.equal(aalDoToken(lixo), '', `"${lixo}" não é JWT`);
}

// ── situacaoMfa ─────────────────────────────────────────────────────────────
const base = { url: 'https://projeto.supabase.co/', chaveServico: 'sb_secret_teste' };
let chamadas: { url: string; headers: Record<string, string> }[] = [];
const respondendo = (status: number, corpo: unknown) =>
  (async (url: string | URL | Request, init?: RequestInit) => {
    chamadas.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return new Response(JSON.stringify(corpo), { status });
  }) as typeof fetch;
const estourando = (async () => { throw new Error('rede caiu'); }) as typeof fetch;

const aal1 = jwt({ sub: 'u1', aal: 'aal1' });
const aal2 = jwt({ sub: 'u1', aal: 'aal2' });

// aal2 passa sem nem consultar os fatores.
chamadas = [];
assert.equal(await situacaoMfa(aal2, 'u1', { ...base, buscar: estourando }), 'ok');
assert.equal(chamadas.length, 0);

// Conta sem 2FA: aal1 passa — é o caso de quase todo mundo e não pode mudar.
chamadas = [];
assert.equal(await situacaoMfa(aal1, 'u1', { ...base, buscar: respondendo(200, []) }), 'ok');
assert.equal(chamadas[0].url, 'https://projeto.supabase.co/auth/v1/admin/users/u1/factors');
assert.equal(chamadas[0].headers.apikey, 'sb_secret_teste');
assert.equal(chamadas[0].headers.Authorization, 'Bearer sb_secret_teste');

// Fator pendente (cadastro pela metade) não conta.
assert.equal(
  await situacaoMfa(aal1, 'u1', { ...base, buscar: respondendo(200, [{ id: 'f', status: 'unverified' }]) }),
  'ok',
);

// Fator verificado + aal1: é exatamente o que tem que ser barrado.
assert.equal(
  await situacaoMfa(aal1, 'u1', { ...base, buscar: respondendo(200, [{ id: 'f', status: 'verified' }]) }),
  'pendente',
);
assert.equal(
  await situacaoMfa(aal1, 'u1', {
    ...base,
    buscar: respondendo(200, [{ id: 'a', status: 'unverified' }, { id: 'b', status: 'verified' }]),
  }),
  'pendente',
);
// Formato embrulhado ({ factors: [...] }) também é entendido.
assert.equal(
  await situacaoMfa(aal1, 'u1', { ...base, buscar: respondendo(200, { factors: [{ status: 'verified' }] }) }),
  'pendente',
);
// Token sem claim aal é tratado como aal1.
assert.equal(
  await situacaoMfa(jwt({ sub: 'u1' }), 'u1', { ...base, buscar: respondendo(200, [{ status: 'verified' }]) }),
  'pendente',
);

// Na dúvida, não libera.
assert.equal(await situacaoMfa(aal1, 'u1', { ...base, buscar: respondendo(500, { erro: 'x' }) }), 'indisponivel');
assert.equal(await situacaoMfa(aal1, 'u1', { ...base, buscar: respondendo(200, { inesperado: true }) }), 'indisponivel');
assert.equal(await situacaoMfa(aal1, 'u1', { ...base, buscar: estourando }), 'indisponivel');
assert.equal(await situacaoMfa(aal1, 'u1', { url: '', chaveServico: 'x', buscar: respondendo(200, []) }), 'indisponivel');
assert.equal(await situacaoMfa(aal1, '', { ...base, buscar: respondendo(200, []) }), 'indisponivel');

console.log('exigeMfa: ok');
