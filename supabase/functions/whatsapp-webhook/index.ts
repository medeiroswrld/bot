import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { timingSafeEqual } from 'https://deno.land/std@0.224.0/crypto/timing_safe_equal.ts';
import { parseInboundMessage, sendMessage, sendMessageComId, resolveWhatsAppToken, variantesTelefoneBR } from '../_shared/whatsapp.ts';
import { maskPhone } from '../_shared/maskPII.ts';
import { botPodeResponder, numeroBloqueado, COLUNAS_GUARDA } from '../_shared/botGuards.ts';
import { detectarAtendente } from '../_shared/atendente.ts';
import { lerComando, aplicarComando, CONFIRMACAO, type Comando } from '../_shared/descadastro.ts';
import { extrairCodigo, respostaConfirmacao, type CodigoIndicacao } from '../_shared/indicacao.ts';

// ─── helpers ──────────────────────────────────────────────────────────────────

function ok(body = 'OK'): Response {
  return new Response(body, { status: 200 });
}

function err(status: number, msg: string): Response {
  return new Response(msg, { status });
}

function initAdmin() {
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

// HMAC-SHA256 usando Web Crypto (disponível em Deno)
async function computeHmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ─── SAIR / PARAR / VOLTAR ────────────────────────────────────────────────────
//
// Os modelos de disparo prometem "responda SAIR" e nada cumpria. Esta função
// grava/apaga o descadastro, confirma pro cliente e garante que o assistente
// NÃO responda a mensagem. Devolve true quando tratou (o webhook encerra) e
// false quando é VOLTAR de quem nunca saiu (segue como texto comum).
//
// ── Por que queimar a chave do lote ───────────────────────────────────────
//
// Não chamar o process-conversation aqui não basta. Se o cliente mandou "qual
// o valor?" e, segundos depois, "SAIR", a rodada da primeira mensagem já está
// esperando o silêncio de 14s e, quando acordar, monta o lote com a ÚLTIMA
// mensagem do cliente — o SAIR — e responderia a ele. Gravar o id do SAIR em
// `last_handled_msg_id` faz essa rodada desistir pela trava que já existe
// (passo 3.7). Se a rodada já passou da trava e está escrevendo, essa última
// resposta ainda sai: é o limite conhecido.
//
// ── Por que upsert na confirmação ─────────────────────────────────────────
//
// Mesma corrida do `gravarBalao` do process-conversation: o eco do nosso
// envio pode chegar antes da linha existir e virar "atendente" (role agent +
// conversa em human). O upsert por wa_message_id corrige a linha e o bloco
// seguinte devolve o status. Ver reference_bot_calado_concorrencia.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function tratarComandoDescadastro(p: {
  supabase: any;
  userId: string;
  from: string;
  phoneNumberId: string;
  comando: Comando;
  conversa: { id: string; status?: string | null };
  mensagemId: string | null;
  settings: { suspenso?: boolean | null; bot_blocked_numbers?: unknown } | null;
}): Promise<boolean> {
  const { supabase, userId, from, phoneNumberId, comando, conversa, mensagemId, settings } = p;

  const resultado = await aplicarComando(supabase, userId, from, comando);
  if (resultado === 'nao_estava') return false;

  if (mensagemId) {
    const { error } = await supabase.from('conversations')
      .update({ last_handled_msg_id: mensagemId })
      .eq('id', conversa.id);
    if (error) console.warn('[WH-sair] não marcou a chave do lote:', error.message);
  }

  if (resultado === 'erro') {
    // NÃO confirma: dizer "pronto, você saiu" sem ter gravado é a pior saída.
    // Vai pra pendente pra alguém da loja ver o pedido e, se for o caso,
    // o cliente mandar de novo.
    console.error(`[WH-sair] falha ao gravar ${comando} — sem confirmação (${maskPhone(from)})`);
    await supabase.from('conversations')
      .update({ status: 'pending' })
      .eq('id', conversa.id)
      .neq('status', 'human');
    return true;
  }

  // Loja suspensa e número bloqueado não recebem NADA automático. O
  // descadastro já está gravado; só falta a confirmação.
  if (settings?.suspenso === true || numeroBloqueado(settings?.bot_blocked_numbers, from)) {
    console.log(`[WH-sair] ${resultado} gravado, sem confirmação (loja suspensa ou número bloqueado) — ${maskPhone(from)}`);
    return true;
  }

  const enviada = await responderSemRobo({
    supabase, userId, from, phoneNumberId, conversa, texto: CONFIRMACAO[resultado], tag: 'WH-sair',
  });
  console.log(`[WH-sair] ${resultado} — confirmação ${enviada ? 'enviada' : 'FALHOU'} (${maskPhone(from)})`);
  return true;
}

// Resposta automática que NÃO passa pelo robô (SAIR/VOLTAR e confirmação de
// indicação). Manda, grava na conversa e desfaz o "humano" que o eco do
// próprio envio possa causar. Devolve se a Meta aceitou o envio.
//
// Upsert por wa_message_id: o eco pode chegar antes da linha existir e virar
// "atendente" (role agent + conversa em human). Ver reference_bot_calado_concorrencia.
async function responderSemRobo(p: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any;
  userId: string;
  from: string;
  phoneNumberId: string;
  conversa: { id: string; status?: string | null };
  texto: string;
  tag: string;
}): Promise<boolean> {
  const { supabase, userId, from, phoneNumberId, conversa, texto, tag } = p;
  const token = await resolveWhatsAppToken(supabase, userId);
  const envio = await sendMessageComId(from, texto, phoneNumberId || undefined, token);

  const linha = {
    conversation_id: conversa.id,
    role: 'bot',
    content: texto,
    wa_message_id: envio.wamid,
    wa_status: envio.ok ? 'sent' : 'failed',
  };
  const { error: gravErr } = envio.wamid
    ? await supabase.from('messages').upsert(linha, { onConflict: 'wa_message_id' })
    : await supabase.from('messages').insert(linha);
  if (gravErr) console.error(`[${tag}] resposta enviada mas não gravada:`, gravErr.message);

  await supabase.from('conversations')
    .update({ last_message_at: new Date().toISOString() })
    .eq('id', conversa.id);

  // Desfaz o "humano" que o eco da resposta possa ter causado. Só quando a
  // conversa NÃO estava com humano antes e ninguém assumiu de verdade.
  if (conversa.status !== 'human') {
    const { data: depois } = await supabase.from('conversations')
      .select('status, atendente')
      .eq('id', conversa.id)
      .maybeSingle();
    if (depois?.status === 'human' && !depois?.atendente) {
      await supabase.from('conversations')
        .update({ status: conversa.status || 'bot' })
        .eq('id', conversa.id);
    }
  }
  return envio.ok;
}

