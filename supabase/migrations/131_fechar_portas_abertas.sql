-- ============================================================================
-- 131 — Fechar as portas que a auditoria de segurança achou abertas
-- ============================================================================
--
-- A chave anon está no JavaScript do site — é pública por desenho. Então tudo
-- que o papel `anon` (ou qualquer `authenticated`, já que o cadastro de teste é
-- aberto) consegue fazer, um estranho consegue fazer. Quatro coisas passavam:
--
--   1. car-videos: a regra era só "estar logado". Qualquer conta — inclusive
--      uma criada na hora — apagava ou trocava o vídeo do carro de outra loja.
--   2. chat-media: a política de SELECT deixava LISTAR o bucket inteiro. Cliente
--      manda foto de documento e CNH pelo WhatsApp; dava pra baixar de todas
--      as lojas. Bucket público não precisa de SELECT pra servir pela URL.
--   3. vendas_prontas_para_nf: a 112 recriou a view com `drop`+`create`, e o
--      `security_invoker` que a 103 tinha posto se perdeu. View sem ele roda
--      como dona e ignora o RLS: listava as vendas de TODAS as lojas.
--   4. admin_uso_do_mes / conversas_do_mes / seed_default_templates: security
--      definer sem `revoke`. Postgres dá EXECUTE a `public` por padrão — a
--      primeira devolvia o id e o volume de todas as lojas a quem chamasse.
--
-- Idempotente: pode ser reexecutada sem erro.
-- ============================================================================


-- ── 1. car-videos: cada loja só mexe na própria pasta ───────────────────────
--
-- O CRM grava em `<user_id>/<arquivo>` (uploadCarMedia, AppContext.jsx), e a
-- faxina-midia lê `<user_id>/<car_id>` com service_role, que não passa por
-- aqui. Então "primeira pasta = auth.uid()" não muda nada pro uso real.
--
-- SELECT continua existindo, mas só da própria pasta: o upload usa
-- `upsert: true`, e o upsert do Storage precisa ler o objeto pra decidir
-- entre criar e substituir. A leitura PÚBLICA não depende dela — bucket
-- público serve /object/public/... sem consultar política.
drop policy if exists "Public read car videos"        on storage.objects;
drop policy if exists "Auth users upload car videos"  on storage.objects;
drop policy if exists "Auth users update car videos"  on storage.objects;
drop policy if exists "Auth users delete car videos"  on storage.objects;
drop policy if exists "car_videos_dono_le"            on storage.objects;
drop policy if exists "car_videos_dono_envia"         on storage.objects;
drop policy if exists "car_videos_dono_atualiza"      on storage.objects;
drop policy if exists "car_videos_dono_apaga"         on storage.objects;

create policy "car_videos_dono_le" on storage.objects
  for select to authenticated
  using (bucket_id = 'car-videos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "car_videos_dono_envia" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'car-videos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "car_videos_dono_atualiza" on storage.objects
  for update to authenticated
  using      (bucket_id = 'car-videos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'car-videos' and (storage.foldername(name))[1] = auth.uid()::text);

create policy "car_videos_dono_apaga" on storage.objects
  for delete to authenticated
  using (bucket_id = 'car-videos' and (storage.foldername(name))[1] = auth.uid()::text);


-- ── 2. chat-media: ninguém lista ────────────────────────────────────────────
--
-- Quem grava e quem lista (whatsapp-webhook, social-webhook, faxina-midia) usa
-- service_role, que ignora RLS. O CRM e o Claude abrem a foto pela URL
-- pública, que não consulta política. Sem SELECT, o que some é só o `list()`
-- vindo de fora — exatamente o que não devia existir.
drop policy if exists "Public read chat media" on storage.objects;


-- ── 3. vendas_prontas_para_nf volta a respeitar o RLS ───────────────────────
alter view public.vendas_prontas_para_nf set (security_invoker = on);
revoke all on public.vendas_prontas_para_nf from anon;


-- ── 4. Funções security definer que só o servidor usa ───────────────────────
--
-- admin_uso_do_mes: chamada só pela admin-metrics, com service_role.
-- conversas_do_mes: chamada só de dentro de meu_uso_do_mes, que é security
--   definer e por isso roda como dona — o revoke não a atinge. O lojista vê o
--   próprio consumo por meu_uso_do_mes, que já confere auth.uid().
-- seed_default_templates: chamada só pelo trigger de cadastro (handle_new_user,
--   também security definer). Aberta, qualquer um semeava templates em
--   qualquer loja.
revoke all on function public.admin_uso_do_mes(date)             from public, anon, authenticated;
grant  execute on function public.admin_uso_do_mes(date)         to service_role;

revoke all on function public.conversas_do_mes(uuid, date)       from public, anon, authenticated;
grant  execute on function public.conversas_do_mes(uuid, date)   to service_role;

revoke all on function public.seed_default_templates(uuid)       from public, anon, authenticated;
grant  execute on function public.seed_default_templates(uuid)   to service_role;
