/**
 * Regras puras da tela de Conversas: juntar o que o servidor devolveu com o
 * que já está na tela, sem trocar à toa o que não mudou.
 *
 * Ficam aqui, fora do componente, porque são exatamente as partes que dá pra
 * errar sem perceber — e que dá pra testar sem navegador
 * (`node src/lib/conversaMensagens.test.mjs`).
 */

/** Teto de mensagens por consulta. 100 cobre o 95º percentil (79) com folga. */
export const POR_PAGINA = 100;

const ehOtimista = (m) => typeof m?.id === 'string' && m.id.startsWith('opt-');

const mesmaLista = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Mesmas colunas, mesmos valores. Coluna jsonb compara pelo conteúdo.
 *
 * Existe pra devolver o objeto ANTIGO quando o servidor manda a mesma linha:
 * a lista tem `React.memo` em cada item, e objeto novo com o mesmo conteúdo
 * re-renderiza do mesmo jeito que conteúdo novo.
 */
export function mesmaLinha(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const chaves = Object.keys(a);
  if (chaves.length !== Object.keys(b).length) return false;
  for (const k of chaves) {
    const va = a[k];
    const vb = b[k];
    if (va === vb) continue;
    if (va && vb && typeof va === 'object' && typeof vb === 'object'
      && JSON.stringify(va) === JSON.stringify(vb)) continue;
    return false;
  }
  return true;
}

/**
 * A lista nova do servidor, reaproveitando cada linha que não mudou.
 * Se NADA mudou (nem a ordem), devolve a própria lista anterior — e o React
 * nem re-renderiza.
 */
export function reaproveitarLinhas(anteriores, novas) {
  const porId = new Map(anteriores.map((r) => [r.id, r]));
  const lista = novas.map((r) => {
    const velha = porId.get(r.id);
    return velha && mesmaLinha(velha, r) ? velha : r;
  });
  return mesmaLista(lista, anteriores) ? anteriores : lista;
}

/**
 * Junta a página que o servidor devolveu (as últimas POR_PAGINA, em ordem)
 * com o que já está na tela.
 *
 * O que a página não traz e mesmo assim fica:
 *  - mensagens MAIS NOVAS que ela: chegaram pelo realtime depois que a
 *    consulta saiu. Trocar a tela pela página faria a mensagem sumir e voltar;
 *  - mensagens MAIS ANTIGAS, quando a página está cheia: vieram do "carregar
 *    anteriores". Página que não enche é a conversa inteira — aí o que estava
 *    antes dela foi apagado do banco;
 *  - mensagens otimistas (`opt-…`) que o servidor ainda não confirmou.
 *
 * Sem nenhuma mensagem em comum (cache de muito tempo atrás), a página manda.
 */
export function juntarMensagens(atual, pagina, paginaCheia) {
  if (!atual.length) return pagina;

  const naTela = new Map(atual.filter((m) => !ehOtimista(m)).map((m) => [m.id, m]));
  const naPagina = new Set(pagina.map((m) => m.id));
  let primeiro = -1;
  let ultimo = -1;
  atual.forEach((m, i) => {
    if (!naPagina.has(m.id)) return;
    if (primeiro < 0) primeiro = i;
    ultimo = i;
  });

  // Mesmo critério do realtime: a real tem o mesmo papel e o mesmo texto.
  const pendentes = atual.filter((m) => ehOtimista(m)
    && !pagina.some((d) => d.role === m.role && d.content === m.content));
  const daPagina = pagina.map((m) => {
    const velha = naTela.get(m.id);
    return velha && mesmaLinha(velha, m) ? velha : m;
  });

  let lista;
  if (primeiro < 0) {
    lista = [...daPagina, ...pendentes];
  } else {
    const antes = paginaCheia ? atual.slice(0, primeiro).filter((m) => !ehOtimista(m)) : [];
    const depois = atual.slice(ultimo + 1).filter((m) => !ehOtimista(m));
    lista = [...antes, ...daPagina, ...depois, ...pendentes];
  }
  return mesmaLista(lista, atual) ? atual : lista;
}

/**
 * Decide se o painel desce até a última mensagem.
 *
 * `antes`/`agora`: { conv, ultimaId, total } do quadro anterior e do atual.
 * Desce quando trocou de conversa, quando as mensagens acabaram de chegar, ou
 * quando chegou mensagem nova no fim E a pessoa já estava no fim (ou foi ela
 * quem mandou). Lendo lá em cima, mensagem nova não arrasta a tela.
 */
export function precisaIrProFim(antes, agora, grudado, minha) {
  if (antes.conv !== agora.conv) return true;
  if (antes.total === 0 && agora.total > 0) return true;
  if (!agora.ultimaId || agora.ultimaId === antes.ultimaId) return false;
  return grudado || minha;
}

/**
 * O cache desta conversa ficou pra trás? Compara a última mensagem guardada
 * com o `last_message_at` da conversa — toda gravação de mensagem atualiza
 * esse campo. Folga de 2s porque os dois relógios não são o mesmo carimbo.
 */
export function cacheAtrasado(lista, ultimaAtividade) {
  if (!lista) return true;
  if (!ultimaAtividade) return false;
  const ultima = lista[lista.length - 1];
  if (!ultima) return true;
  return Date.parse(ultimaAtividade) - Date.parse(ultima.created_at) > 2000;
}
