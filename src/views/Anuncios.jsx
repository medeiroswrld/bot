import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Loader2, Megaphone } from 'lucide-react';
import { supabase } from '../lib/supabase.js';
import { useAppContext } from '../context/AppContext.jsx';
import { useDinheiro } from '../lib/useDinheiro.js';
import { hojeNoFuso } from '../lib/feriados.js';
import { mensagemDoErro, situacaoParaLoja } from '../lib/conversoes.js';
import { PERIODOS, indicadores, intervalo, porCampanha } from '../lib/anuncios.js';
import { desempenhoSemCusto, notaSemLucro } from '../lib/trancaFinanceiro.js';
import { CartoesDosAnuncios, FunilDosAnuncios, GastoELeads } from './AnunciosResumo.jsx';
import DesempenhoCarros from './DesempenhoCarros.jsx';
import ResolverVendas from './ResolverVendas.jsx';
import { TabelaOrdenavel } from './TabelaDesempenho.jsx';

// Painel de anúncios: quanto custou, o que voltou e onde o cliente parou.
//
// As somas vêm prontas do banco (anuncios_painel, migration 142), que recebe o
// período. As regras da conta estão lá e em src/lib/anuncios.js.

const ABAS = [['campanhas', 'Campanhas'], ['anuncios', 'Anúncios'], ['carros', 'Carros']];

const num = (v) => (v == null ? null : Number(v));

function useFormatos() {
    const { dinheiro, numero, simbolo, locale } = useDinheiro();
    return useMemo(() => ({
        simbolo,
        brl: (v) => dinheiro(v || 0, { min: 2, max: 2 }),
        numero: (v) => numero(v ?? 0),
        porcento: (v) => `${(v * 100).toLocaleString(locale, { maximumFractionDigits: v < 0.1 ? 2 : 0 })}%`,
        vezes: (v) => `${v.toLocaleString(locale, { maximumFractionDigits: v < 100 ? 2 : 0 })}x`,
    }), [dinheiro, numero, simbolo, locale]);
}

/** A situação do envio para a Meta, em uma linha. */
function EnvioParaMeta() {
    const [envio, setEnvio] = useState(null);

    useEffect(() => {
        let vivo = true;
        (async () => {
            const [contas, enviados, erros] = await Promise.all([
                supabase.from('capi_contas').select('ligado, situacao, ultimo_envio_em'),
                supabase.from('capi_events').select('id', { count: 'exact', head: true }).eq('status', 'enviado'),
                supabase.from('capi_events').select('ultimo_erro', { count: 'exact' }).eq('status', 'erro')
                    .order('created_at', { ascending: false }).limit(1),
            ]);
            if (vivo) {
                setEnvio({
                    situacao: situacaoParaLoja(contas.data), enviados: enviados.count ?? 0,
                    recusados: erros.count ?? 0, motivo: mensagemDoErro(erros.data?.[0]?.ultimo_erro),
                });
            }
        })();
        return () => { vivo = false; };
    }, []);

    if (!envio?.situacao) return null;
    const { situacao, enviados, recusados, motivo } = envio;
    return (
        <p className="anuncios-meta" role="status">
            <span className={`anuncios-ponto ${situacao.tom}`} aria-hidden="true" />
            <strong>Envio para a Meta:</strong> {situacao.texto}
            {enviados > 0 && ` ${enviados.toLocaleString('pt-BR')} ${enviados === 1 ? 'evento enviado' : 'eventos enviados'}.`}
            {recusados > 0 && ` A Meta recusou ${recusados.toLocaleString('pt-BR')}${motivo ? ` (${motivo})` : ''}.`}
        </p>
    );
}

