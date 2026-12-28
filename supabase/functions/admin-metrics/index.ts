// admin-metrics — painel do dono do sistema: consumo, custo e cobrança de todas
// as lojas.
//
// Existe porque o RLS isola cada lojista na própria conta (correto), e por isso
// não há como o administrador enxergar o conjunto por query normal. Em vez de
// abrir buraco no RLS de várias tabelas, esta função confere quem chama e usa
// service_role só aqui dentro.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { exigeMfa } from '../_shared/exigeMfa.ts';
import { ligarConversoes } from '../_shared/capi.ts';
import { gerarSenha } from '../_shared/senhaFinanceiro.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const json = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json', ...CORS } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  const authHeader = req.headers.get('Authorization') ?? '';
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'Authorization ausente' }, 401);

  const url        = Deno.env.get('SUPABASE_URL') ?? '';
  const anonKey    = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

  // Quem é o chamador — validado no auth server, nunca confiando no corpo.
  const userClient = createClient(url, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const { data: { user }, error: userErr } = await userClient.auth.getUser();
  if (userErr || !user) return json({ error: 'Não autenticado' }, 401);
  const semMfa = await exigeMfa(req, user.id, CORS);
  if (semMfa) return semMfa;

  // Administradores em secret, não no código: trocar quem tem acesso não
  // deveria exigir deploy.
  const admins = (Deno.env.get('ADMIN_EMAILS') ?? '')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  const email = String(user.email ?? '').toLowerCase();
  if (!admins.length || !admins.includes(email)) {
    console.warn('[admin-metrics] acesso negado para', email);
    return json({ error: 'Acesso restrito a administradores.' }, 403);
  }

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* sem corpo: usa os padrões */ }

  const admin = createClient(url, serviceKey, { auth: { autoRefreshToken: false, persistSession: false } });
  const acao = String(body?.acao ?? 'metricas');

  // ── Marcar ou desmarcar pagamento do mês ───────────────────────────────────
  if (acao === 'marcar_pagamento') {
    const { user_id, competencia, pago, valor } = body as {
      user_id?: string; competencia?: string; pago?: boolean; valor?: number;
    };
    if (!user_id) return json({ error: 'user_id obrigatório' }, 400);
    const { error } = await admin.rpc('admin_marcar_pagamento', {
      p_user_id: user_id,
      p_competencia: competencia ?? new Date().toISOString().slice(0, 10),
      p_pago: pago !== false,
      p_valor: typeof valor === 'number' ? valor : null,
    });
    if (error) return json({ error: `Falha ao registrar pagamento: ${error.message}` }, 500);
    return json({ ok: true });
  }

  // ── Suspender / reativar ───────────────────────────────────────────────────
  // Plano da loja: com ou sem bot. So o administrador altera — a coluna e
  // protegida por trigger no banco, entao nem adianta o lojista tentar pela API.
  if (acao === 'plano') {
    const { user_id, bot_contratado, disparos_contratado } = body as { user_id?: string; bot_contratado?: boolean; disparos_contratado?: boolean };
    if (!user_id) return json({ error: 'user_id obrigatório' }, 400);
    const { error } = await admin
      .from('company_settings')
      .update({
        // So mexe no que veio no corpo: os dois niveis sao independentes e um
        // toggle nao pode zerar o outro sem querer.
        ...(bot_contratado !== undefined ? { bot_contratado: bot_contratado === true } : {}),
        ...(disparos_contratado !== undefined ? { disparos_contratado: disparos_contratado === true } : {}),
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', user_id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  // ── Conversões da Meta ─────────────────────────────────────────────────────
  // Liga/desliga a loja inteira. O dataset ela não precisa informar: vem da
  // própria conta do WhatsApp (ver _shared/capi.ts).
  if (acao === 'capi_ligar') {
    const { user_id, ligado } = body as { user_id?: string; ligado?: boolean };
    if (!user_id || typeof ligado !== 'boolean') return json({ error: 'user_id e ligado são obrigatórios' }, 400);
    const { error } = await admin.from('capi_contas').update({ ligado }).eq('user_id', user_id);
    if (error) return json({ error: error.message }, 500);
    console.log(`[admin-metrics] conversões de ${user_id} ${ligado ? 'ligadas' : 'desligadas'} (por ${email})`);
    return json({ ok: true });
  }

  // "Tentar agora": sem isto, depois de resolver algo na Meta seria preciso
  // esperar até seis horas pra saber se deu certo.
  if (acao === 'capi_verificar') {
    const { user_id } = body as { user_id?: string };
    if (!user_id) return json({ error: 'user_id obrigatório' }, 400);
    const { data: nums, error } = await admin.from('whatsapp_numbers')
      .select('waba_id').eq('user_id', user_id).eq('ativo', true);
    if (error) return json({ error: error.message }, 500);
    const wabas = [...new Set((nums ?? []).map((n) => String(n.waba_id ?? '')).filter(Boolean))];
    if (!wabas.length) return json({ error: 'Esta loja ainda não conectou o WhatsApp.' }, 400);
    const { data: tok } = await admin.rpc('get_whatsapp_token', { p_user_id: user_id });
    const contas = [];
    for (const wabaId of wabas) {
      const r = await ligarConversoes(admin, { userId: user_id, wabaId, token: String(tok ?? '').trim() });
      contas.push({ situacao: r.situacao, detalhe: r.detalhe });
    }
    return json({ ok: true, contas });
  }

  if (acao === 'suspender') {
    const { user_id, suspenso, motivo } = body as { user_id?: string; suspenso?: boolean; motivo?: string };
    if (!user_id) return json({ error: 'user_id obrigatório' }, 400);
    const ativar = suspenso === true;
    const { error } = await admin
      .from('company_settings')
      .update({
        suspenso: ativar,
        suspenso_em: ativar ? new Date().toISOString() : null,
        suspenso_motivo: ativar ? (motivo ?? null) : null,
      })
      .eq('user_id', user_id);
    if (error) return json({ error: `Falha ao alterar suspensão: ${error.message}` }, 500);
    console.log(`[admin-metrics] ${ativar ? 'SUSPENDEU' : 'reativou'} ${user_id} (por ${email})`);
    return json({ ok: true });
  }

  // ── Remover a verificação em duas etapas de uma loja ───────────────────────
  //
  // O caminho de volta pra quem perdeu o celular. O Supabase NÃO gera códigos
  // de recuperação, e desligar o 2FA pela tela exige uma sessão aal2 — ou seja,
  // exige justamente o aplicativo que a pessoa perdeu. Sem esta ação, um lojista
  // que troca de telefone fica trancado pra fora da própria conta e só sai de lá
  // com alguém editando o banco à mão.
  //
  // Fica no painel do administrador de propósito: é a única parte do fluxo onde
  // existe verificação de identidade de verdade — você conhece o cliente.
  if (acao === 'remover_2fa') {
    const { user_id } = body as { user_id?: string };
    if (!user_id) return json({ error: 'user_id obrigatório' }, 400);

    const { data: lista, error: erroLista } =
      await admin.auth.admin.mfa.listFactors({ userId: user_id });
    if (erroLista) return json({ error: `Falha ao listar fatores: ${erroLista.message}` }, 500);

    const fatores = lista?.factors ?? [];
    if (!fatores.length) return json({ ok: true, removidos: 0, mensagem: 'Esta conta não tem verificação em duas etapas ativa.' });

    for (const f of fatores) {
      const { error } = await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId: user_id });
      if (error) return json({ error: `Falha ao remover: ${error.message}` }, 500);
    }

    // Log com quem autorizou: remover 2FA é derrubar uma proteção, e isso
    // precisa deixar rastro.
    console.warn(`[admin-metrics] REMOVEU 2FA de ${user_id} (${fatores.length} fator(es), por ${email})`);
    return json({ ok: true, removidos: fatores.length });
  }

  // ── Criar ou trocar a senha do Financeiro de uma loja ─────────────────────
  //
  // A primeira senha e a esquecida saem daqui: o login da loja é dividido com a
  // equipe, então quem confere que fala com o dono é o administrador. A senha
  // volta uma única vez nesta resposta e nunca vai para o log.
  if (acao === 'financeiro_definir_senha') {
    const { user_id } = body as { user_id?: string };
    if (!user_id) return json({ error: 'user_id obrigatório' }, 400);

    const senha = gerarSenha();
    const { error } = await admin.rpc('admin_financeiro_definir_senha', { p_user_id: user_id, p_senha: senha });
    if (error) {
      // Só o código: a mensagem do banco não é repassada, para a senha não ter
      // como aparecer no erro.
      console.error(`[admin-metrics] falha ao definir senha do financeiro de ${user_id}: ${error.code} (por ${email})`);
      return json({ error: `Falha ao criar a senha do Financeiro (${error.code}).` }, 500);
    }

    console.warn(`[admin-metrics] NOVA senha do financeiro de ${user_id} (por ${email})`);
    return json({ ok: true, senha });
  }

  // ── Definir o plano contratado ─────────────────────────────────────────────
  //
  // Muda a faixa E o valor da mensalidade junto, quando o plano tem preco de
  // tabela. Separar as duas coisas criaria o estado mais confuso possivel:
  // loja marcada como Crescimento cobrando o valor do Essencial, e ninguem
  // sabendo qual dos dois e a verdade.
  //
  // 'personalizado' e a excecao: preco null, entao o billing_amount negociado
  // fica como esta.
  if (acao === 'definir_plano') {
    const { user_id, plano } = body as { user_id?: string; plano?: string };
    if (!user_id || !plano) return json({ error: 'user_id e plano obrigatórios' }, 400);

    const { data: p, error: erroPlano } = await admin
      .from('planos').select('slug, nome, preco').eq('slug', plano).maybeSingle();
    if (erroPlano) return json({ error: `Falha ao ler o plano: ${erroPlano.message}` }, 500);
    if (!p) return json({ error: `Plano desconhecido: ${plano}` }, 400);

    const mudanca: Record<string, unknown> = { plano: p.slug };
    if (p.preco !== null && p.preco !== undefined) mudanca.billing_amount = p.preco;

    const { error } = await admin.from('company_settings').update(mudanca).eq('user_id', user_id);
    if (error) return json({ error: `Falha ao definir o plano: ${error.message}` }, 500);

    console.log(`[admin-metrics] plano de ${user_id} -> ${p.slug} (por ${email})`);
    return json({ ok: true, plano: p.slug, valor: p.preco ?? null });
  }

  // ── Salvar o plano da loja (dia e valor) ───────────────────────────────────
  if (acao === 'salvar_plano') {
    const { user_id, billing_day, billing_amount } = body as {
      user_id?: string; billing_day?: number | null; billing_amount?: number | null;
    };
    if (!user_id) return json({ error: 'user_id obrigatório' }, 400);
    const dia = billing_day == null ? null : Math.min(31, Math.max(1, Math.floor(Number(billing_day))));
    const { error } = await admin
      .from('company_settings')
      .update({ billing_day: dia, billing_amount: billing_amount ?? null })
      .eq('user_id', user_id);
    if (error) return json({ error: `Falha ao salvar plano: ${error.message}` }, 500);
    return json({ ok: true });
  }

  // ── Saldo de creditos por plataforma ───────────────────────────────────────
  if (acao === 'creditos') {
    const { data, error } = await admin.rpc('admin_creditos');
    if (error) return json({ error: `Falha ao ler créditos: ${error.message}` }, 500);
    const { data: precos } = await admin
      .from('model_pricing')
      .select('prefixo, plataforma, entrada_usd, saida_usd, cache_write_usd, cache_read_usd')
      .order('plataforma');
    return json({ creditos: data ?? [], precos: precos ?? [] });
  }

  // Registrar o saldo conferido no site do provedor. E a partir DESTA data que
  // o consumo passa a ser descontado — por isso registrado_em e sempre now(),
  // nunca a data antiga.
  if (acao === 'salvar_credito') {
    const { plataforma, saldo_usd } = body as { plataforma?: string; saldo_usd?: number };
    if (!plataforma) return json({ error: 'plataforma obrigatória' }, 400);
    const { error } = await admin
      .from('platform_credits')
      .upsert({
        plataforma,
        saldo_usd: Number(saldo_usd ?? 0),
        registrado_em: new Date().toISOString(),
      }, { onConflict: 'plataforma' });
    if (error) return json({ error: `Falha ao salvar saldo: ${error.message}` }, 500);
    return json({ ok: true });
  }

  if (acao === 'salvar_preco') {
    const { prefixo, plataforma, entrada_usd, saida_usd, cache_write_usd, cache_read_usd } = body as Record<string, unknown>;
    if (!prefixo) return json({ error: 'prefixo obrigatório' }, 400);
    const { error } = await admin
      .from('model_pricing')
      .upsert({
        prefixo: String(prefixo),
        plataforma: String(plataforma ?? 'outro'),
        entrada_usd: Number(entrada_usd ?? 0),
        saida_usd: Number(saida_usd ?? 0),
        cache_write_usd: Number(cache_write_usd ?? 0),
        cache_read_usd: Number(cache_read_usd ?? 0),
        atualizado_em: new Date().toISOString(),
      }, { onConflict: 'prefixo' });
    if (error) return json({ error: `Falha ao salvar preço: ${error.message}` }, 500);
    return json({ ok: true });
  }

  // ── Detalhe de uma loja ────────────────────────────────────────────────────
  if (acao === 'detalhe') {
    const { user_id } = body as { user_id?: string };
    if (!user_id) return json({ error: 'user_id obrigatório' }, 400);

    let d = 30;
    const nd = Number(body?.dias);
    if (Number.isFinite(nd) && nd > 0 && nd <= 365) d = Math.floor(nd);
    const desdeDet = new Date(Date.now() - d * 86400000).toISOString();

    const { data: det, error: detErr } = await admin.rpc('admin_detalhe_loja', {
      p_user_id: user_id, p_desde: desdeDet,
    });
    if (detErr) return json({ error: `Falha ao carregar detalhe: ${detErr.message}` }, 500);

    // Qualidade do número direto na Meta. NÃO pode derrubar a tela: se a Meta
    // estiver fora, ou o token da loja vencido, o resto do detalhe continua
    // valendo — por isso vai em try isolado e devolve null.
    let whatsapp: unknown = null;
    try {
      const { data: cfg } = await admin
        .from('company_settings')
        .select('whatsapp_business_account_id')
        .eq('user_id', user_id)
        .maybeSingle();
      const waba = String(cfg?.whatsapp_business_account_id ?? '');
      if (waba) {
        const { data: tok } = await admin.rpc('get_whatsapp_token', { p_user_id: user_id });
        const token = String(tok ?? '') || (Deno.env.get('WHATSAPP_TOKEN') ?? '');
        if (token) {
          const r = await fetch(
            `https://graph.facebook.com/v20.0/${waba}/phone_numbers` +
            '?fields=display_phone_number,verified_name,quality_rating,status,messaging_limit_tier',
            { headers: { Authorization: `Bearer ${token}` } },
          );
          const j = await r.json();
          whatsapp = r.ok ? (j?.data?.[0] ?? null) : { erro: j?.error?.message ?? `HTTP ${r.status}` };
        }
      }
    } catch (e) {
      console.warn('[admin-metrics] qualidade Meta indisponível:', (e as Error)?.message);
    }

    // Instagram NAO tem nota de qualidade — a Meta nao expoe nada equivalente ao
    // quality_rating do WhatsApp. O que da pra mostrar e se a conexao continua
    // de pe: token valido e perfil respondendo. Quando o token cai, e aqui que
    // aparece, em vez de a loja descobrir por mensagem nao respondida.
    let instagram: unknown = null;
    try {
      const { data: cfgIg } = await admin
        .from('company_settings')
        .select('ig_user_id')
        .eq('user_id', user_id)
        .maybeSingle();
      const ig = String(cfgIg?.ig_user_id ?? '');
      if (ig) {
        const { data: tokIg } = await admin.rpc('get_meta_page_token', {
          p_user_id: user_id, p_canal: 'instagram',
        });
        const tokenIg = String(tokIg ?? '');
        if (!tokenIg) {
          instagram = { erro: 'sem token salvo' };
        } else {
          // Conta ligada por Instagram Login responde em graph.instagram.com;
          // por Facebook Login, em graph.facebook.com. Tenta os dois — o mesmo
          // motivo pelo qual `_shared/social.ts` tem `hostsPara()`.
          for (const host of ['graph.instagram.com', 'graph.facebook.com']) {
            try {
              const r = await fetch(
                `https://${host}/v20.0/${ig}?fields=id,username,account_type,media_count`,
                { headers: { Authorization: `Bearer ${tokenIg}` } },
              );
              const j = await r.json();
              if (r.ok && j?.id) { instagram = j; break; }
              instagram = { erro: j?.error?.message ?? `HTTP ${r.status}` };
            } catch (e) {
              instagram = { erro: (e as Error)?.message ?? 'falha de rede' };
            }
          }
        }
      }
    } catch (e) {
      console.warn('[admin-metrics] perfil do Instagram indisponivel:', (e as Error)?.message);
    }

    return json({ dias: d, detalhe: det, whatsapp, instagram });
  }

  // ── Métricas (padrão) ──────────────────────────────────────────────────────
  let dias = 30;
  const d = Number(body?.dias);
  if (Number.isFinite(d) && d > 0 && d <= 365) dias = Math.floor(d);

  const desde = new Date(Date.now() - dias * 86400000).toISOString();
  const { data, error } = await admin.rpc('admin_metricas', { p_desde: desde });
  if (error) {
    console.error('[admin-metrics] rpc erro:', error.message);
    return json({ error: `Falha ao consultar métricas: ${error.message}` }, 500);
  }

  type Loja = { custo_total_usd: number; conversas_bot: number; tokens_total: number; billing_amount: number | null; pago_mes_atual: boolean };
  const lojas = (data ?? []) as Loja[];
  const soma = (f: (l: Loja) => number) => lojas.reduce((s, l) => s + Number(f(l) ?? 0), 0);

  const custoUsd  = soma((l) => l.custo_total_usd);
  const conversas = soma((l) => l.conversas_bot);

  // Qualidade do numero em CADA linha, pra dar pra bater o olho na lista e ver
  // qual esta degradado sem abrir loja por loja.
  //
  // Duas garantias aqui: cada consulta vai isolada (Meta fora do ar ou token
  // vencido de UMA loja nao pode derrubar o painel), e o total e limitado —
  // hoje sao poucas contas, mas isto e uma chamada externa por loja e nao pode
  // virar espera de minutos quando forem cinquenta.
  const qualidades = new Map<string, unknown>();
  try {
    const { data: cfgs } = await admin
      .from('company_settings')
      .select('user_id, whatsapp_business_account_id')
      .not('whatsapp_business_account_id', 'is', null)
      .limit(25);

    await Promise.allSettled((cfgs ?? []).map(async (c) => {
      const uid  = String(c.user_id ?? '');
      const waba = String(c.whatsapp_business_account_id ?? '');
      if (!uid || !waba) return;
      const { data: tok } = await admin.rpc('get_whatsapp_token', { p_user_id: uid });
      const token = String(tok ?? '') || (Deno.env.get('WHATSAPP_TOKEN') ?? '');
      if (!token) return;
      const r = await fetch(
        `https://graph.facebook.com/v20.0/${waba}/phone_numbers` +
        '?fields=display_phone_number,quality_rating,status,messaging_limit_tier',
        { headers: { Authorization: `Bearer ${token}` } },
      );
      const j = await r.json();
      if (r.ok && j?.data?.[0]) qualidades.set(uid, j.data[0]);
    }));
  } catch (e) {
    console.warn('[admin-metrics] qualidades da lista indisponiveis:', (e as Error)?.message);
  }

  // Plano de cada loja. Vem por consulta separada em vez de entrar na funcao
  // SQL: mudar o `returns table` do admin_metricas exige DROP + CREATE, e
  // recriar a funcao de metricas pra carregar um booleano nao se paga.
  const planos = new Map<string, {
    bot: boolean; disparos: boolean;
    assinatura: string | null; vencimento: string | null; plano: string | null;
  }>();

  // Consumo do mes de TODAS as lojas numa consulta so, e a tabela de planos
  // para saber o limite de cada faixa.
  // Numeros de WhatsApp por loja. O painel so sabia dizer "sem WhatsApp" — nao
  // via que uma loja atende por DOIS numeros, que e informacao de suporte: o
  // volume dela se divide, e um numero pode estar com qualidade ruim enquanto o
  // outro vai bem.
  const numeros = new Map<string, Array<{ rotulo: string; numero: string | null; ativo: boolean }>>();
  try {
    const { data: nums } = await admin
      .from('whatsapp_numbers')
      .select('user_id, phone_number_id, rotulo, numero, ativo')
      .order('created_at');
    for (const n of nums ?? []) {
      const uid = String(n.user_id);
      const lista = numeros.get(uid) ?? [];
      lista.push({
        // Sem rotulo, mostra o fim do id: feio, mas distingue um do outro.
        rotulo: String(n.rotulo ?? '').trim() || `…${String(n.phone_number_id ?? '').slice(-4)}`,
        numero: (n.numero as string | null) ?? null,
        ativo: n.ativo !== false,
      });
      numeros.set(uid, lista);
    }
  } catch (e) {
    console.warn('[admin-metrics] numeros indisponiveis:', (e as Error)?.message);
  }

  // Conversões da Meta. Com duas contas de WhatsApp, vale a pior situação: é a
  // que precisa de alguém.
  const conversoes = new Map<string, { ligado: boolean; situacao: string; detalhe: string | null; ultimo_envio_em: string | null; na_fila: number }>();
  try {
    const [{ data: linhas }, { data: fila }] = await Promise.all([
      admin.from('capi_contas').select('user_id, ligado, situacao, detalhe, ultimo_envio_em'),
      admin.from('capi_events').select('user_id').eq('status', 'pendente').limit(5000),
    ]);
    for (const l of linhas ?? []) {
      const uid = String(l.user_id);
      const ja = conversoes.get(uid);
      if (ja && (ja.situacao !== 'ok' || l.situacao === 'ok')) continue;
      conversoes.set(uid, {
        ligado: l.ligado === true, situacao: String(l.situacao), detalhe: l.detalhe ?? null,
        ultimo_envio_em: l.ultimo_envio_em ?? ja?.ultimo_envio_em ?? null, na_fila: 0,
      });
    }
    for (const e of fila ?? []) {
      const c = conversoes.get(String(e.user_id));
      if (c) c.na_fila++;
    }
  } catch (e) {
    console.warn('[admin-metrics] conversoes indisponiveis:', (e as Error)?.message);
  }

  const uso = new Map<string, number>();
  const limites = new Map<string, number | null>();
  try {
    const { data: linhasUso } = await admin.rpc('admin_uso_do_mes');
    for (const l of linhasUso ?? []) uso.set(String(l.user_id), Number(l.conversas) || 0);
    const { data: linhasPlano } = await admin.from('planos').select('slug, limite_conversas');
    for (const l of linhasPlano ?? []) limites.set(String(l.slug), l.limite_conversas);
  } catch (e) {
    console.warn('[admin-metrics] uso do mes indisponivel:', (e as Error)?.message);
  }
  try {
    const { data: linhas } = await admin
      .from('company_settings')
      .select('user_id, bot_contratado, disparos_contratado, assinatura_status, proximo_vencimento, plano');
    for (const l of linhas ?? []) planos.set(String(l.user_id), {
      bot: l.bot_contratado === true,
      disparos: l.disparos_contratado === true,
      assinatura: (l as { assinatura_status?: string }).assinatura_status ?? null,
      vencimento: (l as { proximo_vencimento?: string }).proximo_vencimento ?? null,
      plano: (l as { plano?: string }).plano ?? null,
    });
  } catch (e) {
    console.warn('[admin-metrics] planos indisponiveis:', (e as Error)?.message);
  }

  const lojasComQualidade = lojas.map((l) => {
    const uid = String((l as unknown as { user_id: string }).user_id);
    return {
      ...l,
      qualidade: qualidades.get(uid) ?? null,
      bot_contratado: planos.get(uid)?.bot ?? true,
      disparos_contratado: planos.get(uid)?.disparos ?? true,
      conversoes: conversoes.get(uid) ?? null,
      // Estado da cobranca no cartao. Diferente dos outros, o padrao aqui e
      // 'isento': conta sem coluna preenchida e conta anterior a cobranca
      // automatica, e tratar como inadimplente cortaria cliente pagante.
      assinatura_status: planos.get(uid)?.assinatura ?? 'isento',
      proximo_vencimento: planos.get(uid)?.vencimento ?? null,
      plano: planos.get(uid)?.plano ?? 'personalizado',
      numeros_whatsapp: numeros.get(uid) ?? [],
      conversas_mes: uso.get(uid) ?? 0,
      // null = sem limite (personalizado). Nao confundir com 0, que e o plano
      // CRM: aquele nao tem bot, este nao tem teto.
      limite_conversas: limites.get(planos.get(uid)?.plano ?? 'personalizado') ?? null,
    };
  });

  return json({
    dias,
    desde,
    lojas: lojasComQualidade,
    total: {
      lojas: lojas.length,
      custo_usd: Number(custoUsd.toFixed(4)),
      conversas,
      tokens: soma((l) => l.tokens_total),
      // Média do conjunto, não média das médias — esta última distorce a favor
      // de loja pequena.
      custo_por_conversa_usd: conversas ? Number((custoUsd / conversas).toFixed(4)) : 0,
      receita_mes: soma((l) => (l.billing_amount ?? 0)),
      recebido_mes: lojas.reduce((s, l) => s + (l.pago_mes_atual ? Number(l.billing_amount ?? 0) : 0), 0),
    },
  });
});
