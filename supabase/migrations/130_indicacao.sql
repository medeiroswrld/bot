-- ============================================================================
-- 130 — Campanha de indicação (fases 2 a 5)
-- ============================================================================
--
-- ── O fluxo ───────────────────────────────────────────────────────────────
--
-- 1. A loja dispara a campanha. Cada cliente recebe `{base_url}/i/{codigo}`,
--    um link só dele (indicacao_participantes).
-- 2. O amigo abre o link: conta 1 clique (indicacao_cliques), no máximo 1 por
--    visitante por dia.
-- 3. Ele se cadastra: conta 1 indicação `pendente` (indicacoes), com um código
--    IND-XXXXXXXX de uso único.
-- 4. Ele toca em "Confirmar no WhatsApp" e manda o código pro número da loja.
-- 5. O whatsapp-webhook chama `indicacao_confirmar`: vira `confirmada` ou
--    `invalida` (com o motivo, pra loja revisar).
-- 6. A loja sobe a lista de seguidores do Instagram e o sistema marca quem
--    seguiu. SEGUIR NÃO DÁ PONTO: é só métrica (a Meta proíbe dar algo de valor
--    em troca de seguidor). Por isso `situacao_follow` não entra no ranking.
--
-- ── Quem escreve ──────────────────────────────────────────────────────────
--
-- As páginas públicas NUNCA tocam as tabelas: passam pela Edge Function
-- `indicacao-publica`, que usa a service_role e chama as funções abaixo. As
-- funções `indicacao_*` que mexem em pontuação são SECURITY DEFINER e só a
-- service_role executa — exceto as três do painel (revisar, apurar, importar
-- seguidores), que conferem `auth.uid()` como dono da campanha.
--
-- A loja, logada, LÊ tudo da própria conta pela RLS e escreve só a campanha
-- (e o bloqueio de participante).
--
-- ── Atomicidade da confirmação ────────────────────────────────────────────
--
-- `indicacao_confirmar` roda numa transação só, com `for update` na linha da
-- indicação. Mensagem repetida da Meta e duas mensagens simultâneas caem na
-- mesma linha travada: a segunda vê `confirmada` e não pontua de novo. O
-- índice único parcial (campanha + telefone onde confirmada) é a segunda
-- trava: o mesmo amigo cadastrado em dois links conta só pro primeiro que
-- CONFIRMAR.
--
-- ── Telefone ──────────────────────────────────────────────────────────────
--
-- `chave_telefone_br` é a mesma regra de `src/lib/phone.js` (chave) e de
-- `supabase/functions/_shared/telefone.ts`: 55 + DDD + últimos 8 dígitos,
-- ignorando o nono dígito. Mudar uma exige mudar as três.
--
-- Idempotente: pode ser reexecutada sem erro.
-- ============================================================================

-- ─── Utilitários ────────────────────────────────────────────────────────────

create or replace function public.chave_telefone_br(p text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  original text := regexp_replace(coalesce(p, ''), '\D', '', 'g');
  d        text;
begin
  if length(original) < 8 then
    return null;
  end if;

  d := original;
  if left(d, 2) = '00' then
    d := substr(d, 3);
  end if;
  if left(d, 2) = '55' and length(d) >= 12 then
    d := substr(d, 3);
  elsif left(d, 1) = '0' then
    d := regexp_replace(d, '^0+', '');
  end if;

  if length(d) between 10 and 11
     and left(d, 2)::int = any (array[
       11,12,13,14,15,16,17,18,19, 21,22,24,27,28, 31,32,33,34,35,37,38,
       41,42,43,44,45,46,47,48,49, 51,53,54,55, 61,62,63,64,65,66,67,68,69,
       71,73,74,75,77,79, 81,82,83,84,85,86,87,88,89, 91,92,93,94,95,96,97,98,99
     ]) then
    return '55' || left(d, 2) || right(substr(d, 3), 8);
  end if;

  d := regexp_replace(original, '^00', '');
  if length(d) between 8 and 15 then
    return d;
  end if;
  return null;
end;
$$;

comment on function public.chave_telefone_br(text) is
  'Chave do telefone: 55 + DDD + últimos 8 dígitos (ignora o nono dígito). Igual a src/lib/phone.js e _shared/telefone.ts.';

-- Texto pra comparar: minúsculo, sem acento, espaços colapsados.
create or replace function public.indicacao_texto_normal(p text)
returns text
language sql
immutable
set search_path = public
as $$
  select nullif(
    regexp_replace(
      lower(translate(trim(coalesce(p, '')),
        'áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ',
        'aaaaaeeeeiiiiooooouuuucnAAAAAEEEEIIIIOOOOOUUUUCN')),
      '\s+', ' ', 'g'),
    '');
$$;

-- @ do Instagram: sem arroba, espaço, URL ou maiúscula. Inválido vira null.
create or replace function public.indicacao_normalizar_arroba(p text)
returns text
language plpgsql
immutable
set search_path = public
as $$
declare
  s text := lower(trim(coalesce(p, '')));
begin
  s := regexp_replace(s, '^https?://', '');
  s := regexp_replace(s, '^(www\.)?(m\.)?instagram\.com/', '');
  s := regexp_replace(s, '^_u/', '');   -- exportação nova da Meta: instagram.com/_u/usuario
  s := regexp_replace(s, '[?#].*$', '');
  s := regexp_replace(s, '/.*$', '');
  s := replace(s, '@', '');
  s := regexp_replace(s, '\s', '', 'g');
  if s ~ '^[a-z0-9._]{1,30}$' then
    return s;
  end if;
  return null;
end;
$$;

-- Código aleatório sem caracteres ambíguos (sem I, O, 0, 1). 32 símbolos:
-- byte % 32 não tem viés. gen_random_uuid usa o gerador forte do Postgres.
create or replace function public.indicacao_codigo_aleatorio(n int)
returns text
language plpgsql
volatile
set search_path = public
as $$
declare
  alfabeto constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  bytes bytea;
  saida text := '';
  i int;
begin
  bytes := decode(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), 'hex');
  -- bytes 6 e 8 de cada uuid têm bits fixos (versão/variante): pula os dois.
  for i in 0..31 loop
    continue when i in (6, 8, 22, 24);
    saida := saida || substr(alfabeto, (get_byte(bytes, i) % 32) + 1, 1);
    exit when length(saida) >= n;
  end loop;
  return saida;
end;
$$;

-- ─── leads: origem "indicacao" e "pensa em trocar de carro" ────────────────

alter table public.leads
  add column if not exists quer_trocar_carro boolean;

comment on column public.leads.quer_trocar_carro is
  'Respondeu na página de indicação se pensa em trocar de carro. Null = não perguntado.';

