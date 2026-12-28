-- ============================================================================
-- 139 — Funil com qualificado e agendado, carro de interesse e relatório por carro
-- ============================================================================
--
-- O que faltava para dizer se um anúncio foi BOM, e não só barato:
--
--   qualificado   uma regra só, escrita aqui, que vale para o bot, o vendedor e
--                 a agenda. Antes "qualificado" era qualquer lead em proposta.
--   carro         1 de 572 leads recentes tinha carro. O bot manda a foto do
--                 carro e ninguém anotava qual. Agora fica em lead_carros.
--   perda         "perdido" sem motivo não ensina nada: o banco recusa.
--   eventos       LeadSubmitted quando chega, QualifiedLead quando qualifica.
--
-- A regra (combinada em 27/12/2026): carro definido, pagamento ou troca
-- informado, e visita marcada OU simulação pedida. Cidade e prazo são guardados
-- quando o cliente fala, mas não travam: exigir viraria interrogatório.
--
-- RODAR DEPOIS da 138 e ANTES de publicar o process-conversation e o site.
-- Idempotente. Numa transação só: ou entra inteira, ou não muda nada.
-- ============================================================================

begin;

-- ── 1. Colunas ──────────────────────────────────────────────────────────────
alter table public.leads
  add column if not exists qualificado_em  timestamptz,
  add column if not exists qualificado_por text,
  add column if not exists simulacao_em    timestamptz,
  add column if not exists cidade          text,
  add column if not exists prazo_compra    text,
  add column if not exists motivo_perda    text,
  add column if not exists perdido_em      timestamptz;

comment on column public.leads.qualificado_em is
  'Quando cumpriu a regra de qualificado (lead_cumpre_regra) ou a equipe disse que sim. Não some se o lead for perdido depois.';
comment on column public.leads.qualificado_por is
  'regra | equipe | venda | recusado. "recusado" = a equipe voltou o lead para trás, e a regra não insiste.';

update public.leads set motivo_perda = 'Não informado'
 where status = 'perdido' and nullif(btrim(coalesce(motivo_perda, '')), '') is null;

alter table public.leads drop constraint if exists leads_perdido_tem_motivo;
alter table public.leads add constraint leads_perdido_tem_motivo
  check (status is distinct from 'perdido' or nullif(btrim(coalesce(motivo_perda, '')), '') is not null);


-- ── 2. Carros que o lead quis ver ───────────────────────────────────────────
--
-- `leads.car_id` guarda só o último. O relatório por carro precisa de todos: em
-- média o cliente vê dois antes de decidir.
create table if not exists public.lead_carros (
  lead_id     uuid not null references public.leads(id) on delete cascade,
  car_id      uuid not null references public.cars(id)  on delete cascade,
  user_id     uuid not null references auth.users(id)   on delete cascade,
  primeiro_em timestamptz not null default now(),
  ultimo_em   timestamptz not null default now(),
  primary key (lead_id, car_id)
);
create index if not exists lead_carros_carro_idx on public.lead_carros (user_id, car_id);

comment on table public.lead_carros is
  'Carros por que cada lead se interessou. Preenchida por gatilho quando leads.car_id muda (foto enviada, visita, simulação).';

alter table public.lead_carros enable row level security;

drop policy if exists lead_carros_select_own on public.lead_carros;
create policy lead_carros_select_own on public.lead_carros
  for select to authenticated using ((select auth.uid()) = user_id);

-- Tabela nova precisa da trava de duas etapas (ver a 136).
drop policy if exists exige_2fa on public.lead_carros;
create policy exige_2fa on public.lead_carros
  as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));

revoke all on public.lead_carros from anon, authenticated;
grant select on public.lead_carros to authenticated;


-- ── 3. A regra ──────────────────────────────────────────────────────────────
create or replace function public.funil_ordem(p_status text)
returns int language sql immutable set search_path = '' as $$
  select case p_status
    when 'novo' then 0 when 'atendimento' then 1 when 'qualificado' then 2 when 'agendado' then 3
    when 'proposta' then 4 when 'negociacao' then 5 when 'vendido' then 6 when 'perdido' then 99
    else 0 end;
$$;

