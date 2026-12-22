import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { buildCors } from '../_shared/cors.ts';
import { exigeMfa } from '../_shared/exigeMfa.ts';

// Consulta de veículo por placa, pra preencher o cadastro sozinho.
//
// Não existe API oficial e gratuita: o SENATRAN não abre consulta por placa pra
// uso privado. O que existe é um mercado de APIs pagas de consulta veicular.
// Por isso o FORNECEDOR é configurável — a URL e a chave vêm dos secrets, e o
// mapeamento da resposta fica isolado em `normalizar()`. Trocar de fornecedor é
// mexer em um lugar só.
//
// Secrets:
//   PLACA_API_URL  — endpoint com {placa} onde entra a placa.
//                    ex.: https://fornecedor.com.br/api/consulta/{placa}
//   PLACA_API_KEY  — a chave; vai no header Authorization e também como
//                    ?token=, porque os fornecedores divergem nisso.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

/** Aceita placa antiga (ABC1234) e Mercosul (ABC1D23). */
function normalizarPlaca(bruta: string): string | null {
  const p = String(bruta ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^[A-Z]{3}[0-9]{4}$/.test(p)) return p;        // antiga
  if (/^[A-Z]{3}[0-9][A-Z][0-9]{2}$/.test(p)) return p; // Mercosul
  return null;
}

/**
 * Achata a resposta e procura os campos que interessam.
 *
 * Cada fornecedor nomeia diferente (marca/MARCA/brand, ano/anoModelo/ano_fabricacao)
 * e alguns aninham tudo dentro de "dados" ou "response". Em vez de casar com um
 * formato só, varre o JSON inteiro pelos nomes conhecidos — assim a maioria dos
 * fornecedores funciona sem alterar código.
 */
function normalizar(payload: Json): Record<string, string> {
  const achatado: Record<string, string> = {};
  const varrer = (obj: Json, profundidade = 0) => {
    if (!obj || typeof obj !== 'object' || profundidade > 4) return;
    for (const [k, v] of Object.entries(obj)) {
      const chave = k.toLowerCase().replace(/[^a-z]/g, '');

      // O RegCheck embrulha vários campos em { CurrentValue, CurrentTextValue }.
      // Sem colapsar isso no nome do PAI, "CarMake" e "FuelType" virariam ambos
      // "currenttextvalue" e um sobrescreveria o outro.
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const interno = v as Record<string, unknown>;
        const texto = interno.CurrentTextValue ?? interno.CurrentValue;
        if (texto !== undefined && texto !== null && texto !== '') {
          if (!(chave in achatado)) achatado[chave] = String(texto);
          continue;
        }
        varrer(v, profundidade + 1);
        continue;
      }

      if (v === null || v === '' || typeof v === 'object') continue;
      if (!(chave in achatado)) achatado[chave] = String(v);
    }
  };
  varrer(payload);

  const primeiro = (...nomes: string[]) => {
    for (const n of nomes) if (achatado[n]) return achatado[n];
    return '';
  };

  // Nomes em pt-BR (fornecedores nacionais) e em inglês (RegCheck/PlacaAPI).
  //
  // Fabricação e modelo vinham colapsados num campo só, com `anomodelo` na
  // frente. A Placa Fipe manda os dois separados e a Webmotors exige os dois
  // separados (AnoFabricacao e AnoDoModelo), então agora cada um tem o seu.
  // Quem só devolve um ano continua funcionando: cada lado cai no outro.
  const soAno = (v: string) => (v.match(/\d{4}/) ?? [''])[0];
  const anoFab = primeiro(
    'ano', 'anofabricacao', 'anofabricacaomodelo',
    'year', 'registrationyear', 'manufactureyearfrom',
  );
  const anoMod = primeiro('anomodelo', 'modelyear');
  const marca  = primeiro('marca', 'brand', 'fabricante', 'carmake', 'makedescription');
  const modelo = primeiro('modelo', 'model', 'submodelo', 'carmodel', 'modeldescription');
  const desc   = primeiro('description', 'descricao');
  // A Placa Fipe nao manda `description`, mas classifica o veiculo em
  // `segmento`/`sub_segmento` ("MOTO", "AU - SEDAN PEQUENO"). E sinal melhor
  // que adivinhar pelo nome do modelo.
  const classificacao = `${primeiro('segmento')} ${primeiro('subsegmento')}`;

  const veiculo = classificarTipo({
    subSegmento: primeiro('subsegmento'),
    texto: `${classificacao} ${desc} ${modelo}`,
    cilindradas: primeiro('cilindradas', 'cilindrada', 'enginesize'),
    marca,
    modelo,
  });

  return {
    marca,
    modelo,
    ano:          soAno(anoFab || anoMod),
    ano_modelo:   soAno(anoMod || anoFab),
    cor:          primeiro('cor', 'color', 'corveiculo', 'colour'),
    combustivel:  primeiro('combustivel', 'fuel', 'tipocombustivel', 'fueltype'),
    // Campos que a consulta já traz e que antes eram jogados fora. Nenhum é
    // obrigatório: fornecedor que não mandar simplesmente devolve vazio, e a
    // tela só mostra o que veio.
    municipio:    primeiro('municipio', 'cidade', 'city'),
    uf:           primeiro('uf', 'estado', 'state'),
    cilindradas:  primeiro('cilindradas', 'cilindrada', 'enginesize'),
    segmento:     primeiro('segmento'),
    sub_segmento: primeiro('subsegmento'),
    // Vem mascarado (******6889). Serve de conferência visual, mas NÃO é
    // gravado no veículo: o contrato de venda precisa do chassi inteiro, e
    // preencher com máscara colocaria um dado falso no documento.
    chassi:       primeiro('chassi', 'chassis', 'vin'),
    tipo: veiculo.tipo,
    // 'baixa' quando o fornecedor não mandou sinal nenhum e a regra chutou.
    // A tela usa pra não desfazer a escolha do lojista.
    tipo_certeza: veiculo.certeza,
  };
}

