-- 134 — retira a simulação nos bancos pela Zinix (criada na 128)
--
-- Pedido do dono: o sistema entrega a ficha completa e autorizada; quem passa
-- nos bancos é a loja, pelos portais. A integração nunca chegou a ser
-- configurada — antes desta migration, em produção: nenhuma simulação, nenhuma
-- loja com CNPJ da Zinix, nenhum carro com versão do catálogo deles.
--
-- Mesmo assim a tabela só é apagada VAZIA. Se aparecer alguma simulação até
-- lá, a migration para em vez de jogar dado fora calada.
--
-- Rodar DEPOIS de o site novo estar no ar (o antigo ainda chama a Zinix).
-- Idempotente: pode ser reexecutada sem erro.

-- O cron que acompanhava as simulações a cada minuto. Sem ele, a função
-- apagada ficaria recebendo chamada (e devolvendo 404) para sempre.
select cron.unschedule('zinix-acompanhar-1min')
where exists (select 1 from cron.job where jobname = 'zinix-acompanhar-1min');

do $$
begin
  if to_regclass('public.simulacoes_financiamento') is not null then
    if exists (select 1 from public.simulacoes_financiamento) then
      raise exception 'simulacoes_financiamento tem % linha(s). Confira antes de apagar.',
        (select count(*) from public.simulacoes_financiamento);
    end if;
    drop table public.simulacoes_financiamento;
  end if;
end $$;

alter table public.company_settings drop column if exists zinix_legal_entity_id;
alter table public.cars             drop column if exists zinix_veiculo;
