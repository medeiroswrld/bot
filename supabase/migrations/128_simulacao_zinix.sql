-- ============================================================================
-- 128 — Simulação nos bancos pela Zinix (fase 2 da ficha de financiamento)
-- ============================================================================
--
-- O vendedor clica em "Simular nos bancos" numa ficha pronta. A função `zinix`
-- cria a simulação (POST /simulations) e grava uma linha aqui. A Zinix não tem
-- webhook: o resultado sai por polling, a cada 20 s, por até ~3 min. Polling
-- dentro da própria função morreria por limite de tempo (o HTTP 546 do
-- disparo, 23/11), então quem acompanha é o cron `zinix-acompanhar`, que lê
-- esta tabela a cada minuto.
--
-- ── Custo ─────────────────────────────────────────────────────────────────
--
-- A Zinix cobra por CPF ÚNICO no mês, não por simulação: simular de novo o
-- mesmo cliente no mesmo mês (outro carro, outra entrada) não gasta crédito.
-- A Idempotency-Key é derivada da ficha + dos dados enviados, então um clique
-- duplo devolve a mesma simulação em vez de criar outra.
--
-- ── O que NÃO fica aqui ───────────────────────────────────────────────────
--
-- A chave da API (secret ZINIX_API_KEY, só no servidor) e as senhas dos
-- portais dos bancos (guardadas criptografadas NA Zinix; a API nunca as
-- devolve). O Amply não guarda credencial de banco nenhum.
--
-- Idempotente: pode ser reexecutada sem erro.
-- ============================================================================

create table if not exists public.simulacoes_financiamento (
  id                  uuid        primary key default gen_random_uuid(),
  user_id             uuid        not null references auth.users(id) on delete cascade,
  ficha_id            uuid        not null references public.fichas_financiamento(id) on delete cascade,

  zinix_id            uuid,
  idempotency_key     text        not null,
  request_id          text,
  status              text        not null default 'queued',
  pedido              jsonb,      -- o que foi enviado, SEM o CPF (fica na ficha)
  resultado           jsonb,      -- resposta inteira do GET, com financial_details
  erro                jsonb,

  consultas           integer     not null default 0,
  proxima_consulta_em timestamptz not null default now(),
  finalizada_em       timestamptz,

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);

alter table public.simulacoes_financiamento
  drop constraint if exists simulacoes_financiamento_status_check;
alter table public.simulacoes_financiamento
  add constraint simulacoes_financiamento_status_check
  check (status in ('queued', 'processing', 'completed', 'partial', 'failed', 'expired', 'sem_resposta'));

comment on column public.simulacoes_financiamento.status is
  'Os seis primeiros são da Zinix. sem_resposta = nosso: passou de 30 min sem estado final e paramos de consultar.';

create unique index if not exists simulacoes_financiamento_chave
  on public.simulacoes_financiamento (user_id, idempotency_key);
create index if not exists simulacoes_financiamento_pendentes
  on public.simulacoes_financiamento (proxima_consulta_em)
  where status in ('queued', 'processing');
create index if not exists simulacoes_financiamento_ficha
  on public.simulacoes_financiamento (ficha_id, created_at desc);

alter table public.simulacoes_financiamento enable row level security;

drop policy if exists simulacoes_financiamento_dono         on public.simulacoes_financiamento;
drop policy if exists simulacoes_financiamento_service_role on public.simulacoes_financiamento;

-- Só leitura pro lojista: quem escreve é a função, com a chave da Zinix.
create policy simulacoes_financiamento_dono on public.simulacoes_financiamento
  for select using (auth.uid() = user_id);
create policy simulacoes_financiamento_service_role on public.simulacoes_financiamento
  for all using (auth.role() = 'service_role');

-- O CNPJ da loja na Zinix. Cadastrado pela equipe da Zinix; a loja cola o UUID.
alter table public.company_settings
  add column if not exists zinix_legal_entity_id uuid;

-- A versão do carro no catálogo da Zinix (brand/model/version code + nomes).
-- Escolhida UMA vez pelo vendedor e reaproveitada nas próximas fichas do
-- mesmo carro. Não é código FIPE: a Zinix exige o code do catálogo dela.
alter table public.cars
  add column if not exists zinix_veiculo jsonb;

-- ── Cron ──────────────────────────────────────────────────────────────────
-- Mesmo formato do continuar-campanhas: função sem verify_jwt, que só mexe no
-- que está pendente nesta tabela e respeita proxima_consulta_em — chamá-la a
-- mais não gera consulta a mais na Zinix.
select cron.unschedule('zinix-acompanhar-1min')
where exists (select 1 from cron.job where jobname = 'zinix-acompanhar-1min');

select cron.schedule(
  'zinix-acompanhar-1min',
  '* * * * *',
  $$
  select net.http_post(
    url     := 'https://silmopooaspcpyquhmsw.supabase.co/functions/v1/zinix-acompanhar',
    headers := jsonb_build_object('Content-Type', 'application/json'),
    body    := '{}'::jsonb
  );
  $$
);
