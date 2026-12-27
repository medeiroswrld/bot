// Convidar o cliente pra vir à loja sem empurrar agendamento.
//
// Duas metades do mesmo assunto, juntas de propósito:
//
//   REGRAS_DO_CONVITE   o que o bot segue durante a conversa (prompt)
//   decidirFollowup     o que a mensagem de retorno diz, se é que sai
//
// Elas dependem uma da outra: o follow-up precisa reconhecer que o bot JÁ
// convidou (`jaConvidou`) pra não repetir. Se o jeito de convidar mudar no
// prompt, o teste do exemplo em conviteVisita.test.ts acusa.
//
// Medido na DSC em 30 dias, antes disto: de 304 follow-ups, 184 foram pra quem
// já tinha sido convidado e 22 pra quem já tinha visita marcada. O texto era um
// só pra todo mundo, e pedia o dia da visita de novo.
//
// Continua sem chamada de LLM: o texto é montado aqui, custo zero.

import { somaDias, type ExcecaoAgenda } from './notaHorario.ts';

// ─── prompt ──────────────────────────────────────────────────────────────────

export const REGRAS_DO_CONVITE = `## Convite para a loja: leve, sem pressão

Quem compra carro quase sempre decide depois de ver de perto. Seu papel é deixar a pessoa com vontade de vir e a porta aberta, nunca cobrar um compromisso.

- **Quando convidar:** assim que o cliente mostrar interesse num carro ESPECÍFICO (pediu foto, preço ou detalhe dele, ou disse que gostou). O convite entra na mesma resposta em que você atende o que ele pediu. Se ele ainda está escolhendo entre vários, ajude a escolher primeiro.
- **Como convidar:** UMA frase afirmativa, com um motivo de verdade pra vir (ver o estado de perto, sentar nele, dar uma volta, trazer a família, já mostrar o carro da troca), SEM dia, SEM horário e SEM perguntar se ele quer agendar.
  CERTO: "Ele tá aqui na loja, se quiser passar pra ver de perto e dar uma volta fica à vontade."
  ERRADO: "Quer vir hoje ou prefere amanhã?", "Podemos agendar uma visita?", "Qual horário fica bom pra você?"
  Varie as palavras e o motivo, não copie o exemplo.
- **O convite não é a pergunta da mensagem.** Ele é um comentário no meio do papo, e a pergunta continua sendo sobre o cliente: "[convite]. Seria mais pra você ou pra família?"
- **UM convite por carro.** Antes de convidar, releia a conversa: se você ou o vendedor já chamou pra ver ESSE carro, não chame de novo. Outro convite só se surgir interesse em OUTRO carro.
- **Ele topou** ("quero ver sim", "posso passar aí?", "vou aí") → só AGORA pergunte o dia, seguindo a regra 2 da condução.
- **Ele recusou, desconversou ou não comentou** → siga ajudando normalmente, sem insistir e sem perguntar por quê.
- **Ele pediu a visita por conta própria** → atenda na hora, com gosto. Nunca diga que precisa saber mais coisas antes.
- **"Quero ver" / "me mostra" sem falar em ir à loja** é pedido de foto e detalhe do carro: mostre. Se for resposta a um convite seu, aí ele topou.
- **Perfil e pagamento continuam importantes, mas não travam** nem o convite nem a visita. Siga descobrindo aos poucos, uma pergunta por vez, antes ou depois do convite.
- **Carro sem foto** → dê os detalhes. O convite pode vir, mas nunca como desculpa pra não responder.
- **Loja fechada hoje ou nos próximos dias** (as notas do sistema avisam) → convide dizendo a partir de quando ela abre, pra ninguém dar com a porta fechada.
- Quando as instruções da loja pedirem pra oferecer ou agendar visita, é DESTE jeito que se faz. Em evento especial da loja, valem as regras do evento.`;

// ─── tipos ───────────────────────────────────────────────────────────────────

export type MsgConversa = { role: string; content: string };

