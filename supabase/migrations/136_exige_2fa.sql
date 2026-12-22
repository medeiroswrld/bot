-- ============================================================================
-- 136 — A verificação em duas etapas passa a valer no BANCO, não só na tela
-- ============================================================================
--
-- Até aqui o 2FA era um portão do React (App.jsx): quem cadastrou aplicativo
-- autenticador via a tela do código depois da senha. Só que a senha sozinha já
-- rende um token `aal1`, a chave anon é pública (está no JavaScript do site), e
-- nenhuma regra do banco olhava o nível da sessão. Com a senha de uma loja dava
-- pra ler e gravar tudo direto em /rest/v1, sem nunca passar pela tela do código.
--
-- Esta migração fecha isso em quatro lugares:
--
--   1. public.mfa_ok()  — a sessão cumpre o 2FA?
--   2. policy RESTRITIVA `exige_2fa` em toda tabela do schema public com RLS.
--   3. a mesma policy em storage.objects.
--   4. as RPCs security definer que `authenticated` chama (elas rodam como
--      dona e passam por cima da RLS, então a policy não as alcança).
--
-- Quem NÃO tem fator verificado continua exatamente como antes: mfa_ok() é
-- verdadeiro pra essas contas em qualquer nível de sessão.
--
-- O que NÃO precisou mudar, e por quê:
--   * `anon` e as páginas públicas — a policy é só `to authenticated`.
--   * `service_role` (edge functions, crons) — ignora RLS; e dentro das RPCs
--     mfa_ok() é verdadeiro porque não há auth.uid() nem fator.
--   * views — todas as que `authenticated` lê são security_invoker (herdam a
--     RLS das tabelas); `conversas_para_followup` não é, mas já está revogada
--     de anon/authenticated (110).
--   * RPCs security INVOKER (esperas_da_equipe, ultimas_mensagens,
--     increment_campaign_counter) — passam pela RLS das tabelas.
--   * RPCs security definer só do servidor (admin_*, get_*/set_*_token,
--     indicacao_* públicas…) — `authenticated` não tem EXECUTE.
--
-- Idempotente: pode ser reexecutada sem erro. TABELA NOVA com RLS criada depois
-- desta migração precisa da policy também — basta repetir o bloco DO da seção 2.
-- ============================================================================


-- ── 1. A sessão cumpre o 2FA? ───────────────────────────────────────────────
--
-- Verdadeiro quando a sessão já é aal2, OU quando a conta não tem nenhum fator
-- VERIFICADO (fator pendente de cadastro não conta: ele ainda não protege nada,
-- e contar trancaria o usuário no meio do próprio cadastro).
--
-- security definer pra não depender de GRANT/RLS de `authenticated` em
-- auth.mfa_factors: a resposta tem que ser a mesma pra qualquer papel.
create or replace function public.mfa_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt()->>'aal', '') = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = auth.uid() and f.status = 'verified'
      );
$$;

revoke all on function public.mfa_ok() from public, anon;
grant execute on function public.mfa_ok() to authenticated, service_role;


-- ── 2. Toda tabela com RLS ganha a policy restritiva ────────────────────────
--
-- RESTRITIVA: soma com AND às policies que já existem (as permissivas, que
-- dizem "é da sua loja"). Não abre nada — só consegue fechar.
--
-- `(select public.mfa_ok())` em vez de `public.mfa_ok()` puro: o resultado é o
-- mesmo, mas o Postgres calcula UMA vez por consulta (initplan) em vez de uma
-- vez por linha. Em `messages` isso é a diferença entre 1 e milhares de
-- consultas a auth.mfa_factors.
do $$
declare
  t record;
begin
  for t in
    select c.oid::regclass as tabela
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p')
       and c.relrowsecurity
  loop
    execute format('drop policy if exists exige_2fa on %s', t.tabela);
    execute format(
      'create policy exige_2fa on %s as restrictive for all to authenticated '
      'using ((select public.mfa_ok())) with check ((select public.mfa_ok()))',
      t.tabela);
  end loop;
end
$$;


-- ── 3. Storage ──────────────────────────────────────────────────────────────
--
-- Os buckets são públicos pra LEITURA pela URL (/object/public/… não consulta
-- policy), então isto não muda foto de carro nem mídia de conversa na tela.
-- O que fecha é enviar, trocar, apagar e listar arquivo com token aal1.
drop policy if exists exige_2fa on storage.objects;
create policy exige_2fa on storage.objects
  as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));


-- ── 4. RPCs security definer que o CRM chama ────────────────────────────────
--
-- Corpo idêntico ao da última versão de cada uma (107, 130, 105, 060), com a
-- trava no começo. `create or replace` preserva os GRANTs já dados.

