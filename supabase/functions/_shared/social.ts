// Envio e leitura de Instagram Direct e Messenger.
//
// Separado de whatsapp.ts de propósito: são APIs diferentes (endpoint, formato
// do destinatário, token) e o arquivo do WhatsApp é o caminho mais crítico do
// sistema. Misturar os dois aumentaria a chance de uma mudança no Instagram
// quebrar o WhatsApp.
//
// Diferenças que importam:
//  - o destinatário é um PSID/IGSID, não um telefone — e ele é escopado à
//    página: o mesmo usuário tem IDs diferentes em páginas diferentes;
//  - o token é o da PÁGINA, não o da WABA;
//  - o endpoint de envio é o do remetente (page id / ig user id), com o
//    destinatário no corpo.

// Dois hosts, e qual vale depende de COMO o canal foi conectado:
//  - Instagram com login do Instagram  -> graph.instagram.com
//  - Instagram com login do Facebook   -> graph.facebook.com
//  - Messenger (sempre pela página)    -> graph.facebook.com
//
// Como o CRM atende várias lojas e cada uma pode ter sido conectada de um
// jeito, tenta o host provável primeiro e cai no outro se falhar. O custo é uma
// chamada extra só quando a primeira dá errado — bem melhor que exigir que o
// lojista saiba qual fluxo usou.
const HOST_IG = 'https://graph.instagram.com/v21.0';
const HOST_FB = 'https://graph.facebook.com/v20.0';

const hostsPara = (canal: CanalSocial): string[] =>
  canal === 'instagram' ? [HOST_IG, HOST_FB] : [HOST_FB];

export type CanalSocial = 'instagram' | 'messenger';

export type MensagemSocial = {
  canal: CanalSocial;
  /** ID da página (messenger) ou da conta IG — é por ele que se acha a loja. */
  contaId: string;
  /** PSID/IGSID de quem escreveu. */
  de: string;
  texto: string;
  mid: string;
  /** Anexo (foto) quando houver — a URL da Meta expira, então é copiada depois. */
  anexoUrl?: string;
  /** Resposta a story: a imagem do story que o cliente estava vendo. */
  storyUrl?: string;
  /** ID do story respondido — é por ele que se pede a miniatura, quando é vídeo. */
  storyId?: string;
  /** true = a própria loja escreveu, pelo app do celular (coexistência). */
  isEco?: boolean;
};

/**
 * Lê o webhook do Instagram/Messenger.
 *
 * O eco da própria página chega no MESMO array `messaging`, marcado com
 * `is_echo`. Sem descartar, o bot responderia à própria mensagem em laço.
 */
export function parseSocial(payload: unknown): MensagemSocial | null {
  try {
    const p = payload as Record<string, unknown>;
    const objeto = String(p?.object ?? '');
    if (objeto !== 'instagram' && objeto !== 'page') return null;
    const canal: CanalSocial = objeto === 'instagram' ? 'instagram' : 'messenger';

    const entry = (p.entry as unknown[])?.[0] as Record<string, unknown>;
    if (!entry) return null;
    const contaId = String(entry.id ?? '');

    const evento = (entry.messaging as unknown[])?.[0] as Record<string, unknown>;
    if (!evento) return null;

    const msg = evento.message as Record<string, unknown> | undefined;
    if (!msg) return null;                 // curtida, leitura, entrega: não é mensagem

    // Eco = a própria loja respondeu pelo app do celular. Descartar aqui (o que
    // eu fazia antes) evita o bot responder a si mesmo, mas custa caro: a
    // resposta do vendedor não entra no CRM e o bot continua atendendo por cima
    // dele. É o mesmo problema que o smb_message_echoes resolveu no WhatsApp.
    const isEco = msg.is_echo === true;

    // Nos papéis: no eco quem interessa é o DESTINATÁRIO (o cliente); na
    // mensagem normal, o remetente.
    const remetente = String((evento.sender as Record<string, string>)?.id ?? '');
    const destino   = String((evento.recipient as Record<string, string>)?.id ?? '');
    const de = isEco ? destino : remetente;
    if (!de || de === contaId) return null;

    const texto = String(msg.text ?? '').trim();

    // Primeiro anexo de imagem, quando houver. Story reply e figurinha também
    // chegam como attachment, e por ora só a imagem é aproveitada.
    let anexoUrl: string | undefined;
    const anexos = msg.attachments as Array<Record<string, unknown>> | undefined;
    const img = anexos?.find((a) => a?.type === 'image');
    if (img) {
      const payloadAnexo = img.payload as Record<string, string> | undefined;
      if (payloadAnexo?.url) anexoUrl = payloadAnexo.url;
    }

    // Resposta a STORY. Vem com a referência ao story respondido, e a imagem
    // dele é justamente o carro que o cliente está vendo. Sem isso o bot recebe
    // só "quanto?" e não tem como saber de qual veículo — que é a pergunta mais
    // comum vinda de story.
    let storyUrl: string | undefined;
    const respostaA = msg.reply_to as Record<string, unknown> | undefined;
    const story = respostaA?.story as Record<string, string> | undefined;
    let storyId: string | undefined;
    if (story?.url) storyUrl = story.url;
    if (story?.id) storyId = String(story.id);

    if (!texto && !anexoUrl && !storyUrl) return null;

    return { canal, contaId, de, texto, mid: String(msg.mid ?? ''), anexoUrl, storyUrl, storyId, isEco };
  } catch {
    return null;
  }
}