create or replace function public.lead_cumpre_regra(l public.leads)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  -- Carro.
  if l.car_id is null and not exists (select 1 from public.lead_carros c where c.lead_id = l.id) then
    return false;
  end if;

  -- Pediu simulação: já disse como paga e já deu o próximo passo.
  if l.simulacao_em is not null then return true; end if;

  -- Pagamento ou troca.
  if nullif(btrim(concat(l.financial_info, l.trade_in_model, l.trade_in_payment_preference, l.trade_in_difference_payment)), '') is null then
    return false;
  end if;

  -- Visita. Cancelada não conta.
  return exists (
    select 1 from public.appointments a
     where a.user_id = l.user_id
       and a.status is distinct from 'cancelled'
       and public.chave_telefone(a.customer_phone) = public.chave_telefone(l.phone)
  );
end;
$$;

-- Lê dados de qualquer loja: só os gatilhos chamam.
revoke all on function public.lead_cumpre_regra(public.leads) from public, anon, authenticated;


-- ── 4. Histórico, antes de ligar os gatilhos ────────────────────────────────
drop trigger if exists trg_capi_do_lead     on public.leads;
drop trigger if exists leads_funil_antes    on public.leads;
drop trigger if exists leads_funil_inseriu  on public.leads;
drop trigger if exists leads_funil_mudou    on public.leads;

-- 4a. Carro: pelo cadastro, pela visita, pela ficha e pela foto que o bot
-- mandou. A mensagem da foto guarda o endereço da imagem, e a imagem é do carro.
insert into public.lead_carros (lead_id, car_id, user_id, primeiro_em, ultimo_em)
select x.lead_id, x.car_id, x.user_id, min(x.em), max(x.em)
  from (
    select l.id as lead_id, l.car_id, l.user_id, l.created_at as em
      from public.leads l where l.car_id is not null
    union all
    select l.id, a.car_id, l.user_id, a.created_at
      from public.appointments a
      join public.leads l on l.user_id = a.user_id
       and public.chave_telefone(l.phone) = public.chave_telefone(a.customer_phone)
     where a.car_id is not null
    union all
    select f.lead_id, f.car_id, f.user_id, f.created_at
      from public.fichas_financiamento f where f.car_id is not null and f.lead_id is not null
    union all
    select l.id, foto.car_id, l.user_id, m.created_at
      from public.messages m
      join public.conversations cv on cv.id = m.conversation_id
      join public.leads l on l.user_id = cv.user_id and l.phone = cv.customer_phone
      join (
        select user_id, car_id, image_url as url from public.car_images where image_url is not null
        union select user_id, id, specs_image_url from public.cars where specs_image_url is not null
        union select user_id, id, video_url       from public.cars where video_url is not null
      ) foto on foto.user_id = cv.user_id
            and foto.url = split_part(regexp_replace(m.content, '^\[[^\]]*\]\s*', ''), E'\n', 1)
     where m.role = 'bot' and m.content ~ '^\[(foto|vídeo|video)\] http'
  ) x
  join public.cars  c on c.id = x.car_id and c.user_id = x.user_id
  join public.leads l on l.id = x.lead_id and l.user_id = x.user_id
 group by 1, 2, 3
on conflict (lead_id, car_id) do nothing;

update public.leads l set car_id = u.car_id
  from (select distinct on (lead_id) lead_id, car_id from public.lead_carros order by lead_id, ultimo_em desc) u
 where l.id = u.lead_id and l.car_id is null;

-- 4b. Simulação já pedida.
update public.leads l set simulacao_em = f.em
  from (select lead_id, min(created_at) as em from public.fichas_financiamento where lead_id is not null group by 1) f
 where l.id = f.lead_id and l.simulacao_em is null;
update public.leads set simulacao_em = updated_at
 where simulacao_em is null and notes like '%--- Dados de Financiamento ---%';

-- 4c. Quem já cumpria a regra, com a data em que passou a cumprir.
with prontos as (
  select l.id, l.status,
         greatest(
           coalesce((select min(c.primeiro_em) from public.lead_carros c where c.lead_id = l.id), l.created_at),
           coalesce(l.simulacao_em, (select min(a.created_at) from public.appointments a
             where a.user_id = l.user_id and a.status is distinct from 'cancelled'
               and public.chave_telefone(a.customer_phone) = public.chave_telefone(l.phone)), l.created_at)
         ) as em
    from public.leads l
   where l.qualificado_em is null and l.qualificado_por is distinct from 'recusado'
     and l.status is distinct from 'perdido'
     and public.lead_cumpre_regra(l)
)
update public.leads l
   set qualificado_em = p.em, qualificado_por = 'regra',
       status = case when public.funil_ordem(l.status) < 2 then 'qualificado' else l.status end
  from prontos p where p.id = l.id;

