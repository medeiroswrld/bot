// Preparo de imagem antes do upload.
//
// O motivo é o iPhone. Desde 2017 ele fotografa em HEIC por padrão, e o lojista
// não faz ideia disso — ele só tira foto do carro e manda. O arquivo chega e
// nada funciona:
//
//   • Chrome, Firefox e Edge não sabem exibir HEIC (só o Safari sabe)
//   • a Cloud API do WhatsApp aceita jpeg e png, não heic — então o bot não
//     conseguiria enviar a foto pro cliente
//   • o site da loja, que lê o feed público, mostraria imagem quebrada
//
// A conversão acontece aqui, no navegador, ANTES de subir. Assim tudo daqui pra
// frente continua sendo JPEG e nenhuma outra parte do sistema precisa saber que
// HEIC existe.

// Lado maior máximo. Foto de iPhone moderno passa de 4000px e 10 MB — tamanho
// que só serve pra estourar o limite de upload, deixar o site lento e demorar
// pra enviar no WhatsApp. 2000px é mais do que qualquer anúncio de carro usa.
const LADO_MAXIMO = 2000;
const QUALIDADE = 0.85;

/**
 * Marca no nome que o arquivo já sobe reduzido.
 *
 * É só isto que permite parar de transformar sem migração e sem risco: quem
 * tem a marca já está pequeno e é servido direto; quem não tem é foto antiga e
 * segue pelo caminho de hoje. Sem marca, a única alternativa seria adivinhar —
 * e errar significaria a Meta baixando 2,6 MB por foto, ou pior, o navegador
 * exibindo foto de 4000px numa miniatura de 400.
 */
export const MARCA_REDUZIDA = `w${LADO_MAXIMO}-`;

const marcarNome = (nome) => {
  const limpo = String(nome ?? 'foto').replace(/\.(heic|heif)$/i, '') || 'foto';
  const base = limpo.replace(/\.[^.]+$/, '');
  return `${MARCA_REDUZIDA}${base}.jpg`;
};

/** É HEIC/HEIF? */
export const ehHeic = (file) => {
  const nome = String(file?.name ?? '').toLowerCase();
  const tipo = String(file?.type ?? '').toLowerCase();
  // A extensão entra na checagem porque vários navegadores entregam o arquivo
  // do iPhone com `type` VAZIO. Confiar só no mime deixaria passar direto.
  return tipo.includes('heic') || tipo.includes('heif')
    || nome.endsWith('.heic') || nome.endsWith('.heif');
};

/** Desenha num canvas respeitando o lado máximo e devolve JPEG. */
const redimensionar = (blob, nomeBase) => new Promise((resolve, reject) => {
  const url = URL.createObjectURL(blob);
  const img = new Image();
  img.onload = () => {
    const escala = Math.min(1, LADO_MAXIMO / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width  = Math.round(img.width  * escala);
    canvas.height = Math.round(img.height * escala);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    canvas.toBlob(
      (out) => out
        ? resolve(new File([out], nomeBase, { type: 'image/jpeg' }))
        : reject(new Error('não consegui gerar o JPEG')),
      'image/jpeg',
      QUALIDADE,
    );
  };
  img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('não consegui ler a imagem')); };
  img.src = url;
});

/**
 * Devolve um arquivo pronto pra subir.
 *
 * HEIC vira JPEG; qualquer outro formato passa intacto — converter um JPEG que
 * já está bom só perderia qualidade e tempo.
 *
 * A biblioteca é carregada sob demanda: são mais de 1 MB de WebAssembly, e não
 * faz sentido todo mundo baixar isso pra cadastrar uma foto que veio do Android.
 */
export const prepararImagem = async (file) => {
  if (!file) return file;

  // JPEG/PNG também encolhe — e é o que resolve a cota de transformações.
  //
  // ── Por que mudou (02/12/2026) ────────────────────────────────────────────
  //
  // Antes só HEIC passava por aqui: "converter um JPEG que já está bom só
  // perderia qualidade e tempo". O raciocínio ignorava quem paga a conta.
  //
  // A foto era guardada como saiu do celular (2,6 MB, 4000px) e TODA tela que
  // a exibia pedia uma versão menor ao `/render/image/` do Storage — grade do
  // estoque, vendidos, lista de espera, e o envio pelo WhatsApp. O plano Pro
  // inclui 100 imagens transformadas por mês; a loja chegou a 413, e com teto
  // de gasto ligado a Supabase RESTRINGE em vez de cobrar. Restringir
  // transformação significa foto parando de chegar no cliente.
  //
  // Guardando já em 2000px, a própria imagem serve de miniatura: o navegador
  // reduz 2000 → 400 sem custo nenhum, e a foto nem precisa ser transformada.
  //
  // O `w2000-` no nome é o que deixa isso incremental: por ele o sistema
  // reconhece quem já nasceu pequena e para de transformar SÓ essas, sem tocar
  // nas 757 antigas, que continuam no caminho de hoje.
  if (!ehHeic(file)) {
    if (!/^image\//i.test(file.type ?? '')) return file;
    try {
      return await redimensionar(file, marcarNome(file.name));
    } catch {
      // Redimensionar é otimização, não requisito. Falhou, sobe o original:
      // foto grande é melhor que foto nenhuma.
      return file;
    }
  }

  const { default: heic2any } = await import('heic2any');
  const convertido = await heic2any({ blob: file, toType: 'image/jpeg', quality: QUALIDADE });
  // Com várias imagens dentro (Live Photo), devolve array.
  const blob = Array.isArray(convertido) ? convertido[0] : convertido;

  // Mesma marca do caminho JPEG: o HEIC convertido também sai em 2000px, então
  // ele também dispensa transformação depois.
  const nomeBase = marcarNome(file.name);

  try {
    return await redimensionar(blob, nomeBase);
  } catch {
    // Se o redimensionamento falhar, o JPEG convertido já resolve o problema
    // principal. Melhor uma foto grande do que nenhuma.
    //
    // SEM a marca: ela promete "já está em 2000px", e aqui o redimensionamento
    // foi justamente o que falhou. Marcar assim mesmo faria o sistema servir
    // uma foto de 4000px direto na miniatura — pior que o problema que a marca
    // existe pra resolver.
    const semMarca = nomeBase.replace(MARCA_REDUZIDA, '');
    return new File([blob], semMarca, { type: 'image/jpeg' });
  }
};
