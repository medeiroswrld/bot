// Chamar a equipe não cala mais o bot. Só fica mudo quando alguém ASSUME.
//
//   pending = a equipe foi avisada e ninguém assumiu ainda → o bot CONTINUA
//   human   = alguém assumiu (botão no CRM, ou respondeu pelo celular) → mudo
//
// Antes os dois calavam. Bastava uma dúvida que o bot não sabia responder, à
// noite ou num feriado, e o cliente ficava falando sozinho até alguém abrir o
// CRM. Pedido da loja em 27/12/2026.

export const botMudo = (status: unknown): boolean => status === 'human';

/** Aviso pro modelo de que a equipe já foi chamada, pra ele não repetir. */
export function notaDePendencia(status: unknown): string | null {
  if (status !== 'pending') return null;
  return '(sistema: a equipe JA foi avisada desta conversa e ainda nao assumiu. Voce CONTINUA atendendo '
    + 'normalmente: responda o que souber e siga o assunto. Nao repita que vai confirmar ou chamar a equipe, '
    + 'e so chame chamar_atendente de novo se ele pedir algo NOVO que so a equipe resolve. Se ele cobrar a '
    + 'resposta que ficou pendente, diga com calma que a equipe esta vendo e responde por aqui, sem prometer prazo.)';
}

/**
 * Trava de resgate que já fez o serviço dela nesta pendência. Com o bot
 * seguindo na conversa, ela dispararia de novo a cada mensagem: outro push pro
 * vendedor e outro "já pedi pra equipe" pro cliente.
 *
 * Reclamação e mandar o cliente pra outro canal ficam de fora: ali a trava
 * troca um texto que não pode sair, pendente ou não.
 */
export function resgateRepetido(status: unknown, motivo: string): boolean {
  return status === 'pending'
    && motivo !== 'cliente reclamou do atendimento'
    && motivo !== 'bot mandou o cliente pra outro canal';
}

type Situacao = { status?: unknown; atendente?: unknown } | null | undefined;

/**
 * Alguém assumiu enquanto o bot escrevia? No WhatsApp, `human` basta. No
 * Instagram e no Messenger o eco de uma foto NOSSA também marca `human`, então
 * só vale com o nome de quem atende.
 */
export function assumiramDurante(canal: string, agora: Situacao): boolean {
  if (!botMudo(agora?.status)) return false;
  return canal === 'whatsapp' || Boolean(agora?.atendente);
}

/** Pra onde volta a conversa que o nosso próprio eco marcou. null = não mexe. */
export function statusDepoisDoEco(canal: string, agora: Situacao, estavaPendente: boolean): 'bot' | 'pending' | null {
  if (canal === 'whatsapp' || !botMudo(agora?.status) || agora?.atendente) return null;
  return estavaPendente ? 'pending' : 'bot';
}
