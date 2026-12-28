-- ============================================================================
-- 140 — Senha do financeiro, conferida no BANCO
-- ============================================================================
--
-- A loja tem um login só, usado por toda a equipe, e toda regra de RLS é
-- `user_id = auth.uid()`. Esconder o menu não adiantaria: com o login da loja
-- dá pra ler o financeiro direto em /rest/v1. Por isso a tranca mora aqui.
--
-- Uma senha de 6 números libera só a sessão daquele aparelho (`session_id` do
-- JWT) por 30 minutos. Cinco erros seguidos bloqueiam por 15 minutos.
--
-- Loja SEM senha definida continua exatamente como antes. A primeira senha (e a
-- esquecida) vem do servidor, por admin_financeiro_definir_senha: recuperar pelo
-- e-mail não serve, porque o login é compartilhado.
--
-- Senha errada DEVOLVE `ok: false`, nunca `raise exception`: o erro desfaria a
-- transação e, junto, a contagem de tentativas.
--
-- Idempotente: pode ser reexecutada sem erro.
-- ============================================================================


-- ── 1. Tabelas ──────────────────────────────────────────────────────────────
create table if not exists public.financeiro_acesso (
  user_id       uuid        primary key references auth.users(id) on delete cascade,
  senha_hash    text        not null,
  tentativas    int         not null default 0,
  bloqueado_ate timestamptz,
  atualizado_em timestamptz not null default now()
);

create table if not exists public.financeiro_sessoes (
  session_id uuid        primary key,
  user_id    uuid        not null references auth.users(id) on delete cascade,
  expira_em  timestamptz not null
);

create index if not exists financeiro_sessoes_user_idx
  on public.financeiro_sessoes (user_id);

alter table public.financeiro_acesso  enable row level security;
alter table public.financeiro_sessoes enable row level security;

-- Tabela nova com RLS precisa da policy da 136.
drop policy if exists exige_2fa on public.financeiro_acesso;
create policy exige_2fa on public.financeiro_acesso
  as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));

drop policy if exists exige_2fa on public.financeiro_sessoes;
create policy exige_2fa on public.financeiro_sessoes
  as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));

-- Ninguém lê pelo navegador: nem o hash, nem quais aparelhos estão abertos.
-- Tudo passa pelas funções abaixo.
revoke all on table public.financeiro_acesso, public.financeiro_sessoes from anon, authenticated;
grant select, insert, update, delete
  on table public.financeiro_acesso, public.financeiro_sessoes to service_role;


-- ── 2. A sessão atual está liberada? ────────────────────────────────────────
--
-- Mesmo modelo da mfa_ok(). Sem auth.uid() é o servidor (edge functions,
-- crons), que continua enxergando tudo.
create or replace function public.financeiro_liberado() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is null
      or not exists (
        select 1 from public.financeiro_acesso a where a.user_id = auth.uid()
      )
      or exists (
        select 1 from public.financeiro_sessoes s
        where s.session_id = nullif(auth.jwt()->>'session_id', '')::uuid
          and s.user_id = auth.uid()
          and s.expira_em > now()
      );
$$;

revoke all on function public.financeiro_liberado() from public, anon;
grant execute on function public.financeiro_liberado() to authenticated, service_role;


-- ── 3. Peças internas (sem grant: só as funções daqui chamam) ───────────────

-- Começo de toda função que a loja chama: barra o 2FA pendente (elas rodam como
-- dona e passam por cima da RLS) e devolve a sessão deste aparelho.
create or replace function public.financeiro_sessao_atual() returns uuid
language plpgsql stable set search_path = '' as $$
declare
  v_sessao uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
begin
  if not public.mfa_ok() then
    raise exception 'Confirme a verificação em duas etapas para continuar.' using errcode = '42501';
  end if;
  if auth.uid() is null or v_sessao is null then
    raise exception 'Não autenticado' using errcode = '42501';
  end if;
  return v_sessao;
end;
$$;

revoke all on function public.financeiro_sessao_atual() from public, anon, authenticated;

