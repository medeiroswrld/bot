// Retomada: o bot assumindo de volta uma conversa que estava com um vendedor.
//
// O histórico chega ao modelo com as falas do vendedor (role 'agent') como se
// fossem do próprio bot — os dois viram 'assistant'. Sem aviso nenhum, o modelo
// não sabe que um vendedor atendia, nem que ficou parado, e recomeça do zero.
// Foi o que se viu nas devoluções da DSC de 22 a 24/12:
//   - vendedor pede o CPF da mãe pra simular → bot volta com "Oi! Tô na Dsc
//     Seminovos, pode contar comigo";
//   - vendedor pede CPF e data de nascimento → bot diz que "não pode processar
//     CPF por segurança", desmentindo a loja;
//   - vendedor pede o WhatsApp → bot responde "vou te chamar no WhatsApp
//     agora", e ninguém foi avisado;
//   - cliente diz "obrigada, já fiz negócio" → bot volta com o link do grupo.

export type MsgHist = { role: string; content: string; created_at?: string | null };

/**
 * A conversa está sendo retomada agora: a última fala DA LOJA (bot ou vendedor)
 * foi de um vendedor. Depois que o bot responde uma vez, deixa de ser retomada.
 */
export function emRetomada(msgs: MsgHist[]): boolean {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const r = msgs[i].role;
    if (r === 'agent') return true;
    if (r === 'bot') return false;
  }
  return false;
}

// URL de mídia não diz nada ao modelo (e o número do arquivo já virou "car_id"
// antes); "[imagem]" sozinho já conta o que aconteceu.
function limpar(texto: string): string {
  return String(texto ?? '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim();
}

function cortar(texto: string, max: number): string {
  return texto.length > max ? `${texto.slice(0, max - 1).trimEnd()}…` : texto;
}

/** As falas do vendedor na janela, as mais recentes, limpas e cortadas. */
export function falasDoVendedor(msgs: MsgHist[], max = 8, tamanho = 200): string[] {
  return msgs
    .filter((m) => m.role === 'agent')
    .map((m) => cortar(limpar(m.content), tamanho))
    .filter(Boolean)
    .slice(-max);
}

/** Minutos desde a última fala do vendedor; null sem data válida. */
export function minutosParado(msgs: MsgHist[], agora: Date = new Date()): number | null {
  const ultima = [...msgs].reverse().find((m) => m.role === 'agent');
  const t = ultima?.created_at ? Date.parse(ultima.created_at) : NaN;
  if (!Number.isFinite(t)) return null;
  return Math.max(0, Math.round((agora.getTime() - t) / 60_000));
}

/** "Carlos Pereira" → "Carlos". Vazio → null. */
export function primeiroNome(atendente: string | null | undefined): string | null {
  const n = String(atendente ?? '').trim().split(/\s+/)[0] ?? '';
  return n || null;
}

function tempoParado(min: number | null): string {
  if (min === null) return 'um tempo';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h === 1 ? 'mais de 1 hora' : `mais de ${h} horas`;
}

/**
 * Nota pro modelo sobre as falas do vendedor que estão no histórico.
 *
 * retomando = a última fala da loja foi do vendedor e o bot vai responder
 * agora (a primeira resposta depois dele): aí vai a instrução completa de como
 * continuar. Fora isso, se ainda houver falas do vendedor na janela, só avisa
 * quais são, pra ele não desmentir o que a loja já disse.
 */
export function notaDeRetomada(opts: {
  atendente: string | null;
  minutos: number | null;
  falas: string[];
  retomando: boolean;
}): string | null {
  const { falas, retomando } = opts;
  if (!falas.length) return null;

  const nome = primeiroNome(opts.atendente);
  const quem = nome ? `o vendedor ${nome}` : 'um vendedor da loja';
  const ele  = nome ?? 'vendedor';
  const lista = falas.map((f) => `- "${f}"`).join('\n');

  if (!retomando) {
    return `(sistema: no histórico, algumas falas da loja foram escritas por ${quem}, não por você:\n${lista}\n`
      + `Não contradiga o que ele disse ou pediu, e não prometa no lugar dele o que só uma pessoa faz.)`;
  }

  return `(sistema: RETOMADA. Esta conversa estava com ${quem}, que parou de responder há ${tempoParado(opts.minutos)}. `
    + `Agora é você que continua, falando como a mesma loja. Estas falas da loja foram DELE, não suas:\n${lista}\n`
    + 'Como continuar:\n'
    + '1. Continue EXATAMENTE de onde parou: responda o que o cliente disse por último levando em conta o que o vendedor estava fazendo. '
    + 'NÃO cumprimente de novo, NÃO se apresente, NÃO pergunte "o que você procura" nem refaça pergunta já respondida. '
    + 'Puxe o assunto que estavam tratando (o carro, a simulação, a troca, a visita, a dúvida dele).\n'
    + '2. Não contradiga o vendedor. Se ele pediu um dado ou documento (CPF, data de nascimento, foto, documento do carro), '
    + `NÃO diga que não pode receber: agradeça e diga que já passa pro ${ele}. Nunca repita o CPF.\n`
    + '3. Não prometa o que só uma pessoa faz (ligar, chamar em outro número, fazer a simulação, dar preço final ou desconto) como se você fosse fazer. '
    + `Diga que o ${ele} está cuidando disso e chame chamar_atendente com o motivo: a equipe é avisada e você continua na conversa.\n`
    + '4. Se o cliente disse que já comprou, desistiu ou só se despediu: UMA frase curta e cordial, sem vender e sem perguntar nada.\n'
    + '5. Nesta resposta, não convide pro grupo de ofertas.)';
}

// ─── despedida: a conversa acabou, o bot não tem o que dizer ─────────────────
//
// Vocabulário tirado de public.eh_so_agradecimento (migration 133), mas MAIS
// estreito: lá "blz", "ok" e "tá bom" contam como agradecimento (pra medir a
// equipe, não exigem resposta). Aqui não — um "blz" depois do vendedor é a
// conversa parada no meio, e é justamente ali que o bot tem de puxar o assunto.
// Na devolução real de 23/12 o cliente respondeu "Blz" ao bom-dia do vendedor;
// calar ali deixaria o lead morrer. Só fica quieto quem agradece ou se despede.

// Agradece ou se despede: basta UMA destas pra encerrar.
const TCHAU = /^(obg+d?|obrigad[oa]+|brigad[oa]|agradec[a-z]*|grat[oa]|vlw+|valeu+|valew|tmj+|tchau+|flw|falou|abrac[a-z]*|abs|amem|abencoe)$/;
// Concordância e risada: acompanham um tchau, mas sozinhas NÃO encerram.
const CONCORDA = /^(ok+|okay|oks|blz+|beleza|belezinha|show+|top+|certo|certinho|perfeito|combinado|fechado|fechou|entendi|entendido|joia|massa|otimo|otima|legal|u?hum+|aham|k{2,}|(ha)+h?|(he)+|(rs)+)$/;
// Palavras de ligação ("muito obrigado mesmo", "até mais tarde", "Deus abençoe").
const LIGACAO = new Set([
  'ta', 'tah', 'tudo', 'bem', 'bom', 'boa', 'dia', 'tarde', 'noite', 'semana',
  'de', 'nada', 'muito', 'mto', 'mt', 'mesmo', 'demais', 'por', 'pela', 'pelo',
  'ai', 'la', 'entao', 'e', 'pra', 'voce', 'vc', 'sr', 'sra', 'senhor', 'senhora',
  'ate', 'mais', 'logo', 'amanha', 'depois', 'breve', 'deus', 'ajuda', 'atencao',
  'viu', 'tb', 'tbm', 'tambem', 'ja', 'a', 'o', 'opa',
]);

// "Já comprei", "já fiz negócio", "desisti". Só em mensagem CURTA: uma longa
// pode trazer um pedido junto ("comprei a moto há 2 anos e quero trocar"), e
// ficar calado ali é deixar o cliente esperando — o pior erro deste fluxo.
const ENCERROU = [
  /\bja (comprei|fechei|peguei)\b/,
  /\bja fiz (aqui |la |o |um )*negocio\b/,
  /\b(acabei de|infelizmente( eu)?) comprei\b/,
  /\bcomprei (outro|outra|em outro lugar|um outro|uma outra)\b/,
  /\b(desisti|nao tenho mais interesse|sem interesse|nao preciso mais)\b/,
  /^nao precisa( nao)?$/,
];

function normalizar(texto: string): string {
  return texto.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z]+/g, ' ')
    .trim();
}

