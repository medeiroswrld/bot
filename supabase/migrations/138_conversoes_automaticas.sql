-- ============================================================================
-- 138 — Conversões da Meta ligadas sozinhas, para toda loja que conecta
-- ============================================================================
--
-- Até aqui o administrador digitava o dataset de cada loja e guardava um token
-- à mão. Nenhum evento chegou à Meta, de loja nenhuma, e isso não escala.
--
-- A Meta cria (ou devolve) o dataset de uma conta do WhatsApp com o MESMO token
-- que a loja já autoriza ao conectar (POST /{WABA}/dataset, doc conferida em
-- 27/12/2026). Então a conexão passa a fazer tudo, e o cron cuida das lojas que
-- já estavam conectadas.
--
-- RODAR ANTES de publicar enviar-capi, conectar-whatsapp e admin-metrics.
-- Idempotente.
-- ============================================================================


-- ── 1. Uma linha por conta do WhatsApp (WABA) ───────────────────────────────
--
-- Por WABA e não por loja: o dataset é da WABA, e já existe loja com duas. O
-- clique do anúncio só casa com a WABA em que a conversa aconteceu.
--
-- Tabela à parte, e não colunas em company_settings: lá a loja pode gravar na
-- própria linha, e a situação do envio não é ela quem define.
create table if not exists public.capi_contas (
  waba_id         text primary key,
  user_id         uuid not null references auth.users(id) on delete cascade,
  dataset_id      text,
  ligado          boolean not null default true,
  situacao        text not null default 'novo',
  detalhe         text,
  verificado_em   timestamptz,
  ultimo_envio_em timestamptz,
  created_at      timestamptz not null default now()
);

comment on table public.capi_contas is
  'Envio de conversões para a Meta, uma linha por conta do WhatsApp. Preenchida ao conectar (conectar-whatsapp) e pelo cron (enviar-capi).';
comment on column public.capi_contas.situacao is
  'novo | ok | app_sem_acesso | sem_permissao | token_invalido | temporario. Ver _shared/capi.ts.';
comment on column public.capi_contas.ligado is
  'false = o administrador desligou. O cron não religa.';

create index if not exists capi_contas_user_idx on public.capi_contas (user_id);

alter table public.capi_contas enable row level security;

-- Só leitura, só da própria loja. Escrita é do servidor (service_role).
drop policy if exists capi_contas_select_own on public.capi_contas;
create policy capi_contas_select_own on public.capi_contas
  for select to authenticated using ((select auth.uid()) = user_id);

-- Tabela nova precisa da trava de duas etapas (ver a 136).
drop policy if exists exige_2fa on public.capi_contas;
create policy exige_2fa on public.capi_contas
  as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));

revoke all on public.capi_contas from anon, authenticated;
grant select on public.capi_contas to authenticated;


-- ── 2. Devolve à fila o que não saiu por culpa do acesso, não do evento ─────
--
-- (#270) é o aplicativo sem liberação na Meta: o evento está bom. A regra
-- antiga gastava as 5 tentativas nele e abandonava. E 'expirado' era um corte
-- nosso de 7 dias que não existe para quem tem o identificador do clique.
update public.capi_events
   set status = 'pendente', tentativas = 0
 where (status in ('pendente', 'erro') and tentativas >= 5 and ultimo_erro like '%(#270)%')
    or status = 'expirado';


-- ── 3. Quem deve ter comprado este carro ────────────────────────────────────
--
-- A tela de venda pergunta quem comprou desde 21/11. Nas 23 vendas seguintes,
-- a resposta foi sempre "não era cliente cadastrado": a lista mostrava os leads
-- mais recentes, não os interessados NAQUELE carro. Em 21 das 23 havia gente
-- que perguntou pelo modelo no WhatsApp. Aqui eles vêm primeiro.
--
-- SECURITY INVOKER: a RLS de cars, leads, conversations e messages continua
-- valendo. Carro de outra loja não devolve nada.
create or replace function public.provaveis_compradores(p_car_id uuid)
returns table (lead_id uuid, agendou boolean, veio_de_anuncio boolean, vezes bigint, ultimo_contato timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  with carro as (
    select c.id, c.user_id,
           -- Primeira palavra que identifica o modelo. "NOVO GOL" é gol.
           (select '\m' || regexp_replace(
                     regexp_replace(t.p, '-', '[ -]?', 'g'),
                     '([A-Za-z])([0-9])', '\1[ -]?\2', 'g') || '\M'
              from regexp_split_to_table(regexp_replace(coalesce(c.model, ''), '[^A-Za-z0-9 -]', '', 'g'), '\s+')
                   with ordinality as t(p, n)
             where length(t.p) > 1 and lower(t.p) not in ('novo', 'nova', 'new', 'grand', 'all')
             order by t.n limit 1) as padrao
      from public.cars c
     where c.id = p_car_id
  ),
  falaram as (
    select public.chave_telefone(cv.customer_phone) as chave,
           count(*) as vezes, max(m.created_at) as ultima
      from carro
      join public.conversations cv
        on cv.user_id = carro.user_id and cv.last_message_at > now() - interval '60 days'
      join public.messages m
        on m.conversation_id = cv.id and m.role = 'customer'
       and m.created_at > now() - interval '60 days'
     where carro.padrao is not null and m.content ~* carro.padrao
     group by 1
  ),
  agendaram as (
    select public.chave_telefone(a.customer_phone) as chave, max(a.created_at) as ultima
      from carro join public.appointments a on a.car_id = carro.id
     group by 1
  )
  select l.id,
         ag.chave is not null,
         exists (select 1 from public.ad_referrals r where r.lead_id = l.id and r.ctwa_clid is not null),
         coalesce(f.vezes, 0),
         greatest(f.ultima, ag.ultima)
    from carro
    join public.leads l on l.user_id = carro.user_id and l.status is distinct from 'vendido'
    left join falaram   f  on f.chave  = public.chave_telefone(l.phone)
    left join agendaram ag on ag.chave = public.chave_telefone(l.phone)
   where f.chave is not null or ag.chave is not null
   order by (ag.chave is not null) desc,
            (l.status in ('proposta', 'negociacao')) desc,
            coalesce(f.vezes, 0) desc,
            greatest(f.ultima, ag.ultima) desc
   limit 6;
$$;

revoke all on function public.provaveis_compradores(uuid) from public, anon;
grant execute on function public.provaveis_compradores(uuid) to authenticated;

comment on function public.provaveis_compradores(uuid) is
  'Tela de venda: leads que agendaram visita ou perguntaram deste modelo nos últimos 60 dias. Respeita a RLS.';
