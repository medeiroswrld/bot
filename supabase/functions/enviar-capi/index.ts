// enviar-capi — devolve as conversões pra Meta, de todas as lojas.
//
// O ciclo fecha aqui. A 072 capturou o clique no anúncio; os triggers da 073
// enfileiram "esse lead qualificou / agendou visita / comprou"; esta function
// entrega isso pra Meta, que passa a otimizar por comprador em vez de por
// conversa iniciada.
//
// Roda por cron. Fila e não envio na hora: chamada HTTP dentro do trigger
// travaria a escrita do CRM quando a Meta demorasse.
//
// A loja não configura nada. Quem ainda não tem dataset ganha um aqui, com a
// autorização que já deu ao conectar o WhatsApp (ver _shared/capi.ts).
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { exigirAgendador } from '../_shared/autorizacao.ts';
import {
  chaveDoDataset, classificarErro, corteDeValidade, GRAPH_CAPI, ligarConversoes, montarEvento, podeTentar, type Situacao,
} from '../_shared/capi.ts';

const json = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } });

// Sem corte por idade do CLIQUE: carro usado leva semanas entre o clique e a
// compra. O que vence é o evento, em 7 dias (ver VALIDADE_MS em _shared/capi.ts).

const MAX_TENTATIVAS = 5;
// Por loja e por rodada: uma loja com muita coisa parada não atrasa as outras.
const ENVIOS_POR_LOJA = 100;
// Termina antes do limite da função; o que sobrar sai em 10 minutos.
const TEMPO_MAX_MS = 100_000;

interface Referral { ctwa_clid: string | null; conversations: { phone_number_id: string | null } | null }
interface Conta {
  waba_id: string; user_id: string; dataset_id: string | null; ligado: boolean;
  situacao: Situacao; verificado_em: string | null;
}

