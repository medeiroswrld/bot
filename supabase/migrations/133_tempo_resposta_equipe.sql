-- 133 — quanto tempo a equipe leva pra responder o cliente
--
-- Pedido do dono: saber o tempo de resposta de quem assume a conversa do
-- assistente, com um ranking por vendedor. E medir COM CUIDADO: não culpar o
-- vendedor quando a conversa foi encerrada, devolvida ao bot ou quando o
-- cliente só agradeceu.
--
-- ── Por que precisa de histórico ──────────────────────────────────────────
--
-- `conversations.status` só guarda o estado de AGORA. Sem saber quem era o
-- dono da conversa às 14h07, não dá pra dizer se a mensagem das 14h07 era do
-- vendedor responder ou do bot. Então a partir desta migration toda troca de
-- status (e de atendente) vira uma linha em `conversa_status_log`.
--
-- A medição começa no dia em que esta migration rodar. Para trás não existe
-- histórico de status, e chutar o dono da conversa produziria um ranking que
-- o lojista não consegue conferir — pior que não ter ranking.
--
-- ── O que é uma "espera" ──────────────────────────────────────────────────
--
-- Começa quando a equipe passa a dever uma resposta ao cliente:
--   * o cliente manda mensagem numa conversa que está com a equipe
--     (status `human` ou `pending`); ou
--   * o assistente passa a conversa para a equipe (vira `pending`).
--
-- Mensagem que é só "ok", "obrigado", "👍", "valeu, boa noite" NÃO abre
-- espera: ninguém precisa responder isso, e contar seria punir o vendedor
-- educado que encerrou bem o atendimento.
--
-- Termina de um destes jeitos:
--   respondida  a equipe mandou mensagem (pelo CRM ou pelo celular).
--   devolvida   ninguém respondeu e o cron devolveu a conversa ao bot. Mostra
--               à parte e NÃO entra na média: o cliente foi atendido pelo
--               assistente, e o dono decide o que isso significa.
--   descartada  alguém encerrou ou devolveu ao bot à mão. Foi decisão de
--               gente ("você encerrou, a pessoa mandou por último — não
--               necessariamente é culpa do vendedor"). Fica fora de tudo.
--   esperando   ainda não terminou: o cliente está esperando agora.
--
-- Mensagem automática (campanha, lembrete, follow-up) enviada enquanto a
-- equipe é dona NÃO conta como resposta: o cliente continua esperando gente.
--
-- ── Só o horário da loja ──────────────────────────────────────────────────
--
-- Cliente que escreve às 22h e é respondido às 9h05 esperou 5 minutos de
-- expediente, não 11 horas. Conta só o horário de funcionamento configurado
-- (com feriados e exceções). Loja sem horário configurado conta o relógio.

-- ============================================================================
-- 1. Origem da troca de status
-- ============================================================================
--
-- Quem muda o status pode dizer POR QUE mudou, escrevendo `status_origem` no
-- mesmo UPDATE. O gatilho lê, registra e apaga — a coluna nunca guarda nada.
-- Hoje só o cron devolver-ao-bot escreve ('devolucao_automatica'); o resto é
-- deduzido de quem fez a chamada (CRM logado ou sistema).

alter table public.conversations
  add column if not exists status_origem text;

comment on column public.conversations.status_origem is
  'Transitória: motivo da troca de status, lido e apagado pelo gatilho registrar_status_conversa. Sempre nula em repouso.';

-- ============================================================================
-- 2. Histórico de status
-- ============================================================================

create table if not exists public.conversa_status_log (
  id              bigserial   primary key,
  conversation_id uuid        not null references public.conversations(id) on delete cascade,
  user_id         uuid        not null,
  de              text,
  para            text        not null,
  atendente       text,
  origem          text        not null,
  em              timestamptz not null default now()
);

comment on table public.conversa_status_log is
  'Cada troca de status ou de atendente de uma conversa. Base do tempo de resposta da equipe.';
comment on column public.conversa_status_log.origem is
  'inicio (foto do estado quando a medição começou), criada, crm, sistema, devolucao_automatica, atendente.';

create index if not exists conversa_status_log_conversa_em_idx
  on public.conversa_status_log (conversation_id, em);
create index if not exists conversa_status_log_loja_em_idx
  on public.conversa_status_log (user_id, em);

alter table public.conversa_status_log enable row level security;

drop policy if exists conversa_status_log_dono_le  on public.conversa_status_log;
drop policy if exists conversa_status_log_servidor on public.conversa_status_log;

-- Só leitura para a loja. Quem escreve é o gatilho; deixar o navegador
-- inserir linhas permitiria fabricar o próprio ranking.
create policy conversa_status_log_dono_le on public.conversa_status_log
  for select to authenticated using (auth.uid() = user_id);
create policy conversa_status_log_servidor on public.conversa_status_log
  for all to service_role using (true) with check (true);

revoke all on public.conversa_status_log from anon;
revoke insert, update, delete on public.conversa_status_log from authenticated;

-- ============================================================================
-- 3. Gatilhos
-- ============================================================================
--
-- Dois gatilhos porque INSERT e UPDATE precisam de momentos diferentes:
--   * no UPDATE o registro sai ANTES da gravação, para poder apagar o
--     `status_origem` da linha nova;
--   * no INSERT tem de ser DEPOIS — antes, a conversa ainda não existe e a
--     chave estrangeira do histórico falharia.

create or replace function public.registrar_status_conversa()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_papel text := coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', '');
begin
  if tg_op = 'INSERT' then
    insert into public.conversa_status_log (conversation_id, user_id, de, para, atendente, origem)
    values (new.id, new.user_id, null, new.status, new.atendente, 'criada');
    return null;
  end if;

  if new.status is distinct from old.status
     or new.atendente is distinct from old.atendente then
    insert into public.conversa_status_log (conversation_id, user_id, de, para, atendente, origem)
    values (
      new.id, new.user_id, old.status, new.status, new.atendente,
      case
        when new.status is not distinct from old.status then 'atendente'
        when new.status_origem is not null then new.status_origem
        when v_papel = 'authenticated' then 'crm'
        else 'sistema'
      end
    );
  end if;

  new.status_origem := null;
  return new;
end;
$$;

revoke execute on function public.registrar_status_conversa() from public, anon, authenticated;

drop trigger if exists conversa_status_antes_de_mudar on public.conversations;
create trigger conversa_status_antes_de_mudar
  before update on public.conversations
  for each row execute function public.registrar_status_conversa();

drop trigger if exists conversa_status_ao_criar on public.conversations;
create trigger conversa_status_ao_criar
  after insert on public.conversations
  for each row execute function public.registrar_status_conversa();

-- Foto do estado de agora: é daqui que a medição parte. Sem ela, a primeira
-- espera de cada conversa antiga não teria dono conhecido.
insert into public.conversa_status_log (conversation_id, user_id, de, para, atendente, origem)
select c.id, c.user_id, null, c.status, c.atendente, 'inicio'
  from public.conversations c
 where not exists (
   select 1 from public.conversa_status_log l where l.conversation_id = c.id
 );

-- ============================================================================
-- 4. "Só agradeceu?"
-- ============================================================================
--
-- Verdadeiro para mensagem que ninguém precisa responder: "ok", "obrigado",
-- "valeu, boa noite", "kkkk", "👍🙏". Falso para qualquer coisa com pergunta
-- ("ok, e a entrada?"), para "sim"/"não" (costumam responder a uma pergunta
-- do vendedor) e para saudação sozinha ("boa tarde" abre conversa — precisa
-- de resposta).

create or replace function public.eh_so_agradecimento(p_texto text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  t        text;
  palavra  text;
  agradeceu boolean := false;
begin
  if p_texto is null then
    return false;
  end if;

  -- Pergunta nunca é só agradecimento, nem um "?" sozinho cobrando resposta.
  if position('?' in p_texto) > 0 then
    return false;
  end if;

  t := lower(p_texto);
  t := translate(t, 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc');
  t := btrim(regexp_replace(t, '[^a-z]+', ' ', 'g'));

  -- Só emoji ou pontuação. Foto e áudio chegam com texto ("Imagem recebida",
  -- a transcrição), então não caem aqui.
  if t = '' then
    return true;
  end if;

  if array_length(string_to_array(t, ' '), 1) > 8 then
    return false;
  end if;

  -- "Tá bom", "tudo bem", "de nada": concordância feita só de palavras de
  -- ligação, que o laço abaixo sozinho não reconheceria.
  if t ~ '^((ah|entao|ah entao) )?(ta|tah|ta tudo|tudo) (bom|bem|certo|otimo|joia)( entao)?$'
     or t in ('ta', 'tah', 'de nada', 'por nada') then
    return true;
  end if;

  foreach palavra in array string_to_array(t, ' ') loop
    if palavra ~ ('^(ok+|okay|oks|blz+|beleza|belezinha|obg+d?|obrigad[oa]+|brigad[oa]|'
                  'agradec[a-z]*|grat[oa]|vlw+|valeu+|valew|tmj+|show+|top+|certo|certinho|'
                  'perfeito|combinado|fechado|fechou|entendi|entendido|joia|massa|otimo|otima|'
                  'legal|tchau+|flw|falou|abrac[a-z]*|abs|amem|u?hum+|aham|k{2,}|(ha)+h?|(he)+|(rs)+)$') then
      agradeceu := true;
    elsif palavra = any (array[
      'ta', 'tah', 'tudo', 'bem', 'bom', 'boa', 'dia', 'tarde', 'noite', 'semana',
      'de', 'nada', 'muito', 'mto', 'mt', 'mesmo', 'demais', 'por', 'pela', 'pelo',
      'ai', 'la', 'entao', 'e', 'pra', 'voce', 'vc', 'sr', 'sra', 'senhor', 'senhora',
      'ate', 'mais', 'logo', 'amanha', 'depois', 'deus', 'abencoe', 'ajuda', 'atencao',
      'viu', 'tb', 'tbm', 'tambem', 'ja', 'a', 'o'
    ]) then
      null;  -- palavra de ligação: só conta junto de um agradecimento
    else
      return false;
    end if;
  end loop;

  return agradeceu;
end;
$$;

-- ============================================================================
-- 5. Minutos dentro do expediente
-- ============================================================================
--
-- Pura de propósito (recebe o horário em vez de ler a tabela): roda uma vez
-- por espera, e ler `company_settings` a cada chamada multiplicaria consultas.
--
--   p_horario   company_settings.business_hours — {"mon":{"open":true,"start":"09:00","end":"18:00"},...}
--   p_fuso      company_settings.timezone
--   p_excecoes  {"2026-12-25":{"closed":true}, "2026-12-24":{"closed":false,"start":"09:00","end":"13:00"}}

create or replace function public.minutos_no_expediente(
  p_inicio   timestamptz,
  p_fim      timestamptz,
  p_horario  jsonb,
  p_fuso     text,
  p_excecoes jsonb default '{}'::jsonb
)
returns numeric
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_ini    timestamp;
  v_fim    timestamp;
  v_dia    date;
  v_conf   jsonb;
  v_exc    jsonb;
  v_abre   text;
  v_fecha  text;
  v_jan_ini timestamp;
  v_jan_fim timestamp;
  v_seg    numeric := 0;
  v_voltas int := 0;
begin
  if p_inicio is null or p_fim is null or p_fim <= p_inicio then
    return 0;
  end if;

  -- Sem expediente configurado: conta o relógio. Esconder demora por falta de
  -- configuração seria pior que mostrá-la.
  if p_horario is null or jsonb_typeof(p_horario) <> 'object' or p_horario = '{}'::jsonb then
    return round(extract(epoch from (p_fim - p_inicio)) / 60.0, 1);
  end if;

  v_ini := p_inicio at time zone coalesce(nullif(p_fuso, ''), 'America/Sao_Paulo');
  v_fim := p_fim    at time zone coalesce(nullif(p_fuso, ''), 'America/Sao_Paulo');
  v_dia := v_ini::date;

  -- Teto de 62 dias: espera maior que isso não muda ranking nenhum.
  while v_dia <= v_fim::date and v_voltas < 62 loop
    v_voltas := v_voltas + 1;
    v_exc  := coalesce(p_excecoes, '{}'::jsonb) -> v_dia::text;
    v_conf := p_horario -> (array['sun','mon','tue','wed','thu','fri','sat'])[extract(dow from v_dia)::int + 1];
    v_abre := null;
    v_fecha := null;

    if v_exc is not null then
      if coalesce((v_exc ->> 'closed')::boolean, true) then
        v_dia := v_dia + 1;
        continue;
      end if;
      v_abre  := coalesce(v_exc ->> 'start', v_conf ->> 'start');
      v_fecha := coalesce(v_exc ->> 'end',   v_conf ->> 'end');
    else
      if v_conf is null or not coalesce((v_conf ->> 'open')::boolean, false) then
        v_dia := v_dia + 1;
        continue;
      end if;
      v_abre  := v_conf ->> 'start';
      v_fecha := v_conf ->> 'end';
    end if;

    -- Horário ilegível conta o dia inteiro, pelo mesmo motivo de cima.
    if v_abre is null or v_abre !~ '^\d{1,2}:\d{2}' then v_abre := '00:00'; end if;
    if v_fecha is null or v_fecha !~ '^\d{1,2}:\d{2}' then v_fecha := '24:00'; end if;

    v_jan_ini := v_dia + v_abre::time;
    v_jan_fim := case
      when v_fecha ~ '^24' then v_dia + 1
      when v_fecha::time <= v_abre::time then v_dia + 1   -- "fecha" à meia-noite
      else v_dia + v_fecha::time
    end;

    v_seg := v_seg + greatest(0, extract(epoch from (
      least(v_jan_fim, v_fim) - greatest(v_jan_ini, v_ini))));
    v_dia := v_dia + 1;
  end loop;

  return round(v_seg / 60.0, 1);
end;
$$;

-- ============================================================================
-- 6. As esperas
-- ============================================================================
--
-- Uma linha por espera que COMEÇOU desde p_desde, da loja logada. Roda com a
-- permissão de quem chama (RLS vale): a loja só vê as próprias conversas.
--
-- Atendente de uma resposta: quem estava com a conversa até 2 minutos depois
-- dela. A folga existe porque o webhook grava a mensagem do celular primeiro e
-- só depois reconhece o "aqui é o Rodrigo" — sem ela, a primeira resposta de
-- cada vendedor iria para o nome anterior.

create or replace function public.esperas_da_equipe(p_desde timestamptz)
returns table (
  conversation_id uuid,
  cliente         text,
  atendente       text,
  inicio          timestamptz,
  fim             timestamptz,
  desfecho        text,
  minutos         numeric,
  minutos_reais   numeric
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_user     uuid := auth.uid();
  v_horario  jsonb;
  v_fuso     text;
  v_excecoes jsonb;
  r          record;

  v_cid      uuid;
  v_cliente  text;
  v_dono     text;
  v_atend    text;
  v_cli_desde timestamptz;   -- cliente com mensagem sem resposta desde
  v_esp_ini  timestamptz;    -- espera da equipe aberta desde

  -- resposta aguardando a folga de 2 minutos para saber quem respondeu
  v_pend     boolean := false;
  v_pend_ini timestamptz;
  v_pend_fim timestamptz;
  v_pend_at  text;
  v_pend_cid uuid;
  v_pend_cli text;
begin
  if v_user is null or p_desde is null then
    return;
  end if;

  select cs.business_hours, coalesce(cs.timezone, 'America/Sao_Paulo')
    into v_horario, v_fuso
    from public.company_settings cs
   where cs.user_id = v_user
   limit 1;

  select coalesce(jsonb_object_agg(e.date::text,
           jsonb_build_object('closed', e.closed, 'start', e.start_time, 'end', e.end_time)),
         '{}'::jsonb)
    into v_excecoes
    from public.schedule_exceptions e
   where e.user_id = v_user
     and e.date >= (p_desde - interval '2 days')::date;

  for r in
    with conv as (
      select c.id, coalesce(nullif(c.customer_name, ''), c.customer_phone) as cliente
        from public.conversations c
       where c.user_id = v_user
         and c.last_message_at >= p_desde - interval '1 day'
    ),
    eventos as (
      -- Um dia antes da janela: a espera que começou antes dela não entra,
      -- mas é preciso saber que ela existia para não abrir outra por cima.
      select m.conversation_id as cid, m.created_at as em, 1 as tipo,
             m.role, m.content, null::text as para, null::text as atend, null::text as origem
        from public.messages m
        join conv on conv.id = m.conversation_id
       where m.created_at >= p_desde - interval '1 day'
      union all
      select l.conversation_id, l.em, 0,
             null, null, l.para, l.atendente, l.origem
        from public.conversa_status_log l
        join conv on conv.id = l.conversation_id
    )
    select e.*, conv.cliente
      from eventos e
      join conv on conv.id = e.cid
     order by e.cid, e.em, e.tipo
  loop
    -- Fecha a resposta pendente quando a folga passou ou a conversa mudou.
    if v_pend and (r.cid is distinct from v_pend_cid or r.em > v_pend_fim + interval '2 minutes') then
      if v_pend_ini >= p_desde then
        conversation_id := v_pend_cid; cliente := v_pend_cli; atendente := v_pend_at;
        inicio := v_pend_ini; fim := v_pend_fim; desfecho := 'respondida';
        minutos := public.minutos_no_expediente(v_pend_ini, v_pend_fim, v_horario, v_fuso, v_excecoes);
        minutos_reais := round(extract(epoch from (v_pend_fim - v_pend_ini)) / 60.0, 1);
        return next;
      end if;
      v_pend := false;
    end if;

    -- Conversa nova: a espera que ficou aberta na anterior é de agora.
    if r.cid is distinct from v_cid then
      if v_cid is not null and v_esp_ini is not null and v_esp_ini >= p_desde
         and v_dono in ('human', 'pending') then
        conversation_id := v_cid; cliente := v_cliente; atendente := v_atend;
        inicio := v_esp_ini; fim := null; desfecho := 'esperando';
        minutos := public.minutos_no_expediente(v_esp_ini, now(), v_horario, v_fuso, v_excecoes);
        minutos_reais := round(extract(epoch from (now() - v_esp_ini)) / 60.0, 1);
        return next;
      end if;
      v_cid := r.cid; v_cliente := r.cliente;
      v_dono := null; v_atend := null; v_cli_desde := null; v_esp_ini := null;
    end if;

    if r.tipo = 0 then
      -- ── troca de status / atendente ──────────────────────────────────
      if v_pend and r.atend is not null then
        v_pend_at := r.atend;
      end if;

      if r.origem = 'inicio' then
        -- Foto do começo da medição: dá o dono, mas não abre espera (não se
        -- sabe desde quando o cliente esperava).
        v_dono := r.para; v_atend := r.atend; v_cli_desde := null;
        continue;
      end if;

      if r.para in ('human', 'pending') then
        if v_esp_ini is null and v_dono is not null then
          if v_cli_desde is not null and coalesce(v_dono, '') not in ('human', 'pending') then
            -- O cliente já esperava quando a conversa passou para a equipe: o
            -- relógio do vendedor começa na passagem, antes era do bot.
            v_esp_ini := r.em;
          elsif r.para = 'pending' and coalesce(v_dono, '') not in ('human', 'pending') then
            -- O assistente chamou a equipe.
            v_esp_ini := r.em;
          end if;
        end if;
      elsif v_esp_ini is not null and v_dono in ('human', 'pending') then
        -- Saiu da equipe com o cliente esperando.
        if v_esp_ini >= p_desde then
          conversation_id := v_cid; cliente := v_cliente; atendente := v_atend;
          inicio := v_esp_ini; fim := r.em;
          desfecho := case when r.origem = 'devolucao_automatica' then 'devolvida' else 'descartada' end;
          minutos := public.minutos_no_expediente(v_esp_ini, r.em, v_horario, v_fuso, v_excecoes);
          minutos_reais := round(extract(epoch from (r.em - v_esp_ini)) / 60.0, 1);
          return next;
        end if;
        v_esp_ini := null;
      end if;

      v_dono := r.para;
      v_atend := r.atend;
      continue;
    end if;

    -- ── mensagem ─────────────────────────────────────────────────────────
    if r.role = 'customer' then
      if public.eh_so_agradecimento(r.content) then
        continue;
      end if;
      if v_cli_desde is null then
        v_cli_desde := r.em;
      end if;
      if v_esp_ini is null and v_dono in ('human', 'pending') then
        v_esp_ini := r.em;
      end if;

    elsif r.role = 'agent' then
      if v_esp_ini is not null then
        v_pend := true; v_pend_cid := v_cid; v_pend_cli := v_cliente;
        v_pend_ini := v_esp_ini; v_pend_fim := r.em; v_pend_at := v_atend;
        v_esp_ini := null;
      end if;
      v_cli_desde := null;

    elsif coalesce(v_dono, '') not in ('human', 'pending') then
      -- Resposta do bot quando ele é o dono. Mensagem do bot com a equipe
      -- dona é envio automático (campanha, lembrete) e não responde ninguém.
      v_cli_desde := null;
    end if;
  end loop;

  -- O que sobrou no fim do laço.
  if v_pend and v_pend_ini >= p_desde then
    conversation_id := v_pend_cid; cliente := v_pend_cli; atendente := v_pend_at;
    inicio := v_pend_ini; fim := v_pend_fim; desfecho := 'respondida';
    minutos := public.minutos_no_expediente(v_pend_ini, v_pend_fim, v_horario, v_fuso, v_excecoes);
    minutos_reais := round(extract(epoch from (v_pend_fim - v_pend_ini)) / 60.0, 1);
    return next;
  end if;

  if v_cid is not null and v_esp_ini is not null and v_esp_ini >= p_desde
     and v_dono in ('human', 'pending') then
    conversation_id := v_cid; cliente := v_cliente; atendente := v_atend;
    inicio := v_esp_ini; fim := null; desfecho := 'esperando';
    minutos := public.minutos_no_expediente(v_esp_ini, now(), v_horario, v_fuso, v_excecoes);
    minutos_reais := round(extract(epoch from (now() - v_esp_ini)) / 60.0, 1);
    return next;
  end if;
end;
$$;

comment on function public.esperas_da_equipe(timestamptz) is
  'Cada vez que a equipe deveu resposta a um cliente desde p_desde: respondida, devolvida (cron devolveu ao bot), descartada (encerrada/devolvida à mão) ou esperando. Minutos contam só o expediente.';

revoke execute on function public.esperas_da_equipe(timestamptz) from public, anon;
grant  execute on function public.esperas_da_equipe(timestamptz) to authenticated, service_role;
