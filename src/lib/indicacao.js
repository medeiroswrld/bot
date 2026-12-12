// Regras puras da aba "Indicações" (painel da loja). Sem React e sem banco:
// tudo aqui é testado em src/lib/indicacao.test.mjs.

/**
 * @ do Instagram normalizado: sem arroba, espaço, URL ou maiúscula.
 * Igual a `indicacao_normalizar_arroba` da migration 130 — se mudar uma,
 * mude a outra, senão o seguidor importado não casa com o @ do cadastro.
 */
export function normalizarArroba(bruto) {
  let s = String(bruto ?? '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '');
  s = s.replace(/^(www\.)?(m\.)?instagram\.com\//, '');
  // Exportações novas da Meta trazem o link como instagram.com/_u/usuario.
  s = s.replace(/^_u\//, '');
  s = s.replace(/[?#].*$/, '');
  s = s.replace(/\/.*$/, '');
  s = s.replace(/@/g, '');
  s = s.replace(/\s/g, '');
  return /^[a-z0-9._]{1,30}$/.test(s) ? s : null;
}

/**
 * `followers_1.json`, `followers_2.json`… em qualquer pasta do zip. Ignora
 * `following.json` (quem a LOJA segue, não quem segue a loja).
 */
export function ehArquivoDeSeguidores(nome) {
  const base = String(nome ?? '').split(/[\\/]/).pop().toLowerCase();
  return /^followers(_\d+)?\.json$/.test(base);
}

/**
 * Lê um arquivo de seguidores da Central de Contas.
 *
 * Formato esperado: lista de itens com `string_list_data: [{ href, value,
 * timestamp }]`. Às vezes a lista vem dentro de um objeto (ex.:
 * `{ "relationships_followers": [...] }`). Se `value` faltar, o @ sai do
 * `href` ou do `title` do item.
 *
 * O formato precisa ser conferido com um arquivo real da loja — a Meta muda
 * isso sem aviso.
 *
 * @returns {{ usuarios: string[], itens: number, descartados: number }}
 */
export function extrairSeguidores(conteudo) {
  let dados = conteudo;
  if (typeof dados === 'string') {
    try { dados = JSON.parse(dados); } catch { throw new Error('O arquivo não é um JSON válido.'); }
  }
  let lista = Array.isArray(dados) ? dados : null;
  if (!lista && dados && typeof dados === 'object') {
    lista = Object.values(dados).find((v) => Array.isArray(v)) ?? null;
  }
  if (!lista) throw new Error('Não encontrei a lista de seguidores no arquivo.');

  const usuarios = new Set();
  let itens = 0;
  let descartados = 0;
  for (const item of lista) {
    if (!item || typeof item !== 'object') { descartados++; continue; }
    const entradas = Array.isArray(item.string_list_data) && item.string_list_data.length
      ? item.string_list_data
      : [{}];
    for (const e of entradas) {
      itens++;
      const u = normalizarArroba(e?.value) ?? normalizarArroba(e?.href) ?? normalizarArroba(item.title);
      if (u) usuarios.add(u); else descartados++;
    }
  }
  return { usuarios: [...usuarios], itens, descartados };
}

/** Telefone com e sem o nono dígito, só dígitos — pra achar a conversa. */
export function variantesTelefone(bruto) {
  const d = String(bruto ?? '').replace(/\D/g, '');
  if (!d) return [];
  const v = new Set([d]);
  const com55 = d.length === 10 || d.length === 11 ? `55${d}` : d;
  v.add(com55);
  if (/^55\d{11}$/.test(com55) && com55[4] === '9') v.add(com55.slice(0, 4) + com55.slice(5));
  if (/^55\d{10}$/.test(com55)) v.add(`${com55.slice(0, 4)}9${com55.slice(4)}`);
  return [...v];
}

const MIN = 60 * 1000;

/**
 * Alertas de fraude. Não invalidam nada sozinhos: mostram pra loja revisar.
 *
 * - rajada: o mesmo participante com `minimo` confirmações dentro de
 *   `janelaMin` minutos.
 * - arroba_repetido: o mesmo @ em indicações diferentes.
 * - muitos_invalidos: participante com 3+ inválidas, ou mais da metade das
 *   indicações processadas inválidas (a partir de 2 processadas, pra 1 de 1
 *   não virar alarme).
 *
 * @param {Array<{id, participante_id, status, confirmada_em, instagram, nome}>} indicacoes
 * @param {Map<string,string>|Record<string,string>} nomes participante_id → nome
 */
export function calcularAlertas(indicacoes, nomes = {}, { minimo = 5, janelaMin = 10 } = {}) {
  const nomeDe = (id) => (nomes instanceof Map ? nomes.get(id) : nomes[id]) ?? 'Participante';
  const alertas = [];
  const porPart = new Map();
  for (const i of indicacoes ?? []) {
    if (!porPart.has(i.participante_id)) porPart.set(i.participante_id, []);
    porPart.get(i.participante_id).push(i);
  }

  for (const [pid, lista] of porPart) {
    const horas = lista
      .filter((i) => i.status === 'confirmada' && i.confirmada_em)
      .map((i) => new Date(i.confirmada_em).getTime())
      .sort((a, b) => a - b);
    let melhor = 0;
    let inicioMelhor = null;
    for (let a = 0, b = 0; b < horas.length; b++) {
      while (horas[b] - horas[a] > janelaMin * MIN) a++;
      if (b - a + 1 > melhor) { melhor = b - a + 1; inicioMelhor = horas[a]; }
    }
    if (melhor >= minimo) {
      alertas.push({
        tipo: 'rajada', participante_id: pid, nome: nomeDe(pid), quantidade: melhor,
        inicio: new Date(inicioMelhor).toISOString(),
        texto: `${nomeDe(pid)}: ${melhor} confirmações em até ${janelaMin} minutos`,
      });
    }

    const invalidas = lista.filter((i) => i.status === 'invalida').length;
    const processadas = lista.filter((i) => i.status !== 'pendente').length;
    if (invalidas >= 3 || (processadas >= 2 && invalidas / processadas > 0.5)) {
      alertas.push({
        tipo: 'muitos_invalidos', participante_id: pid, nome: nomeDe(pid), quantidade: invalidas,
        texto: `${nomeDe(pid)}: ${invalidas} de ${processadas} indicações inválidas`,
      });
    }
  }

  const porArroba = new Map();
  for (const i of indicacoes ?? []) {
    const a = normalizarArroba(i.instagram);
    if (!a) continue;
    if (!porArroba.has(a)) porArroba.set(a, []);
    porArroba.get(a).push(i);
  }
  for (const [arroba, lista] of porArroba) {
    if (lista.length >= 2) {
      alertas.push({
        tipo: 'arroba_repetido', arroba, quantidade: lista.length,
        ids: lista.map((i) => i.id),
        texto: `@${arroba} aparece em ${lista.length} indicações (${[...new Set(lista.map((i) => i.nome))].join(', ')})`,
      });
    }
  }
  return alertas;
}

/** Contagem por situação de Instagram. Seguir NÃO dá ponto: é só métrica. */
export function contarSituacaoFollow(indicacoes) {
  const c = { ja_seguia: 0, seguiu: 0, saiu: 0, nao_encontrado: 0, sem_arroba: 0, sem_conferencia: 0 };
  for (const i of indicacoes ?? []) {
    if (i.situacao_follow && i.situacao_follow in c) c[i.situacao_follow]++;
    else c.sem_conferencia++;
  }
  return c;
}

/**
 * CSV pro Excel brasileiro: BOM UTF-8 (senão o acento quebra), `;` como
 * separador (a vírgula é decimal) e CRLF.
 * @param {object[]} linhas
 * @param {{ chave: string, titulo: string, fmt?: (v, linha) => unknown }[]} colunas
 */
export function gerarCsv(linhas, colunas) {
  const cel = (v) => {
    const s = v == null ? '' : String(v);
    return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const cab = colunas.map((c) => cel(c.titulo)).join(';');
  const corpo = (linhas ?? []).map((l) =>
    colunas.map((c) => cel(c.fmt ? c.fmt(l[c.chave], l) : l[c.chave])).join(';'));
  return '﻿' + [cab, ...corpo].join('\r\n');
}

/** Lista de texto (uma por linha ou separada por vírgula) → array limpo. */
export function listaDeTexto(texto) {
  return [...new Set(String(texto ?? '')
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean))];
}