export type CarroLoja = {
  id: string;
  brand: string | null;
  model: string | null;
  year?: number | string | null;
  price?: number | string | null;
  status: string | null;
  vehicle_type?: string | null;
};

export const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const daLoja = (msg: MsgConversa) => msg.role === 'bot' || msg.role === 'agent';
const ehMidia = (texto: string) => /^\[(foto|v[íi]deo)\]/i.test(texto.trim());

// ─── nome do carro ───────────────────────────────────────────────────────────

// "ONIX 10MT JOYE" é nome de documento; no WhatsApp a pessoa diz "Onix".
// Estes não se sustentam sozinhos e levam a palavra seguinte junto.
const COMPOSTOS = new Set(['grand', 'gran', 'santa', 'range', 'land', 'new', 'novo', 'nova', 'super', 'pt']);
const SIGLAS = new Set(['xre', 'asx', 'nmax', 'ix']);
const FEMININOS = new Set([
  'hilux', 's10', 'strada', 'saveiro', 'toro', 'ranger', 'montana', 'amarok', 'kombi', 'parati',
  'frontier', 'l200', 'courier', 'maverick', 'ram', 'rampage', 'oroch', 'pampa', 'belina', 'caravan',
  'brasilia', 'zafira', 'meriva', 'scenic', 'fiorino', 'ducato', 'sprinter', 'master', 'kangoo',
  'variant', 'livina', 'hoggar', 'spin', 'elba', 'ipanema', 'quantum', 'royale', 'silverado', 'd20', 'f250',
]);

/** As palavras do modelo que o identificam numa conversa. ["onix"], ["grand","siena"]. */
export function chaveDoModelo(carro: Pick<CarroLoja, 'brand' | 'model'>): string[] {
  const marca = semAcento(String(carro.brand ?? '').trim());
  const palavras = semAcento(String(carro.model ?? '').trim()).split(/\s+/).filter(Boolean);
  // Há quem cadastre "HONDA CIVIC" no campo modelo.
  while (palavras.length > 1 && (palavras[0] === marca || palavras[0] === 'vw' || palavras[0] === 'gm')) palavras.shift();
  if (!palavras.length) return [];
  return COMPOSTOS.has(palavras[0]) && palavras[1] ? palavras.slice(0, 2) : palavras.slice(0, 1);
}

function capitalizar(palavra: string): string {
  return palavra.split('-').map((p) => {
    const semVogal = !/[aeiou]/.test(p);
    if (/\d/.test(p) || semVogal || SIGLAS.has(p)) return p.toUpperCase();
    return p.charAt(0).toUpperCase() + p.slice(1);
  }).join('-');
}

export function nomeDoCarro(carro: CarroLoja): { nome: string; artigo: 'o' | 'a' } {
  const chave = chaveDoModelo(carro);
  let nome = chave.map(capitalizar).join(' ');
  const moto = semAcento(String(carro.vehicle_type ?? '')).startsWith('moto');

  // "CG" sozinho não diz qual; "CG 160" diz.
  const palavras = semAcento(String(carro.model ?? '')).split(/\s+/);
  const depois = palavras[palavras.indexOf(chave[chave.length - 1] ?? '') + 1] ?? '';
  if (moto && chave.length === 1 && !/[aeiou]/.test(chave[0]) && /^\d{2,4}$/.test(depois)) nome += ` ${depois}`;

  // "o 208" soa estranho; "o Peugeot 208" não.
  if (/^\d+$/.test(nome)) nome = `${capitalizar(semAcento(String(carro.brand ?? '').trim()))} ${nome}`.trim();

  return { nome, artigo: moto || FEMININOS.has(chave[0] ?? '') ? 'a' : 'o' };
}

// ─── de qual carro a conversa falava ─────────────────────────────────────────

/** "T-Cross", "T Cross" e "TCross" são o mesmo; "Gol" não casa com "Golf". */
export function citaModelo(textoNormal: string, chave: string[]): boolean {
  if (!chave.length) return false;
  const miolo = chave
    .map((p) => p.split('-').map((x) => x.replace(/[^a-z0-9]/g, '')).filter(Boolean).join('[\\s-]?'))
    .join('\\s+');
  return Boolean(miolo) && new RegExp(`(^|[^a-z0-9])${miolo}($|[^a-z0-9])`).test(textoNormal);
}