do $$
begin
  if exists (select 1 from pg_constraint where conname = 'leads_source_check'
             and conrelid = 'public.leads'::regclass) then
    alter table public.leads drop constraint leads_source_check;
  end if;
  alter table public.leads
    add constraint leads_source_check
      check (source = any (array['manual', 'whatsapp', 'importacao', 'indicacao']));
end $$;

-- ─── indicacao_campanhas ────────────────────────────────────────────────────

create table if not exists public.indicacao_campanhas (
  id                      uuid        primary key default gen_random_uuid(),
  user_id                 uuid        not null references auth.users(id) on delete cascade,
  nome                    text        not null,
  slug                    text        not null unique,
  status                  text        not null default 'rascunho',
  inicio                  timestamptz,
  fim                     timestamptz,
  premio_texto            text,
  regulamento_url         text,
  numero_autorizacao      text,
  cidades                 jsonb       not null default '[]'::jsonb,
  instagram               text,
  whatsapp_numero         text,
  base_url                text        not null default 'https://amply.ia.br',
  telefones_funcionarios  jsonb       not null default '[]'::jsonb,
  criado_em               timestamptz not null default now(),
  atualizado_em           timestamptz not null default now(),
  constraint indicacao_campanhas_status_check
    check (status in ('rascunho', 'teste', 'ativa', 'encerrada', 'apurada')),
  constraint indicacao_campanhas_cidades_array check (jsonb_typeof(cidades) = 'array'),
  constraint indicacao_campanhas_func_array check (jsonb_typeof(telefones_funcionarios) = 'array'),
  constraint indicacao_campanhas_datas check (inicio is null or fim is null or fim > inicio)
);

create index if not exists indicacao_campanhas_user on public.indicacao_campanhas (user_id);

comment on table public.indicacao_campanhas is
  'Campanha de indicação da loja. Status: rascunho → teste (só telefones avulsos) → ativa → encerrada → apurada.';
comment on column public.indicacao_campanhas.slug is
  'Identificador público do link geral /participar/{slug}.';
comment on column public.indicacao_campanhas.whatsapp_numero is
  'Número da loja (só dígitos) que recebe a confirmação pelo wa.me.';
comment on column public.indicacao_campanhas.telefones_funcionarios is
  'Telefones da equipe: indicação de funcionário fica inválida.';

-- Regras de status ficam no banco: a tela pode esconder o botão, mas a
-- fronteira é aqui.
create or replace function public.indicacao_campanhas_antes()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.atualizado_em := now();
  new.whatsapp_numero := nullif(regexp_replace(coalesce(new.whatsapp_numero, ''), '\D', '', 'g'), '');
  new.instagram := public.indicacao_normalizar_arroba(new.instagram);

  if tg_op = 'INSERT' then
    if new.slug is null or new.slug = '' then
      new.slug := lower(public.indicacao_codigo_aleatorio(8));
    end if;
  else
    new.user_id := old.user_id;
    new.slug := old.slug;
    if old.status = 'apurada' and new.status <> 'apurada' then
      raise exception 'Campanha apurada não muda mais de situação.' using errcode = 'P0001';
    end if;
  end if;

  if new.status = 'ativa' and (
       coalesce(trim(new.numero_autorizacao), '') = ''
    or coalesce(trim(new.regulamento_url), '') = ''
    or new.inicio is null or new.fim is null
    or new.whatsapp_numero is null) then
    raise exception 'Para ativar, preencha número de autorização, link do regulamento, início, fim e WhatsApp da loja.'
      using errcode = 'P0001';
  end if;

  if new.status = 'apurada'
     and (tg_op = 'INSERT' or old.status <> 'apurada')
     and not exists (select 1 from public.indicacao_apuracao a where a.campanha_id = new.id) then
    raise exception 'Gere a apuração antes de marcar como apurada.' using errcode = 'P0001';
  end if;

  return new;
end;
$$;

-- ─── indicacao_participantes ────────────────────────────────────────────────

create table if not exists public.indicacao_participantes (
  id                   uuid        primary key default gen_random_uuid(),
  campanha_id          uuid        not null references public.indicacao_campanhas(id) on delete cascade,
  user_id              uuid        not null references auth.users(id) on delete cascade,
  lead_id              uuid        references public.leads(id) on delete set null,
  nome                 text        not null,
  telefone             text        not null,
  telefone_chave       text        not null,
  codigo               text        not null unique,
  token_privado        text        not null unique,
  origem               text        not null default 'disparo',
  confirmado_em        timestamptz,
  codigo_participacao  text        unique,
  bloqueado            boolean     not null default false,
  criado_em            timestamptz not null default now(),
  constraint indicacao_participantes_origem_check check (origem in ('disparo', 'geral', 'amigo')),
  constraint indicacao_participantes_chave_check check (telefone_chave ~ '^[0-9]{8,15}$')
);

create unique index if not exists indicacao_participantes_campanha_tel
  on public.indicacao_participantes (campanha_id, telefone_chave);
create index if not exists indicacao_participantes_user on public.indicacao_participantes (user_id);

comment on table public.indicacao_participantes is
  'Quem indica. `codigo` vai no link público; `token_privado` abre a página de posição. Origem: disparo, link geral (/participar) ou amigo que confirmou.';
comment on column public.indicacao_participantes.confirmado_em is
  'Null = veio pelo link geral e ainda não confirmou pelo WhatsApp. O link só funciona confirmado.';

-- ─── indicacao_cliques ──────────────────────────────────────────────────────

create table if not exists public.indicacao_cliques (
  id               uuid        primary key default gen_random_uuid(),
  campanha_id      uuid        not null references public.indicacao_campanhas(id) on delete cascade,
  user_id          uuid        not null references auth.users(id) on delete cascade,
  participante_id  uuid        not null references public.indicacao_participantes(id) on delete cascade,
  visitante_hash   text        not null,
  dia              date        not null default (now() at time zone 'America/Sao_Paulo')::date,
  criado_em        timestamptz not null default now()
);

create unique index if not exists indicacao_cliques_um_por_dia
  on public.indicacao_cliques (participante_id, visitante_hash, dia);
create index if not exists indicacao_cliques_campanha on public.indicacao_cliques (campanha_id);

-- ─── indicacoes ─────────────────────────────────────────────────────────────

