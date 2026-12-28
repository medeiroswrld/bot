-- ============================================================================
-- 143 — Ligar a venda não troca o valor de compra guardado
-- ============================================================================
--
-- A ligar_venda (142) só preenche o custo que falta, e descobria isso lendo
-- cars.purchase_price. Depois da 141 essa coluna é sempre nula: com o financeiro
-- aberto, ou em loja sem senha, o valor digitado trocaria o que já existia.
-- Agora quem responde é cars.custo_informado, que só o gatilho da 141 escreve.
--
-- O resto da função é igual ao da 142. Rodar logo depois da 141. Idempotente.
-- ============================================================================

begin;

create or replace function public.ligar_venda(p_car_id uuid, p_lead_id uuid default null, p_custo numeric default null)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_dono  uuid := auth.uid();
  v_carro record;
  v_lead  record;
begin
  select c.id, coalesce(c.sold_at, now()) as sold_at into v_carro
    from public.cars c
   where c.id = p_car_id and c.user_id = v_dono and c.status = 'sold'
     for update;
  if not found then
    raise exception 'Venda não encontrada.' using errcode = 'P0002';
  end if;

  if exists (select 1 from public.leads l
              where l.user_id = v_dono and l.sold_car_id = p_car_id and l.status = 'vendido'
                and l.id is distinct from p_lead_id) then
    raise exception 'Esta venda já está ligada a outro cliente.' using errcode = '23505';
  end if;

  if p_lead_id is not null then
    select l.status, l.sold_car_id into v_lead
      from public.leads l where l.id = p_lead_id and l.user_id = v_dono for update;
    if not found then
      raise exception 'Cliente não encontrado.' using errcode = 'P0002';
    end if;
    if v_lead.status = 'vendido' and v_lead.sold_car_id is distinct from p_car_id and v_lead.sold_car_id is not null then
      raise exception 'Este cliente já está ligado a outra venda.' using errcode = '23505';
    end if;

    -- Quem comprou qualificou, e foi no dia da venda. Sem dizer a data, o gatilho
    -- da 139 poria "agora": uma venda de um mês atrás contaria como qualificado
    -- de hoje, aqui e na Meta. O fim do dia vem depois de qualquer clique dele.
    update public.leads l
       set status = 'vendido', sold_car_id = p_car_id, sold_at = v_carro.sold_at, updated_at = now(),
           qualificado_por = case when l.qualificado_em is null then 'venda' else l.qualificado_por end,
           qualificado_em  = coalesce(l.qualificado_em, least(now(),
             (public.dia_da_venda(v_carro.sold_at) + 1)::timestamp at time zone 'America/Sao_Paulo' - interval '1 second'))
     where l.id = p_lead_id;
  end if;

  update public.cars c
     set comprador_sem_cadastro = (p_lead_id is null),
         -- Nulo quer dizer "não mexa": o gatilho da 141 mantém o que está guardado.
         purchase_price = case when p_custo > 0 and not c.custo_informado then p_custo end
   where c.id = p_car_id;
end;
$$;

revoke all on function public.ligar_venda(uuid, uuid, numeric) from public, anon;
grant execute on function public.ligar_venda(uuid, uuid, numeric) to authenticated;

comment on function public.ligar_venda(uuid, uuid, numeric) is
  'Liga uma venda já registrada ao cliente que comprou (ou marca que não era cadastrado) e guarda o valor de compra que faltava.';

commit;

-- ── Para voltar atrás ───────────────────────────────────────────────────────
--
-- Rodar de novo a seção 4 da 142. É obrigatório junto com a volta da 141.