export default function Anuncios() {
    const fmt = useFormatos();
    const { recarregarDados, tranca, estaTrancado } = useAppContext();
    const { trancado } = tranca;
    const [periodo, setPeriodo] = useState('30');
    const [versao, setVersao] = useState(0);
    const [resposta, setResposta] = useState(null);   // { periodo, de, ate, painel }
    const [buscando, setBuscando] = useState(true);
    const [erro, setErro] = useState('');
    const [carros, setCarros] = useState(null);
    const [aba, setAba] = useState('campanhas');
    const [resolvendo, setResolvendo] = useState(null);
    const [ligou, setLigou] = useState(false);

    // Trancou: o valor de compra e a margem saem da memória na hora. Abriu: a
    // busca abaixo roda de novo e traz os valores.
    const [estavaTrancado, setEstavaTrancado] = useState(trancado);
    if (estavaTrancado !== trancado) {
        setEstavaTrancado(trancado);
        if (trancado) setCarros((lista) => lista && lista.map(desempenhoSemCusto));
    }

    useEffect(() => {
        let vivo = true;
        const { de, ate } = intervalo(periodo, hojeNoFuso());
        supabase.rpc('anuncios_painel', { p_de: de, p_ate: ate }).then(({ data, error }) => {
            // Trocou de período antes de esta resposta chegar: ela não serve mais.
            if (!vivo) return;
            setErro(error ? error.message || 'sem resposta do servidor' : '');
            if (!error) setResposta({ periodo, de: de ?? data.desde, ate, painel: data });
            setBuscando(false);
        });
        return () => { vivo = false; };
    }, [periodo, versao]);

    useEffect(() => {
        let vivo = true;
        supabase.from('carro_desempenho').select('*').then(({ data, error }) => {
            // Resposta pedida antes de abrir ou trancar é descartada.
            if (!vivo) return;
            const linhas = error ? null : data ?? [];
            // Trancou agora e esta resposta chegou antes de o React cancelar o
            // pedido: só a pergunta direta sabe.
            setCarros((trancado || estaTrancado()) && linhas ? linhas.map(desempenhoSemCusto) : linhas);
        });
        return () => { vivo = false; };
    }, [versao, trancado, estaTrancado]);

    const trocarPeriodo = (id) => { if (id !== periodo) { setPeriodo(id); setBuscando(true); } };

    const aoLigar = useCallback(() => { setLigou(true); setBuscando(true); setVersao((v) => v + 1); }, []);
    const fecharResolver = useCallback(() => {
        setResolvendo(null);
        // Leads e Vendidos leem da memória do app: atualiza depois de ligar.
        if (ligou) { setLigou(false); recarregarDados(); }
    }, [ligou, recarregarDados]);

    const custos = useMemo(() => new Map((carros ?? []).map((c) => [c.car_id, Number(c.purchase_price)])), [carros]);

    const painel = resposta?.painel;
    const linhas = useMemo(() => {
        const comIndicadores = (l) => ({ ...l, ...indicadores(l) });
        const anuncios = painel?.anuncios ?? [];
        return { anuncios: anuncios.map(comIndicadores), campanhas: porCampanha(anuncios).map(comIndicadores) };
    }, [painel]);

    const colunas = useMemo(() => {
        const dinheiro = (id, nome) => ({ id, nome, valor: (l) => num(l[id]), celula: (l) => (l[id] == null ? null : fmt.brl(l[id])) });
        const conta = (id, nome) => ({ id, nome, valor: (l) => l[id], celula: (l) => fmt.numero(l[id]) });
        const nome = (titulo, nota) => ({
            id: 'nome', nome: titulo, valor: (l) => l.nome ?? 'Sem título',
            celula: (l) => <><strong>{l.nome ?? 'Sem título'}</strong><span className="tabela-nota">{nota(l)}</span></>,
        });
        const resto = [
            { id: 'gasto', nome: 'Gasto', valor: (l) => (l.gasto > 0 ? Number(l.gasto) : null), celula: (l) => (l.gasto > 0 ? fmt.brl(l.gasto) : null) },
            dinheiro('cpm', 'CPM'),
            { id: 'ctr', nome: 'CTR', valor: (l) => l.ctr, celula: (l) => (l.ctr == null ? null : fmt.porcento(l.ctr)) },
            dinheiro('cpc', 'CPC'),
            conta('leads', 'Leads'), dinheiro('custoPorLead', 'Custo por lead'),
            conta('visitas', 'Visitas'), conta('qualificados', 'Qualificados'), conta('vendas', 'Vendas'),
            { id: 'roas', nome: 'ROAS', valor: (l) => l.roas, celula: (l) => (l.roas == null ? null
                : l.roas >= 1 ? <strong className="valor-bom">{fmt.vezes(l.roas)}</strong> : fmt.vezes(l.roas)) },
        ];
        return {
            campanhas: [nome('Campanha', (l) => (l.publicacoes
                ? `${l.anuncios} ${l.anuncios === 1 ? 'publicação' : 'publicações'}`
                : `${l.anuncios} ${l.anuncios === 1 ? 'anúncio' : 'anúncios'}`)), ...resto],
            anuncios: [nome('Anúncio', (l) => l.campanha
                ?? (l.tipo === 'publicacao' ? 'publicação, sem anúncio pago' : 'sem gasto importado')), ...resto],
        };
    }, [fmt]);

    const cabecalho = (
        <header className="anuncios-topo">
            <h2><Megaphone size={20} aria-hidden="true" /> Anúncios</h2>
            <div className="periodo-botoes" role="group" aria-label="Período">
                {PERIODOS.map((p) => (
                    <button key={p.id} type="button" className={periodo === p.id ? 'ativo' : ''} aria-pressed={periodo === p.id}
                        onClick={() => trocarPeriodo(p.id)}>{p.nome}</button>
                ))}
            </div>
        </header>
    );

    if (!painel) {
        return (
            <div className="anuncios">
                {cabecalho}
                {buscando ? <Loader2 size={28} className="anuncios-girando" aria-label="Carregando" /> : (
                    <p className="card valor-ruim">Não consegui ler os dados de anúncio: {erro}</p>
                )}
            </div>
        );
    }

    if (!painel.desde) {
        return (
            <div className="anuncios">
                {cabecalho}
                <div className="card tabela-vazia">
                    <Megaphone size={32} aria-hidden="true" />
                    <p><strong>Nenhum clique em anúncio ainda</strong></p>
                    <p className="text-muted">
                        Quando alguém chamar no WhatsApp tocando num anúncio, aparece aqui quanto custou, se visitou e se comprou.
                    </p>
                </div>
            </div>
        );
    }

    const pendentes = painel.sem_cliente.length;
    const nenhuma = <p className="text-muted">Nenhum anúncio rodou e ninguém chamou por anúncio neste período.</p>;

    return (
        <div className="anuncios">
            {cabecalho}
            <EnvioParaMeta />
            {erro && <p className="card valor-ruim" role="alert">Não consegui atualizar: {erro}</p>}

            <div className={`anuncios-corpo ${buscando ? 'buscando' : ''}`} aria-busy={buscando}>
                <CartoesDosAnuncios painel={painel} custos={custos} semLucro={notaSemLucro(tranca)} fmt={fmt} />

                {pendentes > 0 && (
                    <div className="anuncios-faixa">
                        <AlertTriangle size={18} aria-hidden="true" />
                        <p>
                            <strong>{pendentes === 1 ? '1 venda deste período está sem cliente ligado.' : `${fmt.numero(pendentes)} vendas deste período estão sem cliente ligado.`}</strong>{' '}
                            Sem isso, não dá para saber qual anúncio vendeu.
                        </p>
                        <button type="button" className="btn-primary" onClick={() => setResolvendo(painel.sem_cliente)}>Resolver</button>
                    </div>
                )}

                <div className={resposta.periodo === 'hoje' ? '' : 'graficos-dupla'}>
                    <GastoELeads painel={painel} de={resposta.de} ate={resposta.ate} fmt={fmt} />
                    <FunilDosAnuncios total={painel.total} fmt={fmt} />
                </div>

                <div className="card anuncios-tabela">
                    <div className="anuncios-abas" role="tablist" aria-label="Ver resultado por">
                        {ABAS.filter(([id]) => id !== 'carros' || carros).map(([id, nome]) => (
                            <button key={id} type="button" role="tab" aria-selected={aba === id} className={aba === id ? 'ativa' : ''}
                                onClick={() => setAba(id)}>{nome}</button>
                        ))}
                    </div>
                    {aba === 'carros' && carros ? (<>
                        <p className="anuncios-aviso">Conta desde que o carro entrou no estoque. Não muda com o período escolhido.</p>
                        <DesempenhoCarros carros={carros} brl={fmt.brl} />
                    </>) : (
                        <TabelaOrdenavel key={aba} nome={aba === 'anuncios' ? 'Resultado por anúncio' : 'Resultado por campanha'}
                            colunas={aba === 'anuncios' ? colunas.anuncios : colunas.campanhas}
                            linhas={aba === 'anuncios' ? linhas.anuncios : linhas.campanhas}
                            chave={(l) => l.id} inicial={{ id: 'gasto', sentido: 'desc' }} vazio={nenhuma}
                            mais={aba === 'anuncios' ? 'anúncios' : 'campanhas'} />
                    )}
                </div>

                <details className="anuncios-ajuda">
                    <summary>Como cada número é contado</summary>
                    <ul>
                        <li><strong>Cada coisa conta no dia em que aconteceu.</strong> Quem clicou mês passado e comprou hoje é venda de hoje.</li>
                        <li><strong>Visita, qualificado e venda</strong> ficam com o último anúncio em que a pessoa clicou antes.</li>
                        <li><strong>Leads:</strong> no cartão, cada pessoa conta uma vez. Na tabela, quem clicou em dois anúncios aparece nos dois.</li>
                        <li><strong>Custo por lead</strong> usa só os anúncios com gasto importado da Meta. Publicação sem anúncio não entra.</li>
                        <li><strong>Qualificado</strong> é quem tem carro definido, pagamento ou troca informado, e visita marcada ou simulação pedida.</li>
                        <li><strong>Lucro</strong> é o valor da venda, menos o que a loja pagou no carro, menos o gasto com anúncio.</li>
                        <li><strong>CPM</strong> é o custo de mil impressões. <strong>CTR</strong> é a parte de quem viu e clicou. <strong>CPC</strong> é o custo de cada clique.</li>
                        <li><strong>Anúncio (estimado)</strong>, na aba Carros: o anúncio é da loja, então o custo de cada cliente é dividido entre os carros que ele viu.</li>
                    </ul>
                </details>
            </div>

            {resolvendo && <ResolverVendas ids={resolvendo} fmt={fmt} aoLigar={aoLigar} aoFechar={fecharResolver} />}
        </div>
    );
}