/**
 * A última fala do cliente encerra a conversa: agradece, se despede, ou diz
 * que já comprou/desistiu. Nesse caso a devolução ao bot é em silêncio.
 */
export function ehDespedida(texto: string | null | undefined): boolean {
  // Mensagem sem texto nenhum (não é nem emoji): não dá pra saber o que é, e
  // na dúvida o bot responde — ficar calado é o erro caro aqui.
  if (!texto || !texto.trim()) return false;
  // Pergunta nunca encerra, nem um "?" sozinho cobrando resposta.
  if (texto.includes('?')) return false;
  // Só emoji ("🙏", "👍"): o fecho de sempre no WhatsApp. Foto e áudio chegam
  // com texto ("[imagem] ...", a transcrição), então não caem aqui. Número NÃO
  // é emoji: um número de telefone sozinho é o cliente mandando o WhatsApp que
  // o vendedor pediu (aconteceu numa devolução de 22/12), e ali o bot tem de
  // responder.
  if (!/[\p{L}\p{N}]/u.test(texto)) return true;
  const t = normalizar(texto);
  if (t === '') return false;
  const palavras = t.split(' ');
  if (palavras.length > 12) return false;
  if (ENCERROU.some((re) => re.test(t))) return true;
  if (palavras.length > 8) return false;
  let tchau = false;
  for (const p of palavras) {
    if (TCHAU.test(p) || p === 'ate') tchau = true;
    else if (!CONCORDA.test(p) && !LIGACAO.has(p)) return false;
  }
  return tchau;
}
