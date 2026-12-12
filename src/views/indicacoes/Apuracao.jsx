// Apuração (Fase 5): congela posição, total e horário de desempate.
//
// Gerar pode ser repetido enquanto a campanha não está `apurada` — a loja
// revisa os primeiros colocados, invalida o que for fraude e gera de novo.
// "Marcar como apurada" é o passo final: o banco trava tudo depois disso.
import { useEffect, useState } from 'react';
import { Trophy, Download } from 'lucide-react';
import { useAppContext } from '../../context/AppContext.jsx';
import { supabase } from '../../lib/supabase.js';
import { gerarCsv } from '../../lib/indicacao.js';
import { fmtDataHora, baixarArquivo, estiloTabela, th, td } from './comum.js';
import { Modal } from './componentes.jsx';

const Apuracao = ({ campanha, onMudou }) => {
    const { addToast } = useAppContext();
    const [linhas, setLinhas] = useState(null);
    const [recarga, setRecarga] = useState(0);
    const [ocupado, setOcupado] = useState(false);
    const [confirmar, setConfirmar] = useState(false);
    const [agora] = useState(() => Date.now());

    useEffect(() => {
        let cancelado = false;
        (async () => {
            const { data, error } = await supabase.from('indicacao_apuracao')
                .select('posicao, nome, total, atingiu_em, criado_em')
                .eq('campanha_id', campanha.id).order('posicao');
            if (cancelado) return;
            if (error) { console.error('[Indicacoes] apuracao:', error.message); setLinhas([]); return; }
            setLinhas(data ?? []);
        })();
        return () => { cancelado = true; };
    }, [campanha.id, recarga]);

    const terminou = campanha.fim && new Date(campanha.fim).getTime() < agora;
    const apurada = campanha.status === 'apurada';

    const gerar = async () => {
        setOcupado(true);
        const { data, error } = await supabase.rpc('indicacao_apurar', { p_campanha_id: campanha.id });
        setOcupado(false);
        if (error) { addToast(error.message, 'error'); return; }
        addToast(`Apuração gerada: ${data?.colocados ?? 0} participantes com indicação confirmada.`, 'success');
        setRecarga((n) => n + 1);
        onMudou();
    };

    const marcarApurada = async () => {
        setOcupado(true);
        const { error } = await supabase.from('indicacao_campanhas').update({ status: 'apurada' }).eq('id', campanha.id);
        setOcupado(false);
        setConfirmar(false);
        if (error) { addToast(error.message, 'error'); return; }
        addToast('Campanha apurada. O resultado não muda mais.', 'success');
        onMudou();
    };

    const exportar = () => baixarArquivo(`apuracao-${campanha.slug}.csv`, gerarCsv(linhas, [
        { chave: 'posicao', titulo: 'Posição' },
        { chave: 'nome', titulo: 'Nome' },
        { chave: 'total', titulo: 'Indicações confirmadas' },
        { chave: 'atingiu_em', titulo: 'Chegou ao total em (desempate)', fmt: fmtDataHora },
    ]));

    return (
        <div className="card" style={{ padding: 16 }}>
            <h3 style={{ marginTop: 0, fontSize: '1rem', display: 'flex', gap: 8, alignItems: 'center' }}>
                <Trophy size={18} style={{ color: '#d97706' }} /> Apuração
            </h3>
            <p style={{ fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                Ganha quem tiver mais indicações <strong>confirmadas</strong>. Empate: quem chegou primeiro ao total.
                Depois do fim, a campanha não aceita cadastro nem confirmação novos.
            </p>

            {!terminou && !apurada && (
                <p style={{ margin: '0 0 12px' }}>A apuração só pode ser gerada depois do fim ({fmtDataHora(campanha.fim)}).</p>
            )}

            {!apurada && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                    <button className="btn-primary" disabled={!terminou || ocupado} onClick={gerar}>
                        {linhas?.length ? 'Gerar de novo' : 'Gerar apuração'}
                    </button>
                    {linhas?.length > 0 && (
                        <button className="btn-secondary" disabled={ocupado} onClick={() => setConfirmar(true)}>
                            Marcar como apurada
                        </button>
                    )}
                </div>
            )}
            {linhas?.length > 0 && !apurada && (
                <p style={{ fontSize: '0.82rem', color: '#0369a1' }}>
                    Revise os primeiros colocados na aba Indicações. Se invalidar ou restaurar algo, gere a apuração de novo.
                </p>
            )}

            {linhas === null ? <p>Carregando…</p> : linhas.length === 0 ? (
                <p style={{ margin: 0, color: 'var(--text-secondary)' }}>Nenhuma apuração gerada.</p>
            ) : (
                <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>Gerada em {fmtDataHora(linhas[0].criado_em)}</span>
                        <button className="btn-secondary" onClick={exportar} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <Download size={16} /> CSV
                        </button>
                    </div>
                    <table style={estiloTabela}>
                        <thead><tr>
                            <th style={th}>Posição</th><th style={th}>Nome</th><th style={th}>Confirmadas</th><th style={th}>Chegou ao total em</th>
                        </tr></thead>
                        <tbody>
                            {linhas.map((l) => (
                                <tr key={l.posicao}>
                                    <td style={{ ...td, fontWeight: 700 }}>{l.posicao}º</td>
                                    <td style={td}>{l.nome}</td>
                                    <td style={td}>{l.total}</td>
                                    <td style={{ ...td, color: 'var(--text-secondary)' }}>{fmtDataHora(l.atingiu_em)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </>
            )}

            {confirmar && (
                <Modal titulo="Marcar a campanha como apurada?" onFechar={() => setConfirmar(false)} largura={460}
                    rodape={<>
                        <button className="btn-secondary" onClick={() => setConfirmar(false)}>Cancelar</button>
                        <button className="btn-primary" disabled={ocupado} onClick={marcarApurada}>Sim, apurar</button>
                    </>}>
                    <p style={{ marginTop: 0 }}>
                        Isso <strong>trava tudo</strong>: o resultado acima vira o oficial, nenhuma indicação pode mais ser
                        invalidada ou restaurada, e a apuração não pode ser gerada de novo.
                    </p>
                    <p style={{ marginBottom: 0 }}>Confira os primeiros colocados antes de continuar.</p>
                </Modal>
            )}
        </div>
    );
};

export default Apuracao;
