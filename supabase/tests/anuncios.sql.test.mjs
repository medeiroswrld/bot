// Testa a migration 142 (painel de anúncios) num Postgres local, dentro do Node:
//
//   node supabase/tests/anuncios.sql.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const migration = readFileSync(new URL('../migrations/142_anuncios_painel.sql', import.meta.url), 'utf8');
const db = new PGlite();

await db.exec(`
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('app.uid', true), '')::uuid $$;
  grant usage on schema auth to authenticated, anon;
  create function public.chave_telefone(p text) returns text language sql immutable set search_path = '' as
    $$ select case when length(t.d) >= 10 then right(t.d, 8) end
         from (select regexp_replace(coalesce(p, ''), '\\D', '', 'g') as d) t $$;

  create table cars (id uuid primary key, user_id uuid not null, model text, status text not null default 'available',
    sold_price numeric, sold_at timestamptz, purchase_price numeric);
  create table leads (id uuid primary key, user_id uuid not null, phone text, status text not null default 'novo',
    qualificado_em timestamptz, qualificado_por text, sold_car_id uuid references cars(id), sold_at timestamptz, updated_at timestamptz default now());
  create table appointments (id uuid primary key default gen_random_uuid(), user_id uuid not null, customer_phone text,
    status text not null default 'scheduled', created_at timestamptz default now());
  create table ad_referrals (id uuid primary key default gen_random_uuid(), user_id uuid not null, lead_id uuid,
    ctwa_clid text, source_id text, source_type text, headline text, created_at timestamptz not null);
  create table ad_insights (id uuid primary key default gen_random_uuid(), user_id uuid not null, ad_id text not null,
    dia date not null, ad_name text, campaign_name text, spend numeric not null default 0,
    impressions bigint not null default 0, clicks bigint not null default 0, atualizado_em timestamptz not null default now());

  grant select, insert, update, delete on all tables in schema public to authenticated;
`);
for (const t of ['cars', 'leads', 'appointments', 'ad_referrals', 'ad_insights']) {
  await db.exec(`alter table ${t} enable row level security;
    create policy dono on ${t} for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());`);
}

const u = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const [LOJA, OUTRA, VAZIA] = [u(1), u(2), u(3)];

await db.exec(`
  insert into auth.users values ('${LOJA}'), ('${OUTRA}'), ('${VAZIA}');
  insert into cars (id, user_id, model, status, sold_price, sold_at, purchase_price) values
    ('${u(11)}', '${LOJA}', 'Gol',  'sold', 50000, '2026-12-20T00:00Z', 42000),
    ('${u(12)}', '${LOJA}', 'HB20', 'sold', 60000, '2026-12-22T00:00Z', null),
    ('${u(13)}', '${LOJA}', 'Onix', 'sold', 70000, '2026-06-01T00:00Z', null),
    ('${u(14)}', '${LOJA}', 'Kwid', 'available', null, null, null),
    ('${u(15)}', '${LOJA}', 'Argo', 'sold', 55000, '2026-12-23T00:00Z', 47000),
    ('${u(21)}', '${OUTRA}', 'Polo', 'sold', 80000, '2026-12-20T00:00Z', null);
  insert into leads (id, user_id, phone, status, qualificado_em, sold_car_id, sold_at) values
    ('${u(31)}', '${LOJA}', '5500911110001', 'vendido',     '2026-12-12T15:00Z', '${u(11)}', '2026-12-20T00:00Z'),
    ('${u(32)}', '${LOJA}', '5500911110002', 'atendimento', null, null, null),
    ('${u(33)}', '${LOJA}', '5500911110003', 'novo',        null, null, null),
    ('${u(34)}', '${LOJA}', '5500911110004', 'novo',        '2026-12-01T15:00Z', null, null),
    ('${u(35)}', '${LOJA}', '5500911110005', 'novo',        null, null, null),
    ('${u(41)}', '${OUTRA}', '5500911110001', 'novo',       null, null, null);
  insert into ad_insights (user_id, ad_id, dia, ad_name, campaign_name, spend, impressions, clicks) values
    ('${LOJA}', 'a1', '2026-12-10', 'Nome velho', 'Feirão', 100, 1000, 30),
    ('${LOJA}', 'a1', '2026-12-19', 'Vídeo 1',    'Feirão',  50,  500, 10),
    ('${LOJA}', 'a2', '2026-12-19', 'Vídeo 2',    'Entrada', 80,  800, 20),
    ('${OUTRA}', 'a9', '2026-12-19', 'Alheio',    'Alheia', 999, 9999, 99);
  insert into ad_referrals (user_id, lead_id, ctwa_clid, source_id, source_type, headline, created_at) values
    ('${LOJA}', '${u(31)}', 'c1', 'a1', 'ad',   'Título',  '2026-12-10T12:00Z'),
    ('${LOJA}', '${u(31)}', 'c1', 'a1', 'ad',   'Título',  '2026-12-10T13:00Z'),
    ('${LOJA}', '${u(31)}', 'c2', 'a2', 'ad',   'Outro',   '2026-12-19T12:00Z'),
    ('${LOJA}', '${u(32)}', 'c3', 'a1', 'ad',   'Título',  '2026-12-11T01:00Z'),
    ('${LOJA}', '${u(33)}', null, 'p1', 'post', 'Post',    '2026-12-19T12:00Z'),
    ('${LOJA}', '${u(34)}', 'c4', 'a1', 'ad',   'Título',  '2026-12-19T12:00Z'),
    ('${OUTRA}', '${u(41)}', 'c9', 'a9', 'ad',  'Alheio',  '2026-12-19T12:00Z');
  insert into appointments (user_id, customer_phone, status, created_at) values
    ('${LOJA}', '00911110001', 'completed', '2026-12-13T12:00Z'),
    ('${LOJA}', '00911110001', 'scheduled', '2026-12-14T12:00Z'),
    ('${LOJA}', '00911110002', 'cancelled', '2026-12-13T12:00Z'),
    ('${LOJA}', '00911110004', 'scheduled', '2026-12-02T12:00Z');
`);
await db.exec(migration);
await db.exec(migration); // rodar de novo não pode quebrar

