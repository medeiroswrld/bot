// Acompanha as simulações em andamento na Zinix. Chamado pelo cron
// `zinix-acompanhar-1min` (migration 128).
//
// A Zinix não tem webhook. A regra dela: ler a cada 20 s até um estado final
// (completed, partial, failed, expired); passados 3 min ainda em andamento,
// seguir lendo em segundo plano. Aqui: uma leitura por simulação a cada
// chamada, só das que já passaram de `proxima_consulta_em` — então chamar esta
// função a mais NÃO gera leitura a mais na Zinix. Depois de 30 min sem estado
// final, desiste (`sem_resposta`) e avisa a loja.
//
// Deploy SEM verify_jwt, igual ao continuar-campanhas: o cron chama sem token.
// Nada aqui cria simulação nem gasta crédito — só lê o que já foi pago.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { chamarZinix, zinixConfigurada } from '../_shared/zinixHttp.ts';
import { ESTADOS_FINAIS, propostas, melhorPorPrazo } from '../_shared/zinix.ts';
import { exigirAgendador } from '../_shared/autorizacao.ts';

const DESISTIR_APOS_MS = 30 * 60 * 1000;
const POR_RODADA = 20;

function avisarLoja(userId: string, titulo: string, corpo: string, tag: string): Promise<unknown> {
  return fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/send-push`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
    },
    body: JSON.stringify({ user_id: userId, titulo, corpo, url: '/financiamento', tag }),
  }).catch((e) => console.warn('[zinix-acompanhar] push falhou:', e));
}

serve(async (req) => {
  const negado = exigirAgendador(req, 'zinix-acompanhar');
  if (negado) return negado;
  if (!zinixConfigurada()) return new Response(JSON.stringify({ ok: true, pulado: 'sem chave' }));

  const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: pendentes, error } = await admin
    .from('simulacoes_financiamento')
    .select('id, user_id, ficha_id, zinix_id, status, consultas, created_at')
    .in('status', ['queued', 'processing'])
    .lte('proxima_consulta_em', new Date().toISOString())
    .order('proxima_consulta_em', { ascending: true })
    .limit(POR_RODADA);

  if (error) {
    console.error('[zinix-acompanhar] leitura falhou', error.message);
    return new Response(JSON.stringify({ ok: false }), { status: 500 });
  }

  let finalizadas = 0;
  for (const sim of pendentes ?? []) {
    const idade = Date.now() - new Date(sim.created_at).getTime();
    const r = await chamarZinix('GET', `/simulations/${sim.zinix_id}?include=financial_details`);

    if (!r.ok) {
      // 429/5xx/rede: tenta de novo depois, sem desistir antes da hora.
      const espera = (r.retryAfterS ?? 60) * 1000;
      const desistir = idade > DESISTIR_APOS_MS;
      await admin.from('simulacoes_financiamento').update({
        status: desistir ? 'sem_resposta' : sim.status,
        proxima_consulta_em: new Date(Date.now() + espera).toISOString(),
        consultas: (sim.consultas ?? 0) + 1,
        finalizada_em: desistir ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      }).eq('id', sim.id);
      console.warn('[zinix-acompanhar] leitura falhou', { id: sim.id, status: r.status });
      if (desistir) {
        await avisarLoja(sim.user_id, 'Simulação sem resposta',
          'A Zinix não devolveu o resultado em 30 minutos. Abra a ficha e tente consultar de novo.', `zinix-${sim.id}`);
      }
      continue;
    }

    const status = String(r.dados?.status ?? sim.status);
    const final = ESTADOS_FINAIS.has(status);
    const desistir = !final && idade > DESISTIR_APOS_MS;

    await admin.from('simulacoes_financiamento').update({
      status: desistir ? 'sem_resposta' : status,
      resultado: r.dados,
      erro: (r.dados?.error as unknown) ?? null,
      consultas: (sim.consultas ?? 0) + 1,
      proxima_consulta_em: new Date(Date.now() + (r.retryAfterS ?? 20) * 1000).toISOString(),
      finalizada_em: final || desistir ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    }).eq('id', sim.id);

    if (final || desistir) {
      finalizadas++;
      await admin.from('fichas_financiamento')
        .update({ status: 'com_resultado', updated_at: new Date().toISOString() })
        .eq('id', sim.ficha_id);

      const { data: ficha } = await admin
        .from('fichas_financiamento').select('nome_completo').eq('id', sim.ficha_id).maybeSingle();
      const nome = String(ficha?.nome_completo ?? 'Cliente').split(' ')[0];
      const ofertas = melhorPorPrazo(propostas(r.dados?.results as never));
      const corpo = ofertas.length
        ? `${ofertas.length} ${ofertas.length === 1 ? 'prazo com proposta' : 'prazos com proposta'}. Confira e mande ao cliente.`
        : 'Nenhum banco devolveu proposta. Abra a ficha para ver os motivos.';
      await avisarLoja(sim.user_id, `Simulação de ${nome} voltou`, corpo, `zinix-${sim.id}`);
    }
  }

  return new Response(JSON.stringify({ ok: true, lidas: pendentes?.length ?? 0, finalizadas }), {
    headers: { 'Content-Type': 'application/json' },
  });
});
