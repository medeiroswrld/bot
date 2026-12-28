-- ============================================================================
-- 142 — Painel de anúncios por período, e ligar a venda ao cliente
-- ============================================================================
--
-- A view anuncio_desempenho (139) soma tudo desde o começo. O painel precisa de
-- período, e somar no navegador não serve: o Supabase entrega no máximo 1000
-- linhas por pedido.
--
-- Regras da conta:
--   * cada coisa conta no dia em que aconteceu;
--   * visita, qualificação e venda são do ÚLTIMO anúncio clicado antes delas;
--   * no total a pessoa conta uma vez; na linha de cada anúncio, uma vez em cada.
--
-- Não toca em anuncio_desempenho nem em carro_desempenho, e não lê valor de
-- compra: a 141 muda onde ele mora. Idempotente.
-- ============================================================================

begin;

-- ── 1. Quem comprou sem nunca ter sido cliente cadastrado ───────────────────
--
-- Sem esta resposta guardada, a venda ficaria para sempre na lista de pendentes.
alter table public.cars
  add column if not exists comprador_sem_cadastro boolean not null default false;

comment on column public.cars.comprador_sem_cadastro is
  'A loja informou que o comprador não era cliente cadastrado (ligar_venda, 142).';


-- ── 2. O dia da venda ───────────────────────────────────────────────────────
--
-- A tela de venda grava só a data, que vira meia-noite UTC. No fuso do Brasil
-- isso é a véspera. Com hora de verdade (lead movido no quadro), vale o Brasil.
create or replace function public.dia_da_venda(p_em timestamptz)
returns date
language sql
immutable
set search_path = ''
as $$
  select case when (p_em at time zone 'UTC')::time = time '00:00'
              then (p_em at time zone 'UTC')::date
              else (p_em at time zone 'America/Sao_Paulo')::date end;
$$;

revoke all on function public.dia_da_venda(timestamptz) from public, anon;
grant execute on function public.dia_da_venda(timestamptz) to authenticated;