/**
 * Envia texto pelo Instagram ou Messenger.
 *
 * Os dois usam o mesmo formato de corpo; o que muda é o ID do remetente na URL.
 * Devolve ok + erro legível: falha silenciosa aqui significa cliente sem
 * resposta e ninguém sabendo.
 */
export async function enviarSocial(
  contaId: string,
  para: string,
  texto: string,
  token: string,
  canal: CanalSocial = 'instagram',
): Promise<{ ok: boolean; erro?: string; mid?: string }> {
  if (!contaId || !para || !token) {
    return { ok: false, erro: 'contaId, destinatário e token são obrigatórios' };
  }

  const corpo = JSON.stringify({
    recipient: { id: para },
    message: { text: texto },
    // RESPONSE mantém a janela de 24h. Sem a tag, mensagem fora da janela é
    // recusada — e é o caso mais comum quando o cliente demora a voltar.
    messaging_type: 'RESPONSE',
  });

  // Guarda o erro de CADA endereço tentado. Só o último escondia a causa: no
  // Instagram o segundo endereço (graph.facebook.com) sempre responde "Cannot
  // parse access token" para token de login do Instagram, e era esse ruído que
  // sobrava no registro no lugar do motivo de verdade, dado pelo primeiro.
  const erros: string[] = [];
  for (const host of hostsPara(canal)) {
    const res = await fetch(`${host}/${contaId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: corpo,
    });
    if (res.ok) {
      // Guarda o message_id: e ele que permite reconhecer, la no webhook, que
      // o eco que voltou e da NOSSA propria mensagem. Sem isso o bot marca a
      // si mesmo como atendente e a conversa vai pra 'humano' — o bot se cala
      // depois de cada resposta.
      const j = await res.json().catch(() => ({})) as { message_id?: string };
      return { ok: true, mid: j?.message_id };
    }
    erros.push(`HTTP ${res.status} em ${host}: ${(await res.text()).slice(0, 250)}`);
  }
  return { ok: false, erro: erros.join(' | ') };
}

/**
 * Miniatura de um story em vídeo.
 *
 * O webhook manda a URL do VÍDEO, que o modelo não lê. Mas o objeto do story
 * tem thumbnail_url — um quadro em JPEG, que é exatamente o que aparece na
 * conversa quando alguém responde um story em vídeo. Com ela o bot volta a
 * enxergar o carro.
 */
export async function miniaturaDoStory(
  storyId: string,
  token: string,
  canal: CanalSocial = 'instagram',
): Promise<string> {
  for (const host of hostsPara(canal)) {
    try {
      const res = await fetch(`${host}/${storyId}?fields=media_type,media_url,thumbnail_url`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) continue;
      const j = await res.json() as { media_type?: string; media_url?: string; thumbnail_url?: string };
      // thumbnail_url só existe em vídeo; em foto o próprio media_url serve.
      const url = j?.thumbnail_url || (j?.media_type === 'IMAGE' ? j?.media_url : '');
      if (url) return String(url);
    } catch {
      // host errado ou story expirado: tenta o próximo e desiste em silêncio.
    }
  }
  return '';
}

/** Envia uma imagem por URL. */
/** Imagem e vídeo só diferem no `type`. O resto do caminho é o mesmo. */
async function enviarAnexoSocial(
  contaId: string,
  para: string,
  url: string,
  token: string,
  canal: CanalSocial,
  tipo: 'image' | 'video',
): Promise<{ ok: boolean; erro?: string; mid?: string }> {
  const corpo = JSON.stringify({
    recipient: { id: para },
    message: { attachment: { type: tipo, payload: { url, is_reusable: true } } },
    messaging_type: 'RESPONSE',
  });

  const erros: string[] = [];  // ver enviarSocial
  for (const host of hostsPara(canal)) {
    const res = await fetch(`${host}/${contaId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: corpo,
    });
    if (res.ok) {
      // O mid tambem e necessario aqui, nao so no texto: cada anexo enviado gera
      // um eco, e eco nao reconhecido marca a conversa como humana. Com 7 fotos,
      // o bot se entregava pro atendente sozinho.
      const j = await res.json().catch(() => ({})) as { message_id?: string };
      return { ok: true, mid: j?.message_id };
    }
    erros.push(`HTTP ${res.status} em ${host}: ${(await res.text()).slice(0, 250)}`);
  }
  return { ok: false, erro: erros.join(' | ') };
}