create table if not exists public.indicacoes (
  id                  uuid        primary key default gen_random_uuid(),
  campanha_id         uuid        not null references public.indicacao_campanhas(id) on delete cascade,
  user_id             uuid        not null references auth.users(id) on delete cascade,
  participante_id     uuid        not null references public.indicacao_participantes(id) on delete cascade,
  nome                text        not null,
  telefone            text        not null,
  telefone_chave      text        not null,
  cidade              text,
  instagram           text,
  quer_trocar_carro   boolean,
  consentimento_em    timestamptz not null,
  codigo_confirmacao  text        not null unique,
  status              text        not null default 'pendente',
  motivo              text,
  confirmada_em       timestamptz,
  codigo_recebido_em  timestamptz,
  situacao_follow     text,
  criado_em           timestamptz not null default now(),
  atualizado_em       timestamptz not null default now(),
  constraint indicacoes_status_check check (status in ('pendente', 'confirmada', 'invalida')),
  constraint indicacoes_follow_check check (situacao_follow is null or situacao_follow in
    ('ja_seguia', 'seguiu', 'saiu', 'nao_encontrado', 'sem_arroba')),
  constraint indicacoes_chave_check check (telefone_chave ~ '^[0-9]{8,15}$')
);

-- A trava de "cada WhatsApp confirma uma vez por campanha".
create unique index if not exists indicacoes_uma_confirmada_por_telefone
  on public.indicacoes (campanha_id, telefone_chave) where status = 'confirmada';
create index if not exists indicacoes_participante on public.indicacoes (participante_id);
create index if not exists indicacoes_campanha on public.indicacoes (campanha_id, status);

comment on table public.indicacoes is
  'Amigo indicado. pendente → confirmada (mandou o código IND- do próprio WhatsApp) ou invalida (com motivo). situacao_follow é métrica e NUNCA pontua.';

-- Origem do cadastro (HMAC do IP com chave do servidor, nunca o IP). Serve pra
-- limitar tentativas na Edge Function e pro alerta de "muitos cadastros do
-- mesmo aparelho". Adicionada aqui (e não no create) pra rodar em cima de
-- uma 130 parcial.
alter table public.indicacoes add column if not exists origem_hash text;
alter table public.indicacao_participantes add column if not exists origem_hash text;
create index if not exists indicacoes_origem_recente on public.indicacoes (origem_hash, criado_em);
create index if not exists indicacao_participantes_origem_recente
  on public.indicacao_participantes (origem_hash, criado_em);

-- ─── indicacao_revisoes ─────────────────────────────────────────────────────

create table if not exists public.indicacao_revisoes (
  id             uuid        primary key default gen_random_uuid(),
  user_id        uuid        not null references auth.users(id) on delete cascade,
  indicacao_id   uuid        not null references public.indicacoes(id) on delete cascade,
  acao           text        not null,
  motivo         text        not null,
  status_antes   text        not null,
  status_depois  text        not null,
  autor          uuid,
  criado_em      timestamptz not null default now(),
  constraint indicacao_revisoes_acao_check check (acao in ('invalidar', 'restaurar')),
  constraint indicacao_revisoes_motivo_check check (length(trim(motivo)) >= 3)
);

create index if not exists indicacao_revisoes_indicacao on public.indicacao_revisoes (indicacao_id);

-- ─── Seguidores do Instagram ────────────────────────────────────────────────

create table if not exists public.indicacao_seguidores_importacoes (
  id           uuid        primary key default gen_random_uuid(),
  user_id      uuid        not null references auth.users(id) on delete cascade,
  campanha_id  uuid        not null references public.indicacao_campanhas(id) on delete cascade,
  arquivos     int         not null default 1,
  total        int         not null,
  eh_base      boolean     not null default false,
  criado_em    timestamptz not null default now()
);

create index if not exists indicacao_seg_imp_campanha
  on public.indicacao_seguidores_importacoes (campanha_id, criado_em desc);

create table if not exists public.indicacao_seguidores (
  importacao_id  uuid not null references public.indicacao_seguidores_importacoes(id) on delete cascade,
  user_id        uuid not null references auth.users(id) on delete cascade,
  campanha_id    uuid not null references public.indicacao_campanhas(id) on delete cascade,
  usuario        text not null,
  primary key (importacao_id, usuario)
);

create index if not exists indicacao_seguidores_campanha_usuario
  on public.indicacao_seguidores (campanha_id, usuario);

-- ─── Apuração congelada ─────────────────────────────────────────────────────

create table if not exists public.indicacao_apuracao (
  campanha_id      uuid        not null references public.indicacao_campanhas(id) on delete cascade,
  posicao          int         not null,
  user_id          uuid        not null references auth.users(id) on delete cascade,
  participante_id  uuid        not null references public.indicacao_participantes(id) on delete cascade,
  nome             text        not null,
  total            int         not null,
  atingiu_em       timestamptz not null,
  criado_em        timestamptz not null default now(),
  primary key (campanha_id, posicao)
);

comment on table public.indicacao_apuracao is
  'Resultado congelado na apuração: posição, total de confirmadas e o horário em que chegou ao total (desempate). Não muda depois de gerado.';

-- O trigger de campanha lê indicacao_apuracao: só pode ser criado depois dela.
drop trigger if exists indicacao_campanhas_antes on public.indicacao_campanhas;
create trigger indicacao_campanhas_antes
  before insert or update on public.indicacao_campanhas
  for each row execute function public.indicacao_campanhas_antes();

-- ─── Ranking (view) ─────────────────────────────────────────────────────────
--
-- Ranking = total de confirmadas. Empate: quem chegou primeiro ao total, ou
-- seja, o MENOR horário da última confirmada. Bloqueado vai pro fim.
-- `seguiram` é exibido mas não entra na ordem.
-- security_invoker: a loja logada só enxerga a própria conta pela RLS.

drop view if exists public.indicacao_ranking;
create view public.indicacao_ranking
with (security_invoker = true)
as
select
  p.id            as participante_id,
  p.campanha_id,
  p.user_id,
  p.nome,
  p.codigo,
  p.origem,
  p.bloqueado,
  p.lead_id,
  p.criado_em,
  coalesce(cl.cliques, 0)     as cliques,
  coalesce(i.cadastros, 0)    as cadastros,
  coalesce(i.confirmadas, 0)  as confirmadas,
  coalesce(i.invalidas, 0)    as invalidas,
  coalesce(i.seguiram, 0)     as seguiram,
  i.atingiu_em,
  row_number() over (
    partition by p.campanha_id
    order by p.bloqueado asc, coalesce(i.confirmadas, 0) desc, i.atingiu_em asc nulls last, p.criado_em asc
  ) as posicao
from public.indicacao_participantes p
left join (
  select participante_id, count(*)::int as cliques
  from public.indicacao_cliques group by participante_id
) cl on cl.participante_id = p.id
left join (
  select participante_id,
         count(*)::int                                                   as cadastros,
         count(*) filter (where status = 'confirmada')::int              as confirmadas,
         count(*) filter (where status = 'invalida')::int                as invalidas,
         count(*) filter (where situacao_follow in ('seguiu'))::int      as seguiram,
         max(confirmada_em) filter (where status = 'confirmada')         as atingiu_em
  from public.indicacoes group by participante_id
) i on i.participante_id = p.id
where p.confirmado_em is not null;