create or replace function public.financeiro_senha_fraca(p_senha text) returns boolean
language sql immutable set search_path = '' as $$
  select p_senha is null
      or p_senha !~ '^[0-9]{6}$'
      or p_senha ~ '^(.)\1{5}$'
      or p_senha in ('123456', '654321');
$$;

revoke all on function public.financeiro_senha_fraca(text) from public, anon, authenticated;

-- O único lugar que confere a senha, para abrir e trocar somarem os erros na
-- mesma conta. O `for update` enfileira tentativas simultâneas: sem ele, várias
-- ao mesmo tempo leriam a mesma contagem e furariam o limite de cinco.
create or replace function public.financeiro_confere(p_user_id uuid, p_senha text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v       public.financeiro_acesso%rowtype;
  v_erros int;
  v_ate   timestamptz;
begin
  select * into v from public.financeiro_acesso where user_id = p_user_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'restam', null, 'bloqueado_ate', null);
  end if;

  -- Bloqueada: nem a senha certa passa.
  if v.bloqueado_ate > now() then
    return jsonb_build_object('ok', false, 'restam', 0, 'bloqueado_ate', v.bloqueado_ate);
  end if;

  if v.senha_hash = extensions.crypt(p_senha, v.senha_hash) then
    update public.financeiro_acesso
       set tentativas = 0, bloqueado_ate = null
     where user_id = p_user_id;
    return jsonb_build_object('ok', true, 'restam', 5, 'bloqueado_ate', null);
  end if;

  v_erros := v.tentativas + 1;
  if v_erros >= 5 then
    v_ate := now() + interval '15 minutes';
  end if;
  -- No quinto erro a contagem zera: passado o bloqueio, são cinco de novo.
  update public.financeiro_acesso
     set tentativas    = case when v_ate is null then v_erros else 0 end,
         bloqueado_ate = v_ate
   where user_id = p_user_id;

  return jsonb_build_object('ok', false, 'restam', 5 - v_erros, 'bloqueado_ate', v_ate);
end;
$$;

revoke all on function public.financeiro_confere(uuid, text) from public, anon, authenticated;


-- ── 4. O que a loja chama ───────────────────────────────────────────────────
create or replace function public.financeiro_estado() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_sessao uuid := public.financeiro_sessao_atual();
begin
  return jsonb_build_object(
    'tem_senha', exists (select 1 from public.financeiro_acesso where user_id = auth.uid()),
    'aberto', public.financeiro_liberado(),
    'expira_em', (select expira_em from public.financeiro_sessoes
                   where session_id = v_sessao and user_id = auth.uid() and expira_em > now()),
    'bloqueado_ate', (select bloqueado_ate from public.financeiro_acesso
                       where user_id = auth.uid() and bloqueado_ate > now())
  );
end;
$$;

