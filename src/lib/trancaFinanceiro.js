// As decisões da tranca do financeiro que dá para testar sem navegador.
//
// Quem fecha de verdade é o banco (migrations 140 e 141). Aqui só se decide o
// que a tela mostra, quando os valores saem da memória e o que vai na gravação.

const MINUTO = 60_000;
const PRAZO_MS = 30 * MINUTO;
const RENOVAR_APOS_MS = 5 * MINUTO;
const BLOQUEIO_MAX_MIN = 15;

// Texto, nunca número: "012345" perderia o zero.
export const limparSenha = (texto) => String(texto ?? '').replace(/\D/g, '').slice(0, 6);

export const SEM_CONEXAO = 'Sem conexão. Tente de novo.';

// Sem resposta do banco a senha não foi conferida: não precisa digitar outra vez.
export const mantemSenha = (mensagem) => mensagem === SEM_CONEXAO;

export const conferirSenhasNovas = (nova, repetida) => (
  nova === repetida ? null : 'As senhas novas não são iguais.'
);

export function mensagemDaTentativa(resposta, agora) {
  if (!resposta) return SEM_CONEXAO;
  if (resposta.motivo === 'nova_invalida') return 'Escolha outra senha. Essa é fácil de adivinhar.';
  if (resposta.bloqueado_ate) {
    // O teto segura o computador com relógio atrasado, que contaria horas.
    const falta = Math.ceil((new Date(resposta.bloqueado_ate) - agora) / MINUTO);
    const min = Math.min(Math.max(falta, 1), BLOQUEIO_MAX_MIN);
    return `Muitas tentativas. Tente de novo em ${min} ${min === 1 ? 'minuto' : 'minutos'}.`;
  }
  if (resposta.restam == null) return 'Senha errada.';
  return `Senha errada. Você ainda pode tentar ${resposta.restam} ${resposta.restam === 1 ? 'vez' : 'vezes'}.`;
}

export const expirou = (expiraEm, agora) => !expiraEm || new Date(expiraEm) <= agora;

export const deveRenovar = (ultimaRenovacaoMs, agoraMs) => agoraMs - ultimaRenovacaoMs >= RENOVAR_APOS_MS;

// O relógio do computador da loja pode estar errado, então a hora do servidor
// não é comparada direto: fica presa entre 1 e 30 minutos a partir de agora.
export function limiteLocal(expiraEm, agora) {
  const falta = expiraEm ? new Date(expiraEm) - agora : PRAZO_MS;
  return new Date(agora.getTime() + Math.min(Math.max(falta, MINUTO), PRAZO_MS));
}

// Quem recarrega a página faltando pouco precisa renovar no primeiro uso, e não
// só daqui a 5 minutos.
export const ultimaRenovacaoDe = (limite) => limite.getTime() - PRAZO_MS;

export function comCusto(carro, custos) {
  const custo = custos?.[carro.id];
  if (!custo) return carro;
  return { ...carro, purchase_price: custo.valor, purchase_notes: custo.observacoes };
}

export const temCusto = (carro) => carro?.purchase_price != null || carro?.purchase_notes != null;

// Tira os campos em vez de zerar: ausente, a gravação não toca no que está guardado.
export function semCusto(carro) {
  if (!carro) return carro;
  const resto = { ...carro };
  delete resto.purchase_price;
  delete resto.purchase_notes;
  return resto;
}

// Trancado o valor não vem, então `custo_informado` é o que diz que já existe.
export const pedeCustoNaVenda = (carro) => !carro?.custo_informado && !(Number(carro?.purchase_price) > 0);

// Relatório pedido com a área trancada: o banco ainda pode estar aberto (o
// trancar vai depois da tela, ou não chegou), então os valores saem aqui também.
export const desempenhoSemCusto = (linha) => ({ ...linha, purchase_price: null, margem: null });

// Por que o lucro não aparece agora; vazio quando pode aparecer. Sem saber se a
// loja tem senha (carregando, ou a leitura falhou), não manda abrir o Financeiro.
export const notaSemLucro = (tranca) => {
  if (!tranca.trancado) return '';
  return tranca.temSenha ? 'só com o Financeiro aberto' : 'ainda não carregou';
};

// Para o banco, zero ou menos é "apague", então vale como o campo vazio.
// `aberto` só pode ser verdadeiro quando quem salva viu o valor guardado.
export function custoParaGravar(valor, aberto) {
  if (valor === undefined || valor === null) return null;
  const numero = Number(valor); // Number('') é 0
  if (!Number.isFinite(numero)) return null;
  if (numero <= 0) return aberto ? 0 : null;
  return numero;
}

