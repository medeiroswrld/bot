-- ============================================================================
-- 141 — O valor de compra sai de `cars` e fica trancado
-- ============================================================================
--
-- A equipe usa o login da loja e o navegador lê `cars` com select('*'): o custo
-- (e com ele o lucro e a margem) chegava em qualquer aparelho. Agora ele mora em
-- `carros_custo`, que só se lê com o financeiro aberto (140).
--
-- A equipe continua DIGITANDO o custo ao cadastrar e ao vender: as colunas
-- `cars.purchase_price` e `cars.purchase_notes` seguem aceitando escrita, mas um
-- gatilho leva o que chegou para a tabela trancada e deixa as duas sempre nulas.
--
-- Os lançamentos de compra e venda no caixa passam a nascer no banco, porque o
-- navegador trancado não consegue gravar em `financial_entries`.
--
-- A opção da base de cálculo da nota passa a exigir o financeiro aberto (seção 7).
--
-- RODAR DEPOIS da 140. Numa transação só: ou entra inteira, ou não muda nada.
-- Idempotente.
-- ============================================================================

begin;

-- ── 1. A tabela trancada ────────────────────────────────────────────────────
--
-- A chave estrangeira é ADIADA porque o gatilho `before insert` grava o custo
-- antes de o carro existir.
create table if not exists public.carros_custo (
  car_id        uuid        primary key
                references public.cars(id) on delete cascade deferrable initially deferred,
  user_id       uuid        not null references auth.users(id) on delete cascade,
  valor         numeric,
  observacoes   text,
  atualizado_em timestamptz not null default now()
);

create index if not exists carros_custo_user_idx
  on public.carros_custo (user_id);

alter table public.carros_custo enable row level security;

drop policy if exists carros_custo_da_loja on public.carros_custo;
create policy carros_custo_da_loja on public.carros_custo
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists exige_2fa on public.carros_custo;
create policy exige_2fa on public.carros_custo
  as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));

drop policy if exists exige_financeiro on public.carros_custo;
create policy exige_financeiro on public.carros_custo
  as restrictive for all to authenticated
  using ((select public.financeiro_liberado())) with check ((select public.financeiro_liberado()));

-- O navegador só lê. Quem grava é o gatilho; o servidor (nota fiscal) tem tudo.
revoke all on table public.carros_custo from anon, authenticated;
grant select on table public.carros_custo to authenticated;
grant select, insert, update, delete on table public.carros_custo to service_role;


-- ── 2. A equipe sabe SE há custo, não quanto ────────────────────────────────
alter table public.cars
  add column if not exists custo_informado boolean not null default false;

comment on column public.cars.custo_informado is
  'Há valor de compra guardado em carros_custo. Só o gatilho cars_guarda_custo escreve.';
comment on column public.cars.purchase_price is
  'Só de entrada (141): o gatilho leva o valor para carros_custo e deixa nulo.';
comment on column public.cars.purchase_notes is
  'Só de entrada (141): o gatilho leva o texto para carros_custo e deixa nulo.';


-- ── 3. O que já existia muda de lugar ───────────────────────────────────────
--
-- Primeiro copia, depois confere carro por carro, e só então esvazia. Se algo
-- não bater, o erro desfaz a transação e nada sai de `cars`. Carro sem loja fica
-- de fora da cópia e cai na conferência: no insert, o erro do banco mostraria a
-- linha inteira, com o valor, no log.
insert into public.carros_custo (car_id, user_id, valor, observacoes)
select c.id, c.user_id,
       case when c.purchase_price > 0 then c.purchase_price end,
       nullif(c.purchase_notes, '')
  from public.cars c
 where c.user_id is not null
   and (c.purchase_price > 0 or coalesce(c.purchase_notes, '') <> '')
on conflict (car_id) do nothing;

do $$
declare
  v_faltam int;
begin
  select count(*) into v_faltam
    from public.cars c
    left join public.carros_custo cc on cc.car_id = c.id
   where (c.purchase_price > 0 and cc.valor is distinct from c.purchase_price)
      or (coalesce(c.purchase_notes, '') <> '' and cc.observacoes is distinct from c.purchase_notes);

  -- Só a quantidade: valor de compra não vai para log.
  if v_faltam > 0 then
    raise exception 'A cópia do custo não bateu em % carro(s). Nada foi alterado.', v_faltam;
  end if;
end
$$;