-- ─── RLS ────────────────────────────────────────────────────────────────────

alter table public.indicacao_campanhas               enable row level security;
alter table public.indicacao_participantes           enable row level security;
alter table public.indicacao_cliques                 enable row level security;
alter table public.indicacoes                        enable row level security;
alter table public.indicacao_revisoes                enable row level security;
alter table public.indicacao_seguidores_importacoes  enable row level security;
alter table public.indicacao_seguidores              enable row level security;
alter table public.indicacao_apuracao                enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'indicacao_campanhas', 'indicacao_participantes', 'indicacao_cliques', 'indicacoes',
    'indicacao_revisoes', 'indicacao_seguidores_importacoes', 'indicacao_seguidores',
    'indicacao_apuracao'
  ] loop
    execute format('drop policy if exists %I on public.%I', t || '_dono_le', t);
    execute format('create policy %I on public.%I for select to authenticated using (auth.uid() = user_id)',
                   t || '_dono_le', t);
    execute format('drop policy if exists %I on public.%I', t || '_service_role', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)',
                   t || '_service_role', t);
  end loop;
end $$;

-- A loja cria e edita a própria campanha. Apagar só enquanto não está no ar.
drop policy if exists indicacao_campanhas_dono_cria on public.indicacao_campanhas;
create policy indicacao_campanhas_dono_cria on public.indicacao_campanhas
  for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists indicacao_campanhas_dono_edita on public.indicacao_campanhas;
create policy indicacao_campanhas_dono_edita on public.indicacao_campanhas
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists indicacao_campanhas_dono_apaga on public.indicacao_campanhas;
create policy indicacao_campanhas_dono_apaga on public.indicacao_campanhas
  for delete to authenticated using (auth.uid() = user_id and status in ('rascunho', 'teste'));

-- Bloquear participante (ex.: fraude). Só a coluna `bloqueado` muda pela tela.
drop policy if exists indicacao_participantes_dono_edita on public.indicacao_participantes;
create policy indicacao_participantes_dono_edita on public.indicacao_participantes
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
revoke update on public.indicacao_participantes from authenticated;
grant update (bloqueado) on public.indicacao_participantes to authenticated;

-- Anônimo não lê nada direto: a página pública passa pela Edge Function.
revoke all on public.indicacao_campanhas, public.indicacao_participantes, public.indicacao_cliques,
  public.indicacoes, public.indicacao_revisoes, public.indicacao_seguidores_importacoes,
  public.indicacao_seguidores, public.indicacao_apuracao, public.indicacao_ranking from anon;

-- ─── Funções do servidor (só service_role) ──────────────────────────────────

-- Cria ou devolve o participante de um telefone. Usado no laço do send-campaign:
-- o mesmo telefone sempre recebe o MESMO código, no primeiro lote e na retomada.
create or replace function public.indicacao_participante_garantir(
  p_campanha_id uuid, p_telefone text, p_nome text, p_lead_id uuid default null,
  p_origem text default 'disparo'
)
returns table (participante_id uuid, codigo text, token_privado text)
language plpgsql
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_camp   public.indicacao_campanhas%rowtype;
  v_chave  text := public.chave_telefone_br(p_telefone);
  v_nome   text := coalesce(nullif(trim(p_nome), ''), 'Cliente');
  v_base   text;
  tentativa int;
begin
  select * into v_camp from public.indicacao_campanhas where id = p_campanha_id;
  if not found then
    raise exception 'campanha de indicação não encontrada' using errcode = 'P0002';
  end if;
  if v_chave is null then
    raise exception 'telefone inválido' using errcode = '22023';
  end if;

  -- Primeiro nome sem acento vira a parte legível do código: /i/marcos-7k2p.
  v_base := left(regexp_replace(coalesce(public.indicacao_texto_normal(split_part(v_nome, ' ', 1)), ''),
                                '[^a-z]', '', 'g'), 12);
  if v_base = '' or v_base = 'cliente' then
    v_base := 'amigo';
  end if;

  for tentativa in 1..6 loop
    begin
      insert into public.indicacao_participantes
        (campanha_id, user_id, lead_id, nome, telefone, telefone_chave, codigo, token_privado,
         origem, confirmado_em)
      values
        (p_campanha_id, v_camp.user_id, p_lead_id, v_nome, regexp_replace(p_telefone, '\D', '', 'g'),
         v_chave, v_base || '-' || lower(public.indicacao_codigo_aleatorio(4)),
         replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
         p_origem, case when p_origem = 'geral' then null else now() end)
      on conflict (campanha_id, telefone_chave) do nothing;
      exit;
    exception when unique_violation then
      -- colisão de código (raríssimo): tenta outro
      if tentativa = 6 then raise; end if;
    end;
  end loop;

  return query
    select ip.id, ip.codigo, ip.token_privado
    from public.indicacao_participantes ip
    where ip.campanha_id = p_campanha_id and ip.telefone_chave = v_chave;
end;
$$;

-- Aceita cadastro e confirmação? Ativa dentro do período, ou em teste.
create or replace function public.indicacao_aberta(c public.indicacao_campanhas)
returns boolean
language sql
stable
set search_path = public
as $$
  select (c.status = 'ativa' and now() >= c.inicio and now() <= c.fim)
      or (c.status = 'teste' and (c.fim is null or now() <= c.fim));
$$;

create or replace function public.indicacao_situacao(c public.indicacao_campanhas)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when c.status = 'ativa' and now() < c.inicio then 'nao_comecou'
    when public.indicacao_aberta(c) then 'aberta'
    when c.status in ('encerrada', 'apurada') or (c.fim is not null and now() > c.fim) then 'encerrada'
    else 'indisponivel'
  end;
$$;

