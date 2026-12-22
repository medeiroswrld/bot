// Testa a migration 136 (2FA exigido no banco) num Postgres de verdade, local,
// sem tocar a produção: PGlite roda o Postgres dentro do Node.
//
//   node supabase/tests/exige2fa.sql.test.mjs
//
// O esqueleto do Supabase que a 136 usa é criado aqui: auth.users,
// auth.mfa_factors, auth.uid(), auth.jwt(), storage.objects, os papéis, e as
// tabelas que as RPCs recriadas tocam (a 130 entra inteira).
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const ler = (nome) => readFileSync(new URL(`../migrations/${nome}`, import.meta.url), 'utf8');
const m130 = ler('130_indicacao.sql');
const m136 = ler('136_exige_2fa.sql');
const m137 = ler('137_comecar_teste_so_o_proprio.sql');

const db = new PGlite();

await db.exec(`
  create schema auth;
  create schema storage;
  create schema extensions;
  -- O PGlite não traz o pgcrypto; regerar_feed_token só precisa de bytes aleatórios.
  create function extensions.gen_random_bytes(n int) returns bytea language sql as
    $$ select decode(substr(md5(random()::text) || md5(random()::text), 1, n * 2), 'hex') $$;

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
  grant usage on schema public, auth, storage, extensions to anon, authenticated, service_role;
  grant execute on all functions in schema auth to anon, authenticated, service_role;

  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create policy "dono" on storage.objects for all to authenticated using (true) with check (true);

  create table public.leads (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null, name text, phone text, status text default 'novo',
    source text not null default 'manual',
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    constraint leads_source_check check (source = any (array['manual','whatsapp','importacao']))
  );
  alter table public.leads enable row level security;
  create policy "leads da loja" on public.leads for all to authenticated
    using (user_id = auth.uid()) with check (user_id = auth.uid());

  create table public.company_settings (
    user_id uuid primary key, company_name text, logo_url text,
    plano text, assinatura_status text default 'sem_assinatura', trial_termina_em timestamptz,
    bot_contratado boolean default false, assinatura_atualizada_em timestamptz,
    ultimo_pagamento_em timestamptz, feed_token text
  );
  alter table public.company_settings enable row level security;
  create policy "settings da loja" on public.company_settings for all to authenticated
    using (user_id = auth.uid()) with check (user_id = auth.uid());

  -- Tabela pública de verdade: anon lê (página de planos).
  create table public.planos (
    slug text primary key, nome text, limite_conversas int, preco numeric,
    visivel boolean default true, inclui_bot boolean default true, ordem int default 1
  );
  alter table public.planos enable row level security;
  create policy "planos abertos" on public.planos for select to anon, authenticated using (true);

  -- Tabela SEM RLS: a 136 não pode ligar nem criar policy nela.
  create table public.sem_rls (id int primary key);

  create function public.conversas_do_mes(p_user_id uuid, p_ref date default current_date)
    returns int language sql stable as $$ select 7 $$;
`);

await db.exec(m130);
// Idempotente: roda duas vezes.
await db.exec(m136);
await db.exec(m136);
await db.exec(m137);
await db.exec(m137);
await db.exec(`
  grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
  grant select on public.planos to anon;
  grant select, insert, update, delete on storage.objects to authenticated, service_role;
`);

const SEM_2FA  = '11111111-1111-4111-8111-111111111111';
const COM_2FA  = '22222222-2222-4222-8222-222222222222';
const PENDENTE = '33333333-3333-4333-8333-333333333333';

const q  = async (sql, params = []) => (await db.query(sql, params)).rows;
const um = async (sql, params = []) => (await q(sql, params))[0];