Deno.serve(async (req) => {
  const negado = exigirAgendador(req, 'enviar-capi');
  if (negado) return negado;
  // O cron manda `{}`. À mão dá para mandar:
  //   test_event_code  mostra o evento na aba "Eventos de teste". Ele TAMBÉM
  //                    entra nos números da loja: a Meta não descarta.
  //   agora            não espera o prazo de quem foi barrado
  //   limite           quantos eventos no máximo, para conferir com um só
  let testEventCode = '', tentarAgora = false, limite = Infinity;
  try {
    const corpo = await req.json();
    testEventCode = String(corpo?.test_event_code ?? '').trim();
    tentarAgora = corpo?.agora === true;
    if (Number(corpo?.limite) > 0) limite = Number(corpo.limite);
  } catch { /* corpo vazio ou inválido: segue como envio normal */ }

  const inicio = Date.now();
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  // ── 1. Contas do WhatsApp ──────────────────────────────────────────────────
  const [numeros, linhas, lojas] = await Promise.all([
    supabase.from('whatsapp_numbers').select('user_id, waba_id, phone_number_id').eq('ativo', true),
    supabase.from('capi_contas').select('waba_id, user_id, dataset_id, ligado, situacao, verificado_em'),
    supabase.from('company_settings').select('user_id, whatsapp_business_account_id, suspenso'),
  ]);
  const falha = numeros.error ?? linhas.error ?? lojas.error;
  if (falha) {
    console.error('[capi] falha ao ler as contas:', falha.message);
    return json({ error: falha.message }, 500);
  }

  const contas = new Map<string, Conta>((linhas.data ?? []).map((c) =>
    [String(c.waba_id), { ...c, ...(tentarAgora ? { verificado_em: null } : {}) } as Conta]));
  const suspensa = new Set<string>();
  const wabaDaLoja = new Map<string, string>();
  for (const l of lojas.data ?? []) {
    if (l.suspenso === true) suspensa.add(String(l.user_id));
    wabaDaLoja.set(String(l.user_id), String(l.whatsapp_business_account_id ?? '').trim());
  }
  const wabaDoNumero = new Map<string, string>();
  const donoDaWaba = new Map<string, string>();
  for (const n of numeros.data ?? []) {
    if (!n.waba_id) continue;
    wabaDoNumero.set(String(n.phone_number_id), String(n.waba_id));
    donoDaWaba.set(String(n.waba_id), String(n.user_id));
  }

  // Direto na RPC, sem o token global de reserva: ele é da Amply, e agiria na
  // conta da loja com a permissão errada.
  const tokens = new Map<string, string>();
  const pegarToken = async (userId: string) => {
    if (!tokens.has(userId)) {
      const { data } = await supabase.rpc('get_whatsapp_token', { p_user_id: userId });
      tokens.set(userId, String(data ?? '').trim());
    }
    return tokens.get(userId) ?? '';
  };

  // ── 2. Cria o dataset de quem ainda não tem ────────────────────────────────
  // Atende as lojas conectadas ANTES de a conexão fazer isto, e retoma sozinho
  // quando a Meta libera o aplicativo. Ninguém precisa clicar.
  let ligadas = 0;
  for (const [wabaId, userId] of donoDaWaba) {
    const conta = contas.get(wabaId);
    if (suspensa.has(userId) || conta?.dataset_id || conta?.ligado === false || !podeTentar(conta)) continue;
    const r = await ligarConversoes(supabase, { userId, wabaId, token: await pegarToken(userId) });
    if (r.ok) ligadas++;
    contas.set(wabaId, {
      waba_id: wabaId, user_id: userId, dataset_id: r.datasetId, ligado: true,
      situacao: r.situacao, verificado_em: new Date().toISOString(),
    });
    console.log(`[capi] conta ${wabaId}: ${r.situacao}${r.detalhe ? ` (${r.detalhe})` : ''}`);
  }

  // ── 3. A fila, loja por loja ───────────────────────────────────────────────
  const pronta = (c: Conta | undefined): c is Conta =>
    Boolean(c?.dataset_id) && c?.ligado !== false && podeTentar(c);
  const liberadas = [...new Set([...contas.values()]
    .filter((c) => pronta(c) && !suspensa.has(String(c.user_id)))
    .map((c) => String(c.user_id)))];

  let lidos = 0, enviados = 0, erros = 0, pulados = 0, tentados = 0;
  const saiu = new Set<string>();

  for (const userId of liberadas) {
    if (Date.now() - inicio > TEMPO_MAX_MS) break;

    // Venceu: mandar seria recusa certa, e recusa conta contra o aplicativo.
    const { error: erroVencidos } = await supabase.from('capi_events')
      .update({ status: 'expirado', ultimo_erro: 'passou dos 7 dias que a Meta aceita' })
      .eq('user_id', userId).eq('status', 'pendente').lt('event_time', corteDeValidade());
    if (erroVencidos) {
      console.error(`[capi] falha ao separar os vencidos de ${userId}:`, erroVencidos.message);
      erros++;
      continue;
    }

    // Lê a fila inteira da loja, não só um lote: com duas contas de WhatsApp e
    // uma barrada, os eventos dela encheriam o lote e a outra nunca enviaria.
    // Pular evento não custa nada; quem limita é ENVIOS_POR_LOJA.
    //
    // Hint explícito da coluna no embed. Sem ele, no dia em que capi_events
    // ganhar uma segunda FK pra ad_referrals o PostgREST devolve erro de
    // ambiguidade e a fila para em silêncio — foi o que aconteceu com
    // leads/cars e zerou a lista de leads.
    const { data: eventos, error: erroEventos } = await supabase
      .from('capi_events')
      .select('id, user_id, lead_id, event_name, event_time, valor, moeda, tentativas, ad_referrals!ad_referral_id(ctwa_clid, conversations!conversation_id(phone_number_id))')
      .eq('user_id', userId)
      .eq('status', 'pendente')
      .lt('tentativas', MAX_TENTATIVAS)
      .order('created_at', { ascending: true })
      .limit(1000);
    if (erroEventos) {
      console.error(`[capi] falha ao ler a fila de ${userId}:`, erroEventos.message);
      erros++;
      continue;
    }
    lidos += eventos?.length ?? 0;
    let daLoja = 0;

    for (const ev of eventos ?? []) {
      if (daLoja >= ENVIOS_POR_LOJA || tentados >= limite || Date.now() - inicio > TEMPO_MAX_MS) break;

      const ref = ev.ad_referrals as unknown as Referral | null;
      const clid = ref?.ctwa_clid ?? null;
      // Em qual conta do WhatsApp a conversa aconteceu: o clique só casa com a
      // certa. Conversa antiga, sem número gravado, usa a conta da loja.
      const waba = wabaDoNumero.get(String(ref?.conversations?.phone_number_id ?? ''))
        ?? wabaDaLoja.get(userId) ?? '';

      // Sem clique ou sem WABA não há como a Meta casar o evento. Não adianta
      // tentar de novo amanhã: o dado não vai aparecer sozinho.
      if (!clid || !waba) {
        await supabase.from('capi_events').update({
          status: 'erro',
          ultimo_erro: !clid ? 'sem ctwa_clid' : 'loja sem whatsapp_business_account_id',
          tentativas: MAX_TENTATIVAS,
        }).eq('id', ev.id);
        erros++;
        continue;
      }

      // Desligada, sem dataset ou barrada nesta mesma rodada: o evento espera na
      // fila, sem gastar tentativa.
      const conta = contas.get(waba);
      if (!pronta(conta)) { pulados++; continue; }
      const token = chaveDoDataset(conta.dataset_id, (n) => Deno.env.get(n)) || await pegarToken(userId);
      if (!token) { pulados++; continue; }

      const tentou = (campos: Record<string, unknown>) =>
        supabase.from('capi_events').update(campos).eq('id', ev.id);

      daLoja++; tentados++;
      try {
        const res = await fetch(`${GRAPH_CAPI}/${conta.dataset_id}/events`, {
          method: 'POST',
          // Token no cabeçalho: no corpo ou na URL ele acaba em log.
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
          body: JSON.stringify({
            data: [montarEvento(ev, waba, clid)],
            partner_agent: 'amply',
            ...(testEventCode ? { test_event_code: testEventCode } : {}),
          }),
        });
        const corpo = await res.text();

        if (res.ok) {
          await tentou({
            status: 'enviado',
            enviado_em: new Date().toISOString(),
            tentativas: (ev.tentativas ?? 0) + 1,
            ultimo_erro: null,
          });
          enviados++;
          // Uma vez por rodada basta pro painel saber que está saindo.
          if (!saiu.has(waba)) {
            saiu.add(waba);
            await supabase.from('capi_contas')
              .update({ situacao: 'ok', detalhe: null, ultimo_envio_em: new Date().toISOString() })
              .eq('waba_id', waba);
          }
          continue;
        }

        const { tipo, detalhe } = classificarErro(res.status, corpo);
        erros++;
        console.error(`[capi] ${res.status} ${tipo} no evento ${ev.id}: ${corpo.slice(0, 300)}`);

        if (tipo === 'app_sem_acesso' || tipo === 'sem_permissao' || tipo === 'token_invalido') {
          // A CONTA não pode enviar ainda; o evento está bom. Fica na fila com as
          // tentativas intactas e a conta inteira espera. Antes cada evento
          // gastava cinco tentativas nisto e era abandonado: 94 presos, zero
          // entregues.
          const agora = new Date().toISOString();
          await tentou({ ultimo_erro: corpo.slice(0, 500) });
          await supabase.from('capi_contas')
            .update({ situacao: tipo, detalhe, verificado_em: agora }).eq('waba_id', waba);
          contas.set(waba, { ...conta, situacao: tipo, verificado_em: agora });
          continue;
        }

        // Guarda o corpo do erro: a Meta responde 400 com a razão exata, e sem
        // isso o diagnóstico vira adivinhação.
        const definitivo = tipo === 'evento';
        await tentou({
          status: definitivo ? 'erro' : 'pendente',
          tentativas: definitivo ? MAX_TENTATIVAS : (ev.tentativas ?? 0) + 1,
          ultimo_erro: corpo.slice(0, 500),
        });
      } catch (e) {
        // Se a Meta recebeu e só a resposta se perdeu, o evento sai duas vezes:
        // neste canal ela não deduplica. Raro, e melhor que perder a venda.
        await tentou({ tentativas: (ev.tentativas ?? 0) + 1, ultimo_erro: String(e).slice(0, 500) });
        erros++;
        console.error(`[capi] exceção no evento ${ev.id}:`, e);
      }
    }
  }

  console.log(`[capi] fila=${lidos} enviados=${enviados} ligadas=${ligadas} erros=${erros} pulados=${pulados}`);
  return json({ fila: lidos, enviados, ligadas, erros, pulados });
});
