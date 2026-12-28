import React, { useEffect, useState } from 'react';
import { Megaphone, CheckCircle2, Clock, AlertCircle, Loader2 } from 'lucide-react';
import { supabase } from '../lib/supabase.js';
import { useDinheiro } from '../lib/useDinheiro.js';
import { mensagemDoErro, situacaoParaLoja } from '../lib/conversoes.js';
import { anuncioSemCusto, desempenhoSemCusto } from '../lib/trancaFinanceiro.js';
import { useAppContext } from '../context/AppContext.jsx';
import DesempenhoCarros from './DesempenhoCarros.jsx';
import { Th, Td, Contagem } from './TabelaDesempenho.jsx';

// Painel de anúncios.
//
// Três perguntas: qual anúncio traz COMPRADOR (não conversa), que carro atrai
// esse comprador, e o sinal está mesmo voltando pra Meta?
//
// A última existe por causa do episódio das notificações: passei rodadas
// adivinhando por que nada chegava, quando um contador na tela teria dado a
// resposta na primeira. Fila que ninguém enxerga é fila que falha em silêncio.

const ROTULO_EVENTO = {
    LeadSubmitted:    'Lead novo',
    QualifiedLead:    'Qualificado',
    InitiateCheckout: 'Visita agendada',
    Purchase:         'Venda',
};

const ROTULO_STATUS = {
    enviado:  { texto: 'Enviados',  cor: '#059669', bg: '#ecfdf5', Icone: CheckCircle2 },
    pendente: { texto: 'Na fila',   cor: '#b45309', bg: '#fef3c7', Icone: Clock },
    erro:     { texto: 'Com erro',  cor: '#dc2626', bg: '#fef2f2', Icone: AlertCircle },
};

const TOM = {
    ok:     { cor: '#047857', bg: '#ecfdf5' },
    espera: { cor: '#92400e', bg: '#fef3c7' },
    acao:   { cor: '#b91c1c', bg: '#fef2f2' },
};

const Cartao = ({ status, quantidade }) => {
    const info = ROTULO_STATUS[status];
    if (!info) return null;
    const { Icone } = info;
    return (
        <div style={{
            flex: '1 1 140px', background: info.bg, borderRadius: 14,
            padding: '0.9rem 1.1rem', display: 'flex', alignItems: 'center', gap: '0.75rem',
        }}>
            <Icone size={20} color={info.cor} />
            <div>
                <p style={{ fontSize: '1.35rem', fontWeight: 700, color: info.cor, lineHeight: 1.1 }}>{quantidade}</p>
                <p style={{ fontSize: '0.75rem', color: info.cor, opacity: 0.85 }}>{info.texto}</p>
            </div>
        </div>
    );
};

