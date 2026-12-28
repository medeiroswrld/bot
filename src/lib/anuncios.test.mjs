// node src/lib/anuncios.test.mjs
import assert from 'node:assert/strict';
import {
    PERIODOS, etapasDoFunil, indicadores, intervalo, ordenar, pontosDoGrafico, porCampanha, retorno, serieDiaria,
} from './anuncios.js';

let casos = 0;
const caso = (nome, fn) => { fn(); casos++; console.log(`ok - ${nome}`); };
const linha = (x = {}) => ({ gasto: 0, impressoes: 0, cliques: 0, leads: 0, visitas: 0, qualificados: 0, vendas: 0, faturamento: 0, com_gasto: true, ...x });

caso('período inclui hoje', () => {
    assert.deepEqual(PERIODOS.map((p) => p.id), ['hoje', '7', '30', 'tudo']);
    assert.deepEqual(intervalo('hoje', '2026-12-28'), { de: '2026-12-28', ate: '2026-12-28' });
    assert.deepEqual(intervalo('7', '2026-12-28'), { de: '2026-12-22', ate: '2026-12-28' });
    assert.deepEqual(intervalo('30', '2026-12-28'), { de: '2026-11-29', ate: '2026-12-28' });
    assert.deepEqual(intervalo('tudo', '2026-12-28'), { de: null, ate: '2026-12-28' });
});

caso('indicadores de um anúncio', () => {
    const i = indicadores(linha({ gasto: 200, impressoes: 10000, cliques: 250, leads: 20, visitas: 4, qualificados: 2, vendas: 1, faturamento: 50000 }));
    assert.deepEqual(i, { cpm: 20, ctr: 0.025, cpc: 0.8, custoPorLead: 10, custoPorVisita: 50, custoPorQualificado: 100, roas: 250 });
});

caso('sem ingrediente é nulo, nunca zero nem infinito', () => {
    const vazio = { cpm: null, ctr: null, cpc: null, custoPorLead: null, custoPorVisita: null, custoPorQualificado: null, roas: null };
    assert.deepEqual(indicadores(linha()), vazio);
    assert.deepEqual(indicadores(linha({ leads: 9, vendas: 1, faturamento: 50000, com_gasto: false })), vazio);
    assert.equal(indicadores(linha({ gasto: 50 })).custoPorLead, null);
});

caso('o total divide só pelo resultado de anúncio com gasto', () => {
    const total = { ...linha({ gasto: 100, leads: 15 }), pagos: { leads: 10, visitas: 0, qualificados: 0, vendas: 0, faturamento: 0 } };
    assert.equal(indicadores(total).custoPorLead, 10);
});

caso('campanha soma os anúncios dela; os sem campanha ficam juntos por tipo', () => {
    const lista = porCampanha([
        { id: '1', nome: 'V1', campanha: 'Feirão', tipo: 'anuncio', ...linha({ gasto: 10, leads: 1 }) },
        { id: '2', nome: 'V2', campanha: 'Feirão', tipo: 'anuncio', ...linha({ gasto: 30, leads: 3 }) },
        { id: '3', nome: 'Post', campanha: null, tipo: 'publicacao', ...linha({ leads: 2, com_gasto: false }) },
        { id: '4', nome: 'Antigo', campanha: null, tipo: 'anuncio', ...linha({ leads: 5, com_gasto: false }) },
    ]);
    assert.deepEqual(lista.map((c) => [c.nome, c.gasto, c.leads, c.anuncios, c.com_gasto]), [
        ['Feirão', 40, 4, 2, true],
        ['Publicações, sem anúncio', 0, 2, 1, false],
        ['Anúncios sem gasto importado', 0, 5, 1, false],
    ]);
});

caso('ordena número e texto, e o que falta fica sempre no fim', () => {
    const l = [{ n: 2, t: 'b' }, { n: null, t: 'Á' }, { n: 10, t: 'c' }];
    assert.deepEqual(ordenar(l, (x) => x.n, 'desc').map((x) => x.n), [10, 2, null]);
    assert.deepEqual(ordenar(l, (x) => x.n, 'asc').map((x) => x.n), [2, 10, null]);
    assert.deepEqual(ordenar(l, (x) => x.t, 'asc').map((x) => x.t), ['Á', 'b', 'c']);
    assert.equal(l[0].n, 2);
});

