// Testa a tranca do financeiro (migration 140) num Postgres de verdade, local,
// sem tocar a produção: PGlite roda o Postgres dentro do Node.
//
//   node supabase/tests/financeiro.sql.test.mjs
//
// O esqueleto do Supabase é criado aqui: auth.users, auth.mfa_factors,
// auth.uid(), auth.jwt(), os papéis, o pgcrypto no schema extensions e as
// tabelas mínimas que as views leem. A 064, a 065, a 088, a 140, a 141 e a 143
// entram inteiras; da 142, o que não é o painel.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const ler = (nome) => readFileSync(new URL(`../migrations/${nome}`, import.meta.url), 'utf8');
const m064 = ler('064_financeiro.sql');
const m065 = ler('065_despesas_fixas.sql');
const m140 = ler('140_senha_do_financeiro.sql');
const m088 = ler('088_troca_nao_derruba_venda.sql');
const m141 = ler('141_custo_protegido.sql');
const m142 = ler('142_anuncios_painel.sql');
const m143 = ler('143_ligar_venda_custo_guardado.sql');
// Um pedaço de uma migração, tirado do próprio arquivo.
const trecho = (sql, de, ate) => {
  const inicio = sql.indexOf(de);
  const fim = ate ? sql.indexOf(ate, inicio) : sql.length;
  assert.ok(inicio >= 0 && fim > inicio, `não achei o bloco "${de}"`);
  return sql.slice(inicio, fim);
};
const ligarVendaDa142 = trecho(m142, '-- ── 4. Ligar a venda', '\ncommit;');
// O gatilho da troca nasceu na 079; a 088 só trocou a função.
const gatilhoTroca = ler('079_veiculo_da_troca.sql').match(/create trigger trg_veiculo_da_troca[^;]+;/)[0];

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

  -- As colunas que a 088 e as três views usam, com os nomes reais.
  create table public.cars (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id),
    brand text not null, model text, version text,
    year int not null, model_year int, color text, mileage int,
    plate text, chassi text, renavam text, vehicle_type text, description text,
    price numeric not null, status text,
    purchase_notes text,
    created_at timestamptz not null default now(),
    sold_at timestamptz, sold_price numeric,
    origem_troca_de uuid references public.cars(id) on delete set null,
    trade_in_plate text, trade_in_brand text, trade_in_model text, trade_in_year text,
    trade_in_color text, trade_in_chassi text, trade_in_renavam text,
    trade_in_km int, trade_in_value numeric,
    buyer_cpf text, buyer_cep text, buyer_uf text, buyer_municipio text, ncm text
  );
  create table public.leads (
    id uuid primary key default gen_random_uuid(), user_id uuid, phone text, status text,
    qualificado_em timestamptz, qualificado_por text, sold_car_id uuid references public.cars(id), car_id uuid,
    sold_at timestamptz, updated_at timestamptz not null default now()
  );
  create table public.ad_referrals (
    user_id uuid, source_id text, source_type text, headline text,
    lead_id uuid, ctwa_clid text, created_at timestamptz not null default now()
  );
  create table public.appointments (
    user_id uuid, customer_phone text, car_id uuid, status text,
    created_at timestamptz not null default now()
  );
  create table public.ad_insights (
    user_id uuid, ad_id text, spend numeric, impressions bigint, clicks bigint, dia date
  );
  create table public.lead_carros (user_id uuid, car_id uuid, lead_id uuid);
  create table public.company_settings (
    user_id uuid primary key, nf_ncm text, nf_cst text, nf_icms_aliquota numeric,
    nf_base_modo text, nf_cfop text
  );
  create function public.chave_telefone(p text) returns text language sql immutable as
    $$ select regexp_replace(p, '\\D', '', 'g') $$;

  -- A mesma regra "é da sua loja" da produção, para as views terem o que respeitar.
  do $$
  declare t text;
  begin
    foreach t in array array['cars','leads','ad_referrals','appointments','ad_insights',
                             'lead_carros','company_settings'] loop
      execute format('alter table public.%I enable row level security', t);
      execute format('create policy da_loja on public.%I for all using (user_id = auth.uid()) with check (user_id = auth.uid())', t);
    end loop;
  end $$;