const precosCitados = (texto: string): number[] =>
  [...texto.matchAll(/R\$\s*(\d{1,3}(?:\.\d{3})+|\d+)/gi)].map((x) => Number(x[1].replace(/\./g, '')));

const FALA_DE_TROCA = /\b(tenho um|tenho uma|meu|minha|troca|trocar|dou o|dou a|dar o|dar a|de entrada)\b/;

/**
 * O carro que o cliente estava vendo, ou null quando não dá pra ter certeza.
 *
 * Só vale evidência forte vinda da LOJA: foto enviada, ou modelo citado com
 * preço. Modelo citado sem preço não prova interesse, mas mostra onde o assunto
 * está: se a conversa já foi pra outro modelo, a evidência velha não vale.
 *
 * O carro que o cliente quer dar na TROCA é ignorado: "o que achou do Gol?" pra
 * quem é DONO do Gol é pior que o texto genérico. Na dúvida, null.
 */
export function carroDaConversa(
  mensagens: MsgConversa[],
  carros: CarroLoja[],
  fotos: Map<string, string>,
): CarroLoja | null {
  const chaveDe = (x: CarroLoja) => chaveDoModelo(x).join(' ');
  const disponivel = (x: CarroLoja) => x.status === 'available';
  const citadosEm = (texto: string) => {
    const normal = semAcento(texto);
    return carros.filter((x) => citaModelo(normal, chaveDoModelo(x)));
  };

  const daTroca = new Set<string>();
  for (const msg of mensagens) {
    if (msg.role !== 'customer' || !FALA_DE_TROCA.test(semAcento(msg.content ?? ''))) continue;
    for (const x of citadosEm(msg.content)) daTroca.add(chaveDe(x));
  }

  // Do mais novo pro mais velho. `foco` é o último modelo de que se falou.
  let foco: string | null = null;
  for (let i = mensagens.length - 1; i >= 0; i--) {
    const msg = mensagens[i];
    const texto = String(msg.content ?? '');

    if (ehMidia(texto)) {
      if (!daLoja(msg)) continue;
      const id = fotos.get(texto.trim().replace(/^\[[^\]]+\]\s*/, ''));
      const carro = id ? carros.find((x) => x.id === id) : undefined;
      if (!carro) continue;
      return disponivel(carro) && (!foco || foco === chaveDe(carro)) ? carro : null;
    }

    const citados = citadosEm(texto).filter((x) => !daTroca.has(chaveDe(x)));
    if (!citados.length) continue;
    const modelos = new Set(citados.map(chaveDe));
    const precos = daLoja(msg) ? precosCitados(texto) : [];

    if (!precos.length) {
      if (foco) { if (!modelos.has(foco)) return null; }
      else if (modelos.size === 1) foco = [...modelos][0];
      // Vários modelos sem ninguém ter escolhido um: só o cliente citar não diz nada.
      else if (daLoja(msg)) return null;
      continue;
    }

    const alvo: string | null = foco ?? (modelos.size === 1 ? [...modelos][0] : null);
    if (!alvo || !modelos.has(alvo)) return null;

    // Mesmo modelo em mais de uma unidade: o preço diz qual. Sem preço que
    // bata, só serve se TODAS estiverem à venda.
    const doModelo = citados.filter((x) => chaveDe(x) === alvo);
    const peloPreco = doModelo.filter((x) => precos.includes(Math.round(Number(x.price ?? 0))));
    const candidatos = peloPreco.length ? peloPreco : doModelo;
    return candidatos.every(disponivel) ? candidatos[0] : null;
  }
  return null;
}

// ─── pra quem vale a pena mandar ─────────────────────────────────────────────