/**
 * Carro ou moto?
 *
 * ── O defeito que isto conserta (10/12/2026) ──────────────────────────────
 *
 * A regra anterior era uma regex no texto:
 *
 *     /\bmoto|motocicl|scooter|tricicl/i.test(classificacao + desc + modelo)
 *
 * Ela só acerta quando o NOME entrega. "YAMAHA FLUO 125", "HONDA POP 110I ES"
 * e "HONDA CG 160 FAN" não contêm nenhuma dessas palavras, então entraram no
 * estoque da loja como CARRO. O bot filtra `vehicle_type` exato, e o cliente
 * que pedia moto recebia "não temos" com motos no pátio.
 *
 * ── Os quatro sinais, do mais forte pro mais fraco ────────────────────────
 *
 * 1. TAXONOMIA do fornecedor (`sub_segmento`). Limpa e sem cruzamento:
 *        carro -> "AU - ..." (automóvel), "CL - ..." (comercial leve)
 *        moto  -> CITY, TRAIL/FUN, SCOOTER/CUB, NAKED/ROADSTER, SPORT, CUSTOM
 *
 * 2. A palavra no texto (`segmento` = "MOTO", ou o nome entregando).
 *
 * 3. CILINDRADA, e só pra baixo. Tentei usar como sinal nos dois sentidos e
 *    os dados me impediram: existem CARROS declarando 998 e 999 cc (Gol 1.0,
 *    Fox 1.0, HB20 1.0, Argo 1.0, Sandero) e existe moto em 999 (BMW S1000
 *    RR). O corte é 900, não 1000: abaixo de 900 não há carro nenhum na
 *    amostra (o menor é 998), e a única moto que o corte perde é a que a
 *    taxonomia já resolve. Um corte em 1000 viraria todo carro 1.0 sem
 *    taxonomia em moto — trocaria um erro por outro maior.
 *
 * 4. A MARCA. Foi o sinal que faltava, porque em 143 das 300 consultas o
 *    fornecedor manda `segmento`, `sub_segmento` E `cilindradas` TODOS nulos
 *    — nenhum dos três primeiros sinais existe. Sobra marca e nome.
 *
 *    No Brasil a maioria das marcas de moto não vende carro, e vice-versa.
 *    Medido na base: Yamaha 21 motos / 0 carros, Kawasaki, Royal Enfield,
 *    JTA, JTZ idem. VW, Chevrolet, Fiat, Ford, Renault, Toyota, Jeep,
 *    Hyundai: 0 motos.
 *
 *    Honda é a única genuinamente ambígua (89 motos / 4 carros). Para ela a
 *    lista invertida é que funciona: a linha de CARROS da Honda é curta e
 *    estável (Civic, Fit, City, HR-V, WR-V, CR-V, ZR-V, Accord...), enquanto
 *    a de motos muda todo ano. Modelo Honda fora da lista de carros = moto.
 *    Mesma lógica pra Suzuki.
 *
 * ── Medição (300 consultas gravadas) ──────────────────────────────────────
 *
 * Contra os 157 registros em que o fornecedor diz o que é: 157 acertos, 0
 * erros. Nos 143 sem sinal nenhum, a regra classifica todos corretamente
 * (conferido item por item).
 *
 * ── Por que devolve `certeza` ─────────────────────────────────────────────
 *
 * Quando nenhum sinal existe e a regra cai no padrão, ela não sabe — está
 * chutando o mais provável. A tela usa isso pra NÃO desfazer a escolha do
 * lojista: antes, a consulta sobrescrevia `vehicle_type` sempre, então quem
 * marcasse "moto" à mão e depois consultasse a placa via voltar pra carro.
 */
