// Números, ranking, indicações e revisão de UMA campanha de indicação.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Download, Lock, Unlock, MessageCircle, RefreshCw } from 'lucide-react';
import { useAppContext } from '../../context/AppContext.jsx';
import { supabase } from '../../lib/supabase.js';
import { calcularAlertas, gerarCsv, variantesTelefone } from '../../lib/indicacao.js';
import { formatarTelefone, normalizarTelefone } from '../../lib/phone.js';
import {
    STATUS_INDICACAO, SITUACAO_FOLLOW, fmtDataHora, buscarTudo, baixarArquivo,
    estiloTabela, th, td,
} from './comum.js';
import { Etiqueta, MotivoModal, Numero, Modal } from './componentes.jsx';
import Seguidores from './Seguidores.jsx';
import Apuracao from './Apuracao.jsx';

const ABAS = [
    { id: 'resumo', rotulo: 'Resumo' },
    { id: 'ranking', rotulo: 'Ranking' },
    { id: 'indicacoes', rotulo: 'Indicações' },
    { id: 'trocar', rotulo: 'Pensam em trocar de carro' },
    { id: 'instagram', rotulo: 'Instagram' },
    { id: 'apuracao', rotulo: 'Apuração' },
];

const tel = (t) => {
    const n = normalizarTelefone(t);
    return formatarTelefone(n.ok ? n.e164 : t);
};