caso('dias sem movimento entram com zero', () => {
    const s = serieDiaria([{ dia: '2026-12-27', gasto: 5, leads: 1 }], '2026-12-26', '2026-12-28');
    assert.deepEqual(s.map((d) => [d.rotulo, d.gasto, d.leads]), [['26/12', 0, 0], ['27/12', 5, 1], ['28/12', 0, 0]]);
    assert.deepEqual(serieDiaria([], null, '2026-12-28'), []);
});

caso('período longo vira semana, contada de hoje para trás', () => {
    const curto = pontosDoGrafico(serieDiaria([], '2026-12-26', '2026-12-28'));
    assert.deepEqual([curto.passo, curto.pontos.length], ['dia', 3]);
    const longo = pontosDoGrafico(serieDiaria([{ dia: '2026-12-28', gasto: 5, leads: 1 }, { dia: '2026-12-22', gasto: 2, leads: 1 }], '2026-10-01', '2026-12-28'));
    assert.equal(longo.passo, 'semana');
    assert.deepEqual([longo.pontos.at(-1).titulo, longo.pontos.at(-1).gasto, longo.pontos.at(-1).leads], ['22/12 a 28/12', 7, 2]);
    assert.equal(longo.pontos[0].dia, '2026-10-01');
});

caso('funil mostra quanto passou de cada etapa', () => {
    const f = etapasDoFunil(linha({ impressoes: 1000, cliques: 50, leads: 10, visitas: 0, qualificados: 2, vendas: 0 }));
    assert.deepEqual(f.map((e) => e.valor), [1000, 50, 10, 0, 2, 0]);
    assert.deepEqual(f.map((e) => e.taxa), [null, 0.05, 0.2, 0, null, 0]);
    // Qualifica-se também por simulação, sem visita: aí a proporção não diz nada.
    assert.equal(etapasDoFunil(linha({ visitas: 2, qualificados: 3 }))[4].taxa, null);
});

const painel = (total, vendas = [], sem = []) => ({ total: { ...linha(total), pagos: linha(total) }, vendas, sem_cliente: sem });

caso('retorno: lucro desconta a compra e o anúncio', () => {
    const r = retorno(painel({ gasto: 500, vendas: 1, faturamento: 50000 }, [{ car_id: 'c1', valor: 50000 }]), new Map([['c1', 42000]]));
    assert.deepEqual(r, { faturamento: 50000, lucro: 7500, roas: 100, nota: '' });
});

caso('retorno: diz quantas vendas ficaram fora do lucro', () => {
    const vendas = [{ car_id: 'c1', valor: 50000 }, { car_id: 'c2', valor: 60000 }];
    const r = retorno(painel({ gasto: 500, vendas: 2, faturamento: 110000 }, vendas), new Map([['c1', 42000]]));
    assert.equal(r.lucro, 7500);
    assert.equal(r.nota, 'só 1 de 2 vendas tem valor de compra');
    const nenhuma = retorno(painel({ gasto: 500, vendas: 2, faturamento: 110000 }, vendas), new Map());
    assert.equal(nenhuma.lucro, null);
    assert.equal(nenhuma.nota, 'falta o valor de compra');
});

caso('retorno: venda por ligar não vira prejuízo na tela', () => {
    const r = retorno(painel({ gasto: 500 }, [], ['c9']), new Map());
    assert.deepEqual([r.lucro, r.roas, r.nota], [null, null, 'ligue as vendas aos clientes']);
    const semVenda = retorno(painel({ gasto: 500 }), new Map());
    assert.deepEqual([semVenda.lucro, semVenda.roas, semVenda.nota], [-500, 0, '']);
    assert.deepEqual(retorno(painel({}), new Map()), { faturamento: 0, lucro: null, roas: null, nota: '' });
});

caso('retorno: com o Financeiro trancado não há lucro nem prejuízo na tela', () => {
    const nota = 'só com o Financeiro aberto';
    const vendas = [{ car_id: 'c1', valor: 50000 }];
    // Mesmo que um custo sobre na memória, ele não vira lucro.
    const r = retorno(painel({ gasto: 500, vendas: 1, faturamento: 50000 }, vendas), new Map([['c1', 42000]]), nota);
    assert.deepEqual(r, { faturamento: 50000, lucro: null, roas: 100, nota });
    const semVenda = retorno(painel({ gasto: 500 }), new Map(), nota);
    assert.deepEqual([semVenda.lucro, semVenda.roas, semVenda.nota], [null, 0, nota]);
});

console.log(`\n${casos} casos passaram`);
