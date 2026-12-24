// enviar-followup — volta a falar com quem esfriou, dentro da janela de 24h.
//
// ── Por que existe ─────────────────────────────────────────────────────────
//
// O cliente pergunta do carro, o bot responde, manda foto, e ele some. Nada no
// sistema voltava a falar com ele — nunca. O lead morria em silêncio.
//
// ── Por que é de graça ─────────────────────────────────────────────────────
//
// A Meta cobra por TEMPLATE, não por mensagem. Dentro da janela de atendimento
// de 24 horas, texto livre é gratuito e dispensa aprovação. Esta função vive
// inteira dentro dessa janela, e por isso funciona nos dois canais e não
// esperou nenhuma aprovação para entrar no ar.
//
// E a mensagem não é escrita pelo modelo. Também de propósito: sem chamada de
// LLM, o follow-up não tem custo marginal nenhum — nem de template, nem de token.
//
// O texto depende da conversa (../_shared/conviteVisita.ts): quando dá pra saber
// qual carro o cliente estava vendo, fala dele e convida pra ver de perto; se a
// loja já convidou, só pergunta se ficou dúvida; senão vai o texto da loja.
//
// ── O que impede isto de virar spam ────────────────────────────────────────
//
// Insistir é o que faz o cliente bloquear o número da loja, e isso não se
// desfaz. As travas, em ordem de importância:
//
//   • uma vez por conversa, para sempre (`followup_em`)
//   • só se o cliente falou de verdade (2+ mensagens dele)
//   • nunca se um atendente assumiu (status != 'bot')
//   • dentro do horário em que a loja atende
//   • respeita suspensão, plano sem bot e assinatura vencida
//   • respeita a lista de números bloqueados da loja
//   • não fala com quem respondeu SAIR (migration 129, só WhatsApp)
//   • não fala com quem já tem visita marcada nem com quem disse que desistiu
//   • não repete convite que o bot ou o vendedor já fez
//
// As quatro primeiras vivem na view `conversas_para_followup` e aqui; as duas
// últimas vêm de `botGuards`, compartilhadas com todo o resto.

import { createClient } from 'jsr:@supabase/supabase-js@2';
import { sendMessage, resolveWhatsAppToken } from '../_shared/whatsapp.ts';
import { enviarSocial } from '../_shared/social.ts';
import { botPodeResponder, numeroBloqueado, COLUNAS_GUARDA } from '../_shared/botGuards.ts';
import { buildCors } from '../_shared/cors.ts';
import { chavesDescadastradas } from '../_shared/descadastro.ts';
import { chaveTelefone } from '../_shared/telefone.ts';
import { exigirAgendador } from '../_shared/autorizacao.ts';
import { somaDias, type ExcecaoAgenda } from '../_shared/notaHorario.ts';
import {
  avisoDeAbertura, decidirFollowup, type CarroLoja, type MsgConversa,
} from '../_shared/conviteVisita.ts';

const PADRAO = 'E aí, o que achou? Se bateu alguma dúvida sobre o carro, é só me chamar por aqui.';

/**
 * Palavras que identificam um evento, descartando as do nome da loja.
 *
 * "MEGA BLACK DSC SEMINOVOS" numa loja chamada "DSC Seminovos" vira
 * ['mega','black']. Sem descartar, "seminovos" casaria com praticamente
 * qualquer texto da loja e o follow-up se recusaria a enviar sempre.
 *
 * Esse descarte não é teoria: em 21/11 a feature que fazia o bot reconhecer o
 * anúncio do feirão morreu em silêncio exatamente por casar o nome do evento
 * sem tirar as palavras do nome da loja.
 */
function palavrasDoEvento(nomeEvento: string, nomeLoja: string): string[] {
  const normalizar = (s: string) =>
    s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  const daLoja = new Set(normalizar(nomeLoja).split(/\W+/).filter(Boolean));
  return normalizar(nomeEvento)
    .split(/\W+/)
    // 3 letras ou menos ("de", "do", "da") casam com tudo e não identificam nada.
    .filter((p) => p.length > 3 && !daLoja.has(p));
}