const CONVITE = new RegExp([
  'pessoalmente', '(ver|olhar|conhecer|conferir) (ele |ela )?de perto', '\\bvisita',
  '\\b(passar?|passada|pulo|pulinho|vir|venha|vem|dar um pulo) (aqui|ca|na loja|hoje|amanha|pra ver|pra conhecer|conhecer|ver)\\b',
  'te esper(o|amos)', 'separ(o|ar|amos) um horario', 'quer vir\\b',
].join('|'));

/** A loja (bot ou vendedor) já chamou esta pessoa pra vir? */
export function jaConvidou(mensagens: MsgConversa[]): boolean {
  return mensagens.some((x) => {
    const texto = String(x.content ?? '');
    return daLoja(x) && !ehMidia(texto) && CONVITE.test(semAcento(texto));
  });
}

/**
 * Aviso pro bot, a cada mensagem, de que o convite já foi feito.
 *
 * A regra "um convite por carro" está no prompt, e na simulação o modelo ainda
 * convidou uma terceira vez, com "se quiser passar hoje ainda": a nota de
 * horário fala em hoje e puxa o assunto. Esta vai depois dela e desempata.
 */
export function notaDeConvite(mensagens: MsgConversa[]): string | null {
  if (!jaConvidou(mensagens)) return null;
  return '(sistema: a loja JA convidou este cliente pra vir ver o carro. NAO convide de novo '
    + 'e nao fale em passar na loja, em hoje, em dia nem em horario por conta propria. '
    + 'Excecoes: ele topar ou falar em ir (ai pergunte o dia ou siga marcando), ou ele se '
    + 'interessar por OUTRO carro que ainda nao foi convidado a ver.)';
}

const ultimasDoCliente = (mensagens: MsgConversa[], n: number) =>
  mensagens.filter((x) => x.role === 'customer').slice(-n).map((x) => semAcento(String(x.content ?? '')));

const DESISTIU = new RegExp([
  '\\bja comprei', '\\bcomprei (um |uma )?outr', '\\bja fechei', '\\bfechei (com|em|na) (um |uma )?outr',
  '\\b(nao tenho|sem|perdi o) (mais )?interesse', '\\bnao (quero|preciso) mais\\b', '\\bdesisti\\b',
  '\\b(para|pare|parar) de (me )?mandar', '\\bnao me mand',
].join('|'));

/** Disse que não quer mais. Mensagem de retorno aqui é o que vira bloqueio. */
export function clienteDesistiu(mensagens: MsgConversa[]): boolean {
  return ultimasDoCliente(mensagens, 3).some((t) => DESISTIU.test(t));
}

const SEM_CONVITE = new RegExp([
  '\\bmoro longe', '\\b(muito|bem|fica) longe', '\\boutr[ao] (cidade|estado)',
  '\\bnao (consigo|posso|vou poder|da pra|tenho como) (ir|passar)\\b',
  '\\bte (aviso|falo|chamo|retorno)\\b', '\\bvou (pensar|ver|falar com|conversar com)\\b', '\\bdepois (eu )?(vejo|te)',
].join('|'));

/** Mora longe, não consegue ir ou pediu um tempo: chamar pra loja seria não ouvir. */
export function melhorNaoConvidar(mensagens: MsgConversa[]): boolean {
  return ultimasDoCliente(mensagens, 3).some((t) => SEM_CONVITE.test(t));
}

// ─── loja aberta ou fechada ──────────────────────────────────────────────────

const DIAS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DIAS_PT = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const diaDaSemana = (iso: string) => new Date(`${iso}T12:00:00Z`).getUTCDay();

/**
 * Convite sem data ainda pode levar alguém a uma porta fechada. Diz quando a
 * loja volta, se hoje ela não abre ou se fecha amanhã por feriado.
 *
 * `pode: false` = não achei dia aberto nos próximos 10: melhor não convidar.
 */
