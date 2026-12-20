// Regras da ficha de financiamento — puras, sem banco e sem Deno, pra poder
// testar com `node --experimental-strip-types` (ver fichaFinanciamento.test.ts).
//
// Tudo aqui existe por um motivo só: a ficha vai pra análise de crédito de
// uma pessoa real nos portais dos bancos. Dado errado tem que ser pego na
// conversa, enquanto o cliente ainda está ali pra corrigir — não quando o
// vendedor já está com o portal aberto.

// ── CPF ─────────────────────────────────────────────────────────────────────

export function soDigitos(v: unknown): string {
  return String(v ?? '').replace(/\D/g, '');
}

// Dígito verificador. Um número digitado errado quase sempre quebra o DV, e é
// a única conferência que dá pra fazer sem consultar a Receita.
export function cpfValido(v: unknown): boolean {
  const c = soDigitos(v);
  if (c.length !== 11) return false;
  if (/^(\d)\1{10}$/.test(c)) return false; // 111.111.111-11 passa no DV e não existe

  const dv = (base: string, pesoInicial: number) => {
    let soma = 0;
    for (let i = 0; i < base.length; i++) soma += Number(base[i]) * (pesoInicial - i);
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
  };
  return dv(c.slice(0, 9), 10) === Number(c[9]) && dv(c.slice(0, 10), 11) === Number(c[10]);
}

export function mascararCpf(v: unknown): string {
  const c = soDigitos(v);
  if (c.length !== 11) return '***';
  return `***.${c.slice(3, 6)}.${c.slice(6, 9)}-**`;
}

// ── Data de nascimento ──────────────────────────────────────────────────────

