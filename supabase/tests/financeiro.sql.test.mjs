// Testa a tranca do financeiro (migration 140) num Postgres de verdade, local,
// sem tocar a produção: PGlite roda o Postgres dentro do Node.
//
//   node supabase/tests/financeiro.sql.test.mjs
//
// O esqueleto do Supabase é criado aqui: auth.users, auth.mfa_factors,
// auth.uid(), auth.jwt(), os papéis, o pgcrypto no schema extensions e uma
// tabela cars mínima. A 064, a 065 e a 140 entram inteiras.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const ler = (nome) => readFileSync(new URL(`../migrations/${nome}`, import.meta.url), 'utf8');
const m064 = ler('064_financeiro.sql');
const m065 = ler('065_despesas_fixas.sql');
const m140 = ler('140_senha_do_financeiro.sql');

const db = new PGlite({ extensions: { pgcrypto } });

await db.exec(`
  create schema auth;
  create schema extensions;
  create extension pgcrypto schema extensions;

  create table auth.users (id uuid primary key);
  create table auth.mfa_factors (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id),
    status text not null
  );
  -- Como no Supabase: as claims do JWT chegam em request.jwt.claims.
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(auth.jwt()->>'sub', '')::uuid $$;

  create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public, auth, extensions to anon, authenticated, service_role;
  grant execute on all functions in schema auth to anon, authenticated, service_role;

  -- Como no Supabase: tabela e função novas no public já nascem liberadas para
  -- os três papéis. Sem isto o teste não provaria que a 140 revoga de fato.
  -- O service_role fica de fora para o teste cobrar o grant explícito dele.
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;

  -- O corpo da mfa_ok() é o da 136.
  create function public.mfa_ok() returns boolean
  language sql stable security definer set search_path = '' as $$
    select coalesce(auth.jwt()->>'aal', '') = 'aal2'
        or not exists (
          select 1 from auth.mfa_factors f
          where f.user_id = auth.uid() and f.status = 'verified'
        );
  $$;
  revoke all on function public.mfa_ok() from public, anon;
  grant execute on function public.mfa_ok() to authenticated, service_role;

  create table public.cars (id uuid primary key default gen_random_uuid(), user_id uuid);
`);

await db.exec(m064);
await db.exec(m065);
// As tabelas antigas o service_role já acessa na produção; as da 140 dependem
// do grant dela.
await db.exec(`grant all on public.financial_entries, public.recurring_expenses to service_role`);
// Idempotente: roda duas vezes.
await db.exec(m140);
await db.exec(m140);

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333'; // tem 2FA
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const SB = 'bbbbbbbb-0000-4000-8000-000000000001';
const SC = 'cccccccc-0000-4000-8000-000000000001';

const q  = async (sql, params = []) => (await db.query(sql, params)).rows;
const um = async (sql, params = []) => (await q(sql, params))[0];

await db.exec(`
  insert into auth.users values ('${A}'), ('${B}'), ('${C}');
  insert into auth.mfa_factors (user_id, status) values ('${C}', 'verified');
  insert into public.financial_entries (user_id, tipo, categoria, valor) values
    ('${A}', 'despesa', 'Aluguel', 100), ('${B}', 'despesa', 'Aluguel', 200);
  insert into public.recurring_expenses (user_id, categoria, valor) values
    ('${A}', 'Internet', 10), ('${B}', 'Internet', 20);
`);

// Roda `fn` como o PostgREST rodaria: papel + claims do JWT.
const como = async (papel, claims, fn) => {
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(claims ?? {})]);
  await db.exec(`set role ${papel}`);
  try { return await fn(); }
  finally {
    await db.exec('reset role');
    await db.exec(`select set_config('request.jwt.claims', '', false)`);
  }
};
const sessao = (uid, sid, fn) =>
  como('authenticated', { sub: uid, role: 'authenticated', aal: 'aal1', session_id: sid }, fn);