-- ── 3. O painel ─────────────────────────────────────────────────────────────
create or replace function public.anuncios_painel(p_de date default null, p_ate date default null)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  with lim as (
    select (select auth.uid()) as dono,
           coalesce(p_de, date '2000-01-01') as de,
           coalesce(p_ate, (now() at time zone 'America/Sao_Paulo')::date) as ate
  ),
  gasto as materialized (
    select i.ad_id, i.dia, i.ad_name, i.campaign_name, i.spend, i.impressions, i.clicks, i.atualizado_em
      from public.ad_insights i, lim
     where i.user_id = lim.dono
  ),
  clique as materialized (
    select r.source_id as ad_id, r.lead_id, r.source_type, r.headline, r.created_at as em,
           (r.created_at at time zone 'America/Sao_Paulo')::date as dia
      from public.ad_referrals r, lim
     where r.user_id = lim.dono and r.source_id is not null
  ),
  com_gasto as (select distinct ad_id from gasto),
  inicio as (
    select least((select min(dia) from gasto), (select min(dia) from clique)) as dia
  ),
  cliente as materialized (
    select l.id, l.status, l.qualificado_em, l.sold_car_id, public.chave_telefone(l.phone) as chave,
           coalesce(c.sold_at, l.sold_at, l.updated_at) as vendido_em, c.sold_price
      from lim
      join public.leads l on l.user_id = lim.dono
      left join public.cars c on c.id = l.sold_car_id
     where l.id in (select lead_id from clique)
  ),
  acontecimento as (
    select 'visita' as tipo, c.id as lead_id, a.created_at as em,
           (a.created_at at time zone 'America/Sao_Paulo')::date as dia, null::uuid as car_id, null::numeric as valor
      from lim
      join public.appointments a on a.user_id = lim.dono and a.status is distinct from 'cancelled'
      join cliente c on c.chave = public.chave_telefone(a.customer_phone)
    union all
    select 'qualificado', c.id, c.qualificado_em,
           (c.qualificado_em at time zone 'America/Sao_Paulo')::date, null, null
      from cliente c where c.qualificado_em is not null
    union all
    -- A venda só tem dia, então vale qualquer clique até o fim dele.
    select 'venda', c.id, (public.dia_da_venda(c.vendido_em) + 1)::timestamp at time zone 'America/Sao_Paulo',
           public.dia_da_venda(c.vendido_em), c.sold_car_id, coalesce(c.sold_price, 0)
      from cliente c where c.status = 'vendido'
  ),
  -- Uma linha por coisa que aconteceu no período, já com o anúncio dono dela.
  fato as materialized (
    select 'lead' as tipo, e.ad_id, e.lead_id, e.dia, null::uuid as car_id, null::numeric as valor
      from (select ad_id, lead_id, min(dia) as dia from clique where lead_id is not null group by 1, 2) e, lim
     where e.dia between lim.de and lim.ate
    union all
    select a.tipo, k.ad_id, a.lead_id, a.dia, a.car_id, a.valor
      from acontecimento a
     cross join lim
     cross join lateral (select c.ad_id from clique c
                          where c.lead_id = a.lead_id and c.em <= a.em
                          order by c.em desc limit 1) k
     where a.dia between lim.de and lim.ate
  ),
  gasto_periodo as materialized (
    select g.* from gasto g, lim where g.dia between lim.de and lim.ate
  ),
  gasto_ad as (
    select ad_id, sum(spend) as gasto, sum(impressions) as impressoes, sum(clicks) as cliques
      from gasto_periodo group by ad_id
  ),
  fato_ad as (
    select ad_id,
           count(distinct lead_id) filter (where tipo = 'lead')        as leads,
           count(distinct lead_id) filter (where tipo = 'visita')      as visitas,
           count(distinct lead_id) filter (where tipo = 'qualificado') as qualificados,
           count(*)                filter (where tipo = 'venda')       as vendas,
           coalesce(sum(valor)     filter (where tipo = 'venda'), 0)   as faturamento
      from fato group by ad_id
  ),
  nome as (
    select distinct on (ad_id) ad_id, ad_name, campaign_name from gasto order by ad_id, dia desc
  ),
  titulo as (
    select distinct on (ad_id) ad_id, headline, source_type from clique order by ad_id, em desc
  ),
  anuncio as (
    select ad_id, coalesce(g.gasto, 0) as gasto,
           jsonb_build_object(
             'id', ad_id,
             'nome', coalesce(nullif(n.ad_name, ''), nullif(t.headline, '')),
             'campanha', nullif(n.campaign_name, ''),
             'tipo', case when n.ad_id is null and t.source_type = 'post' then 'publicacao' else 'anuncio' end,
             'com_gasto', n.ad_id is not null,
             'gasto', coalesce(g.gasto, 0), 'impressoes', coalesce(g.impressoes, 0), 'cliques', coalesce(g.cliques, 0),
             'leads', coalesce(f.leads, 0), 'visitas', coalesce(f.visitas, 0),
             'qualificados', coalesce(f.qualificados, 0), 'vendas', coalesce(f.vendas, 0),
             'faturamento', coalesce(f.faturamento, 0)) as linha
      from gasto_ad g
      full join fato_ad f using (ad_id)
      left join nome   n using (ad_id)
      left join titulo t using (ad_id)
  ),
  total_gasto as (
    select coalesce(sum(spend), 0) as gasto, coalesce(sum(impressions), 0) as impressoes,
           coalesce(sum(clicks), 0) as cliques
      from gasto_periodo
  ),
  -- Duas leituras do mesmo resultado: tudo, e só o que veio de anúncio com gasto
  -- importado. O custo divide pela segunda: lead sem gasto conhecido o baratearia.
  total_fato as (
    select p.pago,
           count(distinct lead_id) filter (where tipo = 'lead')        as leads,
           count(distinct lead_id) filter (where tipo = 'visita')      as visitas,
           count(distinct lead_id) filter (where tipo = 'qualificado') as qualificados,
           count(*)                filter (where tipo = 'venda')       as vendas,
           coalesce(sum(valor)     filter (where tipo = 'venda'), 0)   as faturamento
      from (values (false), (true)) p(pago)
      left join fato f on not p.pago or f.ad_id in (select ad_id from com_gasto)
     group by p.pago
  ),
  dia as (
    select dia, sum(gasto) as gasto, sum(leads) as leads
      from (select dia, sum(spend) as gasto, 0 as leads from gasto_periodo group by dia
            union all
            select dia, 0, count(distinct lead_id) from fato where tipo = 'lead' group by dia) d
     group by dia
  )
  select jsonb_build_object(
    'desde', (select dia from inicio),
    'atualizado_em', (select max(atualizado_em) from gasto),
    'total', (select to_jsonb(g) from total_gasto g)
             || (select to_jsonb(f) - 'pago' from total_fato f where not f.pago)
             || jsonb_build_object('pagos', (select to_jsonb(f) - 'pago' from total_fato f where f.pago)),
    'dias', coalesce((select jsonb_agg(to_jsonb(d) order by d.dia) from dia d), '[]'),
    'anuncios', coalesce((select jsonb_agg(a.linha order by a.gasto desc, a.ad_id) from anuncio a), '[]'),
    'vendas', coalesce((select jsonb_agg(jsonb_build_object('car_id', f.car_id, 'valor', f.valor,
                               'com_gasto', f.ad_id in (select ad_id from com_gasto)) order by f.dia, f.car_id)
                          from fato f where f.tipo = 'venda'), '[]'),
    -- Venda anterior ao primeiro anúncio não tem o que ligar.
    'sem_cliente', coalesce((
      select jsonb_agg(c.id order by c.sold_at desc, c.id)
        from public.cars c, lim, inicio
       where c.user_id = lim.dono and c.status = 'sold' and not c.comprador_sem_cadastro
         and public.dia_da_venda(c.sold_at) between greatest(lim.de, inicio.dia) and lim.ate
         and inicio.dia is not null
         and not exists (select 1 from public.leads l
                          where l.user_id = lim.dono and l.sold_car_id = c.id and l.status = 'vendido')), '[]')
  );