`);

await db.exec(m064);
await db.exec(m065);
// As tabelas antigas o service_role já acessa na produção; as da 140 dependem
// do grant dela.
await db.exec(`grant all on public.financial_entries, public.recurring_expenses, public.company_settings to service_role`);
// Idempotente: roda duas vezes.
await db.exec(m140);
await db.exec(m140);
await db.exec(m088);
await db.exec(gatilhoTroca);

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

// Carros que já existiam quando a 141 chegou: é deles que a cópia cuida.
const CARRO_COM_CUSTO = 'dddddddd-0000-4000-8000-000000000001';
const VENDIDO_COM_CUSTO = CARRO_COM_CUSTO;
const CARRO_CUSTO_ZERO = 'dddddddd-0000-4000-8000-000000000002';
const CARRO_SEM_CUSTO = 'dddddddd-0000-4000-8000-000000000003';
await db.exec(`
  insert into public.cars (id, user_id, brand, model, year, price, status, sold_price, sold_at,
                           purchase_price, purchase_notes) values
    ('${CARRO_COM_CUSTO}', '${A}', 'VW', 'Gol', 2018, 62000, 'sold', 60000, now(), 48000, 'comprado do vizinho'),
    ('${CARRO_CUSTO_ZERO}', '${A}', 'GM', 'Onix', 2019, 50000, 'available', null, null, 0, ''),
    ('${CARRO_SEM_CUSTO}', '${A}', 'Ford', 'Ka', 2017, 40000, 'available', null, null, null, null);
  insert into public.company_settings (user_id) values ('${A}');
