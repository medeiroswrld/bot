// Conta do ranking de tempo de resposta da equipe.
//
// A medição em si (o que é espera, o que conta, horário de funcionamento) está
// em `esperas_da_equipe`, na migration 133. Aqui só se agrupa por vendedor.
//
// ── Por que mediana ────────────────────────────────────────────────────────
//
// Média despenca com uma única resposta de 3 horas e passa a medir o dia ruim,
// não o vendedor. A mediana é "metade das respostas sai em até X" — é o que o
// dono sente no dia a dia. A mais lenta fica ao lado para ninguém esconder o
// pior caso.

// Com menos respostas que isso, a posição no ranking é sorte, não ritmo.
export const MINIMO_PARA_RANQUEAR = 3;

// Espera aberta há mais de 3 dias quase sempre é conversa que morreu sem
// ninguém encerrar, não cliente aflito. Fica fora de "esperando agora".
export const LIMITE_ESPERANDO_MIN = 3 * 24 * 60;

export const SEM_NOME = 'Sem identificação';

export const fmtMin = (m) => {
  if (m == null || Number.isNaN(Number(m))) return '—';
  const v = Number(m);
  if (v < 1) return 'menos de 1 min';
  if (v < 60) return `${Math.round(v)} min`;
  const total = Math.round(v);
  const h = Math.floor(total / 60);
  const r = total % 60;
  return r ? `${h}h ${r}min` : `${h}h`;
};

// Verde até 5 min, amarelo até 15, vermelho dali em diante.
export const corDoTempo = (m) => {
  if (m == null) return 'var(--text-secondary)';
  if (m <= 5) return '#059669';
  if (m <= 15) return '#d97706';
  return '#dc2626';
};

export const mediana = (lista) => {
  if (!lista.length) return null;
  const o = [...lista].sort((a, b) => a - b);
  const meio = Math.floor(o.length / 2);
  return o.length % 2 ? o[meio] : (o[meio - 1] + o[meio]) / 2;
};

export const estaEsperando = (e) =>
  e.desfecho === 'esperando' && Number(e.minutos_reais) <= LIMITE_ESPERANDO_MIN;

const chave = (nome) => (nome ?? '').trim().toLocaleLowerCase('pt-BR');

// Uma linha por vendedor. Quem tem respostas suficientes ganha posição
// (mediana menor primeiro; empate: mais respostas em até 5 min, depois mais
// respostas). O resto vem embaixo, sem posição, e "Sem identificação" por
// último — ele não é ninguém para ser ranqueado.
export const montarRanking = (esperas, equipe = []) => {
  const grupos = new Map();
  const grupo = (nome) => {
    const limpo = typeof nome === 'string' ? nome.trim() : '';
    const k = chave(limpo);
    if (!grupos.has(k)) {
      grupos.set(k, { nome: limpo || SEM_NOME, semNome: !limpo, tempos: [], devolvidas: 0, esperando: 0 });
    }
    return grupos.get(k);
  };

  // Todo mundo da equipe aparece, mesmo sem atendimento no período — o dono
  // quer ver o time inteiro, não só quem teve movimento.
  for (const m of equipe) {
    if (m && typeof m.nome === 'string' && m.nome.trim()) grupo(m.nome);
  }

  for (const e of esperas) {
    if (e.desfecho === 'respondida') grupo(e.atendente).tempos.push(Number(e.minutos));
    else if (e.desfecho === 'devolvida') grupo(e.atendente).devolvidas += 1;
    else if (estaEsperando(e)) grupo(e.atendente).esperando += 1;
  }

  const linhas = [...grupos.values()].map((g) => ({
    nome: g.nome,
    semNome: g.semNome,
    respondidas: g.tempos.length,
    mediana: mediana(g.tempos),
    ate5: g.tempos.length ? Math.round((100 * g.tempos.filter((t) => t <= 5).length) / g.tempos.length) : null,
    maisLenta: g.tempos.length ? Math.max(...g.tempos) : null,
    devolvidas: g.devolvidas,
    esperando: g.esperando,
  }));

  const ranqueaveis = linhas
    .filter((l) => !l.semNome && l.respondidas >= MINIMO_PARA_RANQUEAR)
    .sort((a, b) => a.mediana - b.mediana || b.ate5 - a.ate5 || b.respondidas - a.respondidas);
  const resto = linhas
    .filter((l) => !ranqueaveis.includes(l))
    .sort((a, b) => Number(a.semNome) - Number(b.semNome)
      || b.respondidas - a.respondidas
      || a.nome.localeCompare(b.nome, 'pt-BR'));

  return [
    ...ranqueaveis.map((l, i) => ({ ...l, posicao: i + 1 })),
    ...resto.map((l) => ({ ...l, posicao: null })),
  ];
};

// Números do topo da página, somando a equipe toda.
export const resumirEsperas = (esperas) => {
  const tempos = esperas.filter((e) => e.desfecho === 'respondida').map((e) => Number(e.minutos));
  return {
    respondidas: tempos.length,
    mediana: mediana(tempos),
    ate5: tempos.length ? Math.round((100 * tempos.filter((t) => t <= 5).length) / tempos.length) : null,
    devolvidas: esperas.filter((e) => e.desfecho === 'devolvida').length,
    descartadas: esperas.filter((e) => e.desfecho === 'descartada').length,
  };
};
