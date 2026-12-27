// O bot só fala de item que está no cadastro do carro.
//
// Medido na DSC em 12/2026: 29 dos 32 carros à venda sem nenhum item
// cadastrado, e as regras pediam pra vender por "equipamentos e itens de
// série". Sem ter de onde tirar, o modelo completava com o que é comum naquela
// versão: em 30 dias, afirmou item sem confirmar em 22 conversas. O cliente que
// chega e não acha o ar condicionado prometido não volta.
//
// Três camadas, da mais barata pra mais certa:
//   itensParaOModelo   o cadastro vazio chega como aviso, não como `null`
//   REGRA_DOS_ITENS    a regra no prompt
//   itensInventados    a conferência do texto pronto, que não depende do modelo

import { chaveDoModelo, citaModelo, semAcento } from './conviteVisita.ts';

export const SEM_ITENS = 'NÃO INFORMADO: a loja não cadastrou itens deste carro, então não afirme nenhum';

export const REGRA_DOS_ITENS = `## O que o carro tem: só o que está no cadastro

Item (ar, direção, vidro e trava elétrica, multimídia, airbag, câmera, sensor, rodas, couro) e histórico (único dono, revisado, sem batida, IPVA pago) você só afirma se estiver escrito em \`observacoes\` daquele carro. Isso vale mesmo quando você "sabe" o que aquela versão costuma trazer: carro usado muda de mão, e o cliente cobra na loja.

- **Não está escrito?** Você não sabe, nem que sim nem que não. Diga com naturalidade que vai confirmar com a equipe, chame \`chamar_atendente\` com a pergunta no motivo, e SIGA a conversa: comente o que você sabe (ano, km, câmbio, preço), faça a próxima pergunta ou ofereça as fotos, se ainda não ofereceu.
- **"Ele é completo?"** é pergunta de item. Diga só os que estão escritos; sem nenhum, confirme com a equipe.
- **Estado do carro** ("bem conservado", "ótimo estado") também só se estiver escrito. Km baixa e ano novo você pode elogiar, porque estão no cadastro.
- Pra defender o preço, use o que você tem: ano, km, câmbio, economia, versão. Dá pra vender bem sem inventar.`;

/** O que vai em `observacoes` pro modelo. Vazio vira aviso explícito. */
export function itensParaOModelo(descricao: string | null | undefined, limite?: number): string {
  const texto = String(descricao ?? '').trim();
  if (!texto) return SEM_ITENS;
  return limite && texto.length > limite ? `${texto.slice(0, limite)}…` : texto;
}

// ─── conferência do texto pronto ─────────────────────────────────────────────

// [nome, como aparece afirmado no texto, o que no cadastro sustenta]
// Tudo sem acento e em minúscula.
const ITENS: Array<[string, RegExp, RegExp]> = [
  ['ar', /\bar[\s-]?condicionad|\b(tem|com|traz|possui) (o )?ar\b(?! livre)|\bar (gelando|digital)/, /\bar\b|climatiz/],
  ['direção', /\bdirecao (hidraul|eletr|assist|eletro)|\bar e direcao|\b(tem|com|traz|possui) direcao/, /\bdirecao|\bdh\b/],
  ['vidros', /\bvidros?( e travas?)?( dianteiros?)? eletric|\bvidros e travas/, /vidro/],
  ['travas', /\btravas?( e vidros?)? eletric/, /trava/],
  ['alarme', /\balarme\b/, /alarme/],
  ['airbag', /\bair[\s-]?bags?\b/, /air[\s-]?bag/],
  ['abs', /\babs\b/, /\babs\b/],
  ['multimídia', /\bmultimidia|\bcentral de midia|\bandroid auto|\bcar ?play/, /multimidia|central|android|car ?play/],
  ['bluetooth', /\bbluetooth/, /bluetooth|multimidia/],
  ['câmera de ré', /\bcamera de re\b|\bcamera traseira/, /camera/],
  ['sensor', /\bsensor(es)? (de|dianteir|traseir)/, /sensor/],
  ['rodas', /\brodas? de liga|\brodas? esportiv|\bliga leve/, /roda|liga/],
  ['couro', /\bbancos? (de|em) couro|\bcouro\b/, /couro/],
  ['teto solar', /\bteto (solar|panoramico)/, /teto/],
  ['piloto automático', /\bpiloto automatico|\bcruise/, /piloto|cruise/],
  ['farol', /\bfarol (de )?(milha|neblina|led)|\bfarois (de )?(milha|neblina|led)/, /farol|farois|milha|neblina|led/],
  ['computador de bordo', /\bcomputador de bordo/, /computador/],
  ['retrovisor elétrico', /\bretrovisor(es)? eletric/, /retrovisor/],
  ['controle de tração', /\bcontroles? de (tracao|estabilidade)/, /tracao|estabilidade/],
  ['partida', /\bpartida (eletrica|por botao)|\bchave presencial/, /partida|chave/],
  ['completo', /\b(e|eh|bem|super|todo|muito|ta) complet[oa]\b|\bcompletinh|\bcompletac/, /complet|\bar\b/],
  ['único dono', /\bunic[oa] don[oa]/, /unic[oa] don[oa]/],
  ['revisões', /\brevisad[oa]|\brevisoes (em dia|feitas)/, /revis/],
  ['histórico', /\bnunca bateu|\bsem batida|\bnao (tem|teve) batida|\blaudo (aprovad|cautelar)/, /batid|bateu|laudo/],
  ['ipva', /\bipva (\d{4} )?(pago|quitado)/, /ipva/],
];

