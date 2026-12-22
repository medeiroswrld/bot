// Escape de HTML para os lugares onde o sistema MONTA HTML à mão com dado do
// banco: o contrato (contrato.js) e as fichas do feirão (fichaFeirao.js).
//
// No React comum isto não é necessário — {valor} já sai escapado. Só que esses
// dois viram texto HTML que vai pra `dangerouslySetInnerHTML` e pra
// `document.write` da janela de impressão, e ali o que estiver escrito é
// executado. Um comprador cadastrado como `<img src=x onerror=...>` rodava
// código na sessão de quem abrisse o contrato.

const ENTIDADES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Troca & < > " ' pelas entidades. Serve para texto e para valor de atributo. */
export const escaparHtml = (texto) =>
  String(texto ?? '').replace(/[&<>"']/g, (c) => ENTIDADES[c]);

/**
 * Devolve a URL normalizada se ela for `https://`, ou '' em qualquer outro caso
 * (http, javascript:, data:, caminho relativo, lixo).
 *
 * Para `src` de imagem montado à mão. O escape sozinho impede sair do atributo,
 * mas não impede um esquema indesejado; e a logo da loja sempre vem do Storage,
 * que é https.
 */
export const urlHttps = (url) => {
  const bruta = String(url ?? '').trim();
  if (!bruta) return '';
  try {
    const u = new URL(bruta);
    return u.protocol === 'https:' ? u.href : '';
  } catch {
    return '';
  }
};
