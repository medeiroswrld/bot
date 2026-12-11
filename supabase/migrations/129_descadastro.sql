-- ============================================================================
-- 129 — Descadastro (SAIR / PARAR / VOLTAR)
-- ============================================================================
--
-- ── O buraco ──────────────────────────────────────────────────────────────
--
-- Os modelos de disparo prometem "responda SAIR para não receber mais", e
-- nada no código tratava isso: o SAIR ia pro assistente como uma mensagem
-- qualquer e a pessoa continuava recebendo campanha, aniversário, aviso de
-- lista de espera e follow-up. Prometer e não cumprir é o que mais gera
-- denúncia — e denúncia derruba template (ver o SCAM da DSC em 20/11).
--
-- ── Como funciona ─────────────────────────────────────────────────────────
--
-- O `whatsapp-webhook` grava aqui quando a mensagem INTEIRA do cliente é SAIR
-- ou PARAR, e apaga quando é VOLTAR. As funções de marketing leem esta tabela
-- antes de mandar:
--   send-campaign, send-birthday-messages, notify-waiting-list-match,
--   enviar-followup e iniciar-conversa (só modelo MARKETING).
-- Atendimento normal (o cliente escreve, o assistente responde) e lembrete de
-- visita marcada continuam funcionando: a pessoa pediu pra não receber OFERTA.
--
-- ── telefone_chave ────────────────────────────────────────────────────────
--
-- `55 + DDD + últimos 8 dígitos` — a mesma `chave` de `src/lib/phone.js` e de
-- `_shared/telefone.ts`. Ignora o nono dígito de propósito: a Meta manda o
-- número do cliente como 5515XXXXXXXX e a planilha da loja tem 55159XXXXXXXX.
-- Gravar o número cru faria o SAIR não pegar no disparo seguinte.
-- Número estrangeiro (fora do padrão brasileiro) usa todos os dígitos.
--
-- ── Quem escreve ──────────────────────────────────────────────────────────
--
-- Só o servidor (service_role). A loja LÊ (pra mostrar o número na tela da
-- campanha) mas não apaga: o descadastro é do cliente, não da loja. Quem quer
-- voltar responde VOLTAR.
--
-- Idempotente: pode ser reexecutada sem erro.
-- ============================================================================

create table if not exists public.contatos_descadastrados (
  id              uuid        primary key default gen_random_uuid(),
  user_id         uuid        not null references auth.users(id) on delete cascade,
  telefone_chave  text        not null,
  origem          text        not null default 'whatsapp',
  criado_em       timestamptz not null default now()
);

alter table public.contatos_descadastrados
  drop constraint if exists contatos_descadastrados_chave_check;
alter table public.contatos_descadastrados
  add constraint contatos_descadastrados_chave_check
    check (telefone_chave ~ '^[0-9]{8,15}$');

create unique index if not exists contatos_descadastrados_loja_telefone
  on public.contatos_descadastrados (user_id, telefone_chave);

comment on table public.contatos_descadastrados is
  'Quem respondeu SAIR/PARAR para uma loja. Bloqueia campanha, aniversário, aviso de lista de espera, follow-up e modelo MARKETING pelo iniciar-conversa. Atendimento e lembrete de visita continuam. VOLTAR apaga a linha.';
comment on column public.contatos_descadastrados.telefone_chave is
  '55 + DDD + últimos 8 dígitos (ignora o nono dígito), igual à chave de src/lib/phone.js. Número estrangeiro: todos os dígitos.';
comment on column public.contatos_descadastrados.origem is
  'Por onde a pessoa saiu. whatsapp = respondeu SAIR/PARAR na conversa.';

alter table public.contatos_descadastrados enable row level security;

drop policy if exists contatos_descadastrados_dono_le     on public.contatos_descadastrados;
drop policy if exists contatos_descadastrados_service_role on public.contatos_descadastrados;

create policy contatos_descadastrados_dono_le on public.contatos_descadastrados
  for select using (auth.uid() = user_id);
create policy contatos_descadastrados_service_role on public.contatos_descadastrados
  for all using (auth.role() = 'service_role');

-- ── Status novo no disparo ──────────────────────────────────────────────────
--
-- Quem foi retirado da campanha por descadastro vira uma linha `descadastrado`
-- em campaign_sends. Não é `failed` (não houve erro) nem some da lista (a loja
-- precisa ver o número na tela da campanha). O CHECK original nasceu inline na
-- 011, sem nome explícito: procura pelo que existir na coluna e troca.
do $$
declare c text;
begin
  for c in
    select con.conname
      from pg_constraint con
      join pg_class rel on rel.oid = con.conrelid
      join pg_namespace ns on ns.oid = rel.relnamespace
     where ns.nspname = 'public'
       and rel.relname = 'campaign_sends'
       and con.contype = 'c'
       and pg_get_constraintdef(con.oid) ilike '%status%'
  loop
    execute format('alter table public.campaign_sends drop constraint %I', c);
  end loop;
end $$;

alter table public.campaign_sends
  add constraint campaign_sends_status_check
    check (status in ('pending', 'sent', 'delivered', 'read', 'failed', 'descadastrado'));

-- ── A view de "já alcançados" ignora quem nem foi tentado ───────────────────
--
-- Linha `descadastrado` não é envio nem tentativa. Sem este filtro, a pessoa
-- que saiu e depois voltou (VOLTAR) contaria como "já recebeu" e o filtro
-- "pular quem já recebeu" a deixaria de fora para sempre. Mesmas colunas da
-- 125, só o filtro novo no primeiro bloco.
drop view if exists public.telefones_ja_alcancados;

create view public.telefones_ja_alcancados
with (security_invoker = true) as
  select
    cp.user_id,
    regexp_replace(coalesce(cs.customer_phone, ''), '\D', '', 'g') as telefone,
    cs.status                                                      as situacao,
    'campanha'::text                                               as origem
  from public.campaign_sends cs
  join public.campaigns cp on cp.id = cs.campaign_id
  where cs.status <> 'descadastrado'

  union all

  select
    c.user_id,
    regexp_replace(coalesce(c.customer_phone, ''), '\D', '', 'g'),
    coalesce(m.wa_status, 'sent'),
    'envio_ativo'
  from public.messages m
  join public.conversations c on c.id = m.conversation_id
  where m.envio_ativo is not null

  union all

  select
    a.user_id,
    regexp_replace(coalesce(a.customer_phone, ''), '\D', '', 'g'),
    'sent',
    'lembrete_visita'
  from public.appointments a
  where a.reminder_sent_at is not null;

comment on view public.telefones_ja_alcancados is
  'Todo telefone que já recebeu (ou que a loja já tentou alcançar com) um template, por QUALQUER porta: campanha, aviso de lista de espera, conversa iniciada à mão e lembrete de visita. `situacao` permite separar entregue de falha. Aniversário não entra porque aquela função não registra o envio. Linha de campanha `descadastrado` (129) não conta: não foi envio.';
