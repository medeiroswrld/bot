import { useState } from 'react';
import { GraficoDeLinha } from './Graficos.jsx';
import { etapasDoFunil, indicadores, pontosDoGrafico, retorno, serieDiaria } from '../lib/anuncios.js';

const TRACO = '—';

const Numero = ({ nome, valor, nota, tom }) => (
    <div className="card anuncios-numero">
        <p className="anuncios-numero-nome">{nome}</p>
        <p className={`anuncios-numero-valor ${tom ?? ''}`}>{valor ?? TRACO}</p>
        <p className="anuncios-numero-nota">{nota}</p>
    </div>
);

const plural = (n, um, varios) => `${n.toLocaleString('pt-BR')} ${n === 1 ? um : varios}`;

/**
 * Os oito cartões do topo. `custos`: Map de car_id para o valor de compra.
 * `semLucro`: por que o lucro não pode aparecer agora, ou vazio.
 */
export function CartoesDosAnuncios({ painel, custos, semLucro, fmt }) {
    const t = painel.total;
    const i = indicadores(t);
    const r = retorno(painel, custos, semLucro);
    const semGasto = t.leads - t.pagos.leads;

    return (
        <div className="anuncios-numeros">
            <Numero nome="Gasto" valor={fmt.brl(t.gasto)} nota={plural(t.impressoes, 'impressão', 'impressões')} />
            <Numero nome="Faturamento" valor={fmt.brl(r.faturamento)}
                nota={t.vendas ? plural(t.vendas, 'venda de anúncio', 'vendas de anúncio') : 'nenhuma venda ligada a anúncio'} />
            <Numero nome="Lucro" valor={r.lucro == null ? null : fmt.brl(r.lucro)}
                tom={r.lucro == null || r.lucro === 0 ? '' : r.lucro > 0 ? 'valor-bom' : 'valor-ruim'}
                nota={r.nota || 'venda menos compra e anúncio'} />
            <Numero nome="ROAS" valor={r.roas == null ? null : fmt.vezes(r.roas)}
                nota={r.roas > 0 ? `${fmt.brl(r.roas)} de volta por ${fmt.simbolo}\u00a01` : 'quanto volta de cada real gasto'} />
            <Numero nome="Leads" valor={fmt.numero(t.leads)}
                nota={semGasto > 0 ? `${fmt.numero(semGasto)} sem gasto importado da Meta` : 'pessoas que chamaram pelo anúncio'} />
            <Numero nome="Custo por lead" valor={i.custoPorLead == null ? null : fmt.brl(i.custoPorLead)}
                nota={i.cpc == null ? 'gasto dividido pelos leads' : `${fmt.brl(i.cpc)} por clique`} />
            <Numero nome="Visitas marcadas" valor={fmt.numero(t.visitas)}
                nota={i.custoPorVisita == null ? 'de quem veio de anúncio' : `${fmt.brl(i.custoPorVisita)} por visita`} />
            <Numero nome="Custo por qualificado" valor={i.custoPorQualificado == null ? null : fmt.brl(i.custoPorQualificado)}
                nota={plural(t.qualificados, 'cliente qualificado', 'clientes qualificados')} />
        </div>
    );
}

/** Gasto em cima, leads embaixo, no mesmo eixo de dias: escalas diferentes não dividem um gráfico. */
export function GastoELeads({ painel, de, ate, fmt }) {
    const [foco, setFoco] = useState(null);
    const { passo, pontos } = pontosDoGrafico(serieDiaria(painel.dias, de, ate));
    if (pontos.length < 2) return null;

    const comum = { colunas: true, passo, foco: foco < pontos.length ? foco : null, aoFocar: setFoco };
    const serie = (campo) => pontos.map((p) => ({ rotulo: p.rotulo, titulo: p.titulo, valor: p[campo] }));

    return (
        <section className="card anuncios-bloco">
            <h3>Gasto e leads por {passo}</h3>
            <div className="grafico">
                <p className="anuncios-serie"><span className="grafico-chave" style={{ background: 'var(--serie-3)' }} /> Gasto ({fmt.simbolo})</p>
                <GraficoDeLinha {...comum} pontos={serie('gasto')} nome="Gasto" cor="var(--serie-3)" altura={118} semDias
                    formatar={fmt.brl} vazio="Nenhum gasto neste período." />
                <p className="anuncios-serie"><span className="grafico-chave" style={{ background: 'var(--serie-1)' }} /> Leads</p>
                <GraficoDeLinha {...comum} pontos={serie('leads')} nome="Leads" cor="var(--serie-1)" altura={136} inteiro
                    formatar={(v) => plural(v, 'lead', 'leads')} vazio="Nenhum lead neste período." />
            </div>
        </section>
    );
}

const PASSOU = {
    cliques: 'das impressões', leads: 'dos cliques', visitas: 'dos leads', qualificados: 'das visitas', vendas: 'dos qualificados',
};

/** Cada barra é a parte da etapa anterior que chegou nesta: todas na mesma régua, de 0 a 100%. */
export function FunilDosAnuncios({ total, fmt }) {
    return (
        <section className="card anuncios-bloco">
            <h3>Do anúncio à venda</h3>
            <p className="anuncios-bloco-sub">A barra mostra quanto passou de uma etapa para a outra.</p>
            <div className="grafico anuncios-funil" role="list">
                {etapasDoFunil(total).map((e) => (
                    <div key={e.id} role="listitem">
                        <span className="anuncios-funil-nome">{e.nome}</span>
                        <strong>{fmt.numero(e.valor)}</strong>
                        <span className="anuncios-funil-trilho" aria-hidden="true">
                            {e.taxa > 0 && <span style={{ width: `max(${e.taxa * 100}%, 3px)` }} />}
                        </span>
                        <span className="anuncios-funil-taxa">
                            {e.taxa == null ? '' : `${fmt.porcento(e.taxa)} ${PASSOU[e.id]}`}
                        </span>
                    </div>
                ))}
            </div>
        </section>
    );
}