let casos = 0;
const caso = async (nome, fn) => { await fn(); casos++; console.log(`ok - ${nome}`); };
const como = async (uid, fn, papel = 'authenticated') => {
  await db.exec(`set app.uid = '${uid}'; set role ${papel};`);
  try { return await fn(); } finally { await db.exec(`reset role; set app.uid = '';`); }
};
const painel = (de, ate, uid = LOJA) => como(uid, async () =>
  (await db.query('select public.anuncios_painel($1, $2) as p', [de, ate])).rows[0].p);
const ad = (p, id) => p.anuncios.find((a) => a.id === id);
const lido = async (tabela, id) => (await db.query(`select * from ${tabela} where id = $1`, [id])).rows[0];
const ligar = (...a) => como(LOJA, () => db.query('select public.ligar_venda($1, $2, $3)', a));

await caso('soma gasto, impressões e cliques só do período e só da loja', async () => {
  const p = await painel('2026-12-15', '2026-12-31');
  assert.equal(p.total.gasto, 130);
  assert.equal(p.total.impressoes, 1300);
  assert.equal(p.total.cliques, 30);
  assert.equal(ad(p, 'a9'), undefined);
});

await caso('pessoa conta uma vez no total e uma vez em cada anúncio', async () => {
  const p = await painel('2026-12-01', '2026-12-31');
  assert.equal(p.total.leads, 4);
  assert.equal(ad(p, 'a1').leads, 3);
  assert.equal(ad(p, 'a2').leads, 1);
});

await caso('lead de publicação aparece no total, mas não entra na conta do custo', async () => {
  const p = await painel('2026-12-01', '2026-12-31');
  assert.equal(p.total.pagos.leads, 3);
  assert.equal(ad(p, 'p1').com_gasto, false);
  assert.equal(ad(p, 'p1').tipo, 'publicacao');
  assert.equal(ad(p, 'p1').nome, 'Post');
});

await caso('o dia do lead é o do Brasil, não o UTC', async () => {
  // O clique de 11/12 01:00 UTC foi às 22:00 do dia 10.
  const p = await painel('2026-12-10', '2026-12-10');
  assert.equal(p.total.leads, 2);
});

await caso('usa o nome mais novo do anúncio', async () => {
  const p = await painel('2026-12-10', '2026-12-10');
  assert.equal(ad(p, 'a1').nome, 'Vídeo 1');
  assert.equal(ad(p, 'a1').campanha, 'Feirão');
});

await caso('visita conta a pessoa, no dia em que marcou, sem cancelada nem anterior ao clique', async () => {
  const p = await painel('2026-12-01', '2026-12-31');
  assert.equal(p.total.visitas, 1);
  assert.equal(ad(p, 'a1').visitas, 1);
  assert.equal((await painel('2026-12-15', '2026-12-31')).total.visitas, 0);
});