update public.leads
   set qualificado_em = coalesce(sold_at, updated_at, now()), qualificado_por = 'venda'
 where status = 'vendido' and qualificado_em is null;

-- 4d. Visita ainda por acontecer: a coluna "Agendado" já nasce certa.
update public.leads l set status = 'agendado'
 where public.funil_ordem(l.status) < 3
   and exists (select 1 from public.appointments a
                where a.user_id = l.user_id and a.status in ('scheduled', 'confirmed')
                  and a.appointment_date >= (now() at time zone 'America/Sao_Paulo')::date
                  and public.chave_telefone(a.customer_phone) = public.chave_telefone(l.phone));

-- 4e. Eventos. Os LeadSubmitted que já estão na fila continuam verdadeiros: o
-- lead chegou. Falta o QualifiedLead de quem cumpre a regra.
insert into public.capi_events (user_id, lead_id, ad_referral_id, event_name, event_time)
select l.user_id, l.id, r.id, 'QualifiedLead', l.qualificado_em
  from public.leads l
  join lateral (select r.id from public.ad_referrals r
                 where r.lead_id = l.id and r.ctwa_clid is not null
                 order by r.created_at desc limit 1) r on true
 where l.qualificado_em is not null
on conflict (lead_id, event_name) do nothing;


-- ── 5. Gatilhos do lead ─────────────────────────────────────────────────────
--
-- `amply.funil = auto` marca a mudança que veio de outro gatilho. Sem isso, a
-- visita que o vendedor cria na agenda pareceria ele dizendo "qualificado".
create or replace function public.leads_funil_antes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_equipe boolean := (select auth.uid()) is not null
                      and coalesce(current_setting('amply.funil', true), '') <> 'auto';
  v_mudou  boolean := tg_op = 'INSERT';
begin
  if tg_op = 'UPDATE' then v_mudou := new.status is distinct from old.status; end if;

  if new.status = 'perdido' then
    if v_mudou then new.perdido_em := now(); end if;
  else
    new.perdido_em := null;
    new.motivo_perda := null;
  end if;

  -- A equipe voltou o lead para trás: discorda da regra, e a palavra é dela.
  -- Reabrir um perdido não é discordar: ele continua qualificado.
  if tg_op = 'UPDATE' and v_equipe and v_mudou and old.status is distinct from 'perdido'
     and old.qualificado_em is not null and public.funil_ordem(new.status) < 2 then
    new.qualificado_em := null;
    new.qualificado_por := 'recusado';
    return new;
  end if;

  if new.qualificado_em is not null or new.status = 'perdido' then return new; end if;

  if new.status = 'vendido' then
    new.qualificado_em := now(); new.qualificado_por := 'venda';
  elsif v_equipe and v_mudou and public.funil_ordem(new.status) >= 2 then
    new.qualificado_em := now(); new.qualificado_por := 'equipe';
  elsif new.qualificado_por is distinct from 'recusado' and public.lead_cumpre_regra(new) then
    new.qualificado_em := now(); new.qualificado_por := 'regra';
    if public.funil_ordem(new.status) < 2 then new.status := 'qualificado'; end if;
  end if;
  return new;
end;
$$;

create or replace function public.enfileira_capi_do_lead()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ref_id uuid;
  v_valor  numeric;