/**
 * O texto fala de um evento que JÁ ACABOU?
 *
 * ── Por que esta trava existe (queimou em 03/12/2026) ─────────────────────
 *
 * O texto do follow-up é uma string fixa, sem data. A loja escreveu "de quinta
 * a domingo tem o MEGA BLACK" durante o feirão, o feirão acabou em 29/11, e o
 * texto continuou saindo: **37 clientes foram convidados para um evento
 * encerrado**, entre 30/11 e 03/12, até o lojista reclamar.
 *
 * Eu havia anotado a data de validade e pedido para me lembrarem. Isso não é
 * controle: o cron dispara a cada 30 min e não lê anotação.
 *
 * O bot nunca teve esse problema porque a consulta de evento dele filtra
 * `data_fim >= hoje`. Esta função dá ao follow-up a mesma trava.
 *
 * Devolve o texto PADRÃO em vez de não enviar: o follow-up continua fazendo o
 * trabalho dele, só sem a parte que virou mentira. Silêncio seria uma segunda
 * falha em cima da primeira.
 *
 * `eventoVigente`: o texto anuncia um evento que ainda NÃO acabou. Aí a loja
 * escreveu aquilo pra agora, e ele vale mais que o convite do carro.
 */
// deno-lint-ignore no-explicit-any
async function textoSeguro(supabase: any, userId: string, texto: string, nomeLoja: string) {
  try {
    const hoje = new Date().toISOString().slice(0, 10);
    const { data: eventos } = await supabase
      .from('eventos')
      .select('nome, data_fim')
      .eq('user_id', userId);

    if (!eventos?.length) return { texto, trocado: false, evento: '', eventoVigente: false };

    const alvo = texto.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

    let eventoVigente = false;
    for (const e of eventos as Array<{ nome: string; data_fim: string }>) {
      const palavras = palavrasDoEvento(String(e.nome ?? ''), nomeLoja);
      if (!palavras.length) continue;
      // TODAS as palavras distintivas, não qualquer uma: com "qualquer", um
      // evento chamado "Semana do Carro" bloquearia todo texto que dissesse
      // "carro" — ou seja, todos.
      if (palavras.every((p) => alvo.includes(p))) {
        if (String(e.data_fim) >= hoje) { eventoVigente = true; continue; }
        return { texto: PADRAO, trocado: true, evento: String(e.nome), eventoVigente: false };
      }
    }
    return { texto, trocado: false, evento: '', eventoVigente };
  } catch (e) {
    // Falhar aqui não pode calar o follow-up: na dúvida manda o que a loja
    // escreveu, que é o comportamento de sempre.
    console.error('[followup] não consegui conferir evento vencido:', e);
    return { texto, trocado: false, evento: '', eventoVigente: false };
  }
}