const PainelCampanha = ({ campanha, onMudou }) => {
    const navigate = useNavigate();
    const { addToast } = useAppContext();
    const [aba, setAba] = useState('resumo');
    const [dados, setDados] = useState(null);   // { participantes, ranking, indicacoes, cliques }
    const [erro, setErro] = useState('');
    const [recarga, setRecarga] = useState(0);
    const [revisando, setRevisando] = useState(null);   // { indicacao, acao }
    const [historico, setHistorico] = useState(null);   // { indicacao, linhas }
    const [filtroStatus, setFiltroStatus] = useState('');
    const [filtroPart, setFiltroPart] = useState('');

    const recarregar = useCallback(() => setRecarga((n) => n + 1), []);

    useEffect(() => {
        let cancelado = false;
        (async () => {
            const id = campanha.id;
            const [part, rank, ind, cli] = await Promise.all([
                buscarTudo((de, ate) => supabase.from('indicacao_participantes')
                    .select('id, nome, telefone, origem, confirmado_em, bloqueado, criado_em')
                    .eq('campanha_id', id).order('criado_em').range(de, ate)),
                buscarTudo((de, ate) => supabase.from('indicacao_ranking')
                    .select('*').eq('campanha_id', id).order('posicao').range(de, ate)),
                buscarTudo((de, ate) => supabase.from('indicacoes')
                    .select('id, participante_id, nome, telefone, cidade, instagram, quer_trocar_carro, status, motivo, confirmada_em, situacao_follow, criado_em')
                    .eq('campanha_id', id).order('criado_em', { ascending: false }).range(de, ate)),
                supabase.from('indicacao_cliques').select('id', { count: 'exact', head: true }).eq('campanha_id', id),
            ]);
            if (cancelado) return;
            const falha = part.error || rank.error || ind.error || cli.error;
            if (falha) {
                console.error('[Indicacoes] painel:', falha.message);
                setErro('Não consegui carregar os números da campanha. Tente de novo em instantes.');
                return;
            }
            setErro('');
            setDados({ participantes: part.data, ranking: rank.data, indicacoes: ind.data, cliques: cli.count ?? 0 });
        })();
        return () => { cancelado = true; };
    }, [campanha.id, recarga]);

    const nomes = useMemo(() => new Map((dados?.participantes ?? []).map((p) => [p.id, p.nome])), [dados]);
    const alertas = useMemo(() => (dados ? calcularAlertas(dados.indicacoes, nomes) : []), [dados, nomes]);

    const totais = useMemo(() => {
        if (!dados) return null;
        const ind = dados.indicacoes;
        return {
            links: dados.participantes.filter((p) => p.origem === 'disparo').length,
            participantes: dados.participantes.filter((p) => p.confirmado_em).length,
            cliques: dados.cliques,
            cadastros: ind.length,
            confirmadas: ind.filter((i) => i.status === 'confirmada').length,
            invalidas: ind.filter((i) => i.status === 'invalida').length,
            pendentes: ind.filter((i) => i.status === 'pendente').length,
            seguiram: ind.filter((i) => i.situacao_follow === 'seguiu').length,
        };
    }, [dados]);

    const travada = campanha.status === 'apurada';

    const bloquear = async (participanteId, bloqueado) => {
        const { error } = await supabase.from('indicacao_participantes')
            .update({ bloqueado }).eq('id', participanteId);
        if (error) { addToast(error.message, 'error'); return; }
        addToast(bloqueado ? 'Participante bloqueado: sai do ranking e o link para de funcionar.' : 'Participante desbloqueado.', 'success');
        recarregar();
    };

    const revisar = async (motivo) => {
        const { indicacao, acao } = revisando;
        const { error } = await supabase.rpc('indicacao_revisar', {
            p_indicacao_id: indicacao.id, p_acao: acao, p_motivo: motivo,
        });
        if (error) { addToast(error.message, 'error'); return; }
        addToast(acao === 'invalidar' ? 'Indicação invalidada.' : 'Indicação restaurada.', 'success');
        setRevisando(null);
        recarregar();
    };

    const verHistorico = async (indicacao) => {
        const { data, error } = await supabase.from('indicacao_revisoes')
            .select('acao, motivo, status_antes, status_depois, criado_em')
            .eq('indicacao_id', indicacao.id).order('criado_em', { ascending: false });
        if (error) { addToast(error.message, 'error'); return; }
        setHistorico({ indicacao, linhas: data ?? [] });
    };

    const abrirConversa = async (indicacao) => {
        const variantes = variantesTelefone(indicacao.telefone);
        const { data, error } = await supabase.from('conversations')
            .select('id').in('customer_phone', variantes)
            .order('last_message_at', { ascending: false, nullsFirst: false }).limit(1);
        if (error) { addToast(error.message, 'error'); return; }
        if (!data?.[0]) { addToast('Ainda não há conversa com este número.', 'info'); return; }
        navigate(`/conversas?c=${data[0].id}`);
    };

    const exportarRanking = () => baixarArquivo(`ranking-${campanha.slug}.csv`, gerarCsv(dados.ranking, [
        { chave: 'posicao', titulo: 'Posição' },
        { chave: 'nome', titulo: 'Nome' },
        { chave: 'origem', titulo: 'Origem' },
        { chave: 'cliques', titulo: 'Cliques' },
        { chave: 'cadastros', titulo: 'Cadastros' },
        { chave: 'confirmadas', titulo: 'Confirmadas' },
        { chave: 'invalidas', titulo: 'Inválidas' },
        { chave: 'seguiram', titulo: 'Seguiram' },
        { chave: 'atingiu_em', titulo: 'Chegou ao total em', fmt: (v) => (v ? fmtDataHora(v) : '') },
        { chave: 'bloqueado', titulo: 'Bloqueado', fmt: (v) => (v ? 'sim' : 'não') },
    ]));

    const exportarIndicacoes = () => baixarArquivo(`indicacoes-${campanha.slug}.csv`, gerarCsv(dados.indicacoes, [
        { chave: 'criado_em', titulo: 'Cadastro', fmt: fmtDataHora },
        { chave: 'participante_id', titulo: 'Indicado por', fmt: (v) => nomes.get(v) ?? '' },
        { chave: 'nome', titulo: 'Nome' },
        { chave: 'telefone', titulo: 'WhatsApp' },
        { chave: 'cidade', titulo: 'Cidade' },
        { chave: 'instagram', titulo: 'Instagram', fmt: (v) => (v ? `@${v}` : '') },
        { chave: 'quer_trocar_carro', titulo: 'Pensa em trocar', fmt: (v) => (v == null ? '' : v ? 'sim' : 'não') },
        { chave: 'status', titulo: 'Situação', fmt: (v) => STATUS_INDICACAO[v]?.label ?? v },
        { chave: 'motivo', titulo: 'Motivo' },
        { chave: 'confirmada_em', titulo: 'Confirmada em', fmt: (v) => (v ? fmtDataHora(v) : '') },
        { chave: 'situacao_follow', titulo: 'Instagram (métrica)', fmt: (v) => SITUACAO_FOLLOW[v] ?? '' },
    ]));

    if (erro) {
        return (
            <div className="card" style={{ padding: 16 }}>
                <p style={{ color: '#dc2626', marginTop: 0 }}>{erro}</p>
                <button className="btn-secondary" onClick={recarregar}>Tentar de novo</button>
            </div>
        );
    }
    if (!dados) return <p style={{ color: 'var(--text-secondary)' }}>Carregando números…</p>;

    const indicacoesFiltradas = dados.indicacoes.filter((i) =>
        (!filtroStatus || i.status === filtroStatus) && (!filtroPart || i.participante_id === filtroPart));
    const queremTrocar = dados.indicacoes.filter((i) => i.quer_trocar_carro && i.status === 'confirmada');

    const botaoAba = (a) => (
        <button key={a.id} onClick={() => setAba(a.id)}
            className={aba === a.id ? 'btn-primary' : 'btn-secondary'}
            style={{ padding: '6px 12px', fontSize: '0.85rem' }}>
            {a.rotulo}
            {a.id === 'resumo' && alertas.length > 0 && ` (${alertas.length} alerta${alertas.length > 1 ? 's' : ''})`}
            {a.id === 'trocar' && ` (${queremTrocar.length})`}
        </button>
    );

    return (
        <div>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: '1rem', alignItems: 'center' }}>
                {ABAS.map(botaoAba)}
                <button className="icon-btn" title="Atualizar números" onClick={recarregar} style={{ marginLeft: 'auto' }}>
                    <RefreshCw size={16} />
                </button>
            </div>

            {aba === 'resumo' && (
                <>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: '1rem' }}>
                        <Numero rotulo="Links enviados" valor={totais.links} dica="Clientes que receberam o link no disparo" />
                        <Numero rotulo="Participantes" valor={totais.participantes} dica="Inclui quem entrou pelo link geral e amigos que viraram participantes" />
                        <Numero rotulo="Cliques" valor={totais.cliques} dica="No máximo 1 por visitante por dia" />
                        <Numero rotulo="Cadastros" valor={totais.cadastros} />
                        <Numero rotulo="Confirmadas" valor={totais.confirmadas} cor="#059669" />
                        <Numero rotulo="Aguardando confirmação" valor={totais.pendentes} cor="#d97706" />
                        <Numero rotulo="Inválidas" valor={totais.invalidas} cor="#dc2626" />
                        <Numero rotulo="Seguiram no Instagram" valor={totais.seguiram} dica="Só métrica. Seguir não dá ponto." />
                    </div>
                    <div className="card" style={{ padding: 16 }}>
                        <h3 style={{ marginTop: 0, fontSize: '1rem', display: 'flex', gap: 8, alignItems: 'center' }}>
                            <AlertTriangle size={18} style={{ color: '#d97706' }} /> Alertas para revisar
                        </h3>
                        {alertas.length === 0 ? (
                            <p style={{ margin: 0, color: 'var(--text-secondary)' }}>Nada fora do comum até agora.</p>
                        ) : (
                            <ul style={{ margin: 0, paddingLeft: 18 }}>
                                {alertas.map((a, k) => (
                                    <li key={k} style={{ marginBottom: 6 }}>
                                        {a.texto}
                                        {a.participante_id && (
                                            <button className="btn-text" style={{ marginLeft: 8 }}
                                                onClick={() => { setFiltroPart(a.participante_id); setFiltroStatus(''); setAba('indicacoes'); }}>
                                                ver indicações
                                            </button>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        )}
                        <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginBottom: 0 }}>
                            Alerta não invalida nada sozinho: confira e, se for o caso, invalide a indicação ou bloqueie o participante.
                        </p>
                    </div>
                </>
            )}

            {aba === 'ranking' && (
                <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 14px' }}>
                        <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                            Ordem: mais indicações confirmadas. Empate: quem chegou primeiro ao total. Seguir no Instagram não conta.
                        </span>
                        <button className="btn-secondary" onClick={exportarRanking} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <Download size={16} /> CSV
                        </button>
                    </div>
                    <table style={estiloTabela}>
                        <thead><tr>
                            <th style={th}>#</th><th style={th}>Cliente</th><th style={th}>Cliques</th><th style={th}>Cadastros</th>
                            <th style={th}>Confirmadas</th><th style={th}>Inválidas</th><th style={th}>Seguiram</th><th style={th} />
                        </tr></thead>
                        <tbody>
                            {dados.ranking.length === 0 && (
                                <tr><td style={td} colSpan={8}>Ninguém participando ainda.</td></tr>
                            )}
                            {dados.ranking.map((r) => (
                                <tr key={r.participante_id} style={{ opacity: r.bloqueado ? 0.5 : 1 }}>
                                    <td style={td}>{r.bloqueado ? '—' : r.posicao}</td>
                                    <td style={td}>
                                        <strong>{r.nome}</strong>
                                        {r.bloqueado && <span style={{ color: '#dc2626', marginLeft: 6, fontSize: '0.75rem' }}>bloqueado</span>}
                                        <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                                            {r.origem === 'disparo' ? 'recebeu no disparo' : r.origem === 'geral' ? 'link geral' : 'amigo indicado'}
                                        </div>
                                    </td>
                                    <td style={td}>{r.cliques}</td>
                                    <td style={td}>{r.cadastros}</td>
                                    <td style={{ ...td, fontWeight: 700 }}>{r.confirmadas}</td>
                                    <td style={td}>{r.invalidas}</td>
                                    <td style={td}>{r.seguiram}</td>
                                    <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                        <button className="btn-text" onClick={() => { setFiltroPart(r.participante_id); setFiltroStatus(''); setAba('indicacoes'); }}>
                                            Indicações
                                        </button>
                                        {!travada && (
                                            <button className="icon-btn" title={r.bloqueado ? 'Desbloquear' : 'Bloquear (fraude)'}
                                                onClick={() => bloquear(r.participante_id, !r.bloqueado)}>
                                                {r.bloqueado ? <Unlock size={16} /> : <Lock size={16} />}
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {aba === 'indicacoes' && (
                <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '12px 14px' }}>
                        <select value={filtroStatus} onChange={(e) => setFiltroStatus(e.target.value)}>
                            <option value="">Todas as situações</option>
                            {Object.entries(STATUS_INDICACAO).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                        </select>
                        <select value={filtroPart} onChange={(e) => setFiltroPart(e.target.value)}>
                            <option value="">Todos os participantes</option>
                            {dados.participantes.map((p) => <option key={p.id} value={p.id}>{p.nome}</option>)}
                        </select>
                        <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>{indicacoesFiltradas.length} indicações</span>
                        <button className="btn-secondary" onClick={exportarIndicacoes}
                            style={{ display: 'flex', gap: 6, alignItems: 'center', marginLeft: 'auto' }}>
                            <Download size={16} /> CSV
                        </button>
                    </div>
                    <table style={estiloTabela}>
                        <thead><tr>
                            <th style={th}>Indicado</th><th style={th}>Indicado por</th><th style={th}>Cidade</th>
                            <th style={th}>Situação</th><th style={th}>Quando</th><th style={th} />
                        </tr></thead>
                        <tbody>
                            {indicacoesFiltradas.length === 0 && (
                                <tr><td style={td} colSpan={6}>Nenhuma indicação com esse filtro.</td></tr>
                            )}
                            {indicacoesFiltradas.map((i) => (
                                <tr key={i.id}>
                                    <td style={td}>
                                        <strong>{i.nome}</strong>
                                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                                            {tel(i.telefone)}{i.instagram ? ` · @${i.instagram}` : ''}
                                        </div>
                                    </td>
                                    <td style={td}>{nomes.get(i.participante_id) ?? '—'}</td>
                                    <td style={td}>{i.cidade ?? '—'}</td>
                                    <td style={td}>
                                        <Etiqueta mapa={STATUS_INDICACAO} valor={i.status} />
                                        {i.motivo && <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: 4 }}>{i.motivo}</div>}
                                    </td>
                                    <td style={{ ...td, color: 'var(--text-secondary)' }}>{fmtDataHora(i.confirmada_em ?? i.criado_em)}</td>
                                    <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                        {!travada && i.status !== 'invalida' && (
                                            <button className="btn-text" onClick={() => setRevisando({ indicacao: i, acao: 'invalidar' })}>Invalidar</button>
                                        )}
                                        {!travada && i.status === 'invalida' && (
                                            <button className="btn-text" onClick={() => setRevisando({ indicacao: i, acao: 'restaurar' })}>Restaurar</button>
                                        )}
                                        <button className="btn-text" onClick={() => verHistorico(i)}>Histórico</button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {aba === 'trocar' && (
                <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
                    <p style={{ padding: '12px 14px', margin: 0, fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                        Indicados confirmados que responderam que pensam em trocar de carro. São os contatos mais quentes da campanha.
                    </p>
                    <table style={estiloTabela}>
                        <thead><tr>
                            <th style={th}>Nome</th><th style={th}>WhatsApp</th><th style={th}>Cidade</th>
                            <th style={th}>Indicado por</th><th style={th}>Confirmou em</th><th style={th} />
                        </tr></thead>
                        <tbody>
                            {queremTrocar.length === 0 && <tr><td style={td} colSpan={6}>Ninguém ainda.</td></tr>}
                            {queremTrocar.map((i) => (
                                <tr key={i.id}>
                                    <td style={td}><strong>{i.nome}</strong></td>
                                    <td style={td}>{tel(i.telefone)}</td>
                                    <td style={td}>{i.cidade ?? '—'}</td>
                                    <td style={td}>{nomes.get(i.participante_id) ?? '—'}</td>
                                    <td style={{ ...td, color: 'var(--text-secondary)' }}>{fmtDataHora(i.confirmada_em)}</td>
                                    <td style={{ ...td, textAlign: 'right' }}>
                                        <button className="btn-secondary" onClick={() => abrirConversa(i)}
                                            style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '6px 10px' }}>
                                            <MessageCircle size={15} /> Abrir conversa
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {aba === 'instagram' && (
                <Seguidores campanha={campanha} indicacoes={dados.indicacoes} onImportou={recarregar} />
            )}

            {aba === 'apuracao' && (
                <Apuracao campanha={campanha} onMudou={() => { recarregar(); onMudou(); }} />
            )}

            {revisando && (
                <MotivoModal
                    titulo={revisando.acao === 'invalidar' ? `Invalidar a indicação de ${revisando.indicacao.nome}?` : `Restaurar a indicação de ${revisando.indicacao.nome}?`}
                    explicacao={revisando.acao === 'invalidar'
                        ? 'Ela deixa de contar no ranking. Dá para restaurar depois, também com motivo.'
                        : 'Volta como confirmada se a pessoa chegou a mandar o código pelo WhatsApp; se não, volta como pendente.'}
                    botao={revisando.acao === 'invalidar' ? 'Invalidar' : 'Restaurar'}
                    onConfirmar={revisar}
                    onFechar={() => setRevisando(null)} />
            )}

            {historico && (
                <Modal titulo={`Histórico — ${historico.indicacao.nome}`} onFechar={() => setHistorico(null)} largura={520}>
                    <p style={{ marginTop: 0, fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                        Cadastro em {fmtDataHora(historico.indicacao.criado_em)}
                        {historico.indicacao.confirmada_em ? ` · confirmada em ${fmtDataHora(historico.indicacao.confirmada_em)}` : ''}
                    </p>
                    {historico.linhas.length === 0 ? (
                        <p style={{ margin: 0 }}>Nenhuma revisão feita pela loja.</p>
                    ) : (
                        <ul style={{ margin: 0, paddingLeft: 18 }}>
                            {historico.linhas.map((h, k) => (
                                <li key={k} style={{ marginBottom: 8 }}>
                                    <strong>{h.acao === 'invalidar' ? 'Invalidada' : 'Restaurada'}</strong> em {fmtDataHora(h.criado_em)}
                                    {' '}({STATUS_INDICACAO[h.status_antes]?.label ?? h.status_antes} → {STATUS_INDICACAO[h.status_depois]?.label ?? h.status_depois})
                                    <div style={{ fontSize: '0.85rem' }}>Motivo: {h.motivo}</div>
                                </li>
                            ))}
                        </ul>
                    )}
                </Modal>
            )}
        </div>
    );
};

export default PainelCampanha;