// Frase que pergunta ou que diz que vai conferir não está afirmando nada.
// "confirmado" fica de fora de propósito: "ar condicionado, confirmado" afirma.
const NAO_AFIRMA = new RegExp([
  '\\?', '\\bconfirm(o|a|ar|e|amos|ando)\\b', '\\bverific', '\\bchec(o|a|ar|ando)\\b', '\\bconfer(ir|e|indo)\\b',
  '\\bpergunt(o|ar|ando)\\b', '\\bvou ver\\b', '\\bdeixa eu ver\\b', '\\bnao sei\\b',
  '\\bnao (esta|ta|aparece|consta|veio) (aqui|no|na|cadastr|descri|inform)',
  '\\bnao tenho (aqui|ess[ae]|est[ae]|a inform)',
].join('|'));

/** Itens que o texto AFIRMA (que tem ou que não tem) sem nenhuma fonte dizer. */
export function itensInventados(texto: string, fontes: string[]): string[] {
  const base = semAcento(fontes.join('\n'));
  const achados = new Set<string>();
  for (const frase of semAcento(texto).split(/(?<=[.!?])\s+|\n+/)) {
    if (NAO_AFIRMA.test(frase)) continue;
    for (const [nome, afirma, sustenta] of ITENS) {
      if (afirma.test(frase) && !sustenta.test(base)) achados.add(nome);
    }
  }
  return [...achados];
}

type CarroComItens = { brand: string | null; model: string | null; version?: string | null; description: string | null };

/**
 * O cadastro do carro de que o texto fala: o citado nele ou, se não cita
 * nenhum, o último citado na conversa. Sem isso, o "ar condicionado" de um
 * carro sustentaria a invenção sobre outro.
 */
export function fontesDoAssunto(texto: string, falasAnteriores: string[], carros: CarroComItens[]): string[] {
  for (const fala of [texto, ...[...falasAnteriores].reverse()]) {
    const normal = semAcento(fala);
    const citados = carros.filter((c) => citaModelo(normal, chaveDoModelo(c)));
    if (citados.length) {
      return citados.map((c) => [c.model, c.version, c.description].filter(Boolean).join('\n'));
    }
  }
  return [];
}

/** O que dizer ao modelo quando ele inventou. */
export function pedidoDeCorrecao(itens: string[]): string {
  return `(sistema: sua resposta afirma ${itens.join(', ')}, e isso NÃO está no cadastro deste carro. `
    + 'O cliente ainda não recebeu. Reescreva a mensagem sem afirmar esses itens, nem que tem nem que não tem. '
    + 'Se ele perguntou por eles, diga que vai confirmar com a equipe e chame chamar_atendente; '
    + 'se não perguntou, só tire. Mantenha o resto da mensagem.)';
}