begin
  -- Guarda o carro. O de outra loja não entra.
  if new.car_id is not null then
    insert into public.lead_carros (lead_id, car_id, user_id)
    select new.id, c.id, new.user_id from public.cars c where c.id = new.car_id and c.user_id = new.user_id
    on conflict (lead_id, car_id) do update set ultimo_em = now();
  end if;

  -- A equipe desfez a qualificação e o evento ainda não saiu: não sai mais.
  if new.qualificado_em is null then
    delete from public.capi_events
     where lead_id = new.id and event_name = 'QualifiedLead' and status = 'pendente';
    return new;
  end if;

  select r.id into v_ref_id
    from public.ad_referrals r
   where r.lead_id = new.id and r.ctwa_clid is not null
   order by r.created_at desc limit 1;
  if v_ref_id is null then return new; end if;

  insert into public.capi_events (user_id, lead_id, ad_referral_id, event_name, event_time)
  values (new.user_id, new.id, v_ref_id, 'QualifiedLead', new.qualificado_em)
  on conflict (lead_id, event_name) do nothing;

  if new.status = 'vendido' then
    select c.sold_price into v_valor from public.cars c where c.id = new.sold_car_id;
    insert into public.capi_events (user_id, lead_id, ad_referral_id, event_name, event_time, valor)
    values (new.user_id, new.id, v_ref_id, 'Purchase', coalesce(new.sold_at, now()), v_valor)
    on conflict (lead_id, event_name) do nothing;
  end if;
  return new;
end;
$$;

create trigger leads_funil_antes
  before insert or update on public.leads
  for each row execute function public.leads_funil_antes();

create trigger leads_funil_inseriu
  after insert on public.leads
  for each row execute function public.enfileira_capi_do_lead();

-- WHEN e não "update of coluna": quem muda qualificado_em é o gatilho de cima,
-- e "update of" só enxerga o que veio no comando.
create trigger leads_funil_mudou
  after update on public.leads
  for each row
  when (old.qualificado_em is distinct from new.qualificado_em
     or old.car_id         is distinct from new.car_id
     or old.status         is distinct from new.status
     or old.sold_car_id    is distinct from new.sold_car_id
     or old.sold_at        is distinct from new.sold_at)
  execute function public.enfileira_capi_do_lead();


-- ── 6. Visita, simulação e clique mexem no lead ─────────────────────────────
--
-- Funil é acessório: se falhar, a visita, a ficha e a mensagem do cliente são
-- gravadas do mesmo jeito.
create or replace function public.visita_move_funil()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_visita public.appointments;
  v_lead   public.leads;
begin
  if tg_op = 'DELETE' then v_visita := old; else v_visita := new; end if;

  select * into v_lead from public.leads l
   where l.user_id = v_visita.user_id
     and public.chave_telefone(l.phone) = public.chave_telefone(v_visita.customer_phone)
   order by l.created_at desc limit 1;
  if v_lead.id is null then return null; end if;

  perform set_config('amply.funil', 'auto', true);
  if tg_op = 'DELETE' or v_visita.status = 'cancelled' then
    if v_lead.status = 'agendado' and not exists (
         select 1 from public.appointments a
          where a.user_id = v_visita.user_id and a.id <> v_visita.id and a.status in ('scheduled', 'confirmed')
            and a.appointment_date >= (now() at time zone 'America/Sao_Paulo')::date
            and public.chave_telefone(a.customer_phone) = public.chave_telefone(v_visita.customer_phone)) then
      update public.leads
         set status = case when v_lead.qualificado_em is not null then 'qualificado' else 'atendimento' end
       where id = v_lead.id;
    end if;
  else
    update public.leads
       set car_id = coalesce((select c.id from public.cars c where c.id = v_visita.car_id and c.user_id = v_visita.user_id), car_id),
           -- "Realizada" e "não veio" não são visita marcada.
           status = case when v_visita.status in ('scheduled', 'confirmed') and public.funil_ordem(status) < 3
                         then 'agendado' else status end
     where id = v_lead.id;
  end if;
  perform set_config('amply.funil', '', true);
  return null;
exception when others then
  raise warning 'visita_move_funil: %', sqlerrm;
  return null;
end;
$$;

drop trigger if exists visita_move_funil on public.appointments;
create trigger visita_move_funil
  after insert or delete or update of status, car_id on public.appointments
  for each row execute function public.visita_move_funil();

create or replace function public.ficha_move_funil()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform set_config('amply.funil', 'auto', true);
  update public.leads
     set simulacao_em = coalesce(simulacao_em, now()),
         car_id = coalesce((select c.id from public.cars c where c.id = new.car_id and c.user_id = new.user_id), car_id)
   where id = new.lead_id and user_id = new.user_id
     and (simulacao_em is null or (new.car_id is not null and car_id is distinct from new.car_id));
  perform set_config('amply.funil', '', true);
  return new;
exception when others then
  raise warning 'ficha_move_funil: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists ficha_move_funil on public.fichas_financiamento;