// O que vai no update do carro. Só o campo vazio ('') ou zerado de um valor que
// foi carregado apaga; null é campo que ninguém mexeu, e custo não carregado nunca
// é apagado por uma edição comum.
export function camposDeCusto(dados, guardado, areaAberta) {
  const campos = {};
  if (dados.purchase_price !== undefined) {
    campos.purchase_price = custoParaGravar(dados.purchase_price, areaAberta && guardado?.valor != null);
  }
  if (dados.purchase_notes !== undefined) {
    const apagou = dados.purchase_notes === '' && areaAberta && Boolean(guardado?.observacoes);
    campos.purchase_notes = dados.purchase_notes || (apagou ? '' : null);
  }
  return campos;
}

// ── A ficha do carro na edição ──────────────────────────────────────────────
//
// "A pessoa viu o que está guardado" é anotado pelo formulário, nunca deduzido
// da tela estar trancada: quem decide somar ou trocar é o banco, e os dois podem
// discordar (leitura do estado que falhou, trancar que não chegou).

export const viuOCusto = (trancado, guardado) => !trancado && Boolean(guardado);

// O custo chegou com o formulário já aberto: só preenche o que ninguém mexeu.
export const deveCompletarCusto = ({ visto, mexeu, trancado, guardado }) => (
  !visto && !mexeu && viuOCusto(trancado, guardado)
);

// Os campos de custo que vão no update de quem viu. A observação igual à guardada
// não vai: com o banco trancado sem a tela saber, ela seria somada outra vez.
export function edicaoVista(dados, guardado, areaAberta) {
  const campos = camposDeCusto(dados, guardado, areaAberta);
  if (guardado?.observacoes && dados.purchase_notes === guardado.observacoes) delete campos.purchase_notes;
  return campos;
}

export const digitouCusto = (dados) => Boolean(dados.purchase_notes) || Number(dados.purchase_price) > 0;

// Os de quem não viu. Nunca apaga. `linha` é o que o banco deixou ler agora: se
// veio, ele está aberto e trocaria a observação, então ela vai junto da antiga, e
// o custo guardado não é trocado. Sem linha, vai o digitado.
export function edicaoSemVer(dados, linha) {
  const campos = {};
  if (Number(dados.purchase_price) > 0 && linha?.valor == null) campos.purchase_price = Number(dados.purchase_price);
  if (dados.purchase_notes) {
    campos.purchase_notes = linha?.observacoes ? `${linha.observacoes}\n${dados.purchase_notes}` : dados.purchase_notes;
  }
  return campos;
}

// ── Estado da tranca ────────────────────────────────────────────────────────

export const ESTADO_INICIAL = Object.freeze({
  carregando: true, erro: false, temSenha: false, aberto: false, expiraEm: null, fechouSozinho: false,
});

// Resposta de `financeiro_estado`. Loja sem senha vem com aberto = true.
export function estadoDaResposta(resposta, agora) {
  const temSenha = Boolean(resposta?.tem_senha);
  const aberto = Boolean(resposta?.aberto);
  return {
    ...ESTADO_INICIAL,
    carregando: false,
    temSenha,
    aberto,
    expiraEm: temSenha && aberto ? limiteLocal(resposta.expira_em, agora) : null,
  };
}

// PGRST202: a função não existe, ou seja, o banco ainda não tem a 140 e a loja
// segue como antes. Qualquer outro erro mantém trancado.
export function estadoDoErro(error) {
  if (error?.code === 'PGRST202') return { ...ESTADO_INICIAL, carregando: false, aberto: true };
  return { ...ESTADO_INICIAL, carregando: false, erro: true };
}

export const fechar = (estado, sozinho) => ({
  ...estado, aberto: false, expiraEm: null, fechouSozinho: sozinho,
});

// Só a loja com senha e aberta tem prazo correndo.
export const relogioValendo = (estado) => estado.temSenha && estado.aberto;

export const visaoDaTranca = (estado) => ({
  temSenha: estado.temSenha,
  aberto: estado.aberto,
  trancado: estado.carregando || estado.erro || (estado.temSenha && !estado.aberto),
  carregando: estado.carregando,
  semConexao: estado.erro,
  expiraEm: estado.expiraEm,
  fechouSozinho: estado.fechouSozinho,
});

// O que o portão do Financeiro mostra. Carregando vem antes: nesse momento a
// área também está trancada, mas ainda não se sabe se há senha.
export function telaDoPortao(tranca) {
  if (tranca.carregando) return 'carregando';
  if (tranca.semConexao) return 'semConexao';
  return tranca.trancado ? 'senha' : 'aberto';
}