// ── Confirmação da campanha de indicação (IND-/PAR-) ──────────────────────
//
// O cliente manda o código pelo wa.me. Quem decide se vale é o banco
// (`indicacao_confirmar` / `indicacao_participar_confirmar`, migration 130),
// numa transação só: mensagem repetida ou duas simultâneas não pontuam duas
// vezes. O telefone que vale é o `from` da Meta, nunca o digitado.
//
// Vem DEPOIS de salvar a mensagem e ANTES do bloqueio, do horário e do robô:
// confirma com o robô desligado e não dispara resposta de venda. As próximas
// mensagens seguem o atendimento normal.
//
// "Contato antigo" é decidido no banco pela data de criação do lead comparada
// ao início da campanha. O lead que este webhook cria na hora nasce DEPOIS do
// início, então não conta como antigo; um cliente que já existia antes
// continua antigo, porque a data dele não muda.
async function tratarCodigoIndicacao(p: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any;
  userId: string;
  from: string;
  phoneNumberId: string;
  codigo: CodigoIndicacao;
  conversa: { id: string; status?: string | null };
  mensagemId: string | null;
  settings: { suspenso?: boolean | null; bot_blocked_numbers?: unknown } | null;
}): Promise<void> {
  const { supabase, userId, from, phoneNumberId, codigo, conversa, mensagemId, settings } = p;

  const funcao = codigo.tipo === 'IND' ? 'indicacao_confirmar' : 'indicacao_participar_confirmar';
  const { data, error } = await supabase.rpc(funcao, {
    p_user_id: userId, p_codigo: codigo.codigo, p_telefone: from,
  });

  // Aborta uma rodada do robô que já estivesse em andamento pra esta conversa.
  if (mensagemId) {
    const { error: e } = await supabase.from('conversations')
      .update({ last_handled_msg_id: mensagemId })
      .eq('id', conversa.id);
    if (e) console.warn('[WH-indicacao] não marcou a chave do lote:', e.message);
  }

  if (error) {
    // Banco sem a migration 130 ou fora do ar: não responde "confirmado" sem
    // ter gravado. Vai pra pendente pra alguém da loja ver.
    console.error(`[WH-indicacao] ${funcao} falhou (${maskPhone(from)}):`, error.message);
    await supabase.from('conversations')
      .update({ status: 'pending' })
      .eq('id', conversa.id)
      .neq('status', 'human');
    return;
  }

  const resultado = (data ?? {}) as { resultado?: string };
  console.log(`[WH-indicacao] ${codigo.tipo} → ${resultado.resultado ?? '?'} (${maskPhone(from)})`);

  // Loja suspensa e número bloqueado não recebem nada automático; o resultado
  // já está gravado.
  if (settings?.suspenso === true || numeroBloqueado(settings?.bot_blocked_numbers, from)) return;

  const texto = respostaConfirmacao(codigo.tipo, resultado);
  if (texto) {
    await responderSemRobo({ supabase, userId, from, phoneNumberId, conversa, texto, tag: 'WH-indicacao' });
  }
}

// ─── status updates de campanhas (sent/delivered/read/failed) ──────────────────
// ADICIONAL ao processamento de mensagens — não substitui nada.
// Idempotente: só atualiza/incrementa se o status realmente mudou para aquele wamid.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
// Dispara a notificação no celular do lojista. Ninguém espera a resposta: push
// é acessório e NÃO pode atrasar nem derrubar o processamento da mensagem, que
// é o caminho crítico. Mas a chamada precisa sobreviver ao fim do handler —
// veja o waitUntil lá dentro.
function avisarNoCelular(userId: string, nome: string, texto: string, convId: string): void {
  try {
    const corpo = texto.length > 120 ? `${texto.slice(0, 117)}...` : texto;
    // waitUntil, e NÃO fetch solto: no runtime das edge functions o trabalho
    // assíncrono pendente é cancelado assim que o handler responde. Como este
    // webhook devolve ok() logo em seguida, o fetch morria antes de conectar e
    // a notificação nunca saía — sem erro em lugar nenhum, porque o .catch()
    // também morria junto.
    //
    // O fireProcess logo abaixo já usava waitUntil pelo mesmo motivo; o push
    // ficou de fora. Segue fire-and-forget do ponto de vista do fluxo: ninguém
    // espera a resposta, mas o runtime deixa a chamada terminar.
    // @ts-ignore — EdgeRuntime é global nas Supabase Edge Functions
    EdgeRuntime.waitUntil(
      fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/send-push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
        },
        body: JSON.stringify({
          user_id: userId,
          titulo: nome || 'Novo contato',
          corpo,
          url: '/conversas',
          // Tag por conversa: cliente que manda cinco mensagens seguidas gera UMA
          // notificação que se atualiza, em vez de cinco empilhadas na tela.
          tag: `conversa-${convId}`,
        }),
      })
        .then(async (r) => {
          // Loga o VEREDITO do send-push aqui tambem. Quando a notificacao nao
          // chega, cruzar os dois lados e o que separa "o webhook nao chamou" de
          // "chamou e nao havia aparelho inscrito" — que exigem correcoes
          // completamente diferentes.
          const txt = await r.text().catch(() => '');
          console.log(`[WH-push] alvo=${userId} http=${r.status} resposta=${txt.slice(0, 160)}`);
        })
        .catch((e) => console.warn('[WH-push] falha ao disparar:', e)),
    );
  } catch (e) {
    console.warn('[WH-push] erro inesperado:', e);
  }
}

// Extensão por mime. Nota de voz do WhatsApp chega como 'audio/ogg; codecs=opus',
// por isso o mime é cortado no ';' antes de consultar aqui.
const EXTENSAO: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a',
  'audio/aac': 'aac', 'audio/amr': 'amr',
};

