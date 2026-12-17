-- ============================================================================
-- 132 — Os jobs do pg_cron passam a se identificar (x-cron-secret)
-- ============================================================================
--
-- As funções chamadas pelo cron (follow-up, lembretes, aniversário, CAPI,
-- Zinix, renovar Instagram, faxina…) eram publicadas sem exigir nada: o job
-- chamava sem credencial, então qualquer um também podia — disparar a rotina
-- fora de hora, em rajada, quantas vezes quisesse.
--
-- Agora elas exigem o cabeçalho `x-cron-secret` (ver _shared/autorizacao.ts).
-- O valor mora em dois lugares, que precisam ser IGUAIS:
--
--   Vault do banco   →  o job lê na hora de chamar (nunca fica no repositório)
--   Secrets da edge  →  CRON_SECRET, que a função compara
--
-- ── ORDEM DE APLICAÇÃO (importa) ─────────────────────────────────────────
--
--   1. Gerar o segredo:            openssl rand -hex 32
--   2. Guardar no Vault (SQL):     select vault.create_secret('<valor>', 'cron_secret');
--   3. Guardar nas funções:        supabase secrets set CRON_SECRET=<valor>
--   4. Rodar ESTA migration        (os jobs passam a mandar o cabeçalho; as
--                                   funções antigas ignoram cabeçalho extra)
--   5. Publicar as funções novas   (só agora elas passam a exigir)
--
-- Invertendo 4 e 5, os jobs param até a migration rodar. Esta migration se
-- recusa a rodar sem o passo 2, pra não gravar job com cabeçalho nulo.
--
-- ── Por que alterar o comando em vez de reagendar ─────────────────────────
--
-- Há jobs que só existem no banco (a 113 já achou três assim; o
-- continuar-campanhas é outro). Reagendar exigiria saber o horário e o
-- comando de cada um. Reescrever o cabeçalho de quem já está lá pega todos,
-- inclusive os que o repositório não conhece.
--
-- ATENÇÃO para migrations futuras: um `cron.schedule` copiado das antigas
-- (012, 017, 025, 067, 074, 081, 113, 114, 128) sai SEM o segredo e a
-- função recusa. Copie o formato de cabeçalho daqui.
-- ============================================================================

do $$
declare
  j     record;
  novo  text;
  feito int := 0;
begin
  if not exists (select 1 from vault.secrets where name = 'cron_secret') then
    raise exception 'Falta o segredo no Vault. Rode antes: select vault.create_secret(''<valor>'', ''cron_secret'');  — e o mesmo valor em CRON_SECRET nas edge functions.';
  end if;

  for j in
    select jobid, jobname, command
      from cron.job
     where command ilike '%/functions/v1/%'
       and command not ilike '%x-cron-secret%'
  loop
    -- Os jobs montam o cabeçalho de dois jeitos (só Content-Type, ou Content-Type
    -- + Authorization com app.settings, que no Supabase hospedado vem vazio).
    -- Os dois começam igual; o segredo entra logo depois do Content-Type e o
    -- resto do objeto fica como estava.
    novo := regexp_replace(
      j.command,
      $re$jsonb_build_object\(\s*'Content-Type'\s*,\s*'application/json'$re$,
      $rep$jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')$rep$,
      'i'
    );

    if novo = j.command then
      raise warning 'Job "%" (id %) chama edge function, mas o cabeçalho não tem o formato esperado. Ajuste à mão, ou ele vai receber 401.', j.jobname, j.jobid;
    else
      perform cron.alter_job(j.jobid, command := novo);
      feito := feito + 1;
      raise notice 'Job "%" passou a mandar x-cron-secret.', j.jobname;
    end if;
  end loop;

  raise notice '% job(s) atualizados.', feito;
end $$;

-- Conferência depois de rodar — deve voltar vazio:
--   select jobname from cron.job
--    where command ilike '%/functions/v1/%' and command not ilike '%x-cron-secret%';
