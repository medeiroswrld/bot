// Campanha de indicação — partes puras, sem rede (testadas em indicacao.test.ts).
//
// Quem usa: `indicacao-publica` (páginas sem login), `whatsapp-webhook`
// (confirmação pelo código IND-/PAR-) e `send-campaign` ({{link_indicacao}}).
// As regras de pontuação NÃO moram aqui: estão no banco (migration 130), numa
// transação só, pra mensagem repetida ou simultânea não contar duas vezes.

// Alfabeto dos códigos (sem I, O, 0 e 1). Igual a `indicacao_codigo_aleatorio`.
const SIMBOLO = '[A-HJ-NP-Z2-9]';
const RE_CODIGO = new RegExp(`\\b(IND|PAR)-(${SIMBOLO}{8})\\b`, 'i');

export type CodigoIndicacao = { tipo: 'IND' | 'PAR'; codigo: string };

/**
 * Acha um código de indicação dentro da mensagem do cliente.
 *
 * A mensagem vem pronta do wa.me ("Quero confirmar minha indicação. Código:
 * IND-7K2P9QXM"), mas a pessoa pode apagar o começo ou mandar só o código —
 * por isso procura em qualquer lugar do texto. Maiúscula/minúscula tanto faz.
 */
export function extrairCodigo(texto: unknown): CodigoIndicacao | null {
  const m = RE_CODIGO.exec(String(texto ?? ''));
  if (!m) return null;
  const tipo = m[1].toUpperCase() as 'IND' | 'PAR';
  return { tipo, codigo: `${tipo}-${m[2].toUpperCase()}` };
}

export function textoConfirmacao(tipo: 'IND' | 'PAR', codigo: string): string {
  return tipo === 'IND'
    ? `Quero confirmar minha indicação. Código: ${codigo}`
    : `Quero participar da campanha. Código: ${codigo}`;
}

/** Link wa.me pro número da loja com a mensagem pronta. */
export function linkWhatsApp(numero: string | null | undefined, texto: string): string | null {
  const n = String(numero ?? '').replace(/\D/g, '');
  if (n.length < 10) return null;
  return `https://wa.me/${n}?text=${encodeURIComponent(texto)}`;
}

/** Link do participante: {base_url}/i/{codigo}. Nunca devolve link vazio. */
export function linkIndicacao(baseUrl: string | null | undefined, codigo: string | null | undefined): string {
  const base = String(baseUrl ?? '').trim().replace(/\/+$/, '');
  const c = String(codigo ?? '').trim();
  if (!/^https?:\/\/[^\s/]+/i.test(base) || !c) {
    throw new Error('link de indicação incompleto');
  }
  return `${base}/i/${c}`;
}

// Erros devolvidos pelo banco → frase pra página pública.
const MENSAGENS: Record<string, string> = {
  codigo_invalido: 'Este link não é válido ou não está mais ativo.',
  campanha_invalida: 'Não encontramos esta campanha.',
  nao_comecou: 'A campanha ainda não começou. Volte a partir da data de início.',
  encerrada: 'Esta campanha já foi encerrada.',
  indisponivel: 'Esta campanha não está disponível no momento.',
  sem_consentimento: 'Para participar, marque a caixa de autorização.',
  nome_invalido: 'Escreva seu nome.',
  telefone_invalido: 'Confira o número de WhatsApp, com DDD.',
  ja_indicado: 'Este WhatsApp já foi indicado e confirmado nesta campanha.',
  funcionario: 'Funcionários da loja não participam desta campanha.',
  bloqueado: 'Não foi possível concluir. Fale com a loja.',
  muitas_tentativas: 'Muitas tentativas seguidas. Tente de novo daqui a pouco.',
  token_invalido: 'Este link de acompanhamento não é válido.',
  requisicao_invalida: 'Não foi possível enviar. Atualize a página e tente de novo.',
  interno: 'Tivemos um problema agora. Tente de novo em alguns minutos.',
};

export function mensagemDeErro(erro: string | null | undefined): string {
  return MENSAGENS[String(erro ?? '')] ?? MENSAGENS.interno;
}

// ─── Respostas no WhatsApp ────────────────────────────────────────────────
//
// Instagram: CONVITE neutro, nunca "siga para ganhar/participar". A Meta
// proíbe oferecer algo de valor em troca de seguidor, e seguir não conta ponto.

type RespostaBanco = {
  resultado?: string;
  campanha?: string;
  nome?: string;
  instagram?: string | null;
  link_proprio?: string;
  link_posicao?: string;
};

function conviteInstagram(instagram: string | null | undefined): string {
  const ig = String(instagram ?? '').trim();
  return ig ? `\n\nSe quiser acompanhar as novidades da loja, nosso Instagram é instagram.com/${ig}` : '';
}

/** Texto que o cliente recebe depois de mandar o código. Null = não responder. */
export function respostaConfirmacao(tipo: 'IND' | 'PAR', r: RespostaBanco): string | null {
  const nome = r.nome ? `, ${r.nome}` : '';
  const campanha = r.campanha ? ` "${r.campanha}"` : '';
  const links = r.link_proprio
    ? `\n\nQuer indicar também? Seu link pessoal: ${r.link_proprio}`
      + (r.link_posicao ? `\nAcompanhe sua posição: ${r.link_posicao}` : '')
    : '';

  switch (r.resultado) {
    case 'confirmada':
      return `Pronto${nome}! Sua indicação foi confirmada. Obrigado por participar da campanha${campanha}.`
        + links + conviteInstagram(r.instagram);
    case 'confirmado':
    case 'ja_participa':
      return `Pronto${nome}! Você está participando da campanha${campanha}.`
        + (r.link_proprio ? `\n\nSeu link pessoal para indicar amigos: ${r.link_proprio}` : '')
        + (r.link_posicao ? `\nAcompanhe sua posição: ${r.link_posicao}` : '')
        + conviteInstagram(r.instagram);
    case 'ja_confirmada':
      return 'Sua indicação já está confirmada. Obrigado!';
    case 'invalida':
    case 'ja_invalida':
      return 'Recebemos sua mensagem, mas esta indicação não pôde ser validada pelas regras da campanha. '
        + 'Se tiver alguma dúvida, é só responder aqui.';
    case 'telefone_diferente':
      return tipo === 'IND'
        ? 'Este código foi cadastrado com outro número de WhatsApp. Para valer, refaça o cadastro no link '
          + 'usando ESTE número e mande daqui o código novo.'
        : 'Este código foi gerado para outro número de WhatsApp. Para participar, faça a inscrição de novo '
          + 'usando ESTE número e mande daqui o código novo.';
    case 'codigo_inexistente':
      return 'Não encontrei esse código. Confira se a mensagem foi enviada inteira, ou refaça o cadastro pelo link.';
    case 'encerrada':
      return `A campanha${campanha} já foi encerrada e não aceita novas confirmações.`;
    default:
      return null;
  }
}
