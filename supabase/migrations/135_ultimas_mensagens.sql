-- 135: a última mensagem de cada conversa, numa ida só.
--
-- A lista de Conversas mostra, em cada linha, o começo da última mensagem.
-- Até aqui a tela montava isso com UMA consulta: os ids de todas as conversas
-- na URL (~1.400 ids, ~54 KB) e um teto de 3x o número de conversas. As
-- mensagens mais recentes da loja enchiam esse teto sozinhas: na maior loja,
-- só 191 das 1.462 conversas ganhavam prévia — as outras ficavam com a linha
-- vazia. E isso rodava a cada 8 segundos.
--
-- Esta função devolve exatamente UMA mensagem por conversa pedida, pelo
-- índice messages(conversation_id, created_at) — uma busca curta por
-- conversa. Vai por POST (rpc), então não há URL gigante.
--
-- SECURITY INVOKER: roda com a permissão de quem chama. A RLS de messages
-- (messages_select_own) continua valendo — pedir o id de conversa de outra
-- loja não devolve nada.
--
-- O texto vem cortado em 200 caracteres: a linha da lista mostra 50, e a
-- mensagem do bot pode ter vários parágrafos.
--
-- Teto de 3000 ids por chamada: a maior loja tem ~1.500 conversas.
--
-- A tela funciona sem esta migration (cai na consulta antiga). Rodar depois
-- do deploy do site, em qualquer momento.

create or replace function public.ultimas_mensagens(p_ids uuid[])
returns table (id uuid, conversation_id uuid, role text, content text, created_at timestamptz)
language sql
stable
security invoker
set search_path = ''
as $$
  select m.id, m.conversation_id, m.role, left(m.content, 200), m.created_at
  from unnest(p_ids[1:3000]) as alvo(conv_id)
  cross join lateral (
    select x.id, x.conversation_id, x.role, x.content, x.created_at
    from public.messages x
    where x.conversation_id = alvo.conv_id
    order by x.created_at desc
    limit 1
  ) m;
$$;

revoke all on function public.ultimas_mensagens(uuid[]) from public, anon;
grant execute on function public.ultimas_mensagens(uuid[]) to authenticated;

comment on function public.ultimas_mensagens(uuid[]) is
  'Prévia da lista de Conversas: a última mensagem (texto cortado em 200) de cada conversa pedida. Respeita a RLS de messages.';