// Baixa a mídia da Meta e sobe pro nosso Storage, devolvendo a URL pública.
// A URL que a Meta entrega EXPIRA em minutos: sem copiar, o lojista abre a
// conversa depois e não vê nada, e o Claude não tem como ler a foto.
async function baixarMidiaParaStorage(
  supabase: any,
  userId: string,
  convId: string,
  mediaId: string,
  token: string,
): Promise<string> {
  // 1. A Meta devolve a URL da mídia, não a mídia.
  const metaRes = await fetch(`https://graph.facebook.com/v20.0/${mediaId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const metaJson = await metaRes.json().catch(() => ({}));
  const mediaUrl = String(metaJson?.url ?? '');
  if (!mediaUrl) throw new Error('sem url da mídia');

  // 2. Baixar exige o token de novo — a URL sozinha não abre.
  const dl = await fetch(mediaUrl, { headers: { Authorization: `Bearer ${token}` } });
  if (!dl.ok) throw new Error(`download ${dl.status}`);
  const bytes = new Uint8Array(await dl.arrayBuffer());
  const mime  = (dl.headers.get('content-type') ?? 'application/octet-stream').split(';')[0].trim();
  const ext   = EXTENSAO[mime] ?? 'bin';

  // 3. Storage nosso, caminho por conversa pra facilitar limpeza depois.
  const caminho = `${userId}/${convId}/${Date.now()}.${ext}`;
  const { error: upErr } = await supabase.storage
    .from('chat-media')
    .upload(caminho, bytes, { contentType: mime, upsert: false });
  if (upErr) throw new Error(`upload: ${upErr.message}`);

  const { data: pub } = supabase.storage.from('chat-media').getPublicUrl(caminho);
  const url = String(pub?.publicUrl ?? '');
  if (!url) throw new Error('sem url pública');
  return url;
}

async function processStatuses(payload: any): Promise<void> {
  try {
    const entries = payload?.entry ?? [];
    let supabase: ReturnType<typeof initAdmin> | null = null;

    for (const entry of entries) {
      for (const change of (entry?.changes ?? [])) {
        const statuses = change?.value?.statuses;
        if (!Array.isArray(statuses) || statuses.length === 0) continue;

        if (!supabase) supabase = initAdmin();

        for (const status of statuses) {
          const wamid = status?.id;
          const newStatus = status?.status; // sent | delivered | read | failed
          if (!wamid || !newStatus) continue;

          const ts = status?.timestamp
            ? new Date(parseInt(status.timestamp, 10) * 1000).toISOString()
            : new Date().toISOString();

          console.log('[webhook-status]', wamid, '→', newStatus);

          // Mensagem do bot na conversa: é o "visto" que o lojista vê no CRM.
          // Só avança o status (sent → delivered → read); a Meta às vezes
          // entrega os eventos fora de ordem, e um 'delivered' atrasado não
          // pode apagar um 'read' que já chegou.
          const ORDEM: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
          const { data: msg } = await supabase
            .from('messages')
            .select('id, wa_status')
            .eq('wa_message_id', wamid)
            .maybeSingle();

          // Quando falha, a Meta diz POR QUE num array `errors`. Sem guardar,
          // o lojista ve so um "!" vermelho e a causa so aparece indo no Graph
          // API Explorer na mao.
          const erroMeta = Array.isArray(status?.errors) && status.errors.length
            ? [status.errors[0]?.code, status.errors[0]?.title || status.errors[0]?.message]
                .filter(Boolean).join(' - ')
            : null;
          if (newStatus === 'failed') {
            console.error('[webhook-status] FALHA', wamid, JSON.stringify(status?.errors ?? []));
          }

          if (msg && (ORDEM[newStatus] ?? 0) > (ORDEM[String(msg.wa_status)] ?? 0)) {
            await supabase
              .from('messages')
              .update({ wa_status: newStatus, wa_error: erroMeta })
              .eq('id', msg.id);
          }

          // Busca o envio de campanha por wamid. Se não existir, não é campanha — ignora.
          const { data: existing } = await supabase
            .from('campaign_sends')
            .select('id, status, campaign_id')
            .eq('whatsapp_message_id', wamid)
            .maybeSingle();

          if (!existing) continue;
          // Idempotência: mesmo status já registrado → não incrementa de novo
          if (existing.status === newStatus) {
            console.log('[webhook-status] sem mudança (idempotente):', wamid, newStatus);
            continue;
          }

          const updates: Record<string, unknown> = { status: newStatus };
          if (newStatus === 'sent') updates.sent_at = ts;
          else if (newStatus === 'delivered') updates.delivered_at = ts;
          else if (newStatus === 'read') updates.read_at = ts;
          else if (newStatus === 'failed') {
            updates.failed_at = ts;
            updates.error_message = JSON.stringify(status?.errors ?? {});
          }

          await supabase.from('campaign_sends').update(updates).eq('id', existing.id);

          // Incremento atômico do contador agregado da campanha
          await supabase.rpc('increment_campaign_counter', {
            campaign_id: existing.campaign_id,
            field_name: `${newStatus}_count`,
          });

          console.log('[webhook-status] atualizado', existing.id, existing.status, '→', newStatus);
        }
      }
    }
  } catch (e) {
    console.error('[webhook-status] erro:', e);
  }
}

type ConvRow = {
  id: string;
  status: string;
  customer_phone: string;
  customer_name: string | null;
};

/**
 * Acha a conversa do cliente, tolerando o nono dígito, ou cria uma nova.
 *
 * A campanha grava o número como está no cadastro (5515996311510) e a Meta
 * responde no formato dela, que para celular antigo costuma vir sem o 9
 * (551596311510). Casando telefone literal, a resposta do cliente abriria uma
 * conversa NOVA, separada do disparo que a gerou — o lojista veria duas linhas
 * pra mesma pessoa e o bot atenderia sem saber o que foi prometido.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function acharOuCriarConversa(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any, userId: string, from: string, senderName: string, now: string,
  phoneNumberId: string,
): Promise<ConvRow | null> {
  const variantes = variantesTelefoneBR(from);

  // Só vale a busca extra quando o número TEM outra forma possível.
  if (variantes.length > 1) {
    const { data: existente } = await supabase
      .from('conversations')
      .select('*')
      .eq('user_id', userId)
      // Filtra o canal: depois do multicanal, um PSID de Instagram tambem e um
      // numero longo, e sem isto uma mensagem de WhatsApp poderia se agarrar
      // numa conversa de outro canal.
      .eq('channel', 'whatsapp')
      // E filtra o NOSSO número: com a loja tendo três, o mesmo cliente pode
      // falar com dois. Sem isto, a mensagem que chegou no número de vendas se
      // agarraria na conversa do pós-venda, e a resposta sairia pelo número
      // errado.
      .eq('phone_number_id', phoneNumberId)
      .in('customer_phone', variantes)
      .order('last_message_at', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();

    if (existente) {
      if (String(existente.customer_phone) !== from) {
        console.log(`[WH] conversa reaproveitada por variante do 9: ${maskPhone(String(existente.customer_phone))} ← ${maskPhone(from)}`);
      }
      const { data: atualizada } = await supabase
        .from('conversations')
        .update({
          last_message_at: now,
          // O nome do perfil só preenche vazio: o que já está lá pode ter vindo
          // do cadastro da loja, que costuma ser mais completo.
          customer_name: existente.customer_name || senderName || null,
          // Conversa encerrada REABRE quando o cliente volta a escrever.
          //
          // `closed` é arquivo, não mordaça: o bot só fica mudo em
          // `human`. Sem esta linha a conversa ficaria fora da caixa de
          // entrada com o bot respondendo por trás — o lojista não veria a
          // conversa acontecendo.
          //
          // Espalhado por spread, e não fixo, porque escrever `status` sempre
          // atropelaria um vendedor que assumiu (`human` viraria `bot`).
          ...(String(existente.status ?? '') === 'closed' ? { status: 'bot' } : {}),
        })
        .eq('id', existente.id)
        .select()
        .single();
      return (atualizada ?? existente) as ConvRow;
    }
  }

  const { data: nova, error } = await supabase
    .from('conversations')
    .upsert(
      // channel explicito: a migration 037 trocou a chave unica de
      // (user_id, customer_phone) para (user_id, channel, customer_phone), pra
      // o mesmo telefone poder existir em canais diferentes. Sem incluir o
      // canal aqui, o ON CONFLICT nao acha constraint nenhuma (42P10), o upsert
      // falha e a mensagem do cliente e DESCARTADA — foi o que derrubou o
      // WhatsApp em 21/08, no instante em que a 037 rodou.
      {
        user_id: userId,
        channel: 'whatsapp',
        customer_phone: from,
        customer_name: senderName || null,
        last_message_at: now,
        // Por qual dos nossos números esta conversa entrou. Define por onde a
        // resposta sai.
        phone_number_id: phoneNumberId,
      },
      // Tem que casar EXATAMENTE com a chave única da 083. Se não casar, o
      // Postgres devolve 42P10, o upsert falha e a mensagem do cliente é
      // DESCARTADA — foi o que derrubou o WhatsApp em 21/08 quando a 037
      // trocou a chave e este parâmetro ficou pra trás.
      { onConflict: 'user_id,channel,customer_phone,phone_number_id' },
    )
    .select()
    .single();

  if (error || !nova) {
    console.error('[WH] Erro ao upsert conversa:', error);

    // Plano B: migration 083 ainda não rodou, a coluna não existe, e insistir
    // deixaria a loja muda. Tenta do jeito antigo antes de desistir — perder o
    // vínculo com o número é ruim; perder a mensagem é inaceitável.
    const ehSchema = String(error?.message ?? '').match(/phone_number_id|42P10|42703/i);
    if (ehSchema) {
      console.warn('[WH] upsert com phone_number_id falhou — caindo no formato antigo (rodar a migration 083)');
      const { data: legado, error: erroLegado } = await supabase
        .from('conversations')
        .upsert(
          {
            user_id: userId,
            channel: 'whatsapp',
            customer_phone: from,
            customer_name: senderName || null,
            last_message_at: now,
          },
          { onConflict: 'user_id,channel,customer_phone' },
        )
        .select()
        .single();
      if (!erroLegado && legado) return legado as ConvRow;
      console.error('[WH] formato antigo tambem falhou:', erroLegado);
    }
    return null;
  }

  // Mesma reabertura do caminho acima, para quem casou pelo telefone literal.
  //
  // Não dá pra pôr `status` no upsert: o ON CONFLICT escreve TODAS as colunas
  // passadas, então ele viraria `bot` em cima de um vendedor que assumiu. Por
  // isso vem depois, e só quando a linha voltou encerrada.
  if (String((nova as { status?: string }).status ?? '') === 'closed') {
    const { data: reaberta } = await supabase
      .from('conversations')
      .update({ status: 'bot' })
      .eq('id', nova.id)
      // Condição no UPDATE: se outra mensagem reabriu no mesmo instante, ou um
      // vendedor assumiu entre o upsert e aqui, não atropela.
      .eq('status', 'closed')
      .select()
      .single();
    console.log(`[WH] conversa ${nova.id} estava encerrada — reaberta pelo cliente`);
    return (reaberta ?? { ...nova, status: 'bot' }) as ConvRow;
  }

  return nova as ConvRow;
}

// ─── main ─────────────────────────────────────────────────────────────────────

serve(async (req) => {
  const url = new URL(req.url);

  // ── GET: verificação inicial do webhook pela Meta ──────────────────────────
  if (req.method === 'GET') {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');
    const expected = Deno.env.get('WHATSAPP_VERIFY_TOKEN') ?? '';

    if (mode === 'subscribe' && token === expected && challenge) {
      return new Response(challenge, { status: 200 });
    }
    return err(403, 'Forbidden');
  }

  if (req.method !== 'POST') {
    return err(405, 'Method Not Allowed');
  }

  // ── POST: mensagem recebida ─────────────────────────────────────────────────

  // 1. Lê o corpo UMA vez (necessário antes de verificar assinatura)
  const rawBody = await req.text();

  // 2. Verifica assinatura HMAC-SHA256
  // Para o provider 'cloud' (Meta), a verificação é obrigatória.
  // Para 'evolution', a assinatura não existe — pula.
  const provider = Deno.env.get('WHATSAPP_PROVIDER') ?? 'cloud';
  const appSecret = Deno.env.get('WHATSAPP_APP_SECRET') ?? '';

  if (provider === 'cloud') {
    if (!appSecret) {
      console.error('[WH] WHATSAPP_APP_SECRET não configurado para provider cloud');
      return err(500, 'Webhook não configurado corretamente');
    }
    const sig = req.headers.get('x-hub-signature-256') ?? '';
    const expected = 'sha256=' + (await computeHmac(appSecret, rawBody));
    // Comparação em tempo constante para evitar timing attacks
    const sigBytes = new TextEncoder().encode(sig);
    const expBytes = new TextEncoder().encode(expected);
    if (sigBytes.length !== expBytes.length || !timingSafeEqual(sigBytes, expBytes)) {
      // DIAGNÓSTICO — 19/11. Um 401 aqui é cego: a rejeição acontece ANTES do
      // parse, então não dá pra saber de QUAL número era a mensagem perdida.
      // Em 19/11 apareceram rajadas de 4-5 rejeições em segundos (cara de
      // retry da Meta) enquanto a DSC não recebia nada, e sem isto não há como
      // ligar uma coisa à outra.
      //
      // NADA de conteúdo de cliente: só o id do número, o tipo do evento e
      // tamanhos. Serve pra responder três perguntas de uma vez — veio
      // assinado? é da Meta? é de qual loja?
      let deQuem = '?';
      let campo = '?';
      try {
        const p = JSON.parse(rawBody) as {
          object?: string;
          entry?: Array<{ changes?: Array<{ field?: string; value?: { metadata?: { phone_number_id?: string } } }> }>;
        };
        const ch = p?.entry?.[0]?.changes?.[0];
        deQuem = String(ch?.value?.metadata?.phone_number_id ?? `(sem metadata, object=${p?.object ?? '?'})`);
        campo  = String(ch?.field ?? '?');
      } catch {
        deQuem = '(corpo não é JSON)';
      }
      console.warn(
        `[WH] Assinatura inválida — phone_number_id=${deQuem} field=${campo} `
        + `header_presente=${sig ? 'sim' : 'NAO'} tam_header=${sig.length} tam_corpo=${rawBody.length}`,
      );
      return err(401, 'Unauthorized');
    }
  }

  // 3. Parse do payload
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return ok(); // Payload mal formado — responde 200 para não retentar
  }

  // Processa status updates de campanhas (sent/delivered/read/failed).
  // ADICIONAL: não interfere no fluxo de mensagens abaixo.
  await processStatuses(payload);

  const msg = parseInboundMessage(payload);
  if (!msg) {
    // Não é uma mensagem de texto válida (pode ser status/delivery receipt — já tratado acima)
    return ok();
  }

  const { phoneNumberId, from, senderName, text, waMessageId } = msg;
  const supabase = initAdmin();

  // 4. Deduplicação: verifica se já processamos esta mensagem
  const { data: existing } = await supabase
    .from('messages')
    .select('id')
    .eq('wa_message_id', waMessageId)
    .maybeSingle();

  if (existing) {
    return ok(); // Reenvio do WhatsApp — ignora
  }

  // 5. Resolve a concessionária pelo phone_number_id cadastrado
  //
  // O erro do select é lido de propósito. Antes só o `data` era desestruturado,
  // e uma coluna faltando (migration não aplicada) fazia o select inteiro falhar
  // -> settings null -> o código concluía "número não cadastrado" e DESCARTAVA a
  // mensagem do cliente, em silêncio. Aconteceu em 20/08 com bot_enabled.
  // São duas situações opostas: número desconhecido é normal, select quebrado é
  // incidente — e não podem terminar no mesmo lugar.
  // Qual loja é dona deste número?
  //
  // A tabela `whatsapp_numbers` (083) é a fonte nova: uma loja pode ter vários
  // números, então o vínculo deixou de caber numa coluna de company_settings.
  //
  // A consulta antiga fica como plano B de propósito. Se a migration ainda não
  // rodou, ou se um número foi conectado por um caminho que não gravou lá, o
  // roteamento cai no jeito antigo em vez de descartar a mensagem do cliente —
  // que é a única falha realmente inaceitável neste arquivo.
  let userIdDoNumero: string | null = null;
  const { data: numeroCad, error: numeroErr } = await supabase
    .from('whatsapp_numbers')
    .select('user_id')
    .eq('phone_number_id', phoneNumberId)
    .eq('ativo', true)
    .maybeSingle();

  if (numeroErr) {
    // Tabela ainda não existe: não é incidente, é migration pendente.
    console.warn('[WH] whatsapp_numbers indisponível, usando company_settings:', numeroErr.message);
  } else if (numeroCad?.user_id) {
    userIdDoNumero = String(numeroCad.user_id);
  }

  let { data: settings, error: settingsErr } = await (userIdDoNumero
    ? supabase
        .from('company_settings')
        .select(`user_id, team_members, ${COLUNAS_GUARDA}`)
        .eq('user_id', userIdDoNumero)
        .maybeSingle()
    : supabase
        .from('company_settings')
        // team_members entra aqui, e não numa consulta separada: com a loja
        // respondendo pelos celulares, quase toda mensagem é um eco, e uma ida a
        // mais ao banco por mensagem não se paga.
        .select(`user_id, team_members, ${COLUNAS_GUARDA}`)
        .eq('whatsapp_phone_number_id', phoneNumberId)
        .maybeSingle());

  if (settingsErr) {
    console.error('[WH] select de company_settings falhou:', settingsErr.message);
    // Reduz ao mínimo indispensável pra rotear. Perder recurso novo é ruim;
    // perder a mensagem do cliente é inaceitável.
    const retry = await supabase
      .from('company_settings')
      .select('user_id')
      .eq('whatsapp_phone_number_id', phoneNumberId)
      .maybeSingle();
    if (retry.error) {
      console.error('[WH] fallback tambem falhou:', retry.error.message);
    } else if (retry.data?.user_id) {
      console.warn('[WH] seguindo com defaults (schema desatualizado?)');
      settings = retry.data as typeof settings;
    }
  }

  if (!settings?.user_id) {
    console.warn(`[WH] phone_number_id não cadastrado: ${phoneNumberId}`);
    return ok();
  }

  const userId = settings.user_id;

  // 6. Acha ou cria a conversa
  const now = new Date().toISOString();
  const upsertedConv = await acharOuCriarConversa(supabase, userId, from, senderName, now, phoneNumberId);

  if (!upsertedConv) {
    console.error('[WH] Erro ao upsert conversa');
    return ok();
  }

  // 7. Garante que existe um lead para este contato (cria apenas se não existir)
  const { data: existingLead } = await supabase
    .from('leads')
    .select('id, status')
    .eq('user_id', userId)
    .eq('phone', from)
    .maybeSingle();

  let leadId: string | null = existingLead?.id ?? null;

  // ── O funil anda aqui ─────────────────────────────────────────────────────
  //
  // O Kanban da Central de Leads nascera morto: 1270 leads da DSC em "novo",
  // 4 em atendimento. Procurando a causa, não havia nenhuma — NADA no sistema
  // escrevia `atendimento`. O único lugar que mexia em status escrevia
  // `proposta`, e só na coleta de dados de financiamento.
  //
  // Mora no WEBHOOK e não no bot de propósito: o `process-conversation` fica
  // mudo quando a conversa está com atendente humano, e atendimento humano é
  // atendimento igual. Aqui passa TODA mensagem do cliente, com bot ou sem.
  //
  // Só sai de `novo`: quem já está em proposta, negociação, vendido ou perdido
  // não volta pra atendimento porque o cliente mandou "oi" de novo. Sem essa
  // trava o funil do lojista desanda sozinho e ele não entende por quê.
  if (existingLead && String(existingLead.status ?? '') === 'novo') {
    const { error: erroFunil } = await supabase
      .from('leads')
      .update({ status: 'atendimento', updated_at: new Date().toISOString() })
      .eq('id', existingLead.id)
      .eq('status', 'novo');          // condição no UPDATE: imune a corrida entre dois webhooks
    if (erroFunil) {
      // Funil é acessório: não pode derrubar o recebimento da mensagem.
      console.warn('[WH] nao consegui mover o lead para atendimento:', erroFunil.message);
    }
  }

  if (!existingLead) {
    // Anúncio entra na nota do lead. É o jeito de a origem aparecer HOJE na
    // tela que o lojista já usa, sem depender da tela nova.
    const nota = msg.referral?.headline
      ? `Lead criado automaticamente via WhatsApp — anúncio: ${msg.referral.headline}`
      : 'Lead criado automaticamente via WhatsApp';

    const { data: novoLead } = await supabase.from('leads').insert({
      user_id: userId,
      name: senderName || 'Cliente WhatsApp',
      phone: from,
      status: 'novo',
      notes: nota,
    }).select('id').maybeSingle();

    leadId = novoLead?.id ?? null;
  }

  // 7b. Clique em anúncio.
  //
  // Gravado aqui e não depois porque este bloco só existe na PRIMEIRA mensagem
  // do cliente — a Meta não reenvia e não há endpoint pra buscar. Falhar aqui
  // não pode derrubar o atendimento: o cliente mandando mensagem vale mais do
  // que a atribuição dele, então erro vira log e a vida segue.
  if (msg.referral) {
    const r = msg.referral;
    const { error: erroRef } = await supabase.from('ad_referrals').insert({
      user_id:         userId,
      lead_id:         leadId,
      conversation_id: upsertedConv.id,
      wa_message_id:   waMessageId,
      ctwa_clid:       r.ctwaClid ?? null,
      source_id:       r.sourceId ?? null,
      source_type:     r.sourceType ?? null,
      source_url:      r.sourceUrl ?? null,
      headline:        r.headline ?? null,
      body:            r.body ?? null,
      media_type:      r.mediaType ?? null,
      image_url:       r.imageUrl ?? null,
      video_url:       r.videoUrl ?? null,
      thumbnail_url:   r.thumbnailUrl ?? null,
    });

    // 23505 = reentrega do mesmo webhook. Esperado, não é incidente.
    if (erroRef && erroRef.code !== '23505') {
      console.error('[WH] falha ao gravar origem do anúncio:', erroRef.message);
    } else if (!erroRef) {
      console.log(`[WH] origem de anúncio gravada: source_id=${r.sourceId ?? '-'} clid=${r.ctwaClid ? 'sim' : 'nao'}`);
    }
  }

  // 8. Helper: aciona process-conversation de forma assíncrona (mantém a function viva)
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  // Espera um instante antes de acionar o bot.
  //
  // A trava contra processamento duplo usa o id da ULTIMA mensagem do cliente
  // como chave. Cliente que manda foto e texto em seguida gera dois webhooks:
  // disparando na hora, o primeiro trava com a chave da foto e o segundo com a
  // do texto — chaves diferentes, nenhuma bloqueia a outra, e o modelo roda
  // duas vezes. Foi assim que o bot cumprimentou o mesmo cliente duas vezes.
  //
  // Com a pausa, as duas execucoes leem a MESMA ultima mensagem, chegam na
  // mesma chave, e a segunda aborta. De quebra o bot responde as duas mensagens
  // juntas, que e o que uma pessoa faria.
  //
  // Nao atrasa a resposta ao Meta: isto roda dentro do waitUntil, depois do
  // ok().
  const ESPERA_LOTE_MS = 2000;

  const fireProcess = (conversationId: string) => {
    // @ts-ignore — EdgeRuntime é global nas Supabase Edge Functions
    EdgeRuntime.waitUntil(
      new Promise((r) => setTimeout(r, ESPERA_LOTE_MS)).then(() =>
      fetch(`${supabaseUrl}/functions/v1/process-conversation`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
        body: JSON.stringify({ conversation_id: conversationId }),
      }).catch((e: unknown) => console.error('[WH] Erro ao acionar process-conversation:', e))),
    );
  };

  // 9-eco. Coexistência: quem falou foi o LOJISTA, pelo celular dele.
  //   Grava pra aparecer no CRM, NÃO aciona o bot, e passa a conversa para
  //   'human': se o dono está respondendo pelo aparelho, o bot respondendo
  //   junto significaria duas vozes na mesma conversa. Volta ao bot quando
  //   alguém clicar "Devolver pro bot" no CRM.
  if (msg.isEcho) {
    // Mídia que o lojista manda pelo celular (coexistência). Guardamos o
    // arquivo em vez de transcrever: quem falou foi o próprio vendedor, o valor
    // aqui é o registro pro time — e transcrever todo áudio dele seria custo
    // recorrente sem ganho. O áudio do CLIENTE segue transcrito, porque ali o
    // bot precisa do texto pra responder.
    if (msg.type === 'image' || msg.type === 'audio') {
      const ehFoto = msg.type === 'image';
      const { data: ecoMidia, error: claimEcoErr } = await supabase
        .from('messages')
        .insert({
          conversation_id: upsertedConv.id,
          role: 'agent',
          content: ehFoto ? '📷 Imagem enviada…' : '🎤 Áudio enviado…',
          wa_message_id: waMessageId,
        })
        .select('id')
        .single();

      if (claimEcoErr || !ecoMidia) {
        console.warn('[WH] claim de eco com mídia falhou (duplicado?):', claimEcoErr?.message);
        return ok();
      }

      await supabase.from('conversations')
        .update({ status: 'human', last_message_at: now })
        .eq('id', upsertedConv.id);

      const convIdEco  = upsertedConv.id;
      const mediaIdEco = msg.mediaId ?? '';
      const legendaEco = text;

      // @ts-ignore — EdgeRuntime é global nas Supabase Edge Functions
      EdgeRuntime.waitUntil((async () => {
        try {
          const token = await resolveWhatsAppToken(supabase, userId);
          const url = await baixarMidiaParaStorage(supabase, userId, convIdEco, mediaIdEco, token);
          const marcador = ehFoto ? '[imagem]' : '[audio]';
          const conteudo = legendaEco ? `${marcador} ${url}
${legendaEco}` : `${marcador} ${url}`;
          await supabase.from('messages').update({ content: conteudo }).eq('id', ecoMidia.id);
          console.log(`[WH-eco] ${ehFoto ? 'imagem' : 'áudio'} do lojista salvo (${maskPhone(from)})`);
        } catch (e) {
          console.error('[WH-eco] falha ao salvar mídia do lojista:', e);
          // Aqui NÃO se responde ao cliente: quem mandou foi o próprio lojista,
          // e um "não consegui abrir" iria pro cliente sem fazer sentido.
          await supabase.from('messages')
            .update({ content: ehFoto ? '[imagem enviada pelo celular]' : '[áudio enviado pelo celular]' })
            .eq('id', ecoMidia.id);
        }
      })());

      return ok();
    }

    const { error: ecoErr } = await supabase.from('messages').insert({
      conversation_id: upsertedConv.id,
      role: 'agent',
      content: text,
      wa_message_id: waMessageId,
    });
    if (ecoErr) console.error('[WH] erro ao salvar eco:', ecoErr);

    // Quem da equipe está atendendo?
    //
    // Os três celulares compartilham o mesmo número, então o eco não diz quem
    // digitou. Mas a equipe se apresenta por hábito ("me chamo rodrigo"), e é
    // isso que a gente lê. Escolha feita à mão no CRM (atendente_auto = false)
    // NUNCA é sobrescrita — a pessoa sabe mais do que a heurística.
    const marcado = (upsertedConv as { atendente?: string | null; atendente_auto?: boolean | null });
    const podeCarimbar = !marcado.atendente || marcado.atendente_auto === true;

    if (podeCarimbar) {
      const equipe = Array.isArray((settings as { team_members?: unknown })?.team_members)
        ? ((settings as { team_members: Array<{ nome?: string } | string> }).team_members)
            .map((m) => (typeof m === 'string' ? m : String(m?.nome ?? '')))
            .filter(Boolean)
        : [];

      const quem = detectarAtendente(text, equipe);
      if (quem && quem !== marcado.atendente) {
        await supabase.from('conversations')
          .update({ atendente: quem, atendente_em: now, atendente_auto: true })
          .eq('id', upsertedConv.id);
        console.log(`[WH] atendente detectado pela assinatura: ${quem}`);
      }
    }

    await supabase.from('conversations')
      .update({ status: 'human', last_message_at: now })
      .eq('id', upsertedConv.id);

    console.log(`[WH] mensagem do lojista via celular (eco), bot não responde — ${maskPhone(from)}`);
    return ok();
  }

  // 9a. Mensagem de TEXTO — fluxo normal
  if (msg.type === 'text') {
    const { data: msgSalva, error: msgErr } = await supabase.from('messages').insert({
      conversation_id: upsertedConv.id,
      role: 'customer',
      content: text,
      wa_message_id: waMessageId,
    }).select('id').single();
    if (msgErr) {
      console.error('[WH] Erro ao salvar mensagem:', msgErr);
      return ok();
    }
    avisarNoCelular(userId, senderName || upsertedConv.customer_name || '', text, upsertedConv.id);

    // SAIR / PARAR / VOLTAR — descadastro de oferta (migration 129).
    //
    // Vem ANTES da lista de bloqueio e do horário de propósito: o pedido de
    // sair vale com o bot desligado, de madrugada e em número bloqueado. Só a
    // CONFIRMAÇÃO depende da loja (suspensa e número bloqueado não recebem
    // nada automático). Detalhes e casos em `tratarComandoDescadastro`.
    const comando = lerComando(text);
    if (comando) {
      const tratado = await tratarComandoDescadastro({
        supabase, userId, from, phoneNumberId, comando,
        conversa: upsertedConv as { id: string; status?: string | null },
        mensagemId: (msgSalva as { id?: string } | null)?.id ?? null,
        settings: settings as { suspenso?: boolean | null; bot_blocked_numbers?: unknown },
      });
      if (tratado) return ok();
      // 'nao_estava' (VOLTAR de quem nunca saiu): segue o fluxo normal abaixo
    }

    // Código da campanha de indicação (IND-/PAR-). Não chama o robô nesta
    // mensagem. Ver `tratarCodigoIndicacao`.
    const codigoIndicacao = extrairCodigo(text);
    if (codigoIndicacao) {
      await tratarCodigoIndicacao({
        supabase, userId, from, phoneNumberId, codigo: codigoIndicacao,
        conversa: upsertedConv as { id: string; status?: string | null },
        mensagemId: (msgSalva as { id?: string } | null)?.id ?? null,
        settings: settings as { suspenso?: boolean | null; bot_blocked_numbers?: unknown },
      });
      return ok();
    }

    // Bot desligado ou fora da janela: a mensagem JA foi salva acima e a
    // conversa vai pra 'pendente'. Ficar so em silencio perderia o
    // atendimento — alguem precisa ver que o cliente escreveu.
    // Numero bloqueado: a mensagem JA foi salva acima e aparece no CRM
    // normalmente. So o bot nao responde.
    //
    // Vem ANTES do horario de propósito: bloqueio nao tem excecao, e checar
    // depois faria o log dizer "fora do horario" para um numero que nunca seria
    // respondido de qualquer forma.
    if (numeroBloqueado((settings as { bot_blocked_numbers?: unknown })?.bot_blocked_numbers, from)) {
      await supabase.from('conversations')
        .update({ status: 'pending' })
        .eq('id', upsertedConv.id)
        .neq('status', 'human');
      console.log(`[WH] numero na lista de bloqueio — bot nao responde (${maskPhone(from)})`);
      return ok();
    }

    if (!botPodeResponder(settings)) {
      await supabase.from('conversations')
        .update({ status: 'pending' })
        .eq('id', upsertedConv.id)
        .neq('status', 'human');   // ja assumida por alguem: nao mexe
      console.log(`[WH] bot fora do horario/desligado — conversa marcada como pendente (${maskPhone(from)})`);
      return ok();
    }

    if (upsertedConv.status !== 'human') fireProcess(upsertedConv.id);
    return ok();
  }

  // 9b. Mensagem de ÁUDIO — claim de dedup + transcrição em background
  // ── FOTO do cliente ────────────────────────────────────────────────────────
  //    Mesmo desenho do áudio: reserva a mensagem (dedup pelo wamid) e faz o
  //    trabalho pesado em segundo plano, pra Meta receber o 200 na hora.
  //
  //    Copiamos a imagem pro nosso Storage porque a URL que a Meta devolve
  //    EXPIRA em minutos — sem isso o lojista abriria a conversa depois e não
  //    veria a foto, e o Claude não teria como lê-la.
  if (msg.type === 'image') {
    const { data: imgMsg, error: claimImgErr } = await supabase
      .from('messages')
      .insert({
        conversation_id: upsertedConv.id,
        role: 'customer',
        content: '📷 Imagem recebida…',
        wa_message_id: waMessageId,
      })
      .select('id')
      .single();

    if (claimImgErr || !imgMsg) {
      console.warn('[WH] claim de imagem falhou (duplicado?):', claimImgErr?.message);
      return ok();
    }

    const convIdImg  = upsertedConv.id;
    const isHumanImg = upsertedConv.status === 'human';
    const mediaIdImg = msg.mediaId ?? '';
    const legenda    = text;   // o cliente quase sempre escreve junto com a foto

    // @ts-ignore — EdgeRuntime é global nas Supabase Edge Functions
    EdgeRuntime.waitUntil((async () => {
      try {
        const token = await resolveWhatsAppToken(supabase, userId);

        // 1. A Meta devolve a URL da mídia, não a mídia.
        const metaRes = await fetch(`https://graph.facebook.com/v20.0/${mediaIdImg}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const metaJson = await metaRes.json().catch(() => ({}));
        const mediaUrl = String(metaJson?.url ?? '');
        if (!mediaUrl) throw new Error('sem url da mídia');

        // 2. Baixar exige o token de novo — a URL sozinha não abre.
        const dl = await fetch(mediaUrl, { headers: { Authorization: `Bearer ${token}` } });
        if (!dl.ok) throw new Error(`download ${dl.status}`);
        const bytes = new Uint8Array(await dl.arrayBuffer());
        const mime  = dl.headers.get('content-type') ?? 'image/jpeg';
        const ext   = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';

        // 3. Storage nosso, caminho por conversa pra facilitar limpeza depois.
        const caminho = `${userId}/${convIdImg}/${Date.now()}.${ext}`;
        const { error: upErr } = await supabase.storage
          .from('chat-media')
          .upload(caminho, bytes, { contentType: mime, upsert: false });
        if (upErr) throw new Error(`upload: ${upErr.message}`);

        const { data: pub } = supabase.storage.from('chat-media').getPublicUrl(caminho);
        const url = String(pub?.publicUrl ?? '');
        if (!url) throw new Error('sem url pública');

        // 4. Mesmo formato do [foto] que o bot envia, pro CRM renderizar igual.
        //    A legenda entra na mesma linha: é o que o cliente perguntou.
        const conteudo = legenda ? `[imagem] ${url}
${legenda}` : `[imagem] ${url}`;
        await supabase.from('messages').update({ content: conteudo }).eq('id', imgMsg.id);

        console.log(`[WH-img] imagem salva (${maskPhone(from)})${legenda ? ' com legenda' : ''}`);
        if (!isHumanImg) fireProcess(convIdImg);
      } catch (e) {
        console.error('[WH-img] falha ao processar imagem:', e);
        // Sem a foto o bot não tem o que ler — avisa em vez de deixar no vácuo.
        await supabase.from('messages')
          .update({ content: '[imagem que não consegui abrir]' }).eq('id', imgMsg.id);

        // Mesma trava do fallback de audio, pelo mesmo motivo: loja sem bot
        // contratado, suspensa ou fora do horario nao pode ter resposta
        // automatica nenhuma — nem mensagem de erro. Do lado do cliente, "o
        // sistema falou" e igual seja qual for o texto.
        //
        // Este era o SEGUNDO vazamento: consertei o do audio e este ficou, com
        // o mesmo defeito, ate aparecer no historico da Leandrinho. Quando um
        // caminho escapa da trava, vale procurar os irmaos dele.
        const { data: guardasImg } = await supabase
          .from('company_settings')
          .select(COLUNAS_GUARDA)
          .eq('user_id', userId)
          .maybeSingle();

        if (!guardasImg || botPodeResponder(guardasImg)) {
          const token = await resolveWhatsAppToken(supabase, userId);
          const aviso = 'Recebi sua foto mas não consegui abrir aqui 😕 pode mandar de novo, ou me descrever o que é?';
          await sendMessage(from, aviso, phoneNumberId || undefined, token);
          await supabase.from('messages').insert({ conversation_id: convIdImg, role: 'bot', content: aviso });
        } else {
          console.log('[WH-img] bot nao pode responder nesta loja: imagem marcada, sem resposta automatica');
        }

        // A conversa vai pra pendente em qualquer caso: cliente mandou foto que
        // ninguem conseguiu ver, e alguem precisa olhar. Na loja sem bot, e a
        // unica coisa que acontece.
        await supabase.from('conversations')
          // Já assumida continua assumida: `pending` não cala mais o bot, e
          // rebaixar aqui faria ele falar por cima do vendedor.
          .update({ last_message_at: new Date().toISOString(), ...(isHumanImg ? {} : { status: 'pending' }) }).eq('id', convIdImg);
      }
    })());

    return ok();
  }

  if (msg.type === 'audio') {
    // Claim: insere já a mensagem (placeholder) para reservar o wa_message_id e
    // evitar transcrição dupla caso chegue uma entrega duplicada da Meta.
    const { data: audioMsg, error: claimErr } = await supabase
      .from('messages')
      .insert({
        conversation_id: upsertedConv.id,
        role: 'customer',
        content: '🎤 Áudio recebido, transcrevendo…',
        wa_message_id: waMessageId,
        transcribed_from_audio: true,
      })
      .select('id')
      .single();

    if (claimErr || !audioMsg) {
      console.warn('[WH] claim de áudio falhou (duplicado?):', claimErr?.message);
      return ok();
    }

    const convId  = upsertedConv.id;
    const isHuman = upsertedConv.status === 'human';
    const mediaId = msg.mediaId ?? '';
    const pid     = phoneNumberId;

    // @ts-ignore — EdgeRuntime é global nas Supabase Edge Functions
    EdgeRuntime.waitUntil((async () => {
      try {
        const res = await fetch(`${supabaseUrl}/functions/v1/transcribe-audio`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
          body: JSON.stringify({ media_id: mediaId, phone_number_id: pid, user_id: userId }),
        });
        const result = await res.json().catch(() => ({ success: false, code: 'openai_error' }));

        if (result?.success && result.text) {
          await supabase.from('messages').update({ content: result.text }).eq('id', audioMsg.id);
          console.log(`[WH-audio] transcrito (${maskPhone(from)}): ${String(result.text).length} chars`);
          if (!isHuman) fireProcess(convId);
          return;
        }

        // Erro de transcrição: registra marcador e responde de forma humana
        const code = String(result?.code ?? 'openai_error');
        console.error(`[WH-audio] falha (${maskPhone(from)}): ${code} ${result?.error ?? ''}`);
        await supabase.from('messages').update({ content: '[áudio com falha de transcrição]' }).eq('id', audioMsg.id);

        const FALLBACKS: Record<string, { msg: string; handoff: boolean }> = {
          too_large:       { msg: 'Recebi seu áudio mas é muito longo pra eu processar. Pode resumir por texto ou mandar em partes?', handoff: false },
          download_failed: { msg: 'Tive um problema técnico, pode mandar de novo?', handoff: true },
          timeout:         { msg: 'Recebi seu áudio mas tive um problema pra processar. Pode me mandar por texto?', handoff: true },
          openai_error:    { msg: 'Recebi seu áudio mas tive um problema pra processar. Pode me mandar por texto?', handoff: true },
        };
        const fb = FALLBACKS[code] ?? FALLBACKS.openai_error;

        // ── As travas do bot valem AQUI TAMBEM ──────────────────────────────
        //
        // Este caminho foi escrito antes do `botGuards` e ficou de fora quando
        // o modulo virou a fonte unica. Resultado visto em producao: a
        // Leandrinho Motos, que NAO tem bot contratado, recebeu tres vezes
        // "Tive um problema tecnico, pode mandar de novo?" — um bot que ela nao
        // compra falando com o cliente dela.
        //
        // Loja sem bot, suspensa, com assinatura vencida, com o bot desligado
        // ou fora do horario nao pode ter resposta automatica NENHUMA, nem
        // mensagem de erro. Do lado do cliente, "o sistema falou" e o mesmo
        // seja qual for o texto.
        //
        // O que continua acontecendo em qualquer caso: o audio fica marcado
        // como falho e a conversa vai pra pendente. Isso e pro ATENDENTE, nao
        // pro cliente — e justamente o que faz alguem olhar.
        const { data: guardasAudio } = await supabase
          .from('company_settings')
          .select(COLUNAS_GUARDA)
          .eq('user_id', userId)
          .maybeSingle();

        const podeResponder = !guardasAudio || botPodeResponder(guardasAudio);

        if (podeResponder) {
          const token = await resolveWhatsAppToken(supabase, userId);
          const sent = await sendMessage(from, fb.msg, pid || undefined, token);
          if (!sent) console.error('[WH-audio] falha ao enviar fallback (salvo no banco mesmo assim)');
          await supabase.from('messages').insert({ conversation_id: convId, role: 'bot', content: fb.msg });
        } else {
          console.log('[WH-audio] bot nao pode responder nesta loja: audio marcado, sem resposta automatica');
        }

        // Handoff vale SEMPRE que a transcricao falhou, inclusive na loja sem
        // bot: e um cliente que mandou audio e nao foi entendido: alguem tem
        // que ver. Na loja sem bot, e a unica coisa que acontece.
        await supabase.from('conversations').update({
          last_message_at: new Date().toISOString(),
          ...(!isHuman && (fb.handoff || !podeResponder) ? { status: 'pending' } : {}),
        }).eq('id', convId);
      } catch (e) {
        console.error('[WH-audio] exceção no processamento de áudio:', e);
      }
    })());

    return ok();
  }

  return ok(); // tipo não suportado
});