-- A última condição acerta o `custo_informado` que ficou velho depois de uma
-- volta atrás (fim do arquivo), sem custo para guardar.
update public.cars c
   set custo_informado = exists (
         select 1 from public.carros_custo cc where cc.car_id = c.id and cc.valor > 0),
       purchase_price = null,
       purchase_notes = null
 where c.purchase_price is not null or c.purchase_notes is not null
    or (c.custo_informado and not exists (
         select 1 from public.carros_custo cc where cc.car_id = c.id and cc.valor > 0));


-- ── 4. O que chega em `cars` vai para a tabela trancada ─────────────────────
--
-- Trancada, a equipe informa o que falta mas não troca nem apaga o que já está
-- guardado. Ela não vê o que há lá, então um campo em branco ou um zero não
-- podem significar "apague".
--
-- Sem `exception`: se o custo não puder ser guardado, a gravação do carro cai
-- junto. Perder o valor em silêncio é pior.
create or replace function public.cars_guarda_custo() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_liberado boolean := public.financeiro_liberado();
  v_atual    public.carros_custo%rowtype;
  v_valor    numeric;
  v_obs      text;
begin
  -- Este gatilho roda antes do `on conflict` e antes do WITH CHECK da RLS:
  -- um insert repetindo o id do carro de OUTRA loja não pode mexer no custo dela.
  if tg_op = 'INSERT' and exists (
       select 1 from public.cars c where c.id = new.id and c.user_id is distinct from new.user_id
     ) then
    new.purchase_price  := null;
    new.purchase_notes  := null;
    new.custo_informado := false;
    return new;
  end if;

  select * into v_atual from public.carros_custo where car_id = new.id;
  v_valor := v_atual.valor;
  v_obs   := v_atual.observacoes;

  if new.purchase_price > 0 then
    if v_liberado or v_valor is null then v_valor := new.purchase_price; end if;
  elsif new.purchase_price <= 0 and v_liberado then
    v_valor := null;
  end if;

  if new.purchase_notes = '' then
    if v_liberado then v_obs := null; end if;
  elsif new.purchase_notes is not null then
    if v_liberado or v_obs is null then
      v_obs := new.purchase_notes;
    else
      v_obs := v_obs || E'\n' || new.purchase_notes;
    end if;
  end if;

  if v_valor is distinct from v_atual.valor or v_obs is distinct from v_atual.observacoes then
    -- Este gatilho roda como dono da tabela e antes da RLS: um erro no insert
    -- abaixo mostraria a linha inteira, com o custo guardado, a quem chamou e no
    -- log. Por isso a falta de id ou de loja para aqui, com mensagem fixa, e a
    -- loja gravada é a que já estava.
    if new.id is null or new.user_id is null then
      raise exception 'Carro sem identificação ou sem loja: o custo não foi gravado.'
        using errcode = '23502';
    end if;

    insert into public.carros_custo (car_id, user_id, valor, observacoes)
    values (new.id, coalesce(v_atual.user_id, new.user_id), v_valor, v_obs)
    on conflict (car_id) do update
      set valor = excluded.valor, observacoes = excluded.observacoes, atualizado_em = now();
  end if;

  new.purchase_price  := null;
  new.purchase_notes  := null;
  -- Sempre calculado aqui: o que o cliente mandar não vale.
  new.custo_informado := coalesce(v_valor > 0, false);
  return new;
end;
$$;

revoke all on function public.cars_guarda_custo() from public, anon, authenticated;

drop trigger if exists trg_cars_guarda_custo on public.cars;
create trigger trg_cars_guarda_custo
  before insert or update on public.cars
  for each row
  execute function public.cars_guarda_custo();