export async function enviarImagemSocial(
  contaId: string,
  para: string,
  url: string,
  token: string,
  canal: CanalSocial = 'instagram',
): Promise<{ ok: boolean; erro?: string; mid?: string }> {
  return await enviarAnexoSocial(contaId, para, url, token, canal, 'image');
}

/** Limite de anexo de vídeo no Direct e no Messenger, pela documentação da Meta. */
const LIMITE_VIDEO_MB = 25;

/**
 * Vídeo no Instagram e no Messenger.
 *
 * ── Por que isto não existia ───────────────────────────────────────────────
 *
 * O caminho da foto ganhou o desvio de canal há tempos; o do vídeo não. O bot
 * chamava o `sendVideo` do WhatsApp mesmo numa conversa de Instagram, onde o
 * "telefone" é na verdade um IGSID — e falhava calado, depois de o bot já ter
 * dito que ia mandar o vídeo. No envio pelo CRM o vídeo era simplesmente
 * pulado. Dois caminhos, o mesmo sintoma para o lojista: "não manda vídeo".
 *
 * ── Por que a conferência de tamanho ──────────────────────────────────────
 *
 * A Meta recusa acima de 25MB, e vídeo de revenda passa disso com facilidade —
 * é gente filmando o carro com o celular na mão. Sem esta conferência, a
 * recusa volta como um HTTP 400 genérico e vira de novo uma falha sem
 * explicação. Com ela, o log diz o motivo e o tamanho.
 *
 * O HEAD é best-effort: servidor que não responde `content-length` não impede
 * a tentativa. Errar para o lado de TENTAR enviar é melhor que recusar o
 * vídeo de quem está dentro do limite.
 */
export async function enviarVideoSocial(
  contaId: string,
  para: string,
  url: string,
  token: string,
  canal: CanalSocial = 'instagram',
): Promise<{ ok: boolean; erro?: string; mid?: string }> {
  try {
    const head = await fetch(url, { method: 'HEAD' });
    const tam = Number(head.headers.get('content-length') ?? 0);
    if (tam > LIMITE_VIDEO_MB * 1024 * 1024) {
      const mb = (tam / 1024 / 1024).toFixed(1);
      return { ok: false, erro: `vídeo de ${mb}MB passa do limite de ${LIMITE_VIDEO_MB}MB do ${canal}` };
    }
  } catch { /* sem content-length: tenta assim mesmo */ }

  return await enviarAnexoSocial(contaId, para, url, token, canal, 'video');
}

/**
 * Nome de quem escreveu. Instagram e Messenger não mandam o nome no webhook —
 * só o ID — então precisa de uma consulta à parte. Sem isso a conversa apareceu
 * no CRM identificada por um número gigante.
 *
 * Falha aqui não é fatal: melhor conversa sem nome do que mensagem perdida.
 */
export async function nomeDoUsuarioSocial(
  psid: string,
  token: string,
  canal: CanalSocial = 'instagram',
): Promise<string> {
  for (const host of hostsPara(canal)) {
    try {
      const res = await fetch(`${host}/${psid}?fields=name,username`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) continue;
      const j = await res.json() as { name?: string; username?: string };
      const nome = String(j?.name ?? j?.username ?? '').trim();
      if (nome) return nome;
    } catch {
      // host errado ou perfil sem nome público: tenta o próximo e, no fim,
      // devolve vazio. Conversa sem nome é melhor que mensagem perdida.
    }
  }
  return '';
}