const servidor = (fn) => como('service_role', { role: 'service_role' }, fn);
const definir = (uid, senha) =>
  servidor(() => q(`select public.admin_financeiro_definir_senha($1, $2)`, [uid, senha]));
const chamar = async (uid, sid, sql) => (await sessao(uid, sid, () => um(`select public.${sql} r`))).r;
const liberado = (uid, sid) => chamar(uid, sid, 'financeiro_liberado()');
const acesso = (uid) => um(`select * from public.financeiro_acesso where user_id = $1`, [uid]);
const sessoesDe = async (uid) =>
  (await um(`select count(*)::int n from public.financeiro_sessoes where user_id = $1`, [uid])).n;

let ok = 0;
const caso = async (nome, fn) => {
  try { await fn(); ok++; console.log(`  ok  ${nome}`); }
  catch (e) { console.error(`FALHOU ${nome}\n`, e); process.exitCode = 1; }
};

await caso('o admin cria a primeira senha, guardada só como hash bcrypt', async () => {
  await definir(A, '048213');
  const a = await acesso(A);
  assert.match(a.senha_hash, /^\$2a\$10\$/);
  assert.equal(a.tentativas, 0);
});

await caso('loja sem senha: tudo como hoje', async () => {
  await sessao(B, SB, async () => {
    assert.equal((await um(`select public.financeiro_liberado() ok`)).ok, true);
    assert.equal((await q(`select * from public.financial_entries`)).length, 1);
    assert.equal((await q(`select * from public.recurring_expenses`)).length, 1);
  });
  assert.deepEqual(await chamar(B, SB, 'financeiro_estado()'),
    { tem_senha: false, aberto: true, expira_em: null, bloqueado_ate: null });
});

await caso('com senha e trancado: não lê nem grava', async () => {
  await sessao(A, S1, async () => {
    for (const t of ['financial_entries', 'recurring_expenses'])
      assert.equal((await q(`select * from public.${t}`)).length, 0, `${t} vazou`);
    await assert.rejects(db.query(
      `insert into public.financial_entries (user_id, tipo, categoria, valor) values ($1,'despesa','Luz',1)`, [A]),
      /row-level security/);
    await assert.rejects(db.query(
      `insert into public.recurring_expenses (user_id, categoria, valor) values ($1,'Luz',1)`, [A]),
      /row-level security/);
    // update e delete não dão erro: simplesmente não enxergam linha nenhuma.
    await q(`update public.financial_entries set valor = 0`);
    await q(`delete from public.financial_entries`);
    await q(`delete from public.recurring_expenses`);
  });
  assert.equal(Number((await um(`select valor from public.financial_entries where user_id = $1`, [A])).valor), 100);
  assert.equal((await um(`select count(*)::int n from public.recurring_expenses where user_id = $1`, [A])).n, 1);
  assert.deepEqual(await chamar(A, S1, 'financeiro_estado()'),
    { tem_senha: true, aberto: false, expira_em: null, bloqueado_ate: null });
});

await caso('ninguém lê a senha nem as sessões', async () => {
  await sessao(A, S1, async () => {
    for (const t of ['financeiro_acesso', 'financeiro_sessoes'])
      await assert.rejects(db.query(`select * from public.${t}`), /permission denied/);
    await assert.rejects(db.query(`select public.admin_financeiro_definir_senha($1,'999111')`, [A]), /permission denied/);
    await assert.rejects(db.query(`select public.financeiro_confere($1,'048213')`, [A]), /permission denied/);
  });
  await como('anon', { role: 'anon' }, async () => {
    for (const f of ['financeiro_liberado()', 'financeiro_estado()', `financeiro_abrir('048213')`,
                     'financeiro_renovar()', 'financeiro_trancar()', `financeiro_trocar_senha('048213','777888')`])
      await assert.rejects(db.query(`select public.${f}`), /permission denied/, f);
  });
});