-- ── 5. Compra e venda entram no caixa pelo banco ────────────────────────────
--
-- Mesmas `ref` que o navegador usa ("compra:<id>", "venda:<id>"): quem chegar
-- depois bate no índice único e não duplica.
--
-- A compra só entra no CADASTRO com custo. Custo informado depois é de compra
-- antiga, e pelo carro da troca não saiu dinheiro do caixa.
--
-- Como na 088: falha aqui vira aviso e a venda segue. O aviso leva só o código
-- do erro, porque a mensagem pode carregar valores.
create or replace function public.cars_lanca_no_caixa() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_descricao text := btrim(coalesce(new.brand, '') || ' ' || coalesce(new.model, ''));
begin
  if tg_op = 'INSERT' and new.origem_troca_de is null then
    begin
      insert into public.financial_entries
        (user_id, car_id, tipo, categoria, valor, descricao, origem, ref)
      select new.user_id, new.id, 'despesa', 'Compra de veículos', cc.valor,
             v_descricao, 'automatico', 'compra:' || new.id
        from public.carros_custo cc
       where cc.car_id = new.id and cc.valor > 0
      on conflict (user_id, ref) where ref is not null do nothing;
    exception when others then
      raise warning '[caixa] nao consegui lancar a compra do carro % (SQLSTATE %)', new.id, sqlstate;
    end;
  end if;

  if new.status is distinct from 'sold' or new.sold_price is null or new.sold_price <= 0 then
    return new;
  end if;
  -- Só na passagem para vendido: reeditar uma venda antiga não lança.
  if tg_op = 'UPDATE' then
    if old.status = 'sold' then
      return new;
    end if;
  end if;

  begin
    insert into public.financial_entries
      (user_id, car_id, tipo, categoria, valor, descricao, data, origem, ref)
    values
      (new.user_id, new.id, 'receita', 'Venda de veículos', new.sold_price, v_descricao,
       (coalesce(new.sold_at, now()) at time zone 'UTC')::date, 'automatico', 'venda:' || new.id)
    on conflict (user_id, ref) where ref is not null do nothing;
  exception when others then
    raise warning '[caixa] nao consegui lancar a venda do carro % (SQLSTATE %)', new.id, sqlstate;
  end;

  return new;
end;
$$;

revoke all on function public.cars_lanca_no_caixa() from public, anon, authenticated;

drop trigger if exists trg_cars_lanca_no_caixa on public.cars;
create trigger trg_cars_lanca_no_caixa
  after insert or update of status on public.cars
  for each row
  execute function public.cars_lanca_no_caixa();


-- ── 6. Relatórios ───────────────────────────────────────────────────────────
--
-- As da 139 lendo o custo de `carros_custo`. Com security_invoker, quem está
-- trancado não enxerga linha nenhuma lá: custo, lucro e margem saem vazios.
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
         count(*) filter (where l.status = 'vendido' and cc.valor is not null) as vendas_com_custo,
         coalesce(sum(c.sold_price - cc.valor) filter (
           where l.status = 'vendido' and cc.valor is not null), 0) as lucro
    from pares p
    left join public.leads l on l.id = p.lead_id
    left join public.cars  c on c.id = l.sold_car_id
    left join public.carros_custo cc on cc.car_id = c.id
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
  'Uma linha por anúncio. qualificados usa a regra da 139. Custos são NULL enquanto o gasto não foi importado, e o lucro só soma carro com preço de compra (zerado com o financeiro trancado).';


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
  c.created_at as entrou_em, c.sold_at, c.sold_price, cc.valor as purchase_price,
  count(p.lead_id)                                                 as interessados,
  count(p.lead_id) filter (where k.lead_id is not null)            as de_anuncio,
  count(p.lead_id) filter (where l.qualificado_em is not null)     as qualificados,
  -- Visita sem carro anotado conta para o último carro que o cliente viu.
  count(p.lead_id) filter (where exists (
    select 1 from visita v
     where v.user_id = c.user_id and v.chave = public.chave_telefone(l.phone)
       and (v.car_id = c.id or (v.car_id is null and l.car_id = c.id)))) as visitas,
  round(sum(k.custo / p.carros_do_lead), 2)                        as custo_anuncio,
  case when c.status = 'sold' and cc.valor is not null
       then c.sold_price - cc.valor end                            as margem
from public.cars c
left join public.carros_custo cc on cc.car_id = c.id
left join pares  p on p.car_id = c.id and p.user_id = c.user_id
left join public.leads l on l.id = p.lead_id
left join clique k on k.lead_id = p.lead_id and k.user_id = c.user_id
group by c.id, cc.car_id;

comment on view public.carro_desempenho is
  'Uma linha por carro do estoque: quem se interessou, quantos vieram de anúncio, qualificaram e visitaram. custo_anuncio é estimativa (ver a 139).';

revoke all on public.anuncio_desempenho, public.carro_desempenho from anon;
grant select on public.anuncio_desempenho, public.carro_desempenho to authenticated;


