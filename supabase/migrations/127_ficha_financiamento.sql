-- ============================================================================
-- 127 — Ficha de financiamento
-- ============================================================================
--
-- ── O que é ───────────────────────────────────────────────────────────────
--
-- O assistente coleta pelo WhatsApp os dados que um banco pede pra simular
-- financiamento (nome completo, CPF, nascimento, e-mail, cidade/UF, CNH,
-- entrada e prazo) e pede autorização pra enviar. A ficha aparece pronta na
-- tela Clientes > Financiamento, e quem decide mandar pros bancos é uma
-- PESSOA, com um clique.
--
-- Fase 1 (esta): coleta + painel. O vendedor já pode usar a ficha pra digitar
-- no portal do banco. Fase 2: o botão manda pra Zinix (simulação em até 16
-- bancos). Cada envio lá é uma consulta PAGA — por isso o clique é humano.
--
-- ── Por que tabela própria, e não colunas em `leads` ──────────────────────
--
-- O cliente pode simular dois carros, ou voltar meses depois com outra
-- entrada. E a autorização é de UMA simulação, não do lead pra sempre. Antes
-- disso, os dados de financiamento iam como texto solto em `leads.notes`, que
-- ninguém consegue filtrar nem mandar pra uma API.
--
-- ── Autorização ───────────────────────────────────────────────────────────
--
-- `autorizacao_pergunta` e `autorizacao_resposta` são lidas da tabela
-- `messages` pela função, NÃO escritas pelo modelo: a pergunta é a última
-- mensagem do assistente e a resposta, a última do cliente. É o registro do
-- que o cliente de fato viu e respondeu — um modelo resumindo "ele disse sim"
-- não serve de prova.
--
-- ── Sexo ──────────────────────────────────────────────────────────────────
--
-- A Zinix exige. O assistente NÃO pergunta: a função preenche pelo primeiro
-- nome quando o nome é claro (`sexo_origem = 'nome'`) e deixa vazio quando o
-- nome serve pros dois (Darci, Juraci, Alex...). O vendedor confere e corrige
-- no painel (`sexo_origem = 'vendedor'`).
--
-- Idempotente: pode ser reexecutada sem erro.
-- ============================================================================

create table if not exists public.fichas_financiamento (
  id                    uuid        primary key default gen_random_uuid(),
  user_id               uuid        not null references auth.users(id) on delete cascade,
  lead_id               uuid        references public.leads(id) on delete set null,
  conversation_id       uuid        references public.conversations(id) on delete set null,
  car_id                uuid        references public.cars(id) on delete set null,

  telefone              text,
  nome_completo         text,
  cpf                   text,          -- só dígitos, dígito verificador conferido
  data_nascimento       date,
  email                 text,
  cidade                text,
  uf                    text,
  tem_cnh               boolean,
  sexo                  text,
  sexo_origem           text,

  valor_veiculo         numeric,       -- preço do carro no momento da ficha
  valor_entrada         numeric,
  prazos                integer[],

  autorizado_em         timestamptz,
  autorizacao_pergunta  text,
  autorizacao_resposta  text,
  recusou_em            timestamptz,

  status                text        not null default 'coletando',
  observacao            text,

  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

alter table public.fichas_financiamento
  drop constraint if exists fichas_financiamento_status_check,
  drop constraint if exists fichas_financiamento_sexo_check,
  drop constraint if exists fichas_financiamento_sexo_origem_check,
  drop constraint if exists fichas_financiamento_uf_check,
  drop constraint if exists fichas_financiamento_cpf_check;

alter table public.fichas_financiamento
  add constraint fichas_financiamento_status_check
    check (status in ('coletando', 'pronta', 'enviada', 'com_resultado', 'descartada')),
  add constraint fichas_financiamento_sexo_check
    check (sexo is null or sexo in ('male', 'female')),
  add constraint fichas_financiamento_sexo_origem_check
    check (sexo_origem is null or sexo_origem in ('nome', 'vendedor')),
  add constraint fichas_financiamento_uf_check
    check (uf is null or uf ~ '^[A-Z]{2}$'),
  add constraint fichas_financiamento_cpf_check
    check (cpf is null or cpf ~ '^[0-9]{11}$');

comment on table public.fichas_financiamento is
  'Ficha de financiamento montada pelo assistente no WhatsApp. coletando = faltam dados ou autorização · pronta = cliente completou e autorizou · enviada = loja mandou pros bancos · com_resultado = simulação voltou · descartada = não segue.';

create index if not exists fichas_financiamento_loja
  on public.fichas_financiamento (user_id, updated_at desc);

-- Uma ficha ABERTA por conversa. O assistente sempre retoma a mesma em vez de
-- abrir outra a cada dado novo; depois de enviada ou descartada, a próxima
-- conversa sobre financiamento abre uma ficha nova.
create unique index if not exists fichas_financiamento_aberta_por_conversa
  on public.fichas_financiamento (conversation_id)
  where status in ('coletando', 'pronta');

alter table public.fichas_financiamento enable row level security;

drop policy if exists fichas_financiamento_dono         on public.fichas_financiamento;
drop policy if exists fichas_financiamento_service_role on public.fichas_financiamento;

create policy fichas_financiamento_dono on public.fichas_financiamento
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy fichas_financiamento_service_role on public.fichas_financiamento
  for all using (auth.role() = 'service_role');

-- Liga e desliga por loja. Nasce DESLIGADO: ligar muda o que o assistente
-- pergunta pros clientes, e isso é decisão de cada loja.
alter table public.company_settings
  add column if not exists ficha_financiamento_ativa boolean not null default false;

comment on column public.company_settings.ficha_financiamento_ativa is
  'Quando ligado, o assistente monta a ficha de financiamento (CPF, nascimento, e-mail...) no WhatsApp e pede autorização. Desligado, segue o fluxo antigo (só entrada e prazo, sem CPF).';