-- Dados públicos do convite. NUNCA devolve telefone.
create or replace function public.indicacao_convite(p_codigo text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_p public.indicacao_participantes%rowtype;
  v_c public.indicacao_campanhas%rowtype;
  v_loja record;
begin
  select * into v_p from public.indicacao_participantes
   where codigo = lower(trim(p_codigo)) and confirmado_em is not null;
  if not found or v_p.bloqueado then
    return jsonb_build_object('ok', false, 'erro', 'codigo_invalido');
  end if;
  select * into v_c from public.indicacao_campanhas where id = v_p.campanha_id;
  select company_name, logo_url into v_loja from public.company_settings where user_id = v_c.user_id;

  return jsonb_build_object(
    'ok', true,
    'convidante', split_part(v_p.nome, ' ', 1),
    'campanha', public.indicacao_campanha_publica(v_c),
    'loja', jsonb_build_object('nome', v_loja.company_name, 'logo_url', v_loja.logo_url)
  );
end;
$$;

-- O que da campanha pode aparecer em página pública. Prêmio e regulamento só
-- com a campanha ATIVA (em teste ainda não são oficiais).
create or replace function public.indicacao_campanha_publica(c public.indicacao_campanhas)
returns jsonb
language sql
stable
set search_path = public
as $$
  select jsonb_build_object(
    'nome', c.nome,
    'slug', c.slug,
    'status', c.status,
    'aberta', public.indicacao_aberta(c),
    'situacao', public.indicacao_situacao(c),
    'inicio', c.inicio,
    'fim', c.fim,
    'cidades', c.cidades,
    'instagram', c.instagram,
    'premio', case when c.status = 'ativa' then c.premio_texto end,
    'regulamento_url', case when c.status = 'ativa' then c.regulamento_url end,
    'numero_autorizacao', case when c.status = 'ativa' then c.numero_autorizacao end
  );
$$;

-- Registra 1 clique. No máximo 1 por visitante por dia (índice único).
create or replace function public.indicacao_registrar_clique(p_codigo text, p_visitante_hash text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p public.indicacao_participantes%rowtype;
  v_c public.indicacao_campanhas%rowtype;
begin
  if coalesce(length(p_visitante_hash), 0) < 16 then
    return false;
  end if;
  select * into v_p from public.indicacao_participantes
   where codigo = lower(trim(p_codigo)) and confirmado_em is not null and not bloqueado;
  if not found then return false; end if;
  select * into v_c from public.indicacao_campanhas where id = v_p.campanha_id;
  if not public.indicacao_aberta(v_c) then return false; end if;

  insert into public.indicacao_cliques (campanha_id, user_id, participante_id, visitante_hash)
  values (v_p.campanha_id, v_p.user_id, v_p.id, p_visitante_hash)
  on conflict (participante_id, visitante_hash, dia) do nothing;
  return found;
end;
$$;

-- Cadastro do amigo pela página /i/:codigo. Devolve o código IND- pra
-- confirmar pelo WhatsApp. NUNCA devolve telefone.
create or replace function public.indicacao_cadastrar(
  p_codigo text, p_nome text, p_telefone text, p_cidade text, p_instagram text,
  p_quer_trocar boolean, p_consentimento boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p      public.indicacao_participantes%rowtype;
  v_c      public.indicacao_campanhas%rowtype;
  v_chave  text := public.chave_telefone_br(p_telefone);
  v_nome   text := trim(coalesce(p_nome, ''));
  v_codigo text;
  v_exist  public.indicacoes%rowtype;
  tentativa int;
begin
  select * into v_p from public.indicacao_participantes
   where codigo = lower(trim(p_codigo)) and confirmado_em is not null and not bloqueado;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'codigo_invalido');
  end if;
  select * into v_c from public.indicacao_campanhas where id = v_p.campanha_id;
  if not public.indicacao_aberta(v_c) then
    return jsonb_build_object('ok', false, 'erro', public.indicacao_situacao(v_c));
  end if;
  if p_consentimento is not true then
    return jsonb_build_object('ok', false, 'erro', 'sem_consentimento');
  end if;
  if length(v_nome) < 2 or length(v_nome) > 80 then
    return jsonb_build_object('ok', false, 'erro', 'nome_invalido');
  end if;
  if v_chave is null or v_chave !~ '^55[0-9]{10}$' then
    return jsonb_build_object('ok', false, 'erro', 'telefone_invalido');
  end if;

  if exists (select 1 from public.indicacoes
              where campanha_id = v_c.id and telefone_chave = v_chave and status = 'confirmada') then
    return jsonb_build_object('ok', false, 'erro', 'ja_indicado');
  end if;

  -- Mesmo amigo no mesmo link de novo: devolve o código que já existe.
  select * into v_exist from public.indicacoes
   where participante_id = v_p.id and telefone_chave = v_chave and status = 'pendente'
   order by criado_em desc limit 1;
  if found then
    return jsonb_build_object('ok', true, 'codigo_confirmacao', v_exist.codigo_confirmacao,
                              'whatsapp_numero', v_c.whatsapp_numero);
  end if;

  for tentativa in 1..6 loop
    v_codigo := 'IND-' || public.indicacao_codigo_aleatorio(8);
    begin
      insert into public.indicacoes
        (campanha_id, user_id, participante_id, nome, telefone, telefone_chave, cidade, instagram,
         quer_trocar_carro, consentimento_em, codigo_confirmacao)
      values
        (v_c.id, v_c.user_id, v_p.id, left(v_nome, 80), regexp_replace(p_telefone, '\D', '', 'g'),
         v_chave, nullif(left(trim(coalesce(p_cidade, '')), 80), ''),
         public.indicacao_normalizar_arroba(p_instagram), p_quer_trocar, now(), v_codigo);
      exit;
    exception when unique_violation then
      if tentativa = 6 then raise; end if;
    end;
  end loop;

  return jsonb_build_object('ok', true, 'codigo_confirmacao', v_codigo,
                            'whatsapp_numero', v_c.whatsapp_numero);
end;
$$;

-- Confirmação pelo WhatsApp (chamada pelo whatsapp-webhook).
--
-- `p_telefone` é o `from` da Meta, nunca o digitado. Uma transação só, com a
-- linha travada: repetida ou simultânea não pontua duas vezes.
--
-- resultado: confirmada | invalida | ja_confirmada | ja_invalida |
--            telefone_diferente | codigo_inexistente | encerrada
create or replace function public.indicacao_confirmar(p_user_id uuid, p_codigo text, p_telefone text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_i       public.indicacoes%rowtype;
  v_c       public.indicacao_campanhas%rowtype;
  v_p       public.indicacao_participantes%rowtype;
  v_chave   text := public.chave_telefone_br(p_telefone);
  v_corte   timestamptz;
  v_motivo  text;
  v_amigo   record;
begin
  select * into v_i from public.indicacoes
   where codigo_confirmacao = upper(trim(p_codigo)) and user_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('resultado', 'codigo_inexistente');
  end if;

  select * into v_c from public.indicacao_campanhas where id = v_i.campanha_id;
  select * into v_p from public.indicacao_participantes where id = v_i.participante_id;

  if v_i.status = 'confirmada' then
    return jsonb_build_object('resultado', 'ja_confirmada', 'campanha', v_c.nome);
  end if;
  if v_i.status = 'invalida' then
    return jsonb_build_object('resultado', 'ja_invalida', 'motivo', v_i.motivo);
  end if;
  if not public.indicacao_aberta(v_c) then
    return jsonb_build_object('resultado', 'encerrada', 'campanha', v_c.nome);
  end if;
  if v_chave is null or v_chave <> v_i.telefone_chave then
    -- Não muda o status: a pessoa pode refazer o cadastro com o número certo.
    return jsonb_build_object('resultado', 'telefone_diferente');
  end if;

  v_corte := coalesce(v_c.inicio, v_c.criado_em);

  v_motivo := case
    when v_p.bloqueado then
      'Quem indicou está bloqueado nesta campanha'
    when v_i.telefone_chave = v_p.telefone_chave then
      'Autoindicação: o indicado é o próprio participante'
    when exists (select 1 from jsonb_array_elements_text(v_c.telefones_funcionarios) f
                  where public.chave_telefone_br(f) = v_i.telefone_chave) then
      'Telefone de funcionário da loja'
    when exists (select 1 from public.indicacoes o
                  where o.campanha_id = v_c.id and o.telefone_chave = v_i.telefone_chave
                    and o.status = 'confirmada') then
      'Este WhatsApp já foi confirmado por outro link'
    when exists (select 1 from public.indicacao_participantes op
                  where op.campanha_id = v_c.id and op.telefone_chave = v_i.telefone_chave) then
      'Já é participante desta campanha'
    when jsonb_array_length(v_c.cidades) > 0
         and not exists (select 1 from jsonb_array_elements_text(v_c.cidades) ci
                          where public.indicacao_texto_normal(ci) = public.indicacao_texto_normal(v_i.cidade)) then
      'Cidade fora da lista da campanha: ' || coalesce(v_i.cidade, '(não informada)')
    when exists (select 1 from public.leads l
                  where l.user_id = v_c.user_id
                    and public.chave_telefone_br(l.phone) = v_i.telefone_chave
                    and l.created_at < v_corte) then
      'Contato já era cliente da loja antes do início da campanha'
    else null
  end;

  -- O código chegou pelo WhatsApp certo, valendo ou não. É o que permite à loja
  -- restaurar uma inválida como confirmada (e não como pendente).
  update public.indicacoes set codigo_recebido_em = now() where id = v_i.id;

  if v_motivo is null then
    begin
      update public.indicacoes
         set status = 'confirmada', confirmada_em = now(), atualizado_em = now()
       where id = v_i.id;
    exception when unique_violation then
      -- Corrida com outra confirmação do mesmo telefone em outro link.
      v_motivo := 'Este WhatsApp já foi confirmado por outro link';
    end;
  end if;

  if v_motivo is not null then
    update public.indicacoes
       set status = 'invalida', motivo = v_motivo, atualizado_em = now()
     where id = v_i.id;
    return jsonb_build_object('resultado', 'invalida', 'motivo', v_motivo, 'campanha', v_c.nome);
  end if;

  -- Lead: origem indicação e "pensa em trocar". Só o lead que nasceu na
  -- campanha (o webhook acabou de criar), nunca um cliente antigo.
  update public.leads
     set source = 'indicacao', quer_trocar_carro = v_i.quer_trocar_carro, updated_at = now()
   where user_id = v_c.user_id
     and public.chave_telefone_br(phone) = v_i.telefone_chave
     and created_at >= v_corte;

  -- O amigo confirmado ganha o próprio link e pode participar.
  select * into v_amigo
    from public.indicacao_participante_garantir(v_c.id, v_i.telefone, v_i.nome, null, 'amigo');

  return jsonb_build_object(
    'resultado', 'confirmada',
    'campanha', v_c.nome,
    'nome', split_part(v_i.nome, ' ', 1),
    'convidante', split_part(v_p.nome, ' ', 1),
    'instagram', v_c.instagram,
    'link_proprio', rtrim(v_c.base_url, '/') || '/i/' || v_amigo.codigo,
    'link_posicao', rtrim(v_c.base_url, '/') || '/posicao/' || v_amigo.token_privado
  );
end;
$$;

-- Link geral (/participar/:slug): a pessoa informa nome e WhatsApp e recebe um
-- código PAR- pra mandar pelo WhatsApp da loja. Só depois disso o link dela
-- funciona — assim ninguém se inscreve com o telefone de outra pessoa.
create or replace function public.indicacao_participar_iniciar(
  p_slug text, p_nome text, p_telefone text, p_consentimento boolean
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c      public.indicacao_campanhas%rowtype;
  v_chave  text := public.chave_telefone_br(p_telefone);
  v_nome   text := trim(coalesce(p_nome, ''));
  v_p      record;
  v_codigo text;
  tentativa int;
begin
  select * into v_c from public.indicacao_campanhas where slug = lower(trim(p_slug));
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'campanha_invalida');
  end if;
  if not public.indicacao_aberta(v_c) then
    return jsonb_build_object('ok', false, 'erro', public.indicacao_situacao(v_c));
  end if;
  if p_consentimento is not true then
    return jsonb_build_object('ok', false, 'erro', 'sem_consentimento');
  end if;
  if length(v_nome) < 2 or length(v_nome) > 80 then
    return jsonb_build_object('ok', false, 'erro', 'nome_invalido');
  end if;
  if v_chave is null or v_chave !~ '^55[0-9]{10}$' then
    return jsonb_build_object('ok', false, 'erro', 'telefone_invalido');
  end if;
  if exists (select 1 from jsonb_array_elements_text(v_c.telefones_funcionarios) f
              where public.chave_telefone_br(f) = v_chave) then
    return jsonb_build_object('ok', false, 'erro', 'funcionario');
  end if;

  select * into v_p from public.indicacao_participante_garantir(v_c.id, p_telefone, v_nome, null, 'geral');
  if exists (select 1 from public.indicacao_participantes where id = v_p.participante_id and bloqueado) then
    return jsonb_build_object('ok', false, 'erro', 'bloqueado');
  end if;

  for tentativa in 1..6 loop
    v_codigo := 'PAR-' || public.indicacao_codigo_aleatorio(8);
    begin
      update public.indicacao_participantes
         set codigo_participacao = v_codigo
       where id = v_p.participante_id;
      exit;
    exception when unique_violation then
      if tentativa = 6 then raise; end if;
    end;
  end loop;

  return jsonb_build_object('ok', true, 'codigo_confirmacao', v_codigo,
                            'whatsapp_numero', v_c.whatsapp_numero);
end;
$$;

-- Confirmação do link geral pelo WhatsApp. resultado: confirmado |
-- ja_participa | telefone_diferente | codigo_inexistente | encerrada
create or replace function public.indicacao_participar_confirmar(
  p_user_id uuid, p_codigo text, p_telefone text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_p public.indicacao_participantes%rowtype;
  v_c public.indicacao_campanhas%rowtype;
  v_chave text := public.chave_telefone_br(p_telefone);
  v_ja boolean;
begin
  select * into v_p from public.indicacao_participantes
   where codigo_participacao = upper(trim(p_codigo)) and user_id = p_user_id
   for update;
  if not found then
    return jsonb_build_object('resultado', 'codigo_inexistente');
  end if;
  select * into v_c from public.indicacao_campanhas where id = v_p.campanha_id;
  if not public.indicacao_aberta(v_c) then
    return jsonb_build_object('resultado', 'encerrada', 'campanha', v_c.nome);
  end if;
  if v_chave is null or v_chave <> v_p.telefone_chave then
    return jsonb_build_object('resultado', 'telefone_diferente');
  end if;
  if v_p.bloqueado then
    return jsonb_build_object('resultado', 'codigo_inexistente');
  end if;

  v_ja := v_p.confirmado_em is not null;
  if not v_ja then
    update public.indicacao_participantes set confirmado_em = now() where id = v_p.id;
  end if;

  return jsonb_build_object(
    'resultado', case when v_ja then 'ja_participa' else 'confirmado' end,
    'campanha', v_c.nome,
    'nome', split_part(v_p.nome, ' ', 1),
    'instagram', v_c.instagram,
    'link_proprio', rtrim(v_c.base_url, '/') || '/i/' || v_p.codigo,
    'link_posicao', rtrim(v_c.base_url, '/') || '/posicao/' || v_p.token_privado
  );
end;
$$;

-- Página /posicao/:token. Outros participantes só com primeiro nome + inicial.
create or replace function public.indicacao_posicao(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_p     public.indicacao_participantes%rowtype;
  v_c     public.indicacao_campanhas%rowtype;
  v_eu    record;
  v_acima record;
  v_loja  record;
  v_top   jsonb;
begin
  if coalesce(length(p_token), 0) < 32 then
    return jsonb_build_object('ok', false, 'erro', 'token_invalido');
  end if;
  select * into v_p from public.indicacao_participantes
   where token_privado = p_token and confirmado_em is not null;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'token_invalido');
  end if;
  select * into v_c from public.indicacao_campanhas where id = v_p.campanha_id;
  select company_name, logo_url into v_loja from public.company_settings where user_id = v_c.user_id;

  select * into v_eu from public.indicacao_ranking where participante_id = v_p.id;
  select * into v_acima from public.indicacao_ranking
   where campanha_id = v_c.id and posicao = v_eu.posicao - 1;

  select coalesce(jsonb_agg(jsonb_build_object(
           'posicao', r.posicao,
           'nome', split_part(r.nome, ' ', 1)
                   || coalesce(' ' || nullif(left(split_part(r.nome, ' ', 2), 1), '') || '.', ''),
           'confirmadas', r.confirmadas,
           'voce', r.participante_id = v_p.id
         ) order by r.posicao), '[]'::jsonb)
    into v_top
    from public.indicacao_ranking r
   where r.campanha_id = v_c.id and r.posicao <= 10 and r.confirmadas > 0 and not r.bloqueado;

  return jsonb_build_object(
    'ok', true,
    'nome', split_part(v_p.nome, ' ', 1),
    'bloqueado', v_p.bloqueado,
    'posicao', case when v_eu.confirmadas > 0 then v_eu.posicao end,
    'confirmadas', coalesce(v_eu.confirmadas, 0),
    'cadastros', coalesce(v_eu.cadastros, 0),
    'falta_para_subir', case
        when v_acima is null then 0
        else greatest(v_acima.confirmadas - coalesce(v_eu.confirmadas, 0) + 1, 1)
      end,
    'link', rtrim(v_c.base_url, '/') || '/i/' || v_p.codigo,
    'campanha', public.indicacao_campanha_publica(v_c),
    'loja', jsonb_build_object('nome', v_loja.company_name, 'logo_url', v_loja.logo_url),
    'ranking', v_top
  );
end;
$$;

-- Dados públicos do link geral.
create or replace function public.indicacao_campanha_por_slug(p_slug text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_c public.indicacao_campanhas%rowtype;
  v_loja record;
begin
  select * into v_c from public.indicacao_campanhas
   where slug = lower(trim(p_slug)) and status <> 'rascunho';
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'campanha_invalida');
  end if;
  select company_name, logo_url into v_loja from public.company_settings where user_id = v_c.user_id;
  return jsonb_build_object(
    'ok', true,
    'campanha', public.indicacao_campanha_publica(v_c),
    'loja', jsonb_build_object('nome', v_loja.company_name, 'logo_url', v_loja.logo_url)
  );
end;
$$;

-- ─── Funções do painel (loja logada; conferem o dono) ───────────────────────

-- Invalidar ou restaurar exige motivo e fica registrado.
create or replace function public.indicacao_revisar(p_indicacao_id uuid, p_acao text, p_motivo text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_i public.indicacoes%rowtype;
  v_novo text;
begin
  select * into v_i from public.indicacoes where id = p_indicacao_id for update;
  if not found or v_i.user_id is distinct from auth.uid() then
    raise exception 'Indicação não encontrada.' using errcode = 'P0002';
  end if;
  if length(trim(coalesce(p_motivo, ''))) < 3 then
    raise exception 'Escreva o motivo.' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.indicacao_campanhas c where c.id = v_i.campanha_id and c.status = 'apurada') then
    raise exception 'Campanha já apurada: o resultado não muda mais.' using errcode = 'P0001';
  end if;

  if p_acao = 'invalidar' then
    if v_i.status = 'invalida' then
      raise exception 'Já está inválida.' using errcode = 'P0001';
    end if;
    v_novo := 'invalida';
    update public.indicacoes
       set status = 'invalida', motivo = trim(p_motivo), atualizado_em = now()
     where id = v_i.id;
  elsif p_acao = 'restaurar' then
    if v_i.status <> 'invalida' then
      raise exception 'Só dá pra restaurar indicação inválida.' using errcode = 'P0001';
    end if;
    -- Volta como confirmada se a pessoa chegou a confirmar pelo WhatsApp;
    -- senão volta a pendente.
    v_novo := case when v_i.codigo_recebido_em is not null then 'confirmada' else 'pendente' end;
    begin
      update public.indicacoes
         set status = v_novo, motivo = null,
             confirmada_em = case when v_novo = 'confirmada' then coalesce(confirmada_em, codigo_recebido_em) end,
             atualizado_em = now()
       where id = v_i.id;
    exception when unique_violation then
      raise exception 'Este WhatsApp já tem outra indicação confirmada nesta campanha.' using errcode = 'P0001';
    end;
  else
    raise exception 'Ação inválida.' using errcode = 'P0001';
  end if;

  insert into public.indicacao_revisoes (user_id, indicacao_id, acao, motivo, status_antes, status_depois, autor)
  values (v_i.user_id, v_i.id, p_acao, trim(p_motivo), v_i.status, v_novo, auth.uid());

  return jsonb_build_object('ok', true, 'status', v_novo);
end;
$$;

-- Importa a lista de seguidores (já lida dos arquivos pela tela) e recalcula
-- `situacao_follow`. Lista vazia é recusada: nunca apaga a anterior.
create or replace function public.indicacao_importar_seguidores(
  p_campanha_id uuid, p_usuarios text[], p_arquivos int default 1
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c       public.indicacao_campanhas%rowtype;
  v_imp     uuid;
  v_base    uuid;
  v_eh_base boolean;
  v_total   int;
begin
  select * into v_c from public.indicacao_campanhas where id = p_campanha_id;
  if not found or v_c.user_id is distinct from auth.uid() then
    raise exception 'Campanha não encontrada.' using errcode = 'P0002';
  end if;
  if v_c.status = 'apurada' then
    raise exception 'Campanha já apurada: o resultado não muda mais.' using errcode = 'P0001';
  end if;

  select count(distinct u) into v_total
    from unnest(p_usuarios) u0, lateral (select public.indicacao_normalizar_arroba(u0) as u) x
   where u is not null;
  if coalesce(v_total, 0) = 0 then
    raise exception 'O arquivo não tem nenhum seguidor. A importação anterior foi mantida.' using errcode = 'P0001';
  end if;

  -- A primeira importação feita ANTES do início é a lista base.
  v_eh_base := not exists (select 1 from public.indicacao_seguidores_importacoes where campanha_id = v_c.id)
               and (v_c.inicio is null or now() < v_c.inicio);

  insert into public.indicacao_seguidores_importacoes (user_id, campanha_id, arquivos, total, eh_base)
  values (v_c.user_id, v_c.id, greatest(coalesce(p_arquivos, 1), 1), v_total, v_eh_base)
  returning id into v_imp;

  insert into public.indicacao_seguidores (importacao_id, user_id, campanha_id, usuario)
  select distinct v_imp, v_c.user_id, v_c.id, x.u
    from unnest(p_usuarios) u0, lateral (select public.indicacao_normalizar_arroba(u0) as u) x
   where x.u is not null;

  select id into v_base from public.indicacao_seguidores_importacoes
   where campanha_id = v_c.id and eh_base order by criado_em asc limit 1;

  update public.indicacoes i
     set situacao_follow = case
           when i.instagram is null then 'sem_arroba'
           when exists (select 1 from public.indicacao_seguidores s
                         where s.importacao_id = v_imp and s.usuario = i.instagram) then
             case when v_base is not null and v_base <> v_imp and exists (
                    select 1 from public.indicacao_seguidores s
                     where s.importacao_id = v_base and s.usuario = i.instagram)
                  then 'ja_seguia' else 'seguiu' end
           when exists (select 1 from public.indicacao_seguidores s
                         where s.campanha_id = v_c.id and s.importacao_id <> v_imp and s.usuario = i.instagram) then
             'saiu'
           else 'nao_encontrado'
         end,
         atualizado_em = now()
   where i.campanha_id = v_c.id;

  return jsonb_build_object('ok', true, 'total', v_total, 'eh_base', v_eh_base, 'tem_base', v_base is not null);
end;
$$;

-- Apuração: só depois do fim. Congela posição, total e horário de desempate
-- numa tabela à parte: mudança posterior nas indicações não mexe nela.
-- Enquanto a campanha não está `apurada`, a loja pode revisar (invalidar ou
-- restaurar) e GERAR DE NOVO. Marcar `apurada` é o passo final e trava tudo.
create or replace function public.indicacao_apurar(p_campanha_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_c public.indicacao_campanhas%rowtype;
  v_n int;
begin
  select * into v_c from public.indicacao_campanhas where id = p_campanha_id for update;
  if not found or v_c.user_id is distinct from auth.uid() then
    raise exception 'Campanha não encontrada.' using errcode = 'P0002';
  end if;
  if v_c.fim is null or now() <= v_c.fim then
    raise exception 'A apuração só pode ser gerada depois do fim da campanha.' using errcode = 'P0001';
  end if;
  if v_c.status = 'apurada' then
    raise exception 'A campanha já está apurada: o resultado não muda mais.' using errcode = 'P0001';
  end if;
  delete from public.indicacao_apuracao where campanha_id = v_c.id;

  insert into public.indicacao_apuracao (campanha_id, posicao, user_id, participante_id, nome, total, atingiu_em)
  select r.campanha_id, row_number() over (order by r.posicao), r.user_id, r.participante_id, r.nome,
         r.confirmadas, r.atingiu_em
    from public.indicacao_ranking r
   where r.campanha_id = v_c.id and r.confirmadas > 0 and not r.bloqueado;
  get diagnostics v_n = row_count;

  if v_c.status not in ('encerrada', 'apurada') then
    update public.indicacao_campanhas set status = 'encerrada' where id = v_c.id;
  end if;

  return jsonb_build_object('ok', true, 'colocados', v_n);
end;
$$;

-- ─── Permissões das funções ─────────────────────────────────────────────────

revoke all on function public.indicacao_participante_garantir(uuid, text, text, uuid, text) from public, anon, authenticated;
revoke all on function public.indicacao_convite(text) from public, anon, authenticated;
revoke all on function public.indicacao_registrar_clique(text, text) from public, anon, authenticated;
revoke all on function public.indicacao_cadastrar(text, text, text, text, text, boolean, boolean) from public, anon, authenticated;
revoke all on function public.indicacao_confirmar(uuid, text, text) from public, anon, authenticated;
revoke all on function public.indicacao_participar_iniciar(text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.indicacao_participar_confirmar(uuid, text, text) from public, anon, authenticated;
revoke all on function public.indicacao_posicao(text) from public, anon, authenticated;
revoke all on function public.indicacao_campanha_por_slug(text) from public, anon, authenticated;

grant execute on function public.indicacao_participante_garantir(uuid, text, text, uuid, text) to service_role;
grant execute on function public.indicacao_convite(text) to service_role;
grant execute on function public.indicacao_registrar_clique(text, text) to service_role;
grant execute on function public.indicacao_cadastrar(text, text, text, text, text, boolean, boolean) to service_role;
grant execute on function public.indicacao_confirmar(uuid, text, text) to service_role;
grant execute on function public.indicacao_participar_iniciar(text, text, text, boolean) to service_role;
grant execute on function public.indicacao_participar_confirmar(uuid, text, text) to service_role;
grant execute on function public.indicacao_posicao(text) to service_role;
grant execute on function public.indicacao_campanha_por_slug(text) to service_role;

revoke all on function public.indicacao_revisar(uuid, text, text) from public, anon;
revoke all on function public.indicacao_importar_seguidores(uuid, text[], int) from public, anon;
revoke all on function public.indicacao_apurar(uuid) from public, anon;
grant execute on function public.indicacao_revisar(uuid, text, text) to authenticated, service_role;
grant execute on function public.indicacao_importar_seguidores(uuid, text[], int) to authenticated, service_role;
grant execute on function public.indicacao_apurar(uuid) to authenticated, service_role;
