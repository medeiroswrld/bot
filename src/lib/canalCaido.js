// Decide se um canal (WhatsApp, Instagram, Messenger) parou de entregar.
//
// Nasceu de um caso real: o token do Instagram de uma loja ficou inválido e o
// assistente passou horas "respondendo" sem que nada chegasse ao cliente. O
// único sinal era um "!" vermelho em cada balão, visível só para quem abrisse
// uma conversa do Instagram.
//
// A regra é conservadora de propósito — aviso falso no topo do sistema ensina
// a loja a ignorar o aviso:
//
//   * as ÚLTIMAS mensagens enviadas no canal precisam ter falhado, todas; um
//     envio bom depois das falhas quer dizer que o canal voltou;
//   * e a falha precisa ter cara de canal, não de cliente: ou o motivo é de
//     token/permissão, ou atingiu mais de uma conversa. Falha repetida numa
//     conversa só costuma ser a janela de 24h ou número inválido.

export const NOME_DO_CANAL = { whatsapp: 'WhatsApp', instagram: 'Instagram', messenger: 'Messenger' };

// Quantas falhas seguidas, no mínimo, para valer.
export const MINIMO_DE_FALHAS = 3;

// "Invalid OAuth access token", código 190 da Meta e HTTP 401: token vencido,
// revogado ou malformado. É o que se resolve reconectando o canal.
// O token do Instagram vale 60 dias a partir da conexão (ou da renovação), e a
// loja só guarda o vencimento. Daí sai, de trás para frente, quando ele foi
// emitido. A Meta às vezes dá segundos a menos que 60 dias; o erro é de no
// máximo um minuto para trás, e uma falha solta nesse minuto não derruba
// ninguém (a regra pede três seguidas).
const VALIDADE_DO_TOKEN_IG_MS = 60 * 24 * 60 * 60 * 1000;
export const tokenDoInstagramDesde = (expiraEm) => {
  const fim = new Date(expiraEm ?? '').getTime();
  return Number.isNaN(fim) ? null : new Date(fim - VALIDADE_DO_TOKEN_IG_MS).toISOString();
};

export const ehFalhaDeToken = (erro) => /oauth|access token|\b190\b|http 401/i.test(erro ?? '');

/**
 * `enviadas`: as mensagens ENVIADAS num canal, da mais nova para a mais antiga,
 * cada uma `{ created_at, wa_status, wa_error, conversation_id }`.
 * Devolve `null` se o canal está bem, ou `{ desde, falhas, token }`.
 *
 * `tokenNovoEm` (opcional): quando o canal foi conectado de novo. Falha de
 * antes disso é do token velho e não conta — sem isso o aviso continuava na
 * tela depois de a loja reconectar, até o próximo cliente escrever e o envio
 * dar certo, e parecia que reconectar não tinha adiantado.
 */
export const canalCaido = (enviadas, tokenNovoEm = null) => {
  if (tokenNovoEm) {
    const corte = new Date(tokenNovoEm).getTime();
    if (!Number.isNaN(corte)) enviadas = enviadas.filter((m) => new Date(m.created_at).getTime() > corte);
  }
  let n = 0;
  while (n < enviadas.length && enviadas[n].wa_status === 'failed') n++;
  if (n < MINIMO_DE_FALHAS) return null;

  const falhas = enviadas.slice(0, n);
  const token = falhas.some((m) => ehFalhaDeToken(m.wa_error));
  const conversas = new Set(falhas.map((m) => m.conversation_id)).size;
  if (!token && conversas < 2) return null;

  return { desde: falhas[n - 1].created_at, falhas: n, token };
};