-- A da 112. Só diz SE há custo, então serve também com o financeiro trancado.
-- O security_invoker é o da 131: sem ele a view lista as vendas de todas as lojas.
drop view if exists public.vendas_prontas_para_nf;

create view public.vendas_prontas_para_nf
with (security_invoker = true)
as
select
  c.id as car_id,
  c.user_id,
  c.brand,
  c.model,
  c.sold_at,
  c.custo_informado                                                as tem_preco_compra,
  coalesce(c.buyer_cpf, '') <> ''                                  as tem_cpf,
  coalesce(c.buyer_cep, '') <> '' and coalesce(c.buyer_uf, '') <> ''
    and coalesce(c.buyer_municipio, '') <> ''                      as tem_endereco_fiscal,
  coalesce(c.chassi, '') <> ''                                     as tem_chassi,
  coalesce(c.ncm, '') <> '' or coalesce(cs.nf_ncm, '') <> ''       as tem_ncm,
  -- As travas fiscais. Sem elas a nota sai com base errada.
  coalesce(cs.nf_cst, '') <> ''                                    as tem_cst,
  cs.nf_icms_aliquota is not null                                  as tem_aliquota,
  coalesce(cs.nf_base_modo, '') <> ''                              as tem_modo_base,
  coalesce(cs.nf_cfop, '') <> ''                                   as tem_cfop
from public.cars c
join public.company_settings cs on cs.user_id = c.user_id
where c.status = 'sold';

comment on view public.vendas_prontas_para_nf is
  'Vendas e o que falta em cada uma para emitir. Diagnostico, nao filtro: lista todas as vendidas com um booleano por requisito.';

revoke all on public.vendas_prontas_para_nf from anon;


-- ── 7. A base de cálculo da nota só muda com o Financeiro aberto ────────────
--
-- Na opção "margem" a nota mostra venda menos compra. Sem esta trava, a equipe
-- trocaria a opção e emitiria uma nota de teste para descobrir o custo. O insert
-- também conta porque o login da loja consegue apagar e recriar a própria linha.
create or replace function public.company_settings_guarda_base() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_antes text;
begin
  if tg_op = 'UPDATE' then
    v_antes := old.nf_base_modo;
  end if;

  if new.nf_base_modo is distinct from v_antes and not public.financeiro_liberado() then
    raise exception 'Para mudar como a base de cálculo é apurada, abra o Financeiro com a senha.';
  end if;

  return new;
end;
$$;

revoke all on function public.company_settings_guarda_base() from public, anon, authenticated;

drop trigger if exists trg_company_settings_guarda_base on public.company_settings;
create trigger trg_company_settings_guarda_base
  before insert or update on public.company_settings
  for each row
  execute function public.company_settings_guarda_base();

commit;


-- ── Para voltar atrás ───────────────────────────────────────────────────────
--
-- Nesta ordem, numa transação. Sem os gatilhos, `cars` volta a guardar o custo.
-- Os lançamentos já feitos no caixa continuam lá.
--
-- A coluna `cars.custo_informado` fica: ao salvar, a ficha manda o carro inteiro
-- de volta, e sem a coluna toda aba já aberta passaria a dar erro. Se a 141 for
-- aplicada de novo, a seção 3 acerta o que ficou velho nela, e a 143 tem de rodar
-- logo depois: a volta deixa a ligar_venda da 142, que troca o custo guardado.
--
--   begin;
--   drop trigger if exists trg_cars_guarda_custo   on public.cars;
--   drop trigger if exists trg_cars_lanca_no_caixa on public.cars;
--   drop trigger if exists trg_company_settings_guarda_base on public.company_settings;
--   drop function if exists public.cars_guarda_custo();
--   drop function if exists public.cars_lanca_no_caixa();
--   drop function if exists public.company_settings_guarda_base();
--   update public.cars c
--      set purchase_price = cc.valor, purchase_notes = cc.observacoes
--     from public.carros_custo cc
--    where cc.car_id = c.id;
--   drop view if exists public.carro_desempenho;
--   drop view if exists public.anuncio_desempenho;
--   drop view if exists public.vendas_prontas_para_nf;
--   drop table public.carros_custo;
--   -- Aqui, rodar de novo: as seções 7 e 8 da 139, o bloco da view na 112, a
--   -- seção 3 da 131 (sem ela a view da 112 fica aberta para todas as lojas) e a
--   -- seção 4 da 142 (a ligar_venda da 143 conta com o gatilho que saiu).
--   commit;