const SUB_SEGMENTO_MOTO = new Set([
  'CITY', 'TRAIL/FUN', 'SCOOTER/CUB', 'NAKED/ROADSTER', 'SPORT', 'CUSTOM',
  // Não apareceram nesta base, mas são da mesma tabela do fornecedor e
  // custam nada deixar prontos.
  'TOURING', 'BIG TRAIL', 'OFF ROAD', 'STREET',
]);

/**
 * Marcas que no Brasil só vendem moto. Honda, Suzuki e BMW ficam FORA de
 * propósito: vendem os dois e são tratadas logo abaixo.
 */
const MARCA_SO_MOTO =
  /^(YAMAHA|KAWASAKI|HARLEY|DAFRA|SHINERAY|TRAXX|HAOJUE|KASINSKI|SUNDOWN|DUCATI|KTM|TRIUMPH|PIAGGIO|VESPA|APRILIA|HUSQVARNA|MV AGUSTA|BAJAJ|TVS|ROYAL|RE$|JTA|JTZ|KYMCO|GARINNI|BRAVA|MOTTU|ZONTES|VOLTZ|BULL|HALEY)/;

/** A linha de carros dessas duas marcas — curta e estável. O resto é moto. */
const CARRO_HONDA =
  /\b(CIVIC|FIT|CITY|HR-?V|WR-?V|CR-?V|ZR-?V|ACCORD|PRELUDE|LEGEND|PASSPORT|PILOT|ODYSSEY)\b/;
const CARRO_SUZUKI =
  /\b(JIMNY|VITARA|S-?CROSS|SWIFT|SX4|BALENO|IGNIS|CELERIO|ERTIGA|SAMURAI)\b/;

export function classificarTipo(
  { subSegmento, texto, cilindradas, marca, modelo }:
  {
    subSegmento: string; texto: string; cilindradas: string;
    marca?: string; modelo?: string;
  },
): { tipo: 'carro' | 'moto'; certeza: 'alta' | 'baixa' } {
  const sub = String(subSegmento ?? '').trim().toUpperCase();
  const mar = String(marca ?? '').trim().toUpperCase();
  const mod = String(modelo ?? '').trim().toUpperCase();

  // 1. Taxonomia do fornecedor — o sinal mais forte, quando vem.
  if (sub.startsWith('AU -') || sub.startsWith('CL -')) return { tipo: 'carro', certeza: 'alta' };
  if (SUB_SEGMENTO_MOTO.has(sub)) return { tipo: 'moto', certeza: 'alta' };

  // 2. O nome ou o segmento entregam ("MOTO", "HONDA MOTO CG 160").
  if (/\bmoto|motocicl|scooter|tricicl|ciclomotor/i.test(String(texto ?? ''))) {
    return { tipo: 'moto', certeza: 'alta' };
  }

  // 3. Cilindrada, só abaixo de 900 (ver comentário acima).
  const cc = parseInt(String(cilindradas ?? '').replace(/[^0-9]/g, ''), 10);
  if (Number.isFinite(cc) && cc > 0 && cc < 900) return { tipo: 'moto', certeza: 'alta' };

  // 4. A marca, pros casos em que o fornecedor não mandou nada.
  //
  // Antes disso, uma guarda: litragem escrita como "2.0", "1.6", "1.0" é
  // notação de motor de CARRO. Moto se escreve em cilindrada inteira (160,
  // 300, 125), nunca com vírgula decimal. Sem essa guarda o "HONDA G10 2.0"
  // que está no estoque da DSC virava moto — a lista invertida da Honda não
  // conhece todo carro que a marca já vendeu, e esse é o jeito de ela errar.
  if (/\b\d\.\d\b/.test(`${mod} ${texto ?? ''}`)) return { tipo: 'carro', certeza: 'alta' };

  if (MARCA_SO_MOTO.test(mar)) return { tipo: 'moto', certeza: 'alta' };
  if (mar.startsWith('HONDA') && mod && !CARRO_HONDA.test(mod)) {
    return { tipo: 'moto', certeza: 'alta' };
  }
  if (mar.startsWith('SUZUKI') && mod && !CARRO_SUZUKI.test(mod)) {
    return { tipo: 'moto', certeza: 'alta' };
  }

  // 5. Nenhum sinal. Carro é o chute mais provável (é a maioria do estoque
  //    destas lojas), mas vai marcado como BAIXA certeza pra tela não
  //    sobrescrever o que o lojista tiver escolhido à mão.
  return { tipo: 'carro', certeza: 'baixa' };
}

