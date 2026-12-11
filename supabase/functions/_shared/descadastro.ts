// Descadastro: o cliente responde SAIR (ou PARAR) e para de receber oferta.
//
// Os modelos de disparo prometem isso desde sempre e nada no código cumpria.
// Aqui ficam as duas peças que todas as funções usam:
//
//   lerComando           — a mensagem INTEIRA é SAIR/PARAR/VOLTAR?
//   chavesDescadastradas — quem desta lista já saiu? (lança erro se o banco
//                          falhar: devolver vazio mandaria oferta pra quem saiu)
//
// A tabela é `contatos_descadastrados` (migration 129), uma linha por loja e
// `telefone_chave` (ver `telefone.ts`).

import { chaveTelefone } from './telefone.ts';

export type Comando = 'sair' | 'voltar';

const SAIR = new Set(['sair', 'parar']);
const VOLTAR = new Set(['voltar']);

/**
 * Lê a mensagem do cliente. Só é comando quando o texto INTEIRO, depois de
 * tirar acento, pontuação, emoji e espaço sobrando, é uma das palavras.
 * "quero sair de carro novo", "sair 2" e "pode parar?" NÃO são comando —
 * essas vão pro assistente normalmente.
 */
export function lerComando(texto: unknown): Comando | null {
  const limpo = String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!limpo) return null;
  if (SAIR.has(limpo)) return 'sair';
  if (VOLTAR.has(limpo)) return 'voltar';
  return null;
}

// A lista vai na URL do PostgREST (`in.(...)`). 200 chaves de 12 dígitos cabem
// com folga; 1000 estourariam o limite de URL de alguns proxies.
const LOTE = 200;

// Tipo mínimo do cliente do supabase-js que esta função usa. Mantido estreito
// pra que o teste possa passar um falso sem montar o cliente inteiro.
type ClienteMinimo = {
  from: (t: string) => {
    select: (c: string) => {
      eq: (c: string, v: string) => {
        in: (c: string, v: string[]) => PromiseLike<{ data: unknown; error: unknown }>;
      };
    };
  };
};

/**
 * Devolve o conjunto de CHAVES (não telefones) que estão descadastradas nesta
 * loja. Compare com `chaveTelefone(tel)`.
 *
 * Lança erro se qualquer lote falhar. Quem chama decide o que fazer — e a
 * regra em todas as funções de marketing é: na dúvida, NÃO envia.
 */
export async function chavesDescadastradas(
  supabase: ClienteMinimo,
  userId: string,
  telefones: Array<string | null | undefined>,
): Promise<Set<string>> {
  const chaves = [...new Set(telefones.map(chaveTelefone).filter((c): c is string => !!c))];
  const fora = new Set<string>();
  for (let i = 0; i < chaves.length; i += LOTE) {
    const lote = chaves.slice(i, i + LOTE);
    const { data, error } = await supabase
      .from('contatos_descadastrados')
      .select('telefone_chave')
      .eq('user_id', userId)
      .in('telefone_chave', lote);
    if (error) {
      const msg = (error as { message?: string }).message ?? String(error);
      throw new Error(`não consegui ler os descadastrados: ${msg}`);
    }
    for (const r of (data as Array<{ telefone_chave: string }> | null) ?? []) fora.add(r.telefone_chave);
  }
  return fora;
}

/** Separa uma lista em quem fica e quem saiu, dado o conjunto de chaves. */
export function filtrarDescadastrados<T>(
  itens: T[],
  telefoneDe: (item: T) => string | null | undefined,
  chavesFora: Set<string>,
): { manter: T[]; retirados: T[] } {
  const manter: T[] = [];
  const retirados: T[] = [];
  for (const item of itens) {
    const chave = chaveTelefone(telefoneDe(item));
    if (chave && chavesFora.has(chave)) retirados.push(item);
    else manter.push(item);
  }
  return { manter, retirados };
}

export type ResultadoComando = 'saiu' | 'voltou' | 'nao_estava' | 'erro';

/** Mensagens que o cliente recebe. Curtas e sem o nome da loja: o cliente já
 *  está na conversa com ela, e o nome nem sempre está preenchido. */
export const CONFIRMACAO: Record<'saiu' | 'voltou', string> = {
  saiu: 'Pronto, você não vai mais receber nossas ofertas. Se mudar de ideia, responda VOLTAR.',
  voltou: 'Pronto, você voltou a receber nossas ofertas.',
};

type ClienteEscrita = {
  from: (t: string) => {
    upsert: (linha: Record<string, unknown>, o: { onConflict: string; ignoreDuplicates: boolean }) => PromiseLike<{ error: unknown }>;
    delete: () => {
      eq: (c: string, v: string) => {
        eq: (c: string, v: string) => {
          select: (c: string) => PromiseLike<{ data: unknown; error: unknown }>;
        };
      };
    };
  };
};

/**
 * Grava (SAIR) ou apaga (VOLTAR) o descadastro. Nunca lança: devolve 'erro'
 * e quem chama decide — o webhook NÃO confirma pro cliente o que não gravou.
 *
 * SAIR repetido não é erro (ignoreDuplicates). VOLTAR de quem não tinha saído
 * devolve 'nao_estava', e aí a mensagem segue pro assistente como texto comum.
 */
export async function aplicarComando(
  supabase: ClienteEscrita,
  userId: string,
  telefone: string,
  comando: Comando,
  origem = 'whatsapp',
): Promise<ResultadoComando> {
  const chave = chaveTelefone(telefone);
  if (!chave) return 'erro';
  try {
    if (comando === 'sair') {
      const { error } = await supabase
        .from('contatos_descadastrados')
        .upsert({ user_id: userId, telefone_chave: chave, origem }, { onConflict: 'user_id,telefone_chave', ignoreDuplicates: true });
      return error ? 'erro' : 'saiu';
    }
    const { data, error } = await supabase
      .from('contatos_descadastrados')
      .delete()
      .eq('user_id', userId)
      .eq('telefone_chave', chave)
      .select('id');
    if (error) return 'erro';
    return Array.isArray(data) && data.length > 0 ? 'voltou' : 'nao_estava';
  } catch {
    return 'erro';
  }
}

/** Atalho pra um telefone só. Lança erro se o banco falhar. */
export async function estaDescadastrado(
  supabase: ClienteMinimo,
  userId: string,
  telefone: string | null | undefined,
): Promise<boolean> {
  const chave = chaveTelefone(telefone);
  if (!chave) return false;
  const fora = await chavesDescadastradas(supabase, userId, [telefone]);
  return fora.has(chave);
}