await db.exec(`
  insert into auth.users values ('${SEM_2FA}'), ('${COM_2FA}'), ('${PENDENTE}');
  insert into auth.mfa_factors (user_id, status) values ('${COM_2FA}', 'verified'), ('${PENDENTE}', 'unverified');
  insert into public.company_settings (user_id, company_name) values
    ('${SEM_2FA}', 'Sem 2FA'), ('${COM_2FA}', 'Com 2FA'), ('${PENDENTE}', 'Cadastro pela metade');
  insert into public.leads (user_id, name) values
    ('${SEM_2FA}', 'Lead A'), ('${COM_2FA}', 'Lead B'), ('${PENDENTE}', 'Lead C');
  insert into public.planos (slug, nome, limite_conversas, preco) values ('essencial', 'Essencial', 100, 197);
  insert into storage.objects (bucket_id, name) values ('car-videos', '${COM_2FA}/a.mp4');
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
const sessao = (uid, aal, fn) => como('authenticated', { sub: uid, role: 'authenticated', aal }, fn);

let ok = 0;
const caso = async (nome, fn) => {
  try { await fn(); ok++; console.log(`  ok  ${nome}`); }
  catch (e) { console.error(`FALHOU ${nome}\n`, e); process.exitCode = 1; }
};

await caso('toda tabela do public com RLS tem a policy restritiva, só para authenticated', async () => {
  const semPolicy = await q(`
    select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r','p') and c.relrowsecurity
       and not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'exige_2fa')`);
  assert.deepEqual(semPolicy, []);
  const erradas = await q(`
    select tablename from pg_policies
     where policyname = 'exige_2fa'
       and (permissive <> 'RESTRICTIVE' or roles <> '{authenticated}' or cmd <> 'ALL')`);
  assert.deepEqual(erradas, []);
  const total = await um(`select count(*)::int n from pg_policies where policyname = 'exige_2fa' and schemaname = 'public'`);
  assert.ok(total.n >= 8, `esperava a policy nas tabelas da 130 também, achei ${total.n}`);
  const storage = await um(`select count(*)::int n from pg_policies where policyname = 'exige_2fa' and schemaname = 'storage'`);
  assert.equal(storage.n, 1);
});

await caso('tabela sem RLS continua sem RLS e sem policy', async () => {
  const r = await um(`select relrowsecurity from pg_class where oid = 'public.sem_rls'::regclass`);
  assert.equal(r.relrowsecurity, false);
  const p = await um(`select count(*)::int n from pg_policies where tablename = 'sem_rls'`);
  assert.equal(p.n, 0);
});

await caso('conta SEM 2FA: tudo igual a antes com a senha sozinha (aal1)', async () => {
  await sessao(SEM_2FA, 'aal1', async () => {
    assert.equal((await um(`select public.mfa_ok() as ok`)).ok, true);
    assert.equal((await q(`select * from public.leads`)).length, 1);
    await q(`insert into public.leads (user_id, name) values ($1, 'Novo')`, [SEM_2FA]);
    await q(`update public.leads set status = 'quente' where name = 'Novo'`);
    assert.equal((await q(`select * from public.leads`)).length, 2);
    await q(`delete from public.leads where name = 'Novo'`);
    assert.equal((await q(`select * from public.meu_uso_do_mes()`)).length, 1);
    assert.match((await um(`select public.regerar_feed_token() as t`)).t, /^[0-9a-f]{32}$/);
    assert.ok((await um(`select public.comecar_teste($1) as fim`, [SEM_2FA])).fim);
  });
});

await caso('conta COM 2FA só com a senha (aal1): não lê nada', async () => {
  await sessao(COM_2FA, 'aal1', async () => {
    assert.equal((await um(`select public.mfa_ok() as ok`)).ok, false);
    for (const t of ['leads', 'company_settings', 'planos', 'indicacao_campanhas', 'indicacoes', 'indicacao_ranking']) {
      assert.equal((await q(`select * from public.${t}`)).length, 0, `${t} vazou`);
    }
    assert.equal((await q(`select * from storage.objects`)).length, 0, 'storage vazou');
    assert.equal((await q(`select * from public.meu_uso_do_mes()`)).length, 0);
  });
});

await caso('conta COM 2FA só com a senha (aal1): não grava nada', async () => {
  await sessao(COM_2FA, 'aal1', async () => {
    await assert.rejects(
      db.query(`insert into public.leads (user_id, name) values ($1, 'Invasor')`, [COM_2FA]),
      /row-level security/);
    await assert.rejects(
      db.query(`insert into storage.objects (bucket_id, name) values ('car-videos', $1)`, [`${COM_2FA}/x.mp4`]),
      /row-level security/);
    // update e delete não dão erro: simplesmente não enxergam linha nenhuma.
    await q(`update public.leads set name = 'trocado'`);
    await q(`delete from public.leads`);
    await q(`delete from storage.objects`);
  });
  assert.equal((await um(`select name from public.leads where user_id = $1`, [COM_2FA])).name, 'Lead B');
  assert.equal((await um(`select count(*)::int n from storage.objects`)).n, 1);
});

await caso('conta COM 2FA só com a senha (aal1): as RPCs security definer recusam', async () => {
  const id = '00000000-0000-4000-8000-000000000000';
  await sessao(COM_2FA, 'aal1', async () => {
    const chamadas = [
      [`select public.comecar_teste($1)`, [COM_2FA]],
      [`select public.regerar_feed_token()`, []],
      [`select public.indicacao_apurar($1)`, [id]],
      [`select public.indicacao_importar_seguidores($1, $2)`, [id, ['@x']]],
      [`select public.indicacao_revisar($1, 'invalidar', 'motivo')`, [id]],
    ];
    for (const [sql, params] of chamadas) {
      await assert.rejects(db.query(sql, params), /duas etapas/, sql);
    }
  });
  const cs = await um(`select trial_termina_em, feed_token from public.company_settings where user_id = $1`, [COM_2FA]);
  assert.deepEqual(cs, { trial_termina_em: null, feed_token: null });
});

await caso('conta COM 2FA depois do código (aal2): lê, grava e chama RPC', async () => {
  await sessao(COM_2FA, 'aal2', async () => {
    assert.equal((await um(`select public.mfa_ok() as ok`)).ok, true);
    assert.deepEqual((await q(`select name from public.leads`)).map((l) => l.name), ['Lead B']);
    await q(`insert into public.leads (user_id, name) values ($1, 'Do dono')`, [COM_2FA]);
    assert.equal((await q(`select * from public.leads`)).length, 2);
    assert.equal((await q(`select * from storage.objects`)).length, 1);
    assert.equal((await q(`select * from public.meu_uso_do_mes()`)).length, 1);
    assert.match((await um(`select public.regerar_feed_token() as t`)).t, /^[0-9a-f]{32}$/);
    assert.ok((await um(`select public.comecar_teste($1) as fim`, [COM_2FA])).fim);
    // Passou da trava: o erro agora é o da regra de negócio, não o do 2FA.
    await assert.rejects(
      db.query(`select public.indicacao_apurar('00000000-0000-4000-8000-000000000000')`),
      /Campanha não encontrada/);
  });
});

await caso('aal2 não fura o isolamento entre lojas', async () => {
  await sessao(COM_2FA, 'aal2', async () => {
    assert.equal((await q(`select * from public.leads where user_id = $1`, [SEM_2FA])).length, 0);
    await assert.rejects(
      db.query(`insert into public.leads (user_id, name) values ($1, 'x')`, [SEM_2FA]),
      /row-level security/);
  });
});

// ─── 137: comecar_teste só da própria loja ──────────────────────────────────
await caso('137: conta logada não inicia nem consulta o teste de OUTRA loja', async () => {
  const antes = await um(
    `select assinatura_status, trial_termina_em, bot_contratado from public.company_settings where user_id = $1`, [PENDENTE]);
  assert.equal(antes.trial_termina_em, null);

  // Sem 2FA em aal1 e com 2FA em aal2: nenhuma das duas alcança a loja alheia.
  await sessao(SEM_2FA, 'aal1', async () => {
    await assert.rejects(db.query(`select public.comecar_teste($1)`, [PENDENTE]), /própria conta/);
    await assert.rejects(db.query(`select public.comecar_teste(null)`), /própria conta/);
    // Loja que JÁ está em teste: a data dela também não vaza.
    await assert.rejects(db.query(`select public.comecar_teste($1)`, [COM_2FA]), /própria conta/);
  });
  await sessao(COM_2FA, 'aal2', async () => {
    await assert.rejects(db.query(`select public.comecar_teste($1)`, [PENDENTE]), /própria conta/);
  });

  const depois = await um(
    `select assinatura_status, trial_termina_em, bot_contratado from public.company_settings where user_id = $1`, [PENDENTE]);
  assert.deepEqual(depois, antes);
});

await caso('137: a própria loja inicia o teste, e repetir devolve a mesma data', async () => {
  await sessao(PENDENTE, 'aal1', async () => {
    const a = (await um(`select public.comecar_teste($1) as fim`, [PENDENTE])).fim;
    const b = (await um(`select public.comecar_teste($1) as fim`, [PENDENTE])).fim;
    assert.ok(a);
    assert.equal(new Date(b).getTime(), new Date(a).getTime());
  });
  const cs = await um(
    `select assinatura_status, bot_contratado from public.company_settings where user_id = $1`, [PENDENTE]);
  assert.deepEqual(cs, { assinatura_status: 'trial', bot_contratado: true });
});

await caso('137: service_role continua podendo iniciar o teste de qualquer loja', async () => {
  const NOVA = '44444444-4444-4444-8444-444444444444';
  await db.exec(`
    insert into auth.users values ('${NOVA}');
    insert into public.company_settings (user_id, company_name) values ('${NOVA}', 'Nova');
    grant execute on function public.comecar_teste(uuid) to service_role;
  `);
  await como('service_role', { role: 'service_role' }, async () => {
    assert.ok((await um(`select public.comecar_teste($1) as fim`, [NOVA])).fim);
  });
});

await caso('fator pendente (cadastro pela metade) não tranca a conta', async () => {
  await sessao(PENDENTE, 'aal1', async () => {
    assert.equal((await um(`select public.mfa_ok() as ok`)).ok, true);
    assert.equal((await q(`select * from public.leads`)).length, 1);
  });
});

await caso('desligar o 2FA devolve o acesso com aal1', async () => {
  await db.exec(`update auth.mfa_factors set status = 'unverified' where user_id = '${COM_2FA}'`);
  try {
    await sessao(COM_2FA, 'aal1', async () => {
      assert.equal((await q(`select * from public.leads`)).length, 2);
    });
  } finally {
    await db.exec(`update auth.mfa_factors set status = 'verified' where user_id = '${COM_2FA}'`);
  }
});

await caso('anon (páginas públicas) continua lendo o que já lia', async () => {
  await como('anon', { role: 'anon' }, async () => {
    assert.equal((await q(`select * from public.planos`)).length, 1);
    await assert.rejects(db.query(`select public.mfa_ok()`), /permission denied/);
  });
});

await caso('service_role (edge functions) não é afetada', async () => {
  await como('service_role', { role: 'service_role' }, async () => {
    assert.equal((await q(`select * from public.leads`)).length, 4);
    assert.equal((await um(`select public.mfa_ok() as ok`)).ok, true);
  });
});

console.log(`\n${ok} casos ok${process.exitCode ? ' — COM FALHAS' : ''}`);