`);
// Na produção a 142 chegou antes da 141.
await db.exec(trecho(m142, '-- ── 1. Quem comprou', '-- ── 3. O painel'));
await db.exec(ligarVendaDa142);
await db.exec(m141);
await db.exec(m141);
await db.exec(m143);
await db.exec(m143);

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
  assert.deepEqual(p, ['carros_custo', 'financeiro_acesso', 'financeiro_sessoes'].map((tablename) =>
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

// ── 141: o valor de compra ──────────────────────────────────────────────────
await definir(A, '048213'); // fecha as sessões que sobraram da 140

const custoDe = (id) => um(`select valor::float8 valor, observacoes from public.carros_custo where car_id = $1`, [id]);
const carro = (id) => um(`select * from public.cars where id = $1`, [id]);
const abrir = () => chamar(A, S1, `financeiro_abrir('048213')`);
const trancar = () => sessao(A, S1, () => q(`select public.financeiro_trancar()`));
// Cadastra como o navegador: só os campos informados.
const cadastrar = (uid, sid, extra = {}) => sessao(uid, sid, () => {
  const c = { user_id: uid, brand: 'Fiat', model: 'Argo', year: 2020, price: 70000, status: 'available', ...extra };
  const k = Object.keys(c);
  return um(`insert into public.cars (${k}) values (${k.map((_, i) => `$${i + 1}`)}) returning *`, Object.values(c));
});
const editar = (uid, sid, id, campo, valor) =>
  sessao(uid, sid, () => q(`update public.cars set ${campo} = $2 where id = $1`, [id, valor]));
const lancamentos = (ref) => q(
  `select user_id, car_id, tipo, categoria, valor::float8 valor, descricao, data::text data, origem, ref
     from public.financial_entries where ref = $1`, [ref]);

await caso('cópia: todo custo maior que zero foi guardado e saiu de cars', async () => {
  assert.deepEqual(await um(`select count(*)::int n, sum(valor)::int total from public.carros_custo where valor > 0`), { n: 1, total: 48000 });
  assert.equal((await um(`select count(*)::int n from public.cars where purchase_price is not null or purchase_notes is not null`)).n, 0);
  assert.equal((await um(`select custo_informado c from public.cars where id = $1`, [CARRO_COM_CUSTO])).c, true);
});

await caso('cópia: observação guardada; custo zero e sem custo não criam linha', async () => {
  assert.deepEqual(await custoDe(CARRO_COM_CUSTO), { valor: 48000, observacoes: 'comprado do vizinho' });
  for (const id of [CARRO_CUSTO_ZERO, CARRO_SEM_CUSTO]) {
    assert.equal(await custoDe(id), undefined);
    assert.equal((await carro(id)).custo_informado, false);
  }
});

await caso('equipe trancada: cadastra com custo, não vê de volta', async () => {
  await sessao(A, S1, async () => {
    const c = await um(`insert into public.cars (user_id, brand, model, year, price, purchase_price, status)
                        values ($1,'Fiat','Uno',2015,30000,22000,'available') returning *`, [A]);
    assert.equal(c.purchase_price, null);
    assert.equal(c.custo_informado, true);
    assert.equal((await q(`select * from public.carros_custo`)).length, 0);
  });
  assert.equal(Number((await um(`select valor from public.carros_custo order by atualizado_em desc limit 1`)).valor), 22000);
});

await caso('equipe trancada não troca nem apaga custo existente', async () => {
  await sessao(A, S1, () => q(`update public.cars set purchase_price = 1, custo_informado = false where id = $1`, [CARRO_COM_CUSTO]));
  await sessao(A, S1, () => q(`update public.cars set purchase_price = 0 where id = $1`, [CARRO_COM_CUSTO]));
  assert.equal(Number((await um(`select valor from public.carros_custo where car_id = $1`, [CARRO_COM_CUSTO])).valor), 48000);
  assert.equal((await um(`select custo_informado c from public.cars where id = $1`, [CARRO_COM_CUSTO])).c, true);
});

await caso('views: trancada não mostra lucro; aberta mostra', async () => {
  const ler = () => um(`select purchase_price, margem from public.carro_desempenho where car_id = $1`, [VENDIDO_COM_CUSTO]);
  assert.deepEqual(await sessao(A, S1, ler), { purchase_price: null, margem: null });
  await sessao(A, S1, () => q(`select public.financeiro_abrir('048213')`));
  assert.equal(Number((await sessao(A, S1, ler)).margem), 12000); // vendido por 60000, custo 48000
  await trancar();
});

await caso('trancada: nulo não muda; primeiro valor é guardado depois; o cliente não escreve custo_informado', async () => {
  const c = await cadastrar(A, S1, { custo_informado: true });
  assert.equal(c.custo_informado, false);
  await editar(A, S1, c.id, 'purchase_price', 0);
  assert.equal(await custoDe(c.id), undefined);
  await editar(A, S1, c.id, 'purchase_price', 31000);
  await editar(A, S1, c.id, 'purchase_price', null);
  await editar(A, S1, c.id, 'custo_informado', false);
  assert.equal((await custoDe(c.id)).valor, 31000);
  assert.equal((await carro(c.id)).custo_informado, true);
});

await caso('aberta: troca e apaga', async () => {
  await abrir();
  const c = await cadastrar(A, S1, { purchase_price: 40000 });
  await editar(A, S1, c.id, 'purchase_price', 50000);
  assert.equal((await custoDe(c.id)).valor, 50000);
  await editar(A, S1, c.id, 'purchase_price', null);
  assert.equal((await custoDe(c.id)).valor, 50000, 'nulo não muda');
  await editar(A, S1, c.id, 'purchase_price', 0);
  assert.equal((await custoDe(c.id)).valor, null);
  assert.equal((await carro(c.id)).custo_informado, false);
  await trancar();
});

await caso('observação trancada acrescenta', async () => {
  const c = await cadastrar(A, S1, { purchase_notes: '' });
  assert.equal(await custoDe(c.id), undefined);
  await editar(A, S1, c.id, 'purchase_notes', 'A');
  await editar(A, S1, c.id, 'purchase_notes', null);
  await editar(A, S1, c.id, 'purchase_notes', '');
  await editar(A, S1, c.id, 'purchase_notes', 'B');
  assert.equal((await custoDe(c.id)).observacoes, 'A\nB');
  assert.equal((await carro(c.id)).purchase_notes, null);
});

await caso('observação aberta: troca e apaga', async () => {
  await abrir();
  const c = await cadastrar(A, S1, { purchase_price: 10000, purchase_notes: 'A' });
  await editar(A, S1, c.id, 'purchase_notes', 'B');
  assert.equal((await custoDe(c.id)).observacoes, 'B');
  await editar(A, S1, c.id, 'purchase_notes', null);
  assert.equal((await custoDe(c.id)).observacoes, 'B', 'nulo não muda');
  await editar(A, S1, c.id, 'purchase_notes', '');
  assert.deepEqual(await custoDe(c.id), { valor: 10000, observacoes: null });
  await trancar();
});

await caso('loja sem senha: troca e apaga como hoje, e lê o custo', async () => {
  const c = await cadastrar(B, SB, { purchase_price: 15000, purchase_notes: 'x' });
  await editar(B, SB, c.id, 'purchase_price', 16000);
  await editar(B, SB, c.id, 'purchase_notes', 'y');
  await sessao(B, SB, async () => assert.deepEqual(
    await q(`select car_id, valor::int valor, observacoes from public.carros_custo`),
    [{ car_id: c.id, valor: 16000, observacoes: 'y' }]));
  await editar(B, SB, c.id, 'purchase_price', 0);
  await editar(B, SB, c.id, 'purchase_notes', '');
  assert.deepEqual(await custoDe(c.id), { valor: null, observacoes: null });
});

await caso('outra loja não mexe no custo repetindo o id do carro', async () => {
  // O gatilho de before insert roda mesmo quando o insert acaba em "do nothing".
  for (const id of [CARRO_COM_CUSTO, CARRO_SEM_CUSTO])
    await sessao(B, SB, () => q(
      `insert into public.cars (id, user_id, brand, year, price, purchase_price, purchase_notes)
       values ($1, $2, 'X', 2000, 1, 1, 'invasor') on conflict (id) do nothing`, [id, B]));
  assert.deepEqual(await custoDe(CARRO_COM_CUSTO), { valor: 48000, observacoes: 'comprado do vizinho' });
  assert.equal(await custoDe(CARRO_SEM_CUSTO), undefined);
});

await caso('venda pela equipe trancada lança no caixa uma vez', async () => {
  const c = await cadastrar(A, S1);
  const vender = () => sessao(A, S1, () => q(
    `update public.cars set status = 'sold', sold_price = 65000, sold_at = '2026-05-10T23:30:00-03:00' where id = $1`, [c.id]));
  await vender();
  await editar(A, S1, c.id, 'status', 'available');
  await vender();
  assert.deepEqual(await lancamentos(`venda:${c.id}`), [{
    user_id: A, car_id: c.id, tipo: 'receita', categoria: 'Venda de veículos', valor: 65000,
    descricao: 'Fiat Argo', data: '2026-05-11', origem: 'automatico', ref: `venda:${c.id}`,
  }]);
});

await caso('venda sem preço não lança', async () => {
  const c = await cadastrar(A, S1);
  await editar(A, S1, c.id, 'status', 'sold');
  assert.equal((await lancamentos(`venda:${c.id}`)).length, 0);
});

await caso('falha no caixa não derruba a venda', async () => {
  const c = await cadastrar(A, S1);
  await db.exec(`alter table public.financial_entries add constraint quebra check (false) not valid`);
  try {
    await sessao(A, S1, () => q(`update public.cars set status = 'sold', sold_price = 10 where id = $1`, [c.id]));
  } finally {
    await db.exec(`alter table public.financial_entries drop constraint quebra`);
  }
  assert.equal((await carro(c.id)).status, 'sold');
  assert.equal((await lancamentos(`venda:${c.id}`)).length, 0);
});

await caso('cadastro com custo lança a compra', async () => {
  const c = await cadastrar(A, S1, { purchase_price: 33000 });
  const [l, ...resto] = await lancamentos(`compra:${c.id}`);
  assert.equal(resto.length, 0);
  const { data, ...semData } = l;
  assert.deepEqual(semData, {
    user_id: A, car_id: c.id, tipo: 'despesa', categoria: 'Compra de veículos', valor: 33000,
    descricao: 'Fiat Argo', origem: 'automatico', ref: `compra:${c.id}`,
  });
  // Informar o custo depois, por edição ou venda, não lança: a compra é antiga.
  const d = await cadastrar(A, S1);
  await editar(A, S1, d.id, 'purchase_price', 20000);
  await sessao(A, S1, () => q(
    `update public.cars set status = 'sold', sold_price = 30000, purchase_price = 20000 where id = $1`, [d.id]));
  assert.equal((await lancamentos(`compra:${d.id}`)).length, 0);
});

await caso('troca pela equipe trancada', async () => {
  const c = await cadastrar(A, S1);
  await sessao(A, S1, () => q(
    `update public.cars set status = 'sold', sold_price = 70000,
            trade_in_plate = 'ABC1D23', trade_in_value = 18000 where id = $1`, [c.id]));
  const t = await um(`select * from public.cars where origem_troca_de = $1`, [c.id]);
  assert.equal(t.custo_informado, true);
  assert.equal(t.purchase_price, null);
  assert.equal((await custoDe(t.id)).valor, 18000);
  assert.equal((await lancamentos(`compra:${t.id}`)).length, 0);
});

await caso('anuncio_desempenho', async () => {
  const L = 'eeeeeeee-0000-4000-8000-000000000001';
  await db.exec(`
    insert into public.leads (id, user_id, status, sold_car_id) values ('${L}', '${A}', 'vendido', '${CARRO_COM_CUSTO}');
    insert into public.ad_referrals (user_id, source_id, lead_id) values ('${A}', 'ad1', '${L}')`);
  const ler = async () => {
    const r = await um(`select vendas, faturamento, vendas_com_custo, lucro from public.anuncio_desempenho where source_id = 'ad1'`);
    return Object.values(r).map(Number);
  };
  assert.deepEqual(await sessao(A, S1, ler), [1, 60000, 0, 0]);
  await abrir();
  assert.deepEqual(await sessao(A, S1, ler), [1, 60000, 1, 12000]);
  await trancar();
});

await caso('vendas_prontas_para_nf diz que há custo sem mostrar o valor', async () => {
  const ler = () => um(`select tem_preco_compra t from public.vendas_prontas_para_nf where car_id = $1`, [CARRO_COM_CUSTO]);
  assert.equal((await sessao(A, S1, ler)).t, true);
});

await caso('views continuam com security_invoker', async () => {
  const v = ['anuncio_desempenho', 'carro_desempenho', 'vendas_prontas_para_nf'];
  for (const nome of v) {
    const r = await um(`select reloptions::text o,
        has_table_privilege('anon', oid, 'select') anon,
        has_table_privilege('authenticated', oid, 'select') auth
      from pg_class where oid = $1::regclass`, [`public.${nome}`]);
    assert.match(r.o, /security_invoker/, nome);
    assert.deepEqual([r.anon, r.auth], [false, true], nome);
  }
  await sessao(B, SB, async () => {
    for (const nome of ['carro_desempenho', 'vendas_prontas_para_nf', 'anuncio_desempenho', 'carros_custo'])
      assert.equal((await q(`select * from public.${nome} where user_id = $1`, [A])).length, 0, nome);
  });
});

await caso('excluir o carro apaga o custo', async () => {
  const c = await cadastrar(A, S1, { purchase_price: 9000 });
  await sessao(A, S1, () => q(`delete from public.cars where id = $1`, [c.id]));
  assert.equal(await custoDe(c.id), undefined);
});

await caso('authenticated não grava em carros_custo', async () => {
  await abrir();
  await sessao(A, S1, async () => {
    for (const sql of [`insert into public.carros_custo (car_id, user_id) values ('${CARRO_SEM_CUSTO}', '${A}')`,
                       'update public.carros_custo set valor = 1', 'delete from public.carros_custo'])
      await assert.rejects(db.query(sql), /permission denied/, sql);
    for (const f of ['cars_guarda_custo', 'cars_lanca_no_caixa'])
      assert.equal((await um(`select has_function_privilege('public.${f}()', 'execute') p`)).p, false, f);
  });
  await como('anon', { role: 'anon' }, () =>
    assert.rejects(db.query('select * from public.carros_custo'), /permission denied/));
  await servidor(async () => assert.ok((await q('select * from public.carros_custo')).length > 0));
  await trancar();
});

await caso('carros_custo tem RLS e as duas trancas', async () => {
  assert.equal((await um(`select relrowsecurity r from pg_class where oid = 'public.carros_custo'::regclass`)).r, true);
  const p = await q(`select policyname, permissive, cmd from pg_policies where tablename = 'carros_custo' order by 1`);
  assert.deepEqual(p.map((x) => `${x.policyname} ${x.permissive} ${x.cmd}`),
    ['carros_custo_da_loja PERMISSIVE SELECT', 'exige_2fa RESTRICTIVE ALL', 'exige_financeiro RESTRICTIVE ALL']);
});

await caso('a cópia para, sem mostrar valores, se o guardado não bate', async () => {
  await db.exec(`alter table public.cars disable trigger trg_cars_guarda_custo`);
  try {
    await db.query(`update public.cars set purchase_price = 98765 where id = $1`, [CARRO_COM_CUSTO]);
    await assert.rejects(db.exec(m141), (e) => {
      assert.match(e.message, /1 carro/);
      assert.ok(!/98765|48000/.test(`${e.message} ${e.detail ?? ''}`));
      return true;
    });
    await db.exec('rollback');
    assert.equal(Number((await carro(CARRO_COM_CUSTO)).purchase_price), 98765, 'o valor não pode sumir');
    assert.equal((await custoDe(CARRO_COM_CUSTO)).valor, 48000);
  } finally {
    await db.query(`update public.cars set purchase_price = null where id = $1`, [CARRO_COM_CUSTO]);
    await db.exec(`alter table public.cars enable trigger trg_cars_guarda_custo`);
  }
});

await caso('erro do banco não mostra valor nem observação', async () => {
  // O gatilho roda antes da RLS e como dono da tabela: um erro dentro dele
  // imprime a linha inteira, para quem chamou e para o log.
  const doVizinho = await cadastrar(B, SB, { purchase_price: 77123, purchase_notes: 'segredo de B' });
  const outroDeA = await cadastrar(A, S1, { purchase_price: 66321, purchase_notes: 'segredo de A' });
  assert.equal(await liberado(A, S1), false);
  const tudo = () => q(`select * from public.carros_custo order by car_id`);
  const antes = await tudo();
  const semLoja = `update public.cars set user_id = null, purchase_notes = 'digitado' where id = $1`;
  const trocaId = `update public.cars set id = $2, user_id = null, purchase_notes = 'digitado' where id = $1`;
  const tentativas = {
    'sem loja, carro com custo': [semLoja, [CARRO_COM_CUSTO]],
    'sem loja, valor digitado': [
      `update public.cars set user_id = null, purchase_price = 54987 where id = $1`, [CARRO_SEM_CUSTO]],
    'id de outro carro da loja': [trocaId, [CARRO_COM_CUSTO, outroDeA.id]],
    'id de carro de outra loja': [trocaId, [CARRO_COM_CUSTO, doVizinho.id]],
    'insert sem loja': [
      `insert into public.cars (user_id, brand, year, price, purchase_price, purchase_notes)
       values (null, 'X', 2000, 1, 54987, 'digitado')`, []],
  };
  const vazou = [];
  for (const [nome, [sql, params]] of Object.entries(tentativas)) {
    let erro;
    try { await sessao(A, S1, () => db.query(sql, params)); } catch (e) { erro = e; }
    assert.ok(erro, `${nome}: a gravação tinha de falhar`);
    const texto = [erro.message, erro.detail, erro.hint, erro.where].join('\n');
    if (/48000|comprado do vizinho|77123|66321|segredo|54987|digitado/.test(texto)) vazou.push(nome);
    assert.deepEqual(await tudo(), antes, `${nome}: carros_custo mudou`);
  }
  assert.deepEqual(vazou, []);
});

// ── A base de cálculo da nota ───────────────────────────────────────────────
const BASE_TRANCADA = 'Para mudar como a base de cálculo é apurada, abra o Financeiro com a senha.';
const baseDe = async (uid) => (await um(`select nf_base_modo b from public.company_settings where user_id = $1`, [uid])).b;
const mudarBase = (valor) => q(`update public.company_settings set nf_base_modo = $1 returning nf_base_modo`, [valor]);

await caso('base da nota trancada: não troca, nem apagando e recriando a linha', async () => {
  await servidor(() => q(`update public.company_settings set nf_base_modo = 'reducao' where user_id = $1`, [A]));
  assert.equal(await liberado(A, S1), false);
  await sessao(A, S1, async () => {
    for (const valor of ['margem', null])
      await assert.rejects(mudarBase(valor), { message: BASE_TRANCADA }, `${valor}`);
    await db.exec('begin');
    try {
      await q(`delete from public.company_settings`);
      await db.exec('savepoint antes');
      await assert.rejects(q(`insert into public.company_settings (user_id, nf_base_modo) values ($1, 'margem')`, [A]),
        { message: BASE_TRANCADA });
      await db.exec('rollback to antes');
      // Sem a opção a linha volta a nascer, mas a troca continua barrada.
      await q(`insert into public.company_settings (user_id) values ($1)`, [A]);
      await assert.rejects(mudarBase('margem'), { message: BASE_TRANCADA });
    } finally { await db.exec('rollback'); }
  });
  assert.equal(await baseDe(A), 'reducao');
});

await caso('base da nota trancada: o resto da tela salva, com ou sem a mesma opção junto', async () => {
  await sessao(A, S1, async () => {
    await q(`update public.company_settings set nf_ncm = '87032310', nf_cfop = '5102'`);
    await q(`update public.company_settings set nf_cst = '20', nf_base_modo = 'reducao'`);
  });
  assert.deepEqual(await um(`select nf_ncm, nf_cfop, nf_cst, nf_base_modo from public.company_settings where user_id = $1`, [A]),
    { nf_ncm: '87032310', nf_cfop: '5102', nf_cst: '20', nf_base_modo: 'reducao' });
});

await caso('base da nota: muda com o Financeiro aberto, na loja sem senha e pelo servidor', async () => {
  await abrir();
  assert.equal((await sessao(A, S1, () => mudarBase('margem')))[0].nf_base_modo, 'margem');
  await trancar();
  await sessao(B, SB, async () => {
    await q(`insert into public.company_settings (user_id, nf_base_modo) values ($1, 'integral')`, [B]);
    assert.equal((await mudarBase('margem'))[0].nf_base_modo, 'margem');
  });
  await servidor(() => q(`update public.company_settings set nf_base_modo = 'reducao'`));
  assert.deepEqual([await baseDe(A), await baseDe(B)], ['reducao', 'reducao']);
  assert.equal((await sessao(A, S1, () =>
    um(`select has_function_privilege('public.company_settings_guarda_base()', 'execute') p`))).p, false);
});

// ── Ligar a venda ao cliente (tela de Anúncios) ─────────────────────────────
const ligarVenda = (uid, sid, carId, leadId, custo) =>
  sessao(uid, sid, () => q(`select public.ligar_venda($1, $2, $3)`, [carId, leadId, custo]));
const vendido = (uid, sid, extra = {}) =>
  cadastrar(uid, sid, { status: 'sold', sold_price: 60000, sold_at: '2026-12-10T00:00:00Z', ...extra });

await caso('ligar a venda preenche o custo que falta e nunca troca o guardado', async () => {
  // Trancada, aberta e loja sem senha: a mesma regra nas três.
  const situacoes = {
    trancada: [A, S1, trancar, false],
    aberta: [A, S1, abrir, true],
    'loja sem senha': [B, SB, () => {}, true],
  };
  for (const [nome, [uid, sid, preparar, esperado]] of Object.entries(situacoes)) {
    await preparar();
    assert.equal(await liberado(uid, sid), esperado, nome);
    const semCusto = await vendido(uid, sid, { purchase_price: null });
    const comCusto = await vendido(uid, sid, { purchase_price: 48000, purchase_notes: 'nota' });

    await ligarVenda(uid, sid, semCusto.id, null, 41000);
    assert.equal((await custoDe(semCusto.id)).valor, 41000, `${nome}: preenche`);
    assert.equal((await carro(semCusto.id)).custo_informado, true, nome);

    await ligarVenda(uid, sid, comCusto.id, null, 1);
    assert.deepEqual(await custoDe(comCusto.id), { valor: 48000, observacoes: 'nota' }, `${nome}: não troca`);
    // Sem custo digitado, o guardado também fica.
    await ligarVenda(uid, sid, comCusto.id, null, null);
    assert.deepEqual(await custoDe(comCusto.id), { valor: 48000, observacoes: 'nota' }, `${nome}: não apaga`);

    const c = await carro(comCusto.id);
    assert.deepEqual([c.purchase_price, c.purchase_notes, c.comprador_sem_cadastro], [null, null, true], nome);
  }
  await trancar();
});

await caso('ligar a venda marca o cliente, e não alcança carro nem cliente de outra loja', async () => {
  const meu = await vendido(A, S1, { purchase_price: null });
  const [cliente] = await sessao(A, S1, () =>
    q(`insert into public.leads (id, user_id, phone, status) values (gen_random_uuid(), $1, '11999990000', 'novo') returning id`, [A]));
  const [alheio] = await sessao(B, SB, () =>
    q(`insert into public.leads (id, user_id, phone, status) values (gen_random_uuid(), $1, '11999990001', 'novo') returning id`, [B]));

  await assert.rejects(ligarVenda(B, SB, meu.id, null, 41000), { message: 'Venda não encontrada.' });
  await assert.rejects(ligarVenda(A, S1, meu.id, alheio.id, 41000), { message: 'Cliente não encontrado.' });
  assert.equal((await carro(meu.id)).custo_informado, false);

  await ligarVenda(A, S1, meu.id, cliente.id, 41000);
  const lead = await um(`select status, sold_car_id, qualificado_por from public.leads where id = $1`, [cliente.id]);
  assert.deepEqual(lead, { status: 'vendido', sold_car_id: meu.id, qualificado_por: 'venda' });
  const p = await um(`select has_function_privilege('anon', 'public.ligar_venda(uuid,uuid,numeric)', 'execute') anon,
    has_function_privilege('authenticated', 'public.ligar_venda(uuid,uuid,numeric)', 'execute') loja`);
  assert.deepEqual(p, { anon: false, loja: true });
});

await caso('voltar atrás como está escrito na 141, e aplicar a 141 de novo', async () => {
  // O SQL sai dos próprios arquivos: se o comentário mudar, é o novo que roda.
  const volta = trecho(m141, '-- ── Para voltar atrás').split('\n')
    .filter((l) => l.startsWith('--   ')).map((l) => l.slice(5)).join('\n');
  const [antes, depois, ...resto] = volta.split(/^-- Aqui, rodar de novo:(?:.*\n--)*.*\n/m);
  assert.match(antes, /^begin;/);
  assert.equal(depois?.trim(), 'commit;');
  assert.equal(resto.length, 0);
  const viewsAntigas = [
    trecho(ler('139_funil_qualificado.sql'), '-- ── 7. Relatório por anúncio', '\ncommit;'),
    trecho(ler('112_nf_campos_fiscais.sql'), '-- ── Quem está pronto para emitir'),
    trecho(ler('131_fechar_portas_abertas.sql'), '-- ── 3. vendas_prontas_para_nf', '-- ── 4.'),
    ligarVendaDa142,
  ];

  const guardado = () => um(`select count(valor)::int custos, sum(valor)::float8 total,
    count(observacoes)::int notas from public.carros_custo`);
  const emCars = () => um(`select count(purchase_price)::int custos, sum(purchase_price)::float8 total,
    count(purchase_notes)::int notas from public.cars`);
  const original = await guardado();
  assert.ok(original.custos > 1 && original.notas > 1, 'sem custo guardado este teste não prova nada');

  await db.exec([antes, ...viewsAntigas, depois].join('\n'));

  assert.deepEqual(await emCars(), original);
  assert.equal((await um(`select to_regclass('public.carros_custo') t`)).t, null);
  // Uma aba aberta desde antes manda o carro inteiro, com a coluna junto.
  await editar(A, S1, CARRO_COM_CUSTO, 'custo_informado', true);
  // As views antigas leem o custo de `cars`, e cada loja só vê o que é dela.
  await sessao(A, S1, async () => {
    assert.equal(Number((await um(`select margem from public.carro_desempenho where car_id = $1`, [CARRO_COM_CUSTO])).margem), 12000);
    assert.equal((await um(`select tem_preco_compra t from public.vendas_prontas_para_nf where car_id = $1`, [CARRO_COM_CUSTO])).t, true);
  });
  await sessao(B, SB, async () => {
    for (const v of ['anuncio_desempenho', 'carro_desempenho', 'vendas_prontas_para_nf'])
      assert.equal((await q(`select 1 from public.${v} where user_id = $1`, [A])).length, 0, v);
  });

  // A trava da base de cálculo sai junto.
  assert.equal((await sessao(A, S1, () => mudarBase('integral')))[0].nf_base_modo, 'integral');
  assert.equal((await um(`select count(*)::int n from pg_proc where pronamespace = 'public'::regnamespace
    and proname in ('cars_guarda_custo', 'cars_lanca_no_caixa', 'company_settings_guarda_base')`)).n, 0);

  // Enquanto está sem a 141: um carro fica com a marca velha, sem custo, e outro
  // nasce com custo.
  const semMais = await cadastrar(A, S1, { purchase_price: null, custo_informado: true });
  const novo = await cadastrar(A, S1, { purchase_price: 1000 });
  assert.equal(Number(novo.purchase_price), 1000);

  await db.exec(m141);
  await db.exec(m141);
  assert.deepEqual(await guardado(), { ...original, custos: original.custos + 1, total: original.total + 1000 });
  assert.deepEqual(await emCars(), { custos: 0, total: null, notas: 0 });
  assert.equal((await carro(semMais.id)).custo_informado, false);
  assert.equal((await um(`select count(*)::int n from public.cars c where c.custo_informado is distinct from
    exists (select 1 from public.carros_custo cc where cc.car_id = c.id and cc.valor > 0)`)).n, 0);
  // E as trancas voltaram junto.
  await sessao(A, S1, async () => {
    assert.equal((await q('select * from public.carros_custo')).length, 0);
    await assert.rejects(mudarBase('margem'), { message: BASE_TRANCADA });
  });
});

await caso('carros_custo tem índice por loja', async () => {
  assert.equal((await q(`select 1 from pg_indexes where tablename = 'carros_custo' and indexdef like '%(user_id)'`)).length, 1);
});

console.log(`\n${ok} casos ok${process.exitCode ? ' — COM FALHAS' : ''}`);
