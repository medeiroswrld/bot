// Ponte entre o painel (Clientes > Financiamento) e a Zinix.
//
// Ações (POST { acao, ... } com o JWT do lojista):
//   estado     — a integração está pronta? saldo e bancos da loja
//   catalogo   — marcas / modelos / versões do catálogo da Zinix
//   simular    — manda uma ficha PRONTA pros bancos (consulta paga)
//   consultar  — lê agora o andamento de uma simulação
//
// Só o `simular` gasta crédito, e só por clique de uma pessoa. O
// acompanhamento depois do envio é do cron `zinix-acompanhar`.
//
// Deploy SEM verify_jwt (como o send-agent-message): a função confere o
// usuário ela mesma pelo token, e responde OPTIONS do navegador.

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { buildCors } from '../_shared/cors.ts';
import { chamarZinix, zinixConfigurada } from '../_shared/zinixHttp.ts';
import {
  problemasDoPedido, montarPedido, chaveIdempotencia, pedidoSemCpf, explicarErroZinix,
  ESTADOS_FINAIS, type VeiculoZinix,
} from '../_shared/zinix.ts';
import { mascararCpf } from '../_shared/fichaFinanciamento.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

serve(async (req) => {
  const CORS = buildCors(req);
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...CORS } });

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method Not Allowed' }, 405);

  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'Não autenticado' }, 401);

  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY') ?? '', {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: auth } = await userClient.auth.getUser();
  const userId = auth?.user?.id;
  if (!userId) return json({ error: 'Não autenticado' }, 401);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'JSON inválido' }, 400); }
  const acao = String(body.acao ?? '');

  const { data: cfg } = await admin
    .from('company_settings').select('zinix_legal_entity_id').eq('user_id', userId).maybeSingle();
  const legalEntityId = (cfg?.zinix_legal_entity_id as string | null) ?? null;

  // ── estado ────────────────────────────────────────────────────────────────
  if (acao === 'estado') {
    const chave = zinixConfigurada();
    if (!chave || !legalEntityId) {
      return json({ chave, legal_entity_id: legalEntityId, billing: null, bancos: null });
    }
    const [billing, bancos] = await Promise.all([
      chamarZinix('GET', '/billing'),
      chamarZinix('GET', `/legal-entities/${legalEntityId}/banks/status`),
    ]);
    return json({
      chave,
      legal_entity_id: legalEntityId,
      billing: billing.ok ? billing.dados?.data ?? null : null,
      bancos: bancos.ok ? bancos.dados?.data ?? null : null,
      erro: !billing.ok ? explicarErroZinix(billing.status) : !bancos.ok ? explicarErroZinix(bancos.status) : null,
    });
  }

  if (!zinixConfigurada()) {
    return json({ error: 'A integração com a Zinix ainda não foi ativada (falta a chave da API no servidor).' }, 503);
  }
  if (!legalEntityId) {
    return json({ error: 'Falta o código da loja na Zinix (legal_entity_id). Cole em Financiamento > Integração.' }, 400);
  }

  // ── catalogo ──────────────────────────────────────────────────────────────
  if (acao === 'catalogo') {
    const tipo = body.tipo === 'motorcycle' ? 'motorcycle' : 'car';
    const q = new URLSearchParams({ legal_entity_id: legalEntityId, type: tipo });
    let caminho = '/vehicles/brands';
    if (body.nivel === 'modelos' || body.nivel === 'versoes') {
      if (!body.brand_code) return json({ error: 'brand_code obrigatório' }, 400);
      q.set('brand_code', String(body.brand_code));
      caminho = '/vehicles/models';
    }
    if (body.nivel === 'versoes') {
      if (!body.model_code || !body.manufacture_year || !body.model_year) {
        return json({ error: 'model_code, manufacture_year e model_year obrigatórios' }, 400);
      }
      q.set('model_code', String(body.model_code));
      q.set('manufacture_year', String(body.manufacture_year));
      q.set('model_year', String(body.model_year));
      caminho = '/vehicles/versions';
    }
    const r = await chamarZinix('GET', `${caminho}?${q}`);
    if (!r.ok) return json({ error: explicarErroZinix(r.status) }, 502);
    return json({ itens: r.dados?.data ?? [] });
  }

  // ── simular ───────────────────────────────────────────────────────────────
  if (acao === 'simular') {
    const fichaId = String(body.ficha_id ?? '');
    if (!UUID_RE.test(fichaId)) return json({ error: 'ficha_id inválido' }, 400);

    const { data: ficha } = await admin
      .from('fichas_financiamento').select('*').eq('id', fichaId).eq('user_id', userId).maybeSingle();
    if (!ficha) return json({ error: 'Ficha não encontrada' }, 404);
    if (!ficha.autorizado_em) {
      return json({ error: 'O cliente ainda não autorizou o envio dos dados aos bancos.' }, 400);
    }
    if (ficha.status === 'descartada') return json({ error: 'Ficha descartada.' }, 400);

    const veiculo = (body.veiculo ?? null) as VeiculoZinix | null;
    const dadosFicha = {
      nome_completo: ficha.nome_completo, cpf: ficha.cpf, sexo: ficha.sexo,
      data_nascimento: ficha.data_nascimento, email: ficha.email, telefone: ficha.telefone,
      uf: ficha.uf, cidade: ficha.cidade, tem_cnh: ficha.tem_cnh,
      valor_veiculo: Number(ficha.valor_veiculo), valor_entrada: Number(ficha.valor_entrada),
      prazos: ficha.prazos ?? [],
    };
    const problemas = problemasDoPedido(dadosFicha, veiculo);
    if (problemas.length) return json({ error: `Falta ou está inválido: ${problemas.join(', ')}.` }, 400);

    const pedido = montarPedido(legalEntityId, dadosFicha as never, veiculo as VeiculoZinix);
    const chave = await chaveIdempotencia(fichaId, pedido);

    // Mesma chave já enviada = devolve a que existe, sem tocar na Zinix.
    const { data: jaExiste } = await admin
      .from('simulacoes_financiamento').select('*').eq('user_id', userId).eq('idempotency_key', chave).maybeSingle();
    if (jaExiste?.zinix_id) return json({ simulacao: jaExiste, repetida: true });

    const r = await chamarZinix('POST', '/simulations', { corpo: pedido, idempotencyKey: chave });

    // Guarda o carro no catálogo pra próxima ficha do mesmo carro, mesmo se a
    // Zinix recusar por outro motivo: a escolha da versão continua certa.
    if (body.salvar_no_carro === true && ficha.car_id && veiculo) {
      await admin.from('cars').update({ zinix_veiculo: veiculo }).eq('id', ficha.car_id).eq('user_id', userId);
    }

    if (r.status !== 202 && r.status !== 200) {
      const erroZ = (r.dados?.error ?? {}) as { code?: string; message?: string };
      console.error('[zinix] simulação recusada', {
        status: r.status, code: erroZ.code, request_id: r.requestId, cpf: mascararCpf(ficha.cpf),
      });
      return json({ error: explicarErroZinix(r.status, erroZ.code, erroZ.message), request_id: r.requestId }, 502);
    }

    const aceita = r.dados ?? {};
    const linha = {
      user_id: userId,
      ficha_id: fichaId,
      zinix_id: aceita.id as string,
      idempotency_key: chave,
      request_id: r.requestId,
      status: String(aceita.status ?? 'queued'),
      pedido: pedidoSemCpf(pedido),
      proxima_consulta_em: new Date(Date.now() + 20_000).toISOString(),
    };
    const { data: salva, error: erroSalvar } = await admin
      .from('simulacoes_financiamento').upsert(linha, { onConflict: 'user_id,idempotency_key' }).select('*').single();
    if (erroSalvar) {
      // A simulação EXISTE na Zinix e foi cobrada. Não perder o id: vai no log
      // e na resposta, pra dar pra recuperar à mão.
      console.error('[zinix] simulação criada mas não gravada', { zinix_id: aceita.id, error: erroSalvar.message });
      return json({ error: 'A simulação foi enviada, mas não consegui registrar aqui. Avise o suporte.', zinix_id: aceita.id }, 500);
    }

    await admin.from('fichas_financiamento')
      .update({ status: 'enviada', updated_at: new Date().toISOString() })
      .eq('id', fichaId);

    console.log('[zinix] simulação criada', {
      zinix_id: aceita.id, request_id: r.requestId, cpf: mascararCpf(ficha.cpf),
      cobranca: (aceita.billing_charge as Record<string, unknown> | undefined)?.reason,
    });
    return json({ simulacao: salva, cobranca: aceita.billing_charge ?? null });
  }

  // ── consultar ─────────────────────────────────────────────────────────────
  if (acao === 'consultar') {
    const simId = String(body.simulacao_id ?? '');
    if (!UUID_RE.test(simId)) return json({ error: 'simulacao_id inválido' }, 400);
    const { data: sim } = await admin
      .from('simulacoes_financiamento').select('*').eq('id', simId).eq('user_id', userId).maybeSingle();
    if (!sim) return json({ error: 'Simulação não encontrada' }, 404);
    // A Zinix exige 20 s entre leituras. Antes disso, devolve o que já temos.
    if (ESTADOS_FINAIS.has(sim.status) || new Date(sim.proxima_consulta_em).getTime() > Date.now()) {
      return json({ simulacao: sim });
    }
    const r = await chamarZinix('GET', `/simulations/${sim.zinix_id}?include=financial_details`);
    if (!r.ok) return json({ simulacao: sim, aviso: explicarErroZinix(r.status) });
    const status = String(r.dados?.status ?? sim.status);
    const final = ESTADOS_FINAIS.has(status);
    const { data: atual } = await admin.from('simulacoes_financiamento').update({
      status,
      resultado: r.dados,
      erro: (r.dados?.error as unknown) ?? null,
      consultas: (sim.consultas ?? 0) + 1,
      proxima_consulta_em: new Date(Date.now() + (r.retryAfterS ?? 20) * 1000).toISOString(),
      finalizada_em: final ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    }).eq('id', sim.id).select('*').single();
    if (final) {
      await admin.from('fichas_financiamento')
        .update({ status: 'com_resultado', updated_at: new Date().toISOString() }).eq('id', sim.ficha_id);
    }
    return json({ simulacao: atual ?? sim });
  }

  return json({ error: `Ação desconhecida: ${acao}` }, 400);
});