await caso('as tabelas novas têm RLS e a mesma policy de 2FA da 136', async () => {
  const p = await q(`
    select tablename, permissive, roles::text, cmd from pg_policies
     where policyname = 'exige_2fa' order by tablename`);
  assert.deepEqual(p, ['financeiro_acesso', 'financeiro_sessoes'].map((tablename) =>
    ({ tablename, permissive: 'RESTRICTIVE', roles: '{authenticated}', cmd: 'ALL' })));
  const rls = await q(`select relrowsecurity from pg_class
    where oid in ('public.financeiro_acesso'::regclass, 'public.financeiro_sessoes'::regclass)`);
  assert.deepEqual(rls.map((r) => r.relrowsecurity), [true, true]);
});

await caso('servidor (sem auth.uid) continua liberado', async () => {
  await servidor(async () => {
    assert.equal((await um(`select public.financeiro_liberado() ok`)).ok, true);
    assert.equal((await q(`select * from public.financial_entries`)).length, 2);
    assert.equal((await q(`select * from public.financeiro_acesso`)).length, 1);
    assert.equal((await q(`select * from public.financeiro_sessoes`)).length, 0);
  });
});

await caso('senha certa abre só aquele aparelho; zero à esquerda conta', async () => {
  assert.equal((await chamar(A, S1, `financeiro_abrir('48213')`)).ok, false);
  const r = await sessao(A, S1, () => um(`select public.financeiro_abrir('048213') r`));
  assert.equal(r.r.ok, true);
  assert.equal((await acesso(A)).tentativas, 0, 'acerto zera as tentativas');
  await sessao(A, S1, async () => assert.equal((await q(`select * from public.financial_entries`)).length, 1));
  await sessao(A, S2, async () => assert.equal((await q(`select * from public.financial_entries`)).length, 0));
  const e = await chamar(A, S1, 'financeiro_estado()');
  assert.equal(e.aberto, true);
  const minutos = (new Date(e.expira_em) - Date.now()) / 60000;
  assert.ok(minutos > 29 && minutos <= 30, `expira em ${minutos} minutos`);
});

await caso('a sessão de uma loja não serve para outra', async () => {
  await definir(C, '135790');
  await sessao(C, S1, async () => assert.equal((await um(`select public.financeiro_liberado() ok`)).ok, false));
  await db.query(`delete from public.financeiro_acesso where user_id = $1`, [C]);
});

await caso('usar renova os 30 minutos; trancar fecha', async () => {
  await db.query(`update public.financeiro_sessoes set expira_em = now() + interval '1 minute' where session_id = $1`, [S1]);
  const t = await chamar(A, S1, 'financeiro_renovar()');
  assert.ok((new Date(t) - Date.now()) / 60000 > 29);
  await sessao(A, S1, () => q(`select public.financeiro_trancar()`));
  assert.equal(await liberado(A, S1), false);
  assert.equal(await chamar(A, S1, 'financeiro_renovar()'), null);
});

await caso('vence em 30 minutos e não renova depois de vencida', async () => {
  await chamar(A, S1, `financeiro_abrir('048213')`);
  await db.query(`update public.financeiro_sessoes set expira_em = now() - interval '1 second' where session_id = $1`, [S1]);
  await sessao(A, S1, async () => {
    assert.equal((await um(`select public.financeiro_liberado() ok`)).ok, false);
    assert.equal((await um(`select public.financeiro_renovar() t`)).t, null);
  });
  // Abrir em outro aparelho limpa as vencidas da loja.
  await chamar(A, S2, `financeiro_abrir('048213')`);
  assert.equal(await sessoesDe(A), 1);
  await sessao(A, S2, () => q(`select public.financeiro_trancar()`));
});