create or replace function public.comecar_teste(p_user_id uuid)
returns timestamptz language plpgsql security definer set search_path = ''
as $fn$
declare
  v_fim    timestamptz;
  v_claims text;
begin
  -- 136: senha sozinha (aal1) não basta pra quem ligou a verificação em duas etapas.
  if not public.mfa_ok() then
    raise exception 'Confirme a verificação em duas etapas para continuar.' using errcode = '42501';
  end if;

  select trial_termina_em into v_fim
    from public.company_settings where user_id = p_user_id;

  -- Ja testou: devolve a data antiga em vez de dar outra semana.
  if v_fim is not null then return v_fim; end if;

  v_fim := now() + interval '7 days';

  -- SECURITY DEFINER troca o papel do BANCO, nao a claim do JWT, que vem do
  -- PostgREST dizendo 'authenticated' — e era por isso que o
  -- `protege_campos_do_plano` pegava justamente a funcao que deveria passar
  -- por ele. Trocar a claim pelo tempo do update libera SO por aqui.
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '{"role":"service_role"}', true);

  update public.company_settings
     set assinatura_status = 'trial',
         trial_termina_em  = v_fim,
         -- Sem esta linha o teste e de um CRM mudo: `botPodeResponder` checa
         -- `bot_contratado` ANTES da assinatura, e a conta em teste nem
         -- chegava na trava escrita para libera-la.
         bot_contratado    = true,
         assinatura_atualizada_em = now()
   where user_id = p_user_id
     and ultimo_pagamento_em is null;   -- quem ja pagou nao volta para teste

  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);

  return v_fim;
end;
$fn$;

create or replace function public.meu_uso_do_mes()
returns table (usadas int, limite int, plano_nome text, plano_slug text)
language sql
stable
security definer
set search_path = ''
as $$
  -- O plano de entrada VISIVEL, lido da tabela. Escrever 'essencial' aqui
  -- desencontraria da escada no dia em que ela mudar de nome ou de ordem.
  with entrada as (
    select slug, nome, limite_conversas
      from public.planos
     where visivel = true and inclui_bot = true and preco is not null
     order by ordem
     limit 1
  )
  select
    public.conversas_do_mes(cs.user_id),
    coalesce(p.limite_conversas, e.limite_conversas),
    coalesce(p.nome, e.nome, 'Personalizado'),
    coalesce(cs.plano, e.slug, 'personalizado')
  from public.company_settings cs
  left join public.planos p on p.slug = cs.plano
  -- A condicao esta no JOIN, nao no WHERE: quem nao esta em teste simplesmente
  -- nao casa, e `e.*` vem nulo, caindo no comportamento antigo.
  left join entrada e on cs.assinatura_status = 'trial' and cs.plano is null
  where cs.user_id = auth.uid()
    -- 136: sem o segundo fator confirmado, não devolve linha nenhuma.
    and public.mfa_ok();
$$;

create or replace function public.regerar_feed_token()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  novo text;
begin
  -- 136: senha sozinha (aal1) não basta pra quem ligou a verificação em duas etapas.
  if not public.mfa_ok() then
    raise exception 'Confirme a verificação em duas etapas para continuar.' using errcode = '42501';
  end if;

  if auth.uid() is null then
    raise exception 'Não autenticado';
  end if;

  -- QUALIFICADO. Com `search_path = ''` o `gen_random_bytes` sem schema NAO
  -- resolve: no Supabase o pgcrypto vive em "extensions". Sem isto a funcao
  -- falharia so na hora em que alguem clicasse em "regerar", nunca no deploy.
  novo := encode(extensions.gen_random_bytes(16), 'hex');

  update public.company_settings
     set feed_token = novo
   where user_id = auth.uid();

  if not found then
    raise exception 'Configurações da loja não encontradas';
  end if;

  return novo;
end;
$$;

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
  -- 136: senha sozinha (aal1) não basta pra quem ligou a verificação em duas etapas.
  if not public.mfa_ok() then
    raise exception 'Confirme a verificação em duas etapas para continuar.' using errcode = '42501';
  end if;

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
  -- 136: senha sozinha (aal1) não basta pra quem ligou a verificação em duas etapas.
  if not public.mfa_ok() then
    raise exception 'Confirme a verificação em duas etapas para continuar.' using errcode = '42501';
  end if;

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
  -- 136: senha sozinha (aal1) não basta pra quem ligou a verificação em duas etapas.
  if not public.mfa_ok() then
    raise exception 'Confirme a verificação em duas etapas para continuar.' using errcode = '42501';
  end if;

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
