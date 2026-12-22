-- ============================================================================
-- 137 — comecar_teste só inicia o teste da PRÓPRIA loja
-- ============================================================================
--
-- A função recebe `p_user_id` e é security definer: roda como dona e passa por
-- cima da RLS. Só que nunca conferiu se esse id é de quem está chamando. Como
-- `authenticated` tem EXECUTE (e o cadastro é aberto), qualquer conta logada
-- chamava /rest/v1/rpc/comecar_teste com o id de OUTRA loja e:
--
--   * ligava o teste grátis dela (assinatura_status = 'trial', bot_contratado
--     = true), queimando a única semana de teste que a loja tem;
--   * lia, pelo retorno, se e até quando aquela loja já esteve em teste.
--
-- O CRM sempre manda o próprio id (EscolherPlano.jsx), então pra ele nada muda.
--
-- Chamada sem usuário (service_role, SQL direto no painel) continua livre:
-- auth.uid() é nulo e quem chama assim já tem acesso total ao banco. `anon`
-- não tem EXECUTE desde a 104.
--
-- Corpo idêntico ao da 136, com a conferência do dono logo depois da trava do
-- 2FA. `create or replace` preserva os GRANTs. Idempotente.
-- ============================================================================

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

  -- 137: usuário logado só mexe na própria loja. `is distinct from` pega também
  -- o p_user_id nulo. Antes de QUALQUER leitura, pra não vazar nem a data.
  if auth.uid() is not null and p_user_id is distinct from auth.uid() then
    raise exception 'Você só pode iniciar o teste da sua própria conta.' using errcode = '42501';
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