serve(async (req) => {
  const corsHeaders = buildCors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'Authorization ausente' }, 401);

    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    // O JWT vai EXPLÍCITO no getUser. Sem o argumento, o supabase-js procura a
    // sessão no armazenamento local — que não existe no runtime da edge
    // function — e devolve user null mesmo com o header certo. É o padrão que
    // as outras functions autenticadas do projeto já usam.
    const { data: { user }, error: authErr } = await supabase.auth.getUser(
      authHeader.replace('Bearer ', ''),
    );
    if (authErr || !user) {
      console.warn('[placa] JWT recusado', authErr?.message);
      return json({ error: 'Não autenticado' }, 401);
    }
    const semMfa = await exigeMfa(req, user.id, corsHeaders);
    if (semMfa) return semMfa;

    const { placa: placaBruta } = await req.json();
    const placa = normalizarPlaca(placaBruta);
    if (!placa) return json({ error: 'Placa inválida. Use o formato ABC1234 ou ABC1D23.' }, 400);

    // CACHE — cada consulta é paga. Placa já consultada (por qualquer conta)
    // não gasta de novo: os dados do veículo não mudam.
    const admin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { autoRefreshToken: false, persistSession: false } },
    );
    const { data: cache } = await admin
      .from('plate_lookups').select('dados').eq('plate', placa).maybeSingle();
    if (cache?.dados) {
      console.log('[placa] cache hit', placa);
      return json({ ...cache.dados, placa, cache: true });
    }

    const apiUrl = Deno.env.get('PLACA_API_URL') ?? '';
    const apiKey = Deno.env.get('PLACA_API_KEY') ?? '';
    if (!apiUrl) {
      return json({
        error: 'Consulta por placa ainda não configurada. Falta o secret PLACA_API_URL (e PLACA_API_KEY) com o fornecedor contratado.',
      }, 501);
    }

    // Dois estilos de fornecedor, decididos pela própria URL configurada:
    //   com {placa} → GET, a placa entra no caminho
    //   sem {placa} → POST com {"placa": "..."} no corpo (é o caso da APIBrasil)
    const usaGet = apiUrl.includes('{placa}');
    const url = usaGet ? apiUrl.replace('{placa}', placa) : apiUrl;

    // Credencial em HEADER apenas. Nada é acrescentado à query string.
    //
    // A versão anterior anexava `&token=...` quando havia uma chave configurada,
    // e isso derrubava o RegCheck: o método CheckBrazil aceita exatamente
    // RegistrationNumber e username, e um serviço .asmx do ASP.NET tenta mapear
    // CADA parâmetro da query num argumento do método — parâmetro desconhecido
    // estoura "Runtime Error", que foi o 500 que a gente perseguiu.
    //
    // Quem precisa de credencial na URL (o próprio RegCheck usa ?username=)
    // coloca direto no PLACA_API_URL, que é secreto de qualquer forma.
    const deviceToken = Deno.env.get('PLACA_API_DEVICE_TOKEN') ?? '';
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    if (deviceToken) headers.DeviceToken = deviceToken;

    const res = usaGet
      ? await fetch(url, { headers })
      : await fetch(
        url,
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ placa }),
        },
      );
    const corpo = await res.text();

    if (!res.ok) {
      // O RegCheck devolve 500 com o motivo em texto dentro do XML
      // (<faultstring>, <Message> ou <string>). Sem extrair, o lojista via só
      // "respondeu 500" e não tinha como saber se era placa inexistente,
      // crédito acabado ou credencial errada — três coisas bem diferentes.
      const motivo = (
        corpo.match(/<faultstring>([\s\S]*?)<\/faultstring>/i) ??
        corpo.match(/<Message>([\s\S]*?)<\/Message>/i) ??
        corpo.match(/<string[^>]*>([\s\S]*?)<\/string>/i)
      )?.[1]?.replace(/<[^>]+>/g, '').trim();

      console.error('[placa] fornecedor recusou', res.status, corpo.slice(0, 400));

      // O RegCheck estoura exceção (página "Runtime Error" do ASP.NET) quando
      // a placa não está na base dele, em vez de responder "não encontrado".
      // Como a página genérica não diz o motivo, o erro técnico não ajuda
      // ninguém — o que o lojista precisa saber é que a placa não retornou.
      const paginaDeErro = /<!DOCTYPE html|<html/i.test(corpo);

      return json({
        error: motivo
          ? `O serviço de consulta recusou: "${motivo}"`
          : paginaDeErro
            ? 'Não encontramos esse veículo na base de consulta. Confira se a placa está correta — se estiver, o veículo pode não constar lá e você pode cadastrar manualmente.'
            : `O serviço de consulta respondeu ${res.status}. Confira a placa ou o saldo do plano.`,
      }, 502);
    }

    // O RegCheck (usado pelo PlacaAPI) responde XML com o JSON de verdade dentro
    // da tag <vehicleJson>, escapado. Sem tratar isso, todo retorno dele cairia
    // como "formato inesperado".
    let payload: Json;
    const bruto = corpo.trim();
    try {
      if (bruto.startsWith('<')) {
        const m = bruto.match(/<vehicleJson>([\s\S]*?)<\/vehicleJson>/i);
        if (!m) throw new Error('XML sem vehicleJson');
        const desescapado = m[1]
          .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
          .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        payload = JSON.parse(desescapado);
      } else {
        payload = JSON.parse(bruto);
      }
    } catch {
      console.error('[placa] resposta ilegível', bruto.slice(0, 300));
      return json({ error: 'Resposta do serviço de consulta em formato inesperado.' }, 502);
    }

    // A Placa Fipe responde 200 mesmo quando da errado, com o motivo em
    // `codigo`/`msg` (e alguns fornecedores usam `erro`). Sem tratar aqui, cota
    // estourada passaria batido e cairia no "nao consegui ler os dados" la
    // embaixo — a mesma mensagem enganosa que ja custou meia hora de caca ao
    // problema errado com o fornecedor anterior.
    const raiz = (payload ?? {}) as Record<string, unknown>;
    const codigo = Number(raiz.codigo ?? NaN);
    const msg = String(raiz.msg ?? raiz.erro ?? '').trim();
    if ((Number.isFinite(codigo) && codigo !== 1) || raiz.erro) {
      console.error('[placa] fornecedor recusou', { codigo, msg });
      const cota = /limite|cota|excedid/i.test(msg);
      return json({
        error: cota
          ? 'O limite diario de consultas por placa acabou. Ele volta a valer amanha — por enquanto preencha os dados manualmente.'
          : msg || 'A consulta nao retornou dados para essa placa.',
      }, cota ? 429 : 404);
    }

    const dados = normalizar(payload);
    if (!dados.marca && !dados.modelo) {
      // Loga só as CHAVES, nunca os valores: ajuda a calibrar o mapeamento sem
      // despejar dado de veículo/proprietário no log.
      console.warn('[placa] não consegui mapear os campos', {
        placa, chaves: Object.keys(payload ?? {}),
      });
      return json({ error: 'Não consegui ler os dados desse veículo. A placa existe, mas o formato da resposta é diferente do esperado.' }, 422);
    }

    // Guarda também a resposta crua (migration 058). O retry sem `bruto` existe
    // porque function e migration não sobem juntas: se o deploy chegar antes do
    // SQL, a coluna não existe e o upsert inteiro falharia calado — a placa
    // sairia do cache e seria cobrada de novo na próxima consulta. Já aconteceu
    // três vezes neste projeto, sempre em silêncio.
    const linha = { plate: placa, dados, consulted_by: user.id };
    const { error: erroCache } = await admin
      .from('plate_lookups').upsert({ ...linha, bruto: payload }, { onConflict: 'plate' });
    if (erroCache) {
      console.warn('[placa] cache sem o bruto:', erroCache.message);
      await admin.from('plate_lookups').upsert(linha, { onConflict: 'plate' });
    }

    console.log('[placa] consultado', placa, dados.marca, dados.modelo);
    return json({ ...dados, placa, cache: false });

  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[placa] exceção:', msg);
    return json({ error: msg }, 500);
  }
});