create trigger ficha_move_funil
  after insert or update of lead_id, car_id on public.fichas_financiamento
  for each row when (new.lead_id is not null)
  execute function public.ficha_move_funil();

create or replace function public.enfileira_capi_do_clique()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.capi_events (user_id, lead_id, ad_referral_id, event_name, event_time)
  values (new.user_id, new.lead_id, new.id, 'LeadSubmitted', coalesce(new.created_at, now()))
  on conflict (lead_id, event_name) do nothing;
  return new;
exception when others then
  raise warning 'enfileira_capi_do_clique: %', sqlerrm;
  return new;
end;
$$;

drop trigger if exists trg_capi_do_clique on public.ad_referrals;
create trigger trg_capi_do_clique
  after insert on public.ad_referrals
  for each row when (new.ctwa_clid is not null and new.lead_id is not null)
  execute function public.enfileira_capi_do_clique();

revoke all on function public.leads_funil_antes()        from public, anon, authenticated;
revoke all on function public.enfileira_capi_do_lead()   from public, anon, authenticated;
revoke all on function public.visita_move_funil()        from public, anon, authenticated;
revoke all on function public.ficha_move_funil()         from public, anon, authenticated;
revoke all on function public.enfileira_capi_do_clique() from public, anon, authenticated;


-- ── 7. Relatório por anúncio ────────────────────────────────────────────────
--
-- Além das colunas novas, conserta uma conta: quem clicava duas vezes no mesmo
-- anúncio tinha a venda somada duas vezes. Agora é uma linha por lead.
drop view if exists public.carro_desempenho;
drop view if exists public.anuncio_desempenho;

create view public.anuncio_desempenho
with (security_invoker = true)
as
with cliques as (
  select user_id, source_id, min(source_type) as source_type, min(headline) as headline,
         min(created_at) as primeiro_clique, max(created_at) as ultimo_clique
    from public.ad_referrals where source_id is not null
   group by user_id, source_id
),
pares as (
  select user_id, source_id, lead_id,
         bool_or(ctwa_clid is not null) as pago, min(created_at) as clicou_em
    from public.ad_referrals where source_id is not null and lead_id is not null
   group by user_id, source_id, lead_id
),
visita as (
  select user_id, public.chave_telefone(customer_phone) as chave, max(created_at) as ultima
    from public.appointments where status is distinct from 'cancelled'
   group by 1, 2
),
numeros as (
  select p.user_id, p.source_id,
         count(*)                                                as leads,
         count(*) filter (where p.pago)                          as atribuiveis,
         count(*) filter (where l.qualificado_em is not null)    as qualificados,
         count(*) filter (where v.ultima >= p.clicou_em)         as visitas,
         count(*) filter (where l.status = 'vendido')            as vendas,
         count(*) filter (where l.status = 'perdido')            as perdidos,
         coalesce(sum(c.sold_price) filter (where l.status = 'vendido'), 0) as faturamento,
         -- Sem preço de compra não há lucro a somar. Tratar como zero diria que
         -- o carro inteiro é lucro.
         count(*) filter (where l.status = 'vendido' and c.purchase_price is not null) as vendas_com_custo,
         coalesce(sum(c.sold_price - c.purchase_price) filter (
           where l.status = 'vendido' and c.purchase_price is not null), 0) as lucro
    from pares p
    left join public.leads l on l.id = p.lead_id
    left join public.cars  c on c.id = l.sold_car_id
    left join visita v on v.user_id = p.user_id and v.chave = public.chave_telefone(l.phone)
   group by p.user_id, p.source_id
),
gasto as (
  select user_id, ad_id, sum(spend) as gasto, sum(impressions) as impressoes, sum(clicks) as cliques,
         min(dia) as primeiro_dia_gasto, max(dia) as ultimo_dia_gasto
    from public.ad_insights group by user_id, ad_id
)
select
  k.user_id, k.source_id, k.source_type, k.headline,
  coalesce(n.leads, 0)            as leads,
  coalesce(n.atribuiveis, 0)      as atribuiveis,
  coalesce(n.qualificados, 0)     as qualificados,
  coalesce(n.visitas, 0)          as visitas,
  coalesce(n.vendas, 0)           as vendas,
  coalesce(n.perdidos, 0)         as perdidos,
  coalesce(n.faturamento, 0)      as faturamento,
  coalesce(n.vendas_com_custo, 0) as vendas_com_custo,
  coalesce(n.lucro, 0)            as lucro,
  k.primeiro_clique, k.ultimo_clique,
  coalesce(g.gasto, 0)      as gasto,
  coalesce(g.impressoes, 0) as impressoes,
  coalesce(g.cliques, 0)    as cliques,
  g.primeiro_dia_gasto, g.ultimo_dia_gasto,
  -- NULL e não zero quando falta o ingrediente: zero leria como "não custou nada".
  case when g.gasto > 0 and n.leads        > 0 then round(g.gasto / n.leads, 2)        end as custo_por_lead,
  case when g.gasto > 0 and n.qualificados > 0 then round(g.gasto / n.qualificados, 2) end as custo_por_qualificado,
  case when g.gasto > 0 and n.visitas      > 0 then round(g.gasto / n.visitas, 2)      end as custo_por_visita,
  case when g.gasto > 0 and n.vendas       > 0 then round(g.gasto / n.vendas, 2)       end as custo_por_venda,
  case when g.gasto > 0 then round(coalesce(n.faturamento, 0) / g.gasto, 2) end            as roas,
  case when g.gasto > 0 and n.vendas_com_custo > 0 then round(n.lucro - g.gasto, 2) end    as lucro_apos_anuncio