$$;

revoke all on function public.anuncios_painel(date, date) from public, anon;
grant execute on function public.anuncios_painel(date, date) to authenticated;

comment on function public.anuncios_painel(date, date) is
  'Tela de Anúncios: gasto e resultado por período. Sem data inicial, desde o começo. Respeita a RLS.';


-- ── 4. Ligar a venda a quem comprou ─────────────────────────────────────────
--
-- Cliente e valor de compra na mesma transação: ou grava os dois, ou nenhum.
-- p_lead_id nulo quer dizer "não era cliente cadastrado". O valor de compra só
-- preenche o que falta; corrigir é na ficha do carro.
create or replace function public.ligar_venda(p_car_id uuid, p_lead_id uuid default null, p_custo numeric default null)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_dono  uuid := auth.uid();
  v_carro record;
  v_lead  record;
begin
  select c.id, coalesce(c.sold_at, now()) as sold_at into v_carro
    from public.cars c
   where c.id = p_car_id and c.user_id = v_dono and c.status = 'sold'
     for update;
  if not found then
    raise exception 'Venda não encontrada.' using errcode = 'P0002';
  end if;

  if exists (select 1 from public.leads l
              where l.user_id = v_dono and l.sold_car_id = p_car_id and l.status = 'vendido'
                and l.id is distinct from p_lead_id) then
    raise exception 'Esta venda já está ligada a outro cliente.' using errcode = '23505';
  end if;

  if p_lead_id is not null then
    select l.status, l.sold_car_id into v_lead
      from public.leads l where l.id = p_lead_id and l.user_id = v_dono for update;
    if not found then
      raise exception 'Cliente não encontrado.' using errcode = 'P0002';
    end if;
    if v_lead.status = 'vendido' and v_lead.sold_car_id is distinct from p_car_id and v_lead.sold_car_id is not null then
      raise exception 'Este cliente já está ligado a outra venda.' using errcode = '23505';
    end if;

    -- Quem comprou qualificou, e foi no dia da venda. Sem dizer a data, o gatilho
    -- da 139 poria "agora": uma venda de um mês atrás contaria como qualificado
    -- de hoje, aqui e na Meta. O fim do dia vem depois de qualquer clique dele.
    update public.leads l
       set status = 'vendido', sold_car_id = p_car_id, sold_at = v_carro.sold_at, updated_at = now(),
           qualificado_por = case when l.qualificado_em is null then 'venda' else l.qualificado_por end,
           qualificado_em  = coalesce(l.qualificado_em, least(now(),
             (public.dia_da_venda(v_carro.sold_at) + 1)::timestamp at time zone 'America/Sao_Paulo' - interval '1 second'))
     where l.id = p_lead_id;
  end if;

  update public.cars c
     set comprador_sem_cadastro = (p_lead_id is null),
         purchase_price = case when p_custo > 0 and coalesce(c.purchase_price, 0) <= 0
                               then p_custo else c.purchase_price end
   where c.id = p_car_id;
end;
$$;

revoke all on function public.ligar_venda(uuid, uuid, numeric) from public, anon;
grant execute on function public.ligar_venda(uuid, uuid, numeric) to authenticated;

comment on function public.ligar_venda(uuid, uuid, numeric) is
  'Liga uma venda já registrada ao cliente que comprou (ou marca que não era cadastrado) e guarda o valor de compra que faltava.';

commit;

-- ── Para voltar atrás ───────────────────────────────────────────────────────
--
--   drop function if exists public.ligar_venda(uuid, uuid, numeric);
--   drop function if exists public.anuncios_painel(date, date);
--   drop function if exists public.dia_da_venda(timestamptz);
--   alter table public.cars drop column if exists comprador_sem_cadastro;