await caso('cinco erros bloqueiam, somando abrir e trocar senha; a certa não passa no bloqueio', async () => {
  const restam = [];
  for (const sql of [`financeiro_abrir('111222')`, `financeiro_trocar_senha('111222','777888')`,
                     `financeiro_abrir('111222')`, `financeiro_abrir('111222')`, `financeiro_abrir('111222')`])
    restam.push((await sessao(A, S1, () => um(`select public.${sql} r`))).r.restam);
  assert.deepEqual(restam, [4, 3, 2, 1, 0]);
  const r = (await sessao(A, S1, () => um(`select public.financeiro_abrir('048213') r`))).r;
  assert.equal(r.ok, false);
  assert.ok(r.bloqueado_ate);
  const minutos = (new Date(r.bloqueado_ate) - Date.now()) / 60000;
  assert.ok(minutos > 14 && minutos <= 15, `bloqueado por ${minutos} minutos`);
  assert.equal((await chamar(A, S1, `financeiro_trocar_senha('048213','777888')`)).motivo, 'bloqueado');
  assert.ok((await chamar(A, S1, 'financeiro_estado()')).bloqueado_ate);
  assert.equal(await liberado(A, S1), false);
});

await caso('definir pelo admin limpa o bloqueio e fecha tudo', async () => {
  // Uma sessão que já estava aberta antes do admin mexer.
  await db.query(`insert into public.financeiro_sessoes values ($1, $2, now() + interval '30 minutes')`, [S2, A]);
  await definir(A, '048213');
  const a = await acesso(A);
  assert.equal(a.tentativas, 0);
  assert.equal(a.bloqueado_ate, null);
  assert.equal(await sessoesDe(A), 0);
  assert.equal((await chamar(A, S1, `financeiro_abrir('048213')`)).ok, true);
});

await caso('trocar a senha fecha os outros aparelhos', async () => {
  await chamar(A, S1, `financeiro_abrir('048213')`);
  await chamar(A, S2, `financeiro_abrir('048213')`);
  try {
    assert.equal((await chamar(A, S1, `financeiro_trocar_senha('048213','777888')`)).ok, true);
    assert.equal(await liberado(A, S1), true);
    assert.equal(await liberado(A, S2), false);
    assert.equal((await chamar(A, S2, `financeiro_abrir('048213')`)).ok, false);
    assert.equal((await chamar(A, S2, `financeiro_abrir('777888')`)).ok, true);
  } finally {
    await definir(A, '048213');
  }
});

await caso('senha fraca é recusada', async () => {
  for (const fraca of ['000000', '123456', '654321', '12345', '12a456', null]) {
    // Com a atual certa e com a atual errada: a nova é conferida antes.
    for (const atual of ['048213', '111222']) {
      const r = (await sessao(A, S1, () =>
        um(`select public.financeiro_trocar_senha($1, $2) r`, [atual, fraca]))).r;
      assert.equal(r.ok, false);
      assert.equal(r.motivo, 'nova_invalida', `${fraca}`);
    }
    await assert.rejects(definir(A, fraca), (e) => {
      assert.match(e.message, /Senha fraca/);
      if (fraca) assert.ok(!e.message.includes(fraca), 'a senha não pode ir para a mensagem de erro');
      return true;
    });
  }
  assert.equal((await acesso(A)).tentativas, 0);
  assert.equal((await chamar(A, S1, `financeiro_abrir('048213')`)).ok, true);
});

await caso('2FA pendente não abre', async () => {
  await definir(C, '135790');
  await sessao(C, SC, async () => {
    for (const f of [`financeiro_abrir('135790')`, 'financeiro_estado()', 'financeiro_renovar()',
                     'financeiro_trancar()', `financeiro_trocar_senha('135790','777888')`])
      await assert.rejects(db.query(`select public.${f}`), /duas etapas/, f);
  });
  assert.equal(await sessoesDe(C), 0);
});

await caso('sem session_id no token não abre nada', async () => {
  await como('authenticated', { sub: A, role: 'authenticated', aal: 'aal1' }, async () => {
    assert.equal((await um(`select public.financeiro_liberado() ok`)).ok, false);
    await assert.rejects(db.query(`select public.financeiro_abrir('048213')`), /Não autenticado/);
  });
});

console.log(`\n${ok} casos ok${process.exitCode ? ' — COM FALHAS' : ''}`);