from cliques k
left join numeros n on n.user_id = k.user_id and n.source_id = k.source_id
left join gasto   g on g.user_id = k.user_id and g.ad_id     = k.source_id;

comment on view public.anuncio_desempenho is
  'Uma linha por anúncio. qualificados usa a regra da 139. Custos são NULL enquanto o gasto não foi importado, e o lucro só soma carro com preço de compra.';


-- ── 8. Relatório por carro ──────────────────────────────────────────────────
--
-- custo_anuncio é ESTIMATIVA: o anúncio é da loja, não do carro. Cada lead leva
-- o custo por lead do anúncio que o trouxe, dividido entre os carros que ele viu.
create view public.carro_desempenho
with (security_invoker = true)
as
with pares as (
  select user_id, car_id, lead_id, count(*) over (partition by lead_id) as carros_do_lead
    from public.lead_carros
),
clique as (
  select r.user_id, r.lead_id, sum(a.custo_por_lead) as custo
    from (select distinct user_id, source_id, lead_id from public.ad_referrals
           where lead_id is not null and source_id is not null and ctwa_clid is not null) r
    left join public.anuncio_desempenho a on a.user_id = r.user_id and a.source_id = r.source_id
   group by r.user_id, r.lead_id
),
visita as (
  select distinct user_id, public.chave_telefone(customer_phone) as chave, car_id
    from public.appointments where status is distinct from 'cancelled'
)
select
  c.user_id, c.id as car_id, c.brand, c.model, c.version, c.year, c.status, c.price,
  c.created_at as entrou_em, c.sold_at, c.sold_price, c.purchase_price,
  count(p.lead_id)                                                 as interessados,
  count(p.lead_id) filter (where k.lead_id is not null)            as de_anuncio,
  count(p.lead_id) filter (where l.qualificado_em is not null)     as qualificados,
  -- Visita sem carro anotado conta para o último carro que o cliente viu.
  count(p.lead_id) filter (where exists (
    select 1 from visita v
     where v.user_id = c.user_id and v.chave = public.chave_telefone(l.phone)
       and (v.car_id = c.id or (v.car_id is null and l.car_id = c.id)))) as visitas,
  round(sum(k.custo / p.carros_do_lead), 2)                        as custo_anuncio,
  case when c.status = 'sold' and c.purchase_price is not null
       then c.sold_price - c.purchase_price end                    as margem
from public.cars c
left join pares  p on p.car_id = c.id and p.user_id = c.user_id
left join public.leads l on l.id = p.lead_id
left join clique k on k.lead_id = p.lead_id and k.user_id = c.user_id
group by c.id;

comment on view public.carro_desempenho is
  'Uma linha por carro do estoque: quem se interessou, quantos vieram de anúncio, qualificaram e visitaram. custo_anuncio é estimativa (ver a 139).';

revoke all on public.anuncio_desempenho, public.carro_desempenho from anon;
grant select on public.anuncio_desempenho, public.carro_desempenho to authenticated;

commit;
