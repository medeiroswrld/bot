// Contas da tela de Anúncios. Recebe o que a função anuncios_painel (migration
// 142) devolve; não fala com o banco nem desenha nada.
//
// Regra única: quando falta um ingrediente, o resultado é null e a tela mostra
// "—". Zero diria "não custou nada", que é o contrário de "não sei".

import { somaDiasIso } from './feriados.js';

export const PERIODOS = [
    { id: 'hoje', nome: 'Hoje', dias: 1 },
    { id: '7', nome: '7 dias', dias: 7 },
    { id: '30', nome: '30 dias', dias: 30 },
    { id: 'tudo', nome: 'Tudo', dias: null },
];


/** Datas do período, com o dia de hoje dentro. `de` nulo = desde o começo. */
export function intervalo(id, hoje) {
    const dias = PERIODOS.find((p) => p.id === id)?.dias;
    return { de: dias ? somaDiasIso(hoje, 1 - dias) : null, ate: hoje };
}

const divide = (a, b) => (a > 0 && b > 0 ? a / b : null);

/** Indicadores de uma linha (anúncio, campanha) ou do total. */
export function indicadores(l) {
    // No total, custo e retorno só dividem pelo que veio de anúncio com gasto.
    const r = l.pagos ?? l;
    const temGasto = l.gasto > 0;
    return {
        cpm: temGasto && l.impressoes > 0 ? (l.gasto / l.impressoes) * 1000 : null,
        ctr: l.impressoes > 0 ? l.cliques / l.impressoes : null,
        cpc: divide(l.gasto, l.cliques),
        custoPorLead: divide(l.gasto, r.leads),
        custoPorVisita: divide(l.gasto, r.visitas),
        custoPorQualificado: divide(l.gasto, r.qualificados),
        roas: temGasto ? r.faturamento / l.gasto : null,
    };
}

const SOMAS = ['gasto', 'impressoes', 'cliques', 'leads', 'visitas', 'qualificados', 'vendas', 'faturamento'];

/** Junta os anúncios de cada campanha. */
export function porCampanha(anuncios) {
    const grupos = new Map();
    for (const a of anuncios) {
        const publicacoes = !a.campanha && a.tipo === 'publicacao';
        const nome = a.campanha ?? (publicacoes ? 'Publicações, sem anúncio' : 'Anúncios sem gasto importado');
        const chave = `${a.campanha ? 'c' : 's'}:${nome}`;
        const g = grupos.get(chave)
            ?? { id: chave, nome, publicacoes, com_gasto: false, anuncios: 0, ...Object.fromEntries(SOMAS.map((s) => [s, 0])) };
        for (const s of SOMAS) g[s] += Number(a[s]) || 0;
        g.anuncios += 1;
        g.com_gasto = g.com_gasto || a.com_gasto;
        grupos.set(chave, g);
    }
    return [...grupos.values()];
}

/** Cópia ordenada. O que não tem valor fica no fim nos dois sentidos. */
export function ordenar(linhas, valor, sentido) {
    const sinal = sentido === 'asc' ? 1 : -1;
    return [...linhas].sort((x, y) => {
        const a = valor(x);
        const b = valor(y);
        if (a == null || b == null) return (a == null) - (b == null);
        return sinal * (typeof a === 'string' ? a.localeCompare(String(b), 'pt-BR', { sensitivity: 'base' }) : a - b);
    });
}

/** Um ponto por dia do período, com zero nos dias sem movimento. */
export function serieDiaria(dias, de, ate) {
    if (!de) return [];
    const porDia = new Map(dias.map((d) => [d.dia, d]));
    const serie = [];
    for (let dia = de; dia <= ate; dia = somaDiasIso(dia, 1)) {
        const d = porDia.get(dia);
        serie.push({
            dia, rotulo: `${dia.slice(8)}/${dia.slice(5, 7)}`,
            gasto: Number(d?.gasto) || 0, leads: Number(d?.leads) || 0,
        });
    }
    return serie;
}

const LIMITE_DE_DIAS = 62;

/**
 * Pontos do gráfico. Período longo vira semana: 120 colunas num celular seriam
 * riscos de um pixel. As semanas contam de hoje para trás.
 */
export function pontosDoGrafico(serie) {
    if (serie.length <= LIMITE_DE_DIAS) {
        return { passo: 'dia', pontos: serie.map((d) => ({ ...d, titulo: d.rotulo })) };
    }
    const pontos = [];
    for (let fim = serie.length; fim > 0; fim -= 7) {
        const semana = serie.slice(Math.max(0, fim - 7), fim);
        pontos.unshift({
            dia: semana[0].dia, rotulo: semana[0].rotulo, titulo: `${semana[0].rotulo} a ${semana.at(-1).rotulo}`,
            gasto: semana.reduce((s, d) => s + d.gasto, 0), leads: semana.reduce((s, d) => s + d.leads, 0),
        });
    }
    return { passo: 'semana', pontos };
}

/** Etapas do anúncio à venda, com a parte que passou da etapa anterior. */
export function etapasDoFunil(t) {
    const etapas = [
        ['impressoes', 'Impressões'], ['cliques', 'Cliques'], ['leads', 'Leads'],
        ['visitas', 'Visitas'], ['qualificados', 'Qualificados'], ['vendas', 'Vendas'],
    ];
    return etapas.map(([id, nome], i) => {
        const valor = Number(t[id]) || 0;
        const antes = i ? Number(t[etapas[i - 1][0]]) || 0 : 0;
        // Acima de 100% as duas etapas não são uma dentro da outra.
        const taxa = antes > 0 && valor <= antes ? valor / antes : null;
        return { id, nome, valor, taxa };
    });
}

/**
 * Faturamento, lucro e ROAS do período. `custos`: Map de car_id para quanto a
 * loja pagou no carro. `nota` explica em poucas palavras o que falta. Com
 * `semLucro` (Financeiro trancado) não há lucro nem prejuízo, mesmo que sobre um
 * custo na memória: ele é a nota.
 */
export function retorno(painel, custos, semLucro = '') {
    if (semLucro) return { ...retorno(painel, new Map()), lucro: null, nota: semLucro };

    const { total, vendas } = painel;
    const faturamento = Number(total.faturamento) || 0;

    if (!vendas.length) {
        // Há venda na loja, só não se sabe de quem: mostrar o gasto como
        // prejuízo seria mentira.
        if (painel.sem_cliente.length) return { faturamento, lucro: null, roas: null, nota: 'ligue as vendas aos clientes' };
        return { faturamento, lucro: total.gasto > 0 ? -total.gasto : null, roas: indicadores(total).roas, nota: '' };
    }

    const comCusto = vendas.filter((v) => custos.get(v.car_id) > 0);
    const margem = comCusto.reduce((s, v) => s + Number(v.valor) - custos.get(v.car_id), 0);
    let nota = '';
    if (!comCusto.length) nota = 'falta o valor de compra';
    else if (comCusto.length < vendas.length) nota = `só ${comCusto.length} de ${vendas.length} vendas tem valor de compra`;
    return { faturamento, lucro: comCusto.length ? margem - total.gasto : null, roas: indicadores(total).roas, nota };
}