/** Data de hoje NA LOJA, YYYY-MM-DD. */
const hojeNaLoja = (tz: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/Sao_Paulo' }).format(new Date());

/** Estoque e agenda da loja: o que muda por LOJA, lido uma vez por rodada. */
type ContextoLoja = { carros: CarroLoja[]; abertura: { pode: boolean; aviso: string } };

// deno-lint-ignore no-explicit-any
async function contextoDaLoja(supabase: any, userId: string, tz: string, businessHours: unknown): Promise<ContextoLoja> {
  const hoje = hojeNaLoja(tz);
  const [carros, excecoes, eventos] = await Promise.all([
    supabase.from('cars').select('id, brand, model, year, price, status, vehicle_type')
      .eq('user_id', userId).order('created_at', { ascending: false }).limit(1000),
    supabase.from('schedule_exceptions').select('date, closed')
      .eq('user_id', userId).gte('date', hoje).lte('date', somaDias(hoje, 10)),
    supabase.from('eventos').select('data_inicio, data_fim')
      .eq('user_id', userId).eq('ativo', true).gte('data_fim', hoje),
  ]);
  for (const [nome, r] of Object.entries({ carros, excecoes, eventos })) {
    if (r.error) console.error(`[followup] user ${userId}: falha ao ler ${nome}:`, r.error.message);
  }
  return {
    // Sem estoque lido, nenhum carro é reconhecido e sai o texto da loja.
    carros: (carros.data ?? []) as CarroLoja[],
    // Sem saber se a loja abre, melhor não chamar ninguém pra porta fechada.
    abertura: excecoes.error || eventos.error
      ? { pode: false, aviso: '' }
      : avisoDeAbertura(
        businessHours as Record<string, { open?: boolean }> | null,
        (excecoes.data ?? []) as ExcecaoAgenda[],
        (eventos.data ?? []) as { data_inicio: string; data_fim: string }[],
        hoje,
      ),
  };
}

/**
 * O que ESTA conversa precisa pra decidir o texto. null = não deu pra conferir,
 * e aí a conversa fica pra próxima rodada (30 min): mandar sem saber se a
 * pessoa já tem visita marcada é justamente o que se quer evitar.
 */
// deno-lint-ignore no-explicit-any
async function contextoDaConversa(supabase: any, userId: string, conversationId: string, telefone: string, tz: string) {
  const [msgs, visitas] = await Promise.all([
    supabase.from('messages').select('role, content')
      .eq('conversation_id', conversationId).order('created_at', { ascending: false }).limit(60),
    // Desde ontem: quem acabou de vir à loja também não precisa de convite.
    supabase.from('appointments').select('id')
      .eq('user_id', userId).eq('customer_phone', telefone)
      .in('status', ['scheduled', 'confirmed'])
      .gte('appointment_date', somaDias(hojeNaLoja(tz), -1)).limit(1),
  ]);
  if (msgs.error || visitas.error) {
    console.error('[followup] não consegui ler a conversa:', msgs.error?.message ?? visitas.error?.message);
    return null;
  }
  const mensagens = ((msgs.data ?? []) as MsgConversa[]).reverse();

  // De qual carro são as últimas fotos enviadas. Só as últimas: é o carro mais
  // recente que importa, e a lista de URLs vai na própria consulta.
  const urls = [...new Set(
    mensagens.map((m) => String(m.content ?? '').match(/^\[foto\]\s+(\S+)/i)?.[1] ?? '').filter(Boolean),
  )].slice(-5);
  const fotos = new Map<string, string>();
  if (urls.length) {
    const { data, error } = await supabase.from('car_images').select('car_id, image_url')
      .eq('user_id', userId).in('image_url', urls);
    if (error) console.error('[followup] falha ao ler fotos:', error.message);
    for (const f of (data ?? []) as { car_id: string; image_url: string }[]) fotos.set(f.image_url, f.car_id);
  }
  return { mensagens, temVisita: Boolean(visitas.data?.length), fotos };
}

/**
 * Hora atual NA LOJA, como número (14.5 = 14h30).
 *
 * O fuso vem da loja porque esta hora decide se o follow-up sai agora. Fixo em
 * São Paulo, um stand em Lisboa receberia a varredura das 9h-20h aplicada ao
 * horário brasileiro — ou seja, mensagem saindo de madrugada pra ele.
 */
function horaLocal(tz: string): number {
  const s = new Intl.DateTimeFormat('pt-BR', {
    timeZone: tz || 'America/Sao_Paulo',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date());
  const [h, m] = s.split(':').map(Number);
  return h + m / 60;
}

/** "18:00:00" -> 18 */
const hhmm = (t: unknown, padrao: number): number => {
  const p = String(t ?? '').slice(0, 5).split(':');
  const h = Number(p[0]), m = Number(p[1]);
  return Number.isFinite(h) ? h + (Number.isFinite(m) ? m / 60 : 0) : padrao;
};

Deno.serve(async (req) => {
  const cors = buildCors(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const negado = exigirAgendador(req, 'enviar-followup');
  if (negado) return negado;

  const json = (b: unknown, s = 200) =>
    new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  // A view já aplicou: loja com follow-up ligado, conversa com o bot, 2+
  // mensagens do cliente, a última palavra foi nossa, esfriou o bastante e a
  // janela de 24h ainda está aberta.
  const { data: candidatas, error: erroView } = await supabase
    .from('conversas_para_followup')
    .select('*')
    .limit(200);

  if (erroView) {
    console.error('[followup] falha ao ler candidatas:', erroView.message);
    return json({ erro: erroView.message }, 500);
  }
  if (!candidatas?.length) return json({ enviados: 0, candidatas: 0 });

  // Guardas e credenciais por LOJA, não por conversa: buscar isto a cada
  // mensagem faria uma consulta ao Vault por lead.
  const porLoja = new Map<string, {
    guardas: Record<string, unknown> | null;
    tokenWa: string;
    igUserId: string;
    fbPageId: string;
    nomeLoja: string;
    tokenSocial: Record<string, string>;
    contexto: ContextoLoja | null;
  }>();

  let enviados = 0, pulados = 0, deVendedor = 0, trocadosPorEventoVencido = 0, descadastrados = 0;
  // Quantos saíram com cada texto, e quantos foram poupados. É por aqui que se
  // mede se o convite por carro está alcançando gente de verdade.
  const porTipo: Record<string, number> = {};

  // Quem respondeu SAIR, por loja, numa consulta só. Isto importa mais do que
  // parece: a confirmação do SAIR é a última palavra NOSSA na conversa, que é
  // exatamente o que a view procura — sem esta trava, quem pediu pra sair
  // seria o candidato perfeito pro follow-up.
  //
  // Só WhatsApp: Instagram e Messenger não têm SAIR (lá não existe disparo).
  // Se a consulta de uma loja falhar, as conversas de WhatsApp DELA ficam pra
  // próxima rodada (30 min); as outras lojas seguem.
  const foraPorLoja = new Map<string, Set<string> | null>();
  {
    const telsPorLoja = new Map<string, string[]>();
    for (const c of candidatas) {
      if (String(c.channel ?? 'whatsapp') !== 'whatsapp') continue;
      const uid = String(c.user_id);
      if (!telsPorLoja.has(uid)) telsPorLoja.set(uid, []);
      telsPorLoja.get(uid)!.push(String(c.customer_phone ?? ''));
    }
    for (const [uid, tels] of telsPorLoja) {
      try {
        foraPorLoja.set(uid, await chavesDescadastradas(supabase, uid, tels));
      } catch (e) {
        console.error(`[followup] user ${uid}: não consegui conferir descadastro — WhatsApp desta loja fica pra próxima rodada:`, e instanceof Error ? e.message : String(e));
        foraPorLoja.set(uid, null);
      }
    }
  }

  for (const c of candidatas) {
    const userId = String(c.user_id);

    if (!porLoja.has(userId)) {
      const { data: cfg } = await supabase
        .from('company_settings')
        .select(`${COLUNAS_GUARDA}, ig_user_id, fb_page_id, company_name, business_hours`)
        .eq('user_id', userId)
        .maybeSingle();
      porLoja.set(userId, {
        guardas: cfg as Record<string, unknown> | null,
        tokenWa: '',
        igUserId: String((cfg as { ig_user_id?: string })?.ig_user_id ?? ''),
        fbPageId: String((cfg as { fb_page_id?: string })?.fb_page_id ?? ''),
        nomeLoja: String((cfg as { company_name?: string })?.company_name ?? ''),
        tokenSocial: {},
        contexto: null,
      });
    }
    const loja = porLoja.get(userId)!;

    // Mesmas travas do bot. Loja suspensa, plano sem bot ou assinatura vencida
    // não manda follow-up — seria o sistema falando por uma loja que ele já
    // calou em todo o resto.
    if (!botPodeResponder(loja.guardas ?? undefined)) { pulados++; continue; }

    // Horário. `botPodeResponder` já cobre a janela quando a loja configurou
    // uma; quando não configurou, ele libera 24h — e aí o default existe para
    // o follow-up não sair às 3 da manhã, que é diferente de RESPONDER às 3 da
    // manhã. Responder tarde é serviço; puxar assunto tarde é incômodo.
    const g = (loja.guardas ?? {}) as Record<string, unknown>;
    if (g.bot_schedule_enabled !== true) {
      const agora = horaLocal(String(g.timezone ?? ''));
      if (agora < 9 || agora >= 20) { pulados++; continue; }
    }

    const destino = String(c.customer_phone ?? '');
    if (!destino) { pulados++; continue; }
    if (numeroBloqueado(g.bot_blocked_numbers, destino)) { pulados++; continue; }

    if (String(c.channel ?? 'whatsapp') === 'whatsapp') {
      const fora = foraPorLoja.get(userId);
      if (!fora) { pulados++; continue; }                      // consulta falhou
      const chave = chaveTelefone(destino);
      if (chave && fora.has(chave)) { descadastrados++; pulados++; continue; }
    }

    const escrito = String(c.followup_mensagem ?? '').trim() || PADRAO;
    const seguro = await textoSeguro(supabase, userId, escrito, loja.nomeLoja);
    if (seguro.trocado) {
      trocadosPorEventoVencido++;
      console.warn(
        `[followup] texto da loja cita "${seguro.evento}", que já acabou — usando o padrão. ` +
        'Atualize a mensagem de follow-up em Configurações.',
      );
    }

    const tz = String(g.timezone ?? '');
    const conversa = await contextoDaConversa(supabase, userId, String(c.conversation_id), destino, tz);
    if (!conversa) { pulados++; continue; }
    loja.contexto ??= await contextoDaLoja(supabase, userId, tz, g.business_hours ?? null);

    const decisao = decidirFollowup({
      ...conversa,
      ...loja.contexto,
      textoDaLoja: seguro.texto,
      padrao: PADRAO,
      textoFalaDeEvento: seguro.eventoVigente,
    });
    if (!decisao.enviar) {
      porTipo[decisao.tipo] = (porTipo[decisao.tipo] ?? 0) + 1;
      pulados++;
      continue;
    }
    const texto = decisao.texto;
    const canal = String(c.channel ?? 'whatsapp');
    let ok = false;

    try {
      if (canal === 'instagram' || canal === 'messenger') {
        const contaId = canal === 'instagram' ? loja.igUserId : loja.fbPageId;
        if (!loja.tokenSocial[canal]) {
          const { data: tk } = await supabase.rpc('get_meta_page_token', {
            p_user_id: userId, p_canal: canal,
          });
          loja.tokenSocial[canal] = String(tk ?? '');
        }
        const r = await enviarSocial(
          contaId, destino, texto, loja.tokenSocial[canal], canal as 'instagram' | 'messenger',
        );
        ok = r.ok;
        if (!ok) console.error('[followup] envio social recusado:', r.erro);
      } else {
        // Conversa sem número de origem não recebe follow-up.
        //
        // Passar `undefined` aqui faz o sendCloud cair no fallback
        // `WHATSAPP_PHONE_NUMBER_ID` — o número do PROVEDOR, que existe como
        // secret. O follow-up sairia pelo número da Amply assinando como a
        // loja, e com o token global quando o da loja é nulo.
        //
        // Guardar por aqui é seguro: TODA conversa de WhatsApp real tem
        // phone_number_id gravado pelo webhook (conferido: 305/305 numa loja,
        // 1007/1007 na outra). Vazio aqui significa conversa órfã, não conversa
        // válida sem o campo.
        const pidConversa = String(c.phone_number_id ?? '').trim();
        if (!pidConversa) {
          console.warn(`[followup] conversa ${c.conversation_id} sem phone_number_id — pulada, nada enviado`);
          pulados++;
          continue;
        }
        if (!loja.tokenWa) loja.tokenWa = await resolveWhatsAppToken(supabase, userId);
        ok = await sendMessage(destino, texto, pidConversa, loja.tokenWa);
      }
    } catch (e) {
      console.error('[followup] exceção no envio:', e instanceof Error ? e.message : String(e));
      ok = false;
    }

    if (!ok) { pulados++; continue; }

    // A mensagem entra no histórico como qualquer outra do bot. Sem isto, o
    // modelo não saberia que já puxou assunto e repetiria a pergunta na vez
    // seguinte — e o cliente leria duas vezes a mesma frase.
    await supabase.from('messages').insert({
      conversation_id: c.conversation_id,
      role: 'bot',
      content: texto,
    });

    // Marca ANTES de contar: se algo falhar depois daqui, o pior caso é o
    // follow-up não ter saído. O contrário — marcar depois e falhar — mandaria
    // a mesma mensagem de novo na próxima rodada.
    const agora = new Date().toISOString();
    const mudanca: Record<string, unknown> = { followup_em: agora, last_message_at: agora };

    // Quem puxa o assunto assume a conversa.
    //
    // Numa conversa em `human` o assistente não responde. Mandar o follow-up e
    // deixar o status como estava criaria uma armadilha: o cliente recebe "e
    // aí, o que achou?", responde — e ninguém atende. Isso é pior que não ter
    // mandado nada, porque gasta a boa vontade dele e confirma que a loja não
    // responde.
    //
    // Não é atropelar o vendedor: a régua dele é mais longa justamente para
    // cobrir o caso de ele ainda estar trabalhando o lead. Chegar aqui
    // significa que já faz horas que ninguém fala.
    if (String(c.status ?? '') === 'human') mudanca.status = 'bot';

    await supabase.from('conversations').update(mudanca).eq('id', c.conversation_id);

    enviados++;
    porTipo[decisao.tipo] = (porTipo[decisao.tipo] ?? 0) + 1;
    if (String(c.status ?? '') === 'human') deVendedor++;
  }

  console.log('[followup] rodada concluída', {
    candidatas: candidatas.length, enviados, pulados, deVendedor, trocadosPorEventoVencido, descadastrados, porTipo,
  });
  return json({
    candidatas: candidatas.length, enviados, pulados, de_vendedor: deVendedor,
    // Aparece na resposta pra quem chamar perceber que a loja tem texto velho
    // configurado, sem precisar caçar no log.
    trocados_por_evento_vencido: trocadosPorEventoVencido,
    descadastrados,
    por_tipo: porTipo,
  });
});
