// Leitor de ZIP mínimo, sem biblioteca.
//
// Existe para a conferência de seguidores da campanha de indicação: a Central
// de Contas do Instagram entrega um .zip com `followers_1.json`,
// `followers_2.json`… Só precisamos LER arquivos guardados (método 0) ou
// comprimidos com deflate (método 8), que é o que esse zip usa.
//
// O inflate é injetado: no navegador é `DecompressionStream('deflate-raw')`
// (ver `inflarNoNavegador`); no teste é o zlib do Node. Assim o parser é o
// mesmo código nos dois lados.
//
// Lê pelo DIRETÓRIO CENTRAL (fim do arquivo), não pelos cabeçalhos locais:
// zip gerado com "data descriptor" deixa o tamanho zerado no cabeçalho local,
// e só o diretório central tem o tamanho certo.

const ASSINATURA_FIM = 0x06054b50;
const ASSINATURA_CENTRAL = 0x02014b50;
const ASSINATURA_LOCAL = 0x04034b50;

/**
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {(dados: Uint8Array) => Promise<Uint8Array>} inflar
 * @param {(nome: string) => boolean} [filtro] só extrai o que passar
 * @returns {Promise<{ nome: string, dados: Uint8Array }[]>}
 */
export async function lerZip(buffer, inflar, filtro = () => true) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // O registro de fim fica nos últimos 22 bytes + comentário (até 64 KB).
  let fim = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === ASSINATURA_FIM) { fim = i; break; }
  }
  if (fim < 0) throw new Error('Arquivo não é um ZIP válido.');

  const total = dv.getUint16(fim + 10, true);
  let p = dv.getUint32(fim + 16, true);
  const decoder = new TextDecoder('utf-8');
  const saida = [];

  for (let n = 0; n < total; n++) {
    if (dv.getUint32(p, true) !== ASSINATURA_CENTRAL) throw new Error('ZIP corrompido (diretório central).');
    const metodo = dv.getUint16(p + 10, true);
    const tamComprimido = dv.getUint32(p + 20, true);
    const lenNome = dv.getUint16(p + 28, true);
    const lenExtra = dv.getUint16(p + 30, true);
    const lenComent = dv.getUint16(p + 32, true);
    const offLocal = dv.getUint32(p + 42, true);
    const nome = decoder.decode(bytes.subarray(p + 46, p + 46 + lenNome));
    p += 46 + lenNome + lenExtra + lenComent;

    if (nome.endsWith('/') || !filtro(nome)) continue;

    if (dv.getUint32(offLocal, true) !== ASSINATURA_LOCAL) throw new Error('ZIP corrompido (cabeçalho local).');
    const inicio = offLocal + 30 + dv.getUint16(offLocal + 26, true) + dv.getUint16(offLocal + 28, true);
    const comprimido = bytes.subarray(inicio, inicio + tamComprimido);

    let dados;
    if (metodo === 0) dados = comprimido;
    else if (metodo === 8) dados = await inflar(comprimido);
    else throw new Error(`ZIP com compressão não suportada (método ${metodo}) em ${nome}.`);
    saida.push({ nome, dados });
  }
  return saida;
}

/** Inflate do navegador (deflate cru, sem cabeçalho zlib). */
export async function inflarNoNavegador(dados) {
  const stream = new Blob([dados]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