// Aceita o que um brasileiro escreve: 12/03/1990, 12-03-1990, 12.03.1990,
// 12031990 e também ISO (1990-03-12). Devolve 'YYYY-MM-DD' ou null.
export function parseDataNascimento(v: unknown): string | null {
  const s = String(v ?? '').trim();
  let d: number, m: number, a: number;

  let r = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (r) { a = +r[1]; m = +r[2]; d = +r[3]; }
  else if ((r = s.match(/^(\d{1,2})[\/.\-\s](\d{1,2})[\/.\-\s](\d{2}|\d{4})$/))) {
    d = +r[1]; m = +r[2]; a = +r[3];
    // Ano com 2 dígitos: "90" é 1990. Quem tem menos de 18 anos não financia,
    // então nunca é 20xx além do ano atual menos 18.
    if (r[3].length === 2) a += a > (new Date().getFullYear() % 100) ? 1900 : 2000;
  }
  else if ((r = s.match(/^(\d{2})(\d{2})(\d{4})$/))) { d = +r[1]; m = +r[2]; a = +r[3]; }
  else return null;

  const dt = new Date(Date.UTC(a, m - 1, d));
  // 31/02 vira 03/03 no Date — a volta precisa bater pra data existir.
  if (dt.getUTCFullYear() !== a || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(a).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function idadeEm(isoNascimento: string, hoje: Date = new Date()): number {
  const [a, m, d] = isoNascimento.split('-').map(Number);
  let idade = hoje.getFullYear() - a;
  const antesDoAniversario = hoje.getMonth() + 1 < m || (hoje.getMonth() + 1 === m && hoje.getDate() < d);
  if (antesDoAniversario) idade--;
  return idade;
}

// ── E-mail ──────────────────────────────────────────────────────────────────

export function normalizarEmail(v: unknown): string | null {
  const e = String(v ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(e) ? e : null;
}

// ── UF ──────────────────────────────────────────────────────────────────────

const UFS = new Set([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO',
]);

export function normalizarUf(v: unknown): string | null {
  const u = String(v ?? '').trim().toUpperCase();
  return UFS.has(u) ? u : null;
}

// ── Prazos ──────────────────────────────────────────────────────────────────

// Até 12 prazos diferentes, cada um de 1 a 84 meses (84 é o teto dos bancos para veículo).
export function normalizarPrazos(v: unknown): number[] {
  const lista = Array.isArray(v) ? v : [v];
  const ok = lista
    .map((x) => Math.round(Number(x)))
    .filter((n) => Number.isFinite(n) && n >= 1 && n <= 84);
  return [...new Set(ok)].sort((a, b) => a - b).slice(0, 12);
}

// Quando o cliente não sabe o prazo. Os três mais comuns em seminovo.
export const PRAZOS_PADRAO = [36, 48, 60];

// ── Sexo pelo primeiro nome ─────────────────────────────────────────────────
//
// O banco exige, a loja não quer perguntar. O palpite só sai quando o nome é
// claro; nome que serve pros dois, ou que a regra não conhece, volta null e o
// vendedor marca no painel. Errar aqui manda pro banco um dado que não bate
// com o CPF — então, na dúvida, null.

const UNISSEX = new Set([
  'darci', 'darcy', 'juraci', 'jurandi', 'alex', 'jean', 'ariel', 'andrea', 'valdeci', 'aldeci',
  'elis', 'ivani', 'ivanir', 'eli', 'cris', 'chris', 'sasha', 'sacha', 'kim', 'yuri', 'akira',
  'adair', 'adail', 'deni', 'dani', 'gabi', 'juli', 'edi', 'edy', 'jaci', 'araci', 'iraci',
  'nadir', 'osmar', 'ilmar', 'aldair', 'sidnei', 'sidney', 'valdir', 'dorian', 'noa', 'noah',
  'ruan', 'ryan', 'eloi', 'josi', 'ju', 'lu', 'nic', 'nicky', 'charlie', 'jamie', 'jordan',
]);

// Homens com nome terminado em "a" (a regra geral diria feminino).
const MASCULINO_EM_A = new Set([
  'luca', 'joshua', 'jonata', 'jonatha', 'josua', 'isaia', 'mustafa', 'nikita', 'garcia',
  'battista', 'batista', 'jeova', 'elisha', 'zaca', 'barnabe',
]);

// Mulheres com nome terminado em "o" (a regra geral diria masculino).
const FEMININO_EM_O = new Set(['socorro', 'consuelo', 'rosario', 'amparo', 'rocio']);

const MASCULINOS = new Set([
  'gabriel', 'rafael', 'miguel', 'daniel', 'samuel', 'manoel', 'manuel', 'emanuel', 'ezequiel',
  'natanael', 'israel', 'joel', 'abel', 'nathan', 'natan', 'davi', 'david', 'felipe', 'filipe',
  'luiz', 'luis', 'carlos', 'jose', 'andre', 'henrique', 'vinicius', 'igor', 'vitor', 'victor',
  'artur', 'arthur', 'heitor', 'enzo', 'jorge', 'wellington', 'washington', 'cleiton', 'kleber',
  'cleber', 'gilmar', 'edmar', 'valmir', 'vilmar', 'wagner', 'jefferson', 'anderson', 'emerson',
  'everton', 'edson', 'nelson', 'wilson', 'robson', 'gerson', 'alisson', 'jackson', 'erick',
  'eric', 'patrick', 'kevin', 'john', 'jonas', 'elias', 'lucas', 'matheus', 'mateus', 'marcos',
  'thomas', 'tomas', 'nicolas', 'nicholas', 'douglas', 'moises', 'ismael', 'saulo', 'cesar',
  'oscar', 'renan', 'ivan', 'juan', 'allan', 'alan', 'adriel', 'uriel', 'muriel', 'benjamin',
  'raul', 'paulo', 'pedro', 'joao', 'caique', 'kaique', 'luan', 'vagner', 'flavio', 'fabio',
  'otavio', 'marcio', 'sergio', 'rogerio', 'claudio', 'antonio', 'leonel', 'noel', 'reinaldo',
  'ronaldo', 'ricardo', 'eduardo', 'leonardo', 'bernardo', 'alexandre', 'guilherme', 'wesley',
  'denis', 'dennis', 'luciano', 'josue', 'ruy', 'rui', 'ary', 'mauricio', 'murilo', 'diogo',
  'hugo', 'yago', 'iago', 'tiago', 'thiago', 'diego', 'rodrigo', 'gustavo', 'rubens', 'ramon',
  'messias', 'tobias', 'ulisses', 'aquiles', 'osvaldo', 'adilson', 'ailton', 'airton', 'milton',
  'nilton', 'hamilton', 'gilson', 'nilson', 'edilson', 'denilson', 'jailson', 'wilian', 'willian',
  'william', 'valter', 'walter', 'peter', 'fernando', 'kaue', 'caue', 'ian', 'cauan', 'kauan',
]);

const FEMININOS = new Set([
  'isabel', 'raquel', 'maribel', 'ester', 'esther', 'beatriz', 'ingrid', 'thais', 'tais', 'lais',
  'carmen', 'lourdes', 'mirian', 'miriam', 'miryam', 'ruth', 'rute', 'liz', 'alice', 'iris',
  'ines', 'mercedes', 'dolores', 'leonor', 'nair', 'lucimar', 'rosimar', 'deise', 'neusa',
  'cleide', 'aline', 'simone', 'ivone', 'yvone', 'noemi', 'noemia', 'janete', 'ivete', 'elisete',
  'sueli', 'suely', 'neli', 'nely', 'keli', 'kely', 'kelly', 'shirley', 'sirlei', 'marli',
  'marly', 'vanderleia', 'denise', 'gisele', 'giselle', 'michele', 'michelle', 'daniele',
  'danielle', 'gabriele', 'gabrielle', 'raiane', 'jaqueline', 'jacqueline', 'caroline', 'carolaine',
  'yasmin', 'jasmin', 'evelin', 'evelyn', 'kethelin', 'ketlen', 'emily', 'emilly', 'mel',
  'sarah', 'hannah', 'rebeca', 'rachel', 'iasmin', 'ires', 'nilce', 'dulce', 'clarice', 'eunice',
  'berenice', 'beatrice', 'joice', 'joyce', 'gleice', 'kesia', 'judite', 'edite', 'iracema',
  'vitoria', 'gloria', 'cecilia', 'helen', 'ellen', 'karen', 'kauane', 'cauane',
]);

function semAcento(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

export function sexoPeloNome(nomeCompleto: unknown): 'male' | 'female' | null {
  const primeiro = semAcento(String(nomeCompleto ?? '').trim().split(/\s+/)[0] ?? '').toLowerCase()
    .replace(/[^a-z]/g, '');
  if (primeiro.length < 2) return null;
  if (UNISSEX.has(primeiro)) return null;
  if (MASCULINOS.has(primeiro)) return 'male';
  if (FEMININOS.has(primeiro)) return 'female';
  if (MASCULINO_EM_A.has(primeiro)) return 'male';
  if (FEMININO_EM_O.has(primeiro)) return 'female';

  if (primeiro.endsWith('a')) return 'female';
  if (primeiro.endsWith('o')) return 'male';
  // Terminações femininas comuns no Brasil: Viviane, Josiane, Cristine,
  // Adriele, Daniely, Sarah. Nenhum nome masculino frequente termina assim.
  if (/(ane|ine|iele|ele|elle|ely|elly|ise|ice|ete|ette|ah)$/.test(primeiro)) return 'female';
  // Masculinas: Anderson, Wellington, Matheus, Marcos, Igor, Artur, Gabriel.
  if (/(son|ton|us|os|or|ur|iel|ael|uel)$/.test(primeiro)) return 'male';
  return null;
}

// ── Completude ──────────────────────────────────────────────────────────────

export type FichaDados = {
  nome_completo?: string | null;
  cpf?: string | null;
  data_nascimento?: string | null;
  email?: string | null;
  cidade?: string | null;
  uf?: string | null;
  tem_cnh?: boolean | null;
  valor_entrada?: number | null;
  prazos?: number[] | null;
};

// O que o CLIENTE ainda precisa informar. Carro e sexo ficam fora de
// propósito: o primeiro pode ser escolhido pelo vendedor, o segundo é dele.
export function camposFaltando(f: FichaDados): string[] {
  const falta: string[] = [];
  if (!f.nome_completo || String(f.nome_completo).trim().split(/\s+/).length < 2) falta.push('nome_completo');
  if (!f.cpf) falta.push('cpf');
  if (!f.data_nascimento) falta.push('data_nascimento');
  if (!f.email) falta.push('email');
  if (!f.cidade || !f.uf) falta.push('cidade_uf');
  if (f.tem_cnh === null || f.tem_cnh === undefined) falta.push('tem_cnh');
  if (f.valor_entrada === null || f.valor_entrada === undefined) falta.push('valor_entrada');
  if (!f.prazos || f.prazos.length === 0) falta.push('prazos');
  return falta;
}

// ── O mini-formulário ───────────────────────────────────────────────────────
//
// Pedido da loja em 20/12: a ficha ia em quatro rodadas de duas perguntas, e
// a conversa ficava maçante — o cliente desistia no meio. Agora vai tudo numa
// mensagem só, num formato que ele copia, preenche e devolve.
//
// O texto sai daqui, pronto, e não do modelo: assim todo cliente recebe os
// mesmos campos na mesma ordem, e nenhum some porque o modelo resumiu.
// Os rótulos casam com camposFaltando — campo novo lá precisa de linha aqui.
const LINHAS_FORMULARIO: Record<string, string> = {
  nome_completo:   'Nome completo:',
  cpf:             'CPF:',
  data_nascimento: 'Data de nascimento:',
  email:           'E-mail:',
  cidade_uf:       'Cidade/UF:',
  tem_cnh:         'Tem CNH? (sim/não):',
  valor_entrada:   'Entrada em R$ (0 se não tiver):',
  prazos:          'Prazo (36, 48 ou 60x):',
};

/** A mensagem com os campos que faltam, pronta pra mandar ao cliente.
 *  `primeira` = a ficha está começando agora (abre com a explicação). */
export function montarFormulario(faltando: string[], primeira: boolean): string {
  const linhas = faltando.map((f) => LINHAS_FORMULARIO[f]).filter(Boolean);
  if (!linhas.length) return '';
  const abertura = primeira
    ? 'Pra adiantar sua ficha de financiamento, me manda tudo numa mensagem só — é só copiar, preencher e enviar 👇'
    : 'Só falta isso aqui pra fechar sua ficha 👇';
  return `${abertura}\n\n${linhas.join('\n')}`;
}

// ── Autorização ─────────────────────────────────────────────────────────────

export const TEXTO_AUTORIZACAO =
  'Pra simular seu financiamento, a loja vai enviar seus dados (nome, CPF, data de nascimento e contato) '
  + 'para os bancos parceiros, só para essa simulação. Você autoriza? Responde SIM pra continuar.';

// A pergunta tem que ter sido FEITA antes do "sim" valer. Confere a última
// mensagem do assistente: precisa falar em autorizar e em bancos. Um "sim" que
// respondia outra pergunta ("quer ver fotos?") não pode virar autorização.
export function perguntaDeAutorizacaoFeita(ultimaDoBot: unknown): boolean {
  const t = semAcento(String(ultimaDoBot ?? '')).toLowerCase();
  return /autoriz/.test(t) && /banco/.test(t);
}

// ── Carro pela descrição ────────────────────────────────────────────────────
//
// "Chevrolet Onix 1.0 LS 2014" → o carro do estoque. Só devolve quando há UM
// candidato: com dois Onix 2014 no pátio, chutar um é pior que deixar o
// vendedor escolher. Todas as palavras da descrição (menos o ano) precisam
// estar no nome do carro, e o ano, se veio, precisa bater.

type CarroEstoque = {
  id: string; price: number | null; brand?: string | null; model?: string | null;
  version?: string | null; year?: number | null; model_year?: number | null;
};

const PALAVRAS_VAZIAS = new Set(['o', 'a', 'de', 'do', 'da', 'carro', 'ano', 'modelo', 'versao', 'cor']);

export function acharCarroPelaDescricao<T extends CarroEstoque>(descricao: string, estoque: T[]): T | null {
  const norm = (s: unknown) => semAcento(String(s ?? '')).toLowerCase();
  const tokens = norm(descricao).split(/[^a-z0-9.]+/).filter((t) => t && !PALAVRAS_VAZIAS.has(t));
  const anos = tokens.filter((t) => /^(19|20)\d{2}$/.test(t)).map(Number);
  const palavras = tokens.filter((t) => !/^(19|20)\d{2}$/.test(t));
  if (!palavras.length) return null;

  const candidatos = estoque.filter((c) => {
    const nome = ` ${norm(`${c.brand} ${c.model} ${c.version ?? ''}`)} `;
    if (!palavras.every((p) => nome.includes(p))) return false;
    if (anos.length && !anos.some((a) => a === c.year || a === c.model_year)) return false;
    return true;
  });
  return candidatos.length === 1 ? candidatos[0] : null;
}