export default function Anuncios() {
    const { dinheiro } = useDinheiro();
    const { tranca } = useAppContext();
    const brl = (v) => dinheiro(v || 0, { min: 2, max: 2 });
    const [carregando, setCarregando] = useState(true);
    const [anuncios, setAnuncios]     = useState([]);
    const [carros, setCarros]         = useState(null);
    const [visao, setVisao]           = useState('anuncio');
    const [fila, setFila]             = useState({});
    const [erros, setErros]           = useState([]);
    const [situacao, setSituacao]     = useState(null);
    const [erroTela, setErroTela]     = useState('');

    // Abriu ou trancou: as linhas na memória são do outro estado.
    const [areaAberta, setAreaAberta] = useState(tranca.aberto);
    if (areaAberta !== tranca.aberto) {
        setAreaAberta(tranca.aberto);
        setAnuncios([]);
        setCarros(null);
        setErroTela('');
        setCarregando(true);
    }

    useEffect(() => {
        let vivo = true;

        (async () => {
            const [desempenho, eventos, contas, porCarro] = await Promise.all([
                supabase.from('anuncio_desempenho').select('*').order('vendas', { ascending: false }),
                supabase.from('capi_events').select('status, event_name, ultimo_erro, created_at'),
                supabase.from('capi_contas').select('ligado, situacao, ultimo_envio_em'),
                supabase.from('carro_desempenho').select('*').order('interessados', { ascending: false }),
            ]);

            if (!vivo) return;

            // Tabela ausente = migration não rodou. Dizer isso é melhor do que
            // mostrar a tela vazia, que parece "ainda não chegou ninguém".
            if (desempenho.error || eventos.error) {
                setErroTela(desempenho.error?.message || eventos.error?.message || '');
                setCarregando(false);
                return;
            }

            const linhas = desempenho.data ?? [];
            setAnuncios(tranca.trancado ? linhas.map(anuncioSemCusto) : linhas);
            // Sem a 139 não há relatório por carro: o botão nem aparece.
            const porLinha = porCarro.error ? null : porCarro.data ?? [];
            setCarros(tranca.trancado && porLinha ? porLinha.map(desempenhoSemCusto) : porLinha);
            // Sem a 138 a tabela não existe: some o aviso, o resto segue.
            setSituacao(situacaoParaLoja(contas.data));

            const contagem = {};
            for (const e of eventos.data ?? []) {
                contagem[e.status] = (contagem[e.status] ?? 0) + 1;
            }
            setFila(contagem);

            setErros(
                (eventos.data ?? [])
                    .filter(e => e.status === 'erro' && e.ultimo_erro)
                    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
                    .slice(0, 5),
            );
            setCarregando(false);
        })();

        // Resposta pedida antes de abrir ou trancar é descartada.
        return () => { vivo = false; };
    }, [tranca.aberto, tranca.trancado]);

    if (carregando) {
        return (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '4rem' }}>
                <Loader2 size={28} style={{ color: '#818cf8', animation: 'spin 1s linear infinite' }} />
            </div>
        );
    }

    if (erroTela) {
        return (
            <div className="card" style={{ padding: '1.5rem' }}>
                <h2 style={{ fontWeight: 700, marginBottom: '0.5rem' }}>Anúncios</h2>
                <p style={{ color: '#dc2626', fontSize: '0.9rem' }}>
                    Não consegui ler os dados de anúncio: {erroTela}
                </p>
            </div>
        );
    }

    const semNada = anuncios.length === 0;
    const cada = (v) => (v ? `${brl(v)} cada` : '');

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            <div>
                <h2 style={{ fontWeight: 700, fontSize: '1.3rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <Megaphone size={20} /> Anúncios
                </h2>
                <p className="text-muted" style={{ fontSize: '0.85rem', marginTop: '0.25rem' }}>
                    Quem chegou pelo anúncio, e o que aconteceu com essa pessoa depois.
                </p>
            </div>

            {/* Estado do sinal que volta pra Meta */}
            <div className="card" style={{ padding: '1.1rem 1.25rem' }}>
                <p style={{ fontSize: '0.8rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '0.85rem' }}>
                    Conversões devolvidas para a Meta
                </p>
                {situacao && (
                    <p role="status" style={{
                        fontSize: '0.82rem', lineHeight: 1.5, padding: '0.65rem 0.85rem', borderRadius: 10,
                        marginBottom: '0.85rem', color: TOM[situacao.tom].cor, background: TOM[situacao.tom].bg,
                    }}>
                        {situacao.texto}
                    </p>
                )}
                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                    {['enviado', 'pendente', 'erro'].map(s => (
                        <Cartao key={s} status={s} quantidade={fila[s] ?? 0} />
                    ))}
                </div>

                {erros.length > 0 && (
                    <div style={{ marginTop: '0.9rem', padding: '0.75rem 0.9rem', background: '#fef2f2', borderRadius: 10 }}>
                        <p style={{ fontSize: '0.78rem', fontWeight: 600, color: '#dc2626', marginBottom: '0.4rem' }}>
                            Últimos erros
                        </p>
                        {erros.map((e, i) => (
                            <p key={i} style={{ fontSize: '0.72rem', color: '#991b1b', fontFamily: 'monospace', wordBreak: 'break-word', marginBottom: '0.2rem' }}>
                                {ROTULO_EVENTO[e.event_name] ?? e.event_name}: {mensagemDoErro(e.ultimo_erro)}
                            </p>
                        ))}
                    </div>
                )}
            </div>

            {carros && (
                <div role="tablist" aria-label="Ver resultado por" style={{ display: 'flex', gap: '0.5rem' }}>
                    {[['anuncio', 'Por anúncio'], ['carro', 'Por carro']].map(([id, rotulo]) => (
                        <button key={id} type="button" role="tab" aria-selected={visao === id}
                            className={`inv-filter-btn ${visao === id ? 'active' : ''}`} onClick={() => setVisao(id)}>
                            {rotulo}
                        </button>
                    ))}
                </div>
            )}

            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
                {visao === 'carro' && carros ? (
                    <DesempenhoCarros carros={carros} brl={brl} />
                ) : semNada ? (
                    <div style={{ padding: '2.5rem 1.5rem', textAlign: 'center' }}>
                        <Megaphone size={32} color="#cbd5e1" style={{ marginBottom: '0.75rem' }} />
                        <p style={{ fontWeight: 600, marginBottom: '0.35rem' }}>Nenhum clique em anúncio ainda</p>
                        <p className="text-muted" style={{ fontSize: '0.85rem', lineHeight: 1.5, maxWidth: 420, margin: '0 auto' }}>
                            Assim que alguém entrar no WhatsApp tocando num anúncio, ele aparece aqui —
                            com o criativo, quantos qualificaram, visitaram e compraram.
                        </p>
                    </div>
                ) : (
                    <div style={{ overflowX: 'auto' }}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                            <thead>
                                <tr style={{ background: 'var(--input-bg)' }}>
                                    <Th esquerda>Anúncio</Th>
                                    {['Gasto', 'Leads', 'Qualificados', 'Visitas', 'Vendas', 'Faturamento', 'Margem', 'ROAS'].map(h => <Th key={h}>{h}</Th>)}
                                </tr>
                            </thead>
                            <tbody>
                                {anuncios.map(a => {
                                    // A Meta manda referral tanto de anúncio pago quanto de
                                    // publicação orgânica, mas só o pago tem identificador de
                                    // clique. Sem essa distinção na tela, o lojista compara os
                                    // dois como se fossem campanhas e decide investimento errado.
                                    const organico = a.source_type === 'post';
                                    return (
                                    <tr key={a.source_id} style={{ borderTop: '1px solid var(--border)' }}>
                                        <Td esquerda>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                                                <p style={{ fontWeight: 600 }}>{a.headline || 'Sem título'}</p>
                                                <span style={{
                                                    fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.04em',
                                                    textTransform: 'uppercase', padding: '0.1rem 0.4rem', borderRadius: 4,
                                                    background: organico ? '#f1f5f9' : '#eef2ff',
                                                    color: organico ? '#64748b' : '#4338ca',
                                                }}>
                                                    {organico ? 'publicação' : 'anúncio'}
                                                </span>
                                            </div>
                                            <p className="text-muted" style={{ fontSize: '0.7rem', fontFamily: 'monospace' }}>{a.source_id}</p>
                                            {organico && (
                                                <p className="text-muted" style={{ fontSize: '0.7rem', marginTop: '0.2rem' }}>
                                                    Alcance orgânico — chegou sem clique pago, a Meta não credita
                                                </p>
                                            )}
                                        </Td>
                                        {/* Gasto e os derivados mostram "—" ou somem quando o custo
                                            ainda não foi importado. Zero diria "não custou nada", que
                                            é o oposto de "não sei o custo" — e publicação orgânica
                                            realmente não tem gasto. */}
                                        <Td>{a.gasto > 0 ? brl(a.gasto) : '—'}</Td>
                                        <Td><Contagem n={a.leads} nota={cada(a.custo_por_lead)} /></Td>
                                        <Td><Contagem n={a.qualificados} nota={cada(a.custo_por_qualificado)} /></Td>
                                        <Td><Contagem n={a.visitas} nota={cada(a.custo_por_visita)} /></Td>
                                        <Td><Contagem n={a.vendas} nota={cada(a.custo_por_venda)} cor={a.vendas > 0 ? '#059669' : undefined} /></Td>
                                        <Td>{a.faturamento > 0 ? brl(a.faturamento) : '—'}</Td>
                                        {/* Só entra carro com preço de compra. Dizer quantos ficaram
                                            de fora evita ler uma margem parcial como se fosse a total. */}
                                        <Td forte>
                                            {a.vendas_com_custo > 0 ? brl(a.lucro) : '—'}
                                            {a.vendas_com_custo > 0 && a.vendas_com_custo < a.vendas && (
                                                <span className="text-muted" style={{ display: 'block', fontSize: '0.72rem', fontWeight: 400, marginTop: 2 }}>
                                                    {a.vendas_com_custo} de {a.vendas} vendas
                                                </span>
                                            )}
                                        </Td>
                                        <Td forte cor={a.roas >= 1 ? '#059669' : (a.roas > 0 ? '#dc2626' : undefined)}>{a.roas ? `${a.roas}x` : '—'}</Td>
                                    </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                        {/* Sem esta linha, uma coluna inteira de "—" parece defeito.
                            Dizer que falta importar é a diferença entre "está quebrado"
                            e "falta um passo de configuração". */}
                        {anuncios.every((a) => !a.gasto) && (
                            <p className="text-muted" style={{ fontSize: '0.75rem', padding: '0.75rem 1rem', lineHeight: 1.5 }}>
                                O gasto ainda não foi importado da Meta, por isso gasto, custo e ROAS aparecem como “—”.
                                Assim que a Meta liberar a leitura dos anúncios, a importação roda sozinha toda madrugada.
                            </p>
                        )}
                    </div>
                )}
            </div>

            <p className="text-muted" style={{ fontSize: '0.78rem', lineHeight: 1.55 }}>
                <strong>Qualificado</strong> é o cliente com carro definido, pagamento ou troca informado, e visita
                marcada ou simulação pedida. <strong>Margem</strong> é o valor da venda menos o que a loja pagou no
                carro, e só aparece quando esse valor está preenchido.
            </p>
            {visao === 'carro' ? (
                <p className="text-muted" style={{ fontSize: '0.78rem', lineHeight: 1.55 }}>
                    <strong>Interessado</strong> é quem recebeu a foto do carro, marcou visita ou pediu simulação dele.
                    O <strong>custo de anúncio por carro é uma estimativa</strong>: o anúncio é da loja, então o custo de
                    cada cliente é dividido entre os carros que ele viu.
                </p>
            ) : (<>
                <p className="text-muted" style={{ fontSize: '0.78rem', lineHeight: 1.55 }}>
                    <strong>Anúncio</strong> é a entrega paga: carrega o identificador do clique, e só ela
                    vira conversão devolvida pra Meta. <strong>Publicação</strong> é quem chegou pelo post
                    sem passar pelo clique pago — compartilhamento, feed da página, ou visita ao perfil.
                    Duas linhas com o mesmo título costumam ser o mesmo criativo chegando por esses dois
                    caminhos.
                </p>
                <p className="text-muted" style={{ fontSize: '0.78rem', lineHeight: 1.55 }}>
                    Isso significa que <strong>parte do resultado do seu anúncio é invisível pra Meta</strong>,
                    mas aparece aqui. Ao comparar o custo por lead do gerenciador com o que você vê nesta
                    tela, some as duas linhas do mesmo criativo — senão o anúncio parece pior do que é.
                </p>
            </>)}
        </div>
    );
}