await caso('qualificado antes do clique não é do anúncio', async () => {
  const p = await painel('2026-12-01', '2026-12-31');
  assert.equal(p.total.qualificados, 1);
});

await caso('venda é do último anúncio clicado e não dobra o faturamento', async () => {
  const p = await painel('2026-12-01', '2026-12-31');
  assert.equal(p.total.vendas, 1);
  assert.equal(p.total.faturamento, 50000);
  assert.equal(ad(p, 'a2').vendas, 1);
  assert.equal(ad(p, 'a1').vendas, 0);
  assert.deepEqual(p.vendas, [{ car_id: u(11), valor: 50000, com_gasto: true }]);
});

await caso('venda gravada à meia-noite UTC fica no dia certo', async () => {
  assert.equal((await painel('2026-12-20', '2026-12-20')).total.vendas, 1);
  assert.equal((await painel('2026-12-19', '2026-12-19')).total.vendas, 0);
});

await caso('vendas sem cliente: do período, depois do primeiro anúncio', async () => {
  const p = await painel(null, '2026-12-31');
  assert.deepEqual([...p.sem_cliente].sort(), [u(12), u(15)]);
  assert.deepEqual((await painel('2026-12-23', '2026-12-31')).sem_cliente, [u(15)]);
  assert.equal(p.desde, '2026-12-10');
});

await caso('dias trazem gasto e leads', async () => {
  const p = await painel('2026-12-19', '2026-12-19');
  assert.deepEqual(p.dias, [{ dia: '2026-12-19', gasto: 130, leads: 3 }]);
});

await caso('loja sem nada recebe zeros e listas vazias', async () => {
  const p = await painel(null, null, VAZIA);
  assert.equal(p.total.leads, 0);
  assert.equal(p.total.gasto, 0);
  assert.deepEqual([p.anuncios, p.dias, p.vendas, p.sem_cliente], [[], [], [], []]);
});

await caso('visitante sem login não chama nenhuma das duas', async () => {
  await assert.rejects(como('', () => db.query('select public.anuncios_painel(null, null)'), 'anon'), /permission denied/);
  await assert.rejects(como('', () => db.query('select public.ligar_venda($1, null, null)', [u(12)]), 'anon'), /permission denied/);
});

await caso('não liga cliente que já comprou outro carro, e nada muda', async () => {
  await assert.rejects(ligar(u(12), u(31), 50000), /já está ligado a outra venda/);
  assert.equal((await lido('cars', u(12))).purchase_price, null);
  assert.equal((await lido('leads', u(31))).sold_car_id, u(11));
});

await caso('não liga cliente nem carro de outra loja, nem carro à venda', async () => {
  await assert.rejects(ligar(u(12), u(41), null), /Cliente não encontrado/);
  await assert.rejects(ligar(u(21), u(32), null), /Venda não encontrada/);
  await assert.rejects(ligar(u(14), u(32), null), /Venda não encontrada/);
});

await caso('ligar marca o cliente, usa a data da venda e guarda a compra', async () => {
  await ligar(u(12), u(32), 51000);
  const l = await lido('leads', u(32));
  assert.equal(l.status, 'vendido');
  assert.equal(l.sold_car_id, u(12));
  assert.equal(l.sold_at.toISOString(), '2026-12-22T00:00:00.000Z');
  assert.equal(Number((await lido('cars', u(12))).purchase_price), 51000);
  const p = await painel('2026-12-01', '2026-12-31');
  assert.equal(p.total.vendas, 2);
  assert.deepEqual(p.sem_cliente, [u(15)]);
});

await caso('quem comprou qualifica no dia da venda, não no dia em que foi ligado', async () => {
  assert.equal((await lido('leads', u(32))).qualificado_por, 'venda');
  assert.equal((await painel('2026-12-22', '2026-12-22')).total.qualificados, 1);
  assert.equal((await painel('2026-12-23', '2027-12-31')).total.qualificados, 0);
});

await caso('venda já ligada não troca de cliente', async () => {
  await assert.rejects(ligar(u(12), u(35), null), /já está ligada a outro cliente/);
});

await caso('"não era cadastrado" tira da lista e não troca a compra que já existia', async () => {
  await ligar(u(15), null, 1);
  const c = await lido('cars', u(15));
  assert.equal(c.comprador_sem_cadastro, true);
  assert.equal(Number(c.purchase_price), 47000);
  assert.deepEqual((await painel(null, '2026-12-31')).sem_cliente, []);
});

console.log(`\n${casos} casos passaram`);