create or replace function public.financeiro_abrir(p_senha text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_sessao uuid := public.financeiro_sessao_atual();
  v_r      jsonb;
  v_expira timestamptz;
begin
  v_r := public.financeiro_confere(auth.uid(), p_senha);

  if (v_r->>'ok')::boolean then
    delete from public.financeiro_sessoes where user_id = auth.uid() and expira_em <= now();

    v_expira := now() + interval '30 minutes';
    insert into public.financeiro_sessoes (session_id, user_id, expira_em)
    values (v_sessao, auth.uid(), v_expira)
    on conflict (session_id) do update
      set user_id = excluded.user_id, expira_em = excluded.expira_em;
  end if;

  return v_r || jsonb_build_object('expira_em', v_expira);
end;
$$;

-- Só estica o que ainda está aberto: vencida, precisa da senha de novo.
create or replace function public.financeiro_renovar() returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  v_sessao uuid := public.financeiro_sessao_atual();
  v_expira timestamptz;
begin
  update public.financeiro_sessoes
     set expira_em = now() + interval '30 minutes'
   where session_id = v_sessao and user_id = auth.uid() and expira_em > now()
  returning expira_em into v_expira;
  return v_expira;
end;
$$;

create or replace function public.financeiro_trancar() returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_sessao uuid := public.financeiro_sessao_atual();
begin
  delete from public.financeiro_sessoes where session_id = v_sessao and user_id = auth.uid();
end;
$$;

create or replace function public.financeiro_trocar_senha(p_atual text, p_nova text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_sessao uuid := public.financeiro_sessao_atual();
  v_r      jsonb;
  v_motivo text;
begin
  -- A nova é conferida primeiro, para uma senha fraca não gastar tentativa.
  if public.financeiro_senha_fraca(p_nova) then
    return jsonb_build_object('ok', false, 'motivo', 'nova_invalida', 'restam', null, 'bloqueado_ate', null);
  end if;

  v_r := public.financeiro_confere(auth.uid(), p_atual);

  if not (v_r->>'ok')::boolean then
    v_motivo := case when v_r->>'bloqueado_ate' is null then 'atual_errada' else 'bloqueado' end;
  else
    update public.financeiro_acesso
       set senha_hash = extensions.crypt(p_nova, extensions.gen_salt('bf', 10)),
           atualizado_em = now()
     where user_id = auth.uid();
    -- Quem abriu com a senha antiga sai; este aparelho continua como estava.
    delete from public.financeiro_sessoes where user_id = auth.uid() and session_id <> v_sessao;
  end if;

  return v_r || jsonb_build_object('motivo', v_motivo);
end;
$$;

revoke all on function public.financeiro_estado()                    from public, anon;
revoke all on function public.financeiro_abrir(text)                 from public, anon;
revoke all on function public.financeiro_renovar()                   from public, anon;
revoke all on function public.financeiro_trancar()                   from public, anon;
revoke all on function public.financeiro_trocar_senha(text, text)    from public, anon;
grant execute on function public.financeiro_estado()                 to authenticated;
grant execute on function public.financeiro_abrir(text)              to authenticated;
grant execute on function public.financeiro_renovar()                to authenticated;
grant execute on function public.financeiro_trancar()                to authenticated;
grant execute on function public.financeiro_trocar_senha(text, text) to authenticated;


-- ── 5. Primeira senha e senha esquecida (só o servidor) ─────────────────────
create or replace function public.admin_financeiro_definir_senha(p_user_id uuid, p_senha text)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- A senha recusada não entra na mensagem: erro vai parar em log.
  if public.financeiro_senha_fraca(p_senha) then
    raise exception 'Senha fraca: use 6 números, sem repetir o mesmo nem seguir em sequência.'
      using errcode = '22023';
  end if;

  insert into public.financeiro_acesso (user_id, senha_hash)
  values (p_user_id, extensions.crypt(p_senha, extensions.gen_salt('bf', 10)))
  on conflict (user_id) do update
    set senha_hash = excluded.senha_hash, tentativas = 0, bloqueado_ate = null, atualizado_em = now();

  delete from public.financeiro_sessoes where user_id = p_user_id;
end;
$$;

revoke all on function public.admin_financeiro_definir_senha(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_financeiro_definir_senha(uuid, text) to service_role;


-- ── 6. As tabelas do financeiro passam a exigir a liberação ─────────────────
--
-- RESTRITIVA, como a exige_2fa: soma com AND à policy "é da sua loja" e só
-- consegue fechar. `(select …)` faz o Postgres calcular uma vez por consulta.
drop policy if exists exige_financeiro on public.financial_entries;
create policy exige_financeiro on public.financial_entries
  as restrictive for all to authenticated
  using ((select public.financeiro_liberado())) with check ((select public.financeiro_liberado()));

drop policy if exists exige_financeiro on public.recurring_expenses;
create policy exige_financeiro on public.recurring_expenses
  as restrictive for all to authenticated
  using ((select public.financeiro_liberado())) with check ((select public.financeiro_liberado()));


-- ── Para voltar atrás ───────────────────────────────────────────────────────
--
-- Apagar a senha basta: loja sem senha funciona como antes da 140.
--
--   delete from public.financeiro_acesso;                        -- abre todas as lojas
--   delete from public.financeiro_acesso where user_id = '...';  -- abre só uma