export function avisoDeAbertura(
  businessHours: Record<string, { open?: boolean }> | null | undefined,
  excecoes: Pick<ExcecaoAgenda, 'date' | 'closed'>[],
  eventos: { data_inicio: string; data_fim: string }[],
  hojeIso: string,
): { pode: boolean; aviso: string } {
  const excecao = (iso: string) => excecoes.find((e) => e.date === iso);
  // Mesma ordem da notaDeHorario: evento, exceção da loja, horário da semana.
  const abre = (iso: string) => {
    if (eventos.some((e) => e.data_inicio <= iso && iso <= e.data_fim)) return true;
    const e = excecao(iso);
    if (e) return !e.closed;
    return businessHours ? businessHours[DIAS[diaDaSemana(iso)]]?.open === true : true;
  };
  const amanha = somaDias(hojeIso, 1);
  const volta = Array.from({ length: 10 }, (_, i) => somaDias(hojeIso, i + 1)).find(abre);
  const quando = volta === amanha
    ? 'amanhã'
    : volta && `${DIAS_PT[diaDaSemana(volta)]}, dia ${volta.slice(8, 10)}/${volta.slice(5, 7)}`;

  if (!abre(hojeIso)) {
    return quando
      ? { pode: true, aviso: `Hoje a loja está fechada, mas a gente volta ${quando}.` }
      : { pode: false, aviso: '' };
  }
  // Domingo fechado todo mundo espera; feriado não.
  if (excecao(amanha)?.closed && !abre(amanha) && quando) {
    return { pode: true, aviso: `Só lembrando que amanhã a loja não abre, a gente volta ${quando}.` };
  }
  return { pode: true, aviso: '' };
}

// ─── a decisão ───────────────────────────────────────────────────────────────

export type DecisaoFollowup = {
  enviar: boolean;
  tipo: 'convite' | 'duvida' | 'loja' | 'padrao' | 'visita_marcada' | 'desistiu';
  texto: string;
};

export function decidirFollowup(p: {
  mensagens: MsgConversa[];
  carros: CarroLoja[];
  fotos: Map<string, string>;
  textoDaLoja: string;
  padrao: string;
  temVisita: boolean;
  /** O texto da loja anuncia um evento que ainda não acabou: ele manda. */
  textoFalaDeEvento: boolean;
  abertura: { pode: boolean; aviso: string };
}): DecisaoFollowup {
  if (p.temVisita) return { enviar: false, tipo: 'visita_marcada', texto: '' };
  if (clienteDesistiu(p.mensagens)) return { enviar: false, tipo: 'desistiu', texto: '' };
  if (p.textoFalaDeEvento) return { enviar: true, tipo: 'loja', texto: p.textoDaLoja };

  const semConvite = !p.abertura.pode || jaConvidou(p.mensagens) || melhorNaoConvidar(p.mensagens);
  const carro = carroDaConversa(p.mensagens, p.carros, p.fotos);

  if (!carro) {
    // O texto da própria loja costuma convidar. Quem já foi convidado recebe o
    // padrão, que só pergunta se ficou dúvida.
    const repete = semConvite && jaConvidou([{ role: 'bot', content: p.textoDaLoja }]);
    return repete
      ? { enviar: true, tipo: 'padrao', texto: p.padrao }
      : { enviar: true, tipo: 'loja', texto: p.textoDaLoja };
  }

  const { nome, artigo } = nomeDoCarro(carro);
  if (semConvite) {
    return {
      enviar: true, tipo: 'duvida',
      texto: `E aí, ficou alguma dúvida sobre ${artigo} ${nome}? É só me chamar por aqui que eu te ajudo.`,
    };
  }
  const moto = semAcento(String(carro.vehicle_type ?? '')).startsWith('moto');
  const motivo = moto ? 'pra ver de perto' : 'pra ver de perto e dar uma volta';
  return {
    enviar: true, tipo: 'convite',
    texto: `E aí, o que achou d${artigo} ${nome}?\n\n`
      + `Se quiser passar aqui na loja ${motivo}, fica à vontade.`
      + `${p.abertura.aviso ? ` ${p.abertura.aviso}` : ''} Qualquer dúvida é só me chamar.`,
  };
}
