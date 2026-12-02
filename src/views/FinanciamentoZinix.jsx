import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Landmark, X, RefreshCw, Send, ChevronDown, ChevronUp } from 'lucide-react';
import { useAppContext } from '../context/AppContext.jsx';
import { supabase } from '../lib/supabase.js';
import { useDinheiro } from '../lib/useDinheiro.js';
import { propostas, melhorPorPrazo, ESTADOS_FINAIS } from '../../supabase/functions/_shared/zinix.ts';

// Fase 2 da ficha de financiamento: a ponte com a Zinix.
//
// A chave da API mora só no servidor (função `zinix`); daqui saem apenas
// pedidos com o token do lojista. Simular é a ÚNICA ação que gasta crédito —
// por isso fica atrás de um modal de confirmação com a versão do carro.

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;

function useZinix() {
    const { session } = useAppContext();
    return useCallback(async (acao, dados = {}) => {
        const r = await fetch(`${SUPABASE_URL}/functions/v1/zinix`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
            body: JSON.stringify({ acao, ...dados }),
        });
        let corpo = {};
        try { corpo = await r.json(); } catch { /* resposta vazia */ }
        if (!r.ok) throw new Error(corpo.error || `Erro ${r.status}`);
        return corpo;
    }, [session?.access_token]);
}

const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

const STATUS_BANCO = {
    active: ['Ativo', '#10b981'], pending: ['Em habilitação', '#f59e0b'], validating: ['Validando', '#f59e0b'],
    not_configured: ['Não configurado', '#94a3b8'], error: ['Pendência', '#ef4444'], disabled: ['Desativado', '#94a3b8'],
};

// ── Integração (topo da tela) ───────────────────────────────────────────────

export const PainelIntegracao = ({ onEstado }) => {
    const { user, companySettings, refreshCompanySettings, addToast } = useAppContext();
    const zinix = useZinix();
    const [estado, setEstado] = useState(null);
    const [carregando, setCarregando] = useState(true);
    const [codigo, setCodigo] = useState(companySettings?.zinix_legal_entity_id || '');
    const [salvando, setSalvando] = useState(false);
    const [aberto, setAberto] = useState(false);

    // Busca sem setState síncrono: o "carregando" só muda dentro do .then, que
    // é o que a regra do React pede pra efeito.
    const buscar = useCallback(() => zinix('estado')
        .then((e) => { setEstado(e); onEstado?.(e); })
        .catch((err) => setEstado({ erro: err.message }))
        .finally(() => setCarregando(false)), [zinix, onEstado]);

    useEffect(() => { buscar(); }, [buscar]);

    const carregar = () => { setCarregando(true); buscar(); };

    const salvarCodigo = async () => {
        const v = codigo.trim();
        if (v && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
            addToast('O código da loja na Zinix é um UUID (ex.: 8b7c9d12-3456-4789-8abc-def012345678).', 'error');
            return;
        }
        setSalvando(true);
        const { error } = await supabase.from('company_settings')
            .update({ zinix_legal_entity_id: v || null }).eq('user_id', user.id);
        setSalvando(false);
        if (error) { addToast('Não consegui salvar o código.', 'error'); return; }
        await refreshCompanySettings?.();
        addToast('Código da loja salvo.', 'success');
        carregar();
    };

    const b = estado?.billing;
    const ativos = (estado?.bancos || []).filter((x) => x.enabled_for_simulation);
    const pronta = estado?.chave && estado?.legal_entity_id && ativos.length > 0;

    let resumo;
    if (carregando) resumo = 'Conferindo a integração…';
    else if (!estado?.chave) resumo = 'Aguardando a chave da API da Zinix ser instalada no servidor.';
    else if (!estado?.legal_entity_id) resumo = 'Falta colar o código da loja na Zinix.';
    else if (estado?.erro) resumo = estado.erro;
    else if (!ativos.length) resumo = 'Nenhum banco ativo ainda. A equipe da Zinix habilita os bancos da loja.';
    else resumo = `${ativos.length} ${ativos.length === 1 ? 'banco ativo' : 'bancos ativos'}`
        + (b ? ` · ${b.mode === 'unlimited' ? 'consultas ilimitadas' : `${b.balance ?? b.monthly_quota_remaining ?? 0} consultas disponíveis`}` : '');

    return (
        <div className="card" style={{ padding: '14px 18px' }}>
            <div onClick={() => setAberto((a) => !a)} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                <Landmark size={18} style={{ color: pronta ? '#10b981' : 'var(--text-secondary)' }} />
                <div style={{ flex: 1, fontSize: '0.85rem', lineHeight: 1.45 }}>
                    <strong>Simulação nos bancos (Zinix)</strong>
                    <div className="text-muted" style={{ fontSize: '0.8rem' }}>{resumo}</div>
                </div>
                {aberto ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </div>
            {aberto && (
                <div style={{ marginTop: 12, display: 'grid', gap: 12 }}>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
                        <label style={{ flex: '1 1 320px' }}>
                            <span style={{ fontSize: '0.7rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
                                Código da loja na Zinix (legal_entity_id)
                            </span>
                            <input value={codigo} onChange={(e) => setCodigo(e.target.value)} placeholder="UUID enviado pela Zinix"
                                style={{ width: '100%', padding: '0.55rem 0.75rem', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text-primary)', boxSizing: 'border-box', fontFamily: 'monospace', fontSize: '0.8rem' }} />
                        </label>
                        <button className="btn-primary" onClick={salvarCodigo} disabled={salvando}>Salvar</button>
                        <button className="btn-secondary" onClick={carregar} disabled={carregando}><RefreshCw size={14} /> Conferir</button>
                    </div>
                    {estado?.bancos?.length > 0 && (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                            {estado.bancos.map((x) => {
                                const [rot, cor] = STATUS_BANCO[x.status] || [x.status, '#94a3b8'];
                                return (
                                    <span key={x.code} className="status-badge"
                                        title={x.message || (x.health === 'credential_error' ? 'Senha do banco recusada' : '')}
                                        style={{ background: `color-mix(in srgb, ${cor} 14%, transparent)`, color: cor }}>
                                        {x.name}: {x.health === 'credential_error' ? 'senha recusada' : rot}
                                    </span>
                                );
                            })}
                        </div>
                    )}
                    {b && b.mode !== 'unlimited' && (
                        <div className="text-muted" style={{ fontSize: '0.78rem' }}>
                            Mês {b.current_period}: {b.monthly_unique_cpfs_used} CPFs usados de {b.monthly_quota ?? '?'}.
                            Simular de novo um CPF já usado no mês não gasta consulta.
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

// ── Modal: escolher a versão do carro e confirmar o envio ───────────────────

const sel = {
    width: '100%', padding: '0.55rem 0.75rem', borderRadius: 10, border: '1px solid var(--border)',
    background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.85rem', boxSizing: 'border-box',
};

export const SimularModal = ({ ficha, carro, onFechar, onEnviada }) => {
    const { addToast } = useAppContext();
    const { dinheiro } = useDinheiro();
    const zinix = useZinix();
    const tipo = norm(carro?.vehicle_type).startsWith('moto') ? 'motorcycle' : 'car';
    const salvo = carro?.zinix_veiculo || null;

    const [marcas, setMarcas] = useState([]);
    const [modelos, setModelos] = useState([]);
    const [versoes, setVersoes] = useState([]);
    const [marca, setMarca] = useState(salvo ? { code: salvo.brand_code, name: salvo.brand_name } : null);
    const [modelo, setModelo] = useState(salvo ? { code: salvo.model_code, name: salvo.model_name } : null);
    const [versao, setVersao] = useState(salvo ? { code: salvo.version_code, name: salvo.version_name } : null);
    const [anoFab, setAnoFab] = useState(salvo?.manufacture_year || carro?.year || '');
    const [anoMod, setAnoMod] = useState(salvo?.model_year || carro?.model_year || carro?.year || '');
    const [zeroKm, setZeroKm] = useState(salvo?.zero_km ?? false);
    const [carregando, setCarregando] = useState('');
    const [enviando, setEnviando] = useState(false);

    // Marcas: já escolhe a do carro quando o nome bate.
    useEffect(() => {
        let vivo = true;
        setCarregando('marcas');
        zinix('catalogo', { nivel: 'marcas', tipo })
            .then(({ itens }) => {
                if (!vivo) return;
                setMarcas(itens);
                if (!salvo) {
                    const m = itens.find((i) => norm(i.name) === norm(carro?.brand))
                        || itens.find((i) => norm(i.name).includes(norm(carro?.brand)) || norm(carro?.brand).includes(norm(i.name)));
                    if (m) setMarca(m);
                }
            })
            .catch((e) => addToast(e.message, 'error'))
            .finally(() => vivo && setCarregando(''));
        return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        if (!marca) return;
        let vivo = true;
        setCarregando('modelos');
        zinix('catalogo', { nivel: 'modelos', tipo, brand_code: marca.code })
            .then(({ itens }) => {
                if (!vivo) return;
                setModelos(itens);
                if (!salvo || salvo.brand_code !== marca.code) {
                    const primeira = norm(carro?.model).split(/\s+/)[0];
                    const candidatos = itens.filter((i) => primeira && norm(i.name).includes(primeira));
                    setModelo(candidatos.length === 1 ? candidatos[0] : null);
                }
            })
            .catch((e) => addToast(e.message, 'error'))
            .finally(() => vivo && setCarregando(''));
        return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [marca?.code]);

    useEffect(() => {
        if (!marca || !modelo || !anoFab || !anoMod) return;
        let vivo = true;
        setCarregando('versoes');
        zinix('catalogo', {
            nivel: 'versoes', tipo, brand_code: marca.code, model_code: modelo.code,
            manufacture_year: Number(anoFab), model_year: Number(anoMod),
        })
            .then(({ itens }) => { if (vivo) setVersoes(itens); })
            .catch((e) => addToast(e.message, 'error'))
            .finally(() => vivo && setCarregando(''));
        return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [marca?.code, modelo?.code, anoFab, anoMod]);

    const pronto = marca && modelo && versao && anoFab && anoMod && Number(anoMod) >= Number(anoFab);

    const enviar = async () => {
        setEnviando(true);
        try {
            const veiculo = {
                type: tipo,
                brand_code: marca.code, brand_name: marca.name,
                model_code: modelo.code, model_name: modelo.name,
                version_code: versao.code, version_name: versao.name,
                manufacture_year: Number(anoFab), model_year: Number(anoMod), zero_km: zeroKm,
            };
            const r = await zinix('simular', { ficha_id: ficha.id, veiculo, salvar_no_carro: true });
            addToast(r.repetida ? 'Essa simulação já tinha sido enviada.' : 'Enviada aos bancos. O resultado leva até uns 3 minutos.', 'success');
            onEnviada?.(r.simulacao);
            onFechar();
        } catch (e) {
            addToast(e.message, 'error');
        }
        setEnviando(false);
    };

    const opcao = (lista, atual, set, chave) => (
        <select style={sel} value={atual?.code || ''} disabled={!lista.length && !atual}
            onChange={(e) => set(lista.find((i) => i.code === e.target.value) || null)}>
            <option value="">{carregando === chave ? 'Carregando…' : '— escolher —'}</option>
            {atual && !lista.some((i) => i.code === atual.code) && <option value={atual.code}>{atual.name}</option>}
            {lista.map((i) => <option key={i.code} value={i.code}>{i.name}</option>)}
        </select>
    );

    return (
        <div className="modal-overlay" onClick={onFechar}>
            <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
                <div className="modal-header">
                    <h2>Simular nos bancos</h2>
                    <button className="close-btn" onClick={onFechar}><X size={22} /></button>
                </div>
                <div style={{ padding: '0 1.5rem 1.5rem', display: 'grid', gap: 12 }}>
                    <p className="text-muted" style={{ fontSize: '0.82rem', lineHeight: 1.5 }}>
                        {carro ? `${carro.brand} ${carro.model} ${carro.version || ''} ${carro.year || ''}` : ''} ·{' '}
                        {dinheiro(ficha.valor_veiculo, { max: 0 })} · entrada {dinheiro(ficha.valor_entrada, { max: 0 })} ·{' '}
                        {(ficha.prazos || []).join('/')}x
                        <br />Escolha a versão no catálogo da Zinix. Fica salva neste carro para as próximas fichas.
                    </p>
                    <label><span className="text-muted" style={{ fontSize: '0.72rem' }}>MARCA</span>{opcao(marcas, marca, (v) => { setMarca(v); setModelo(null); setVersao(null); setVersoes([]); }, 'marcas')}</label>
                    <label><span className="text-muted" style={{ fontSize: '0.72rem' }}>MODELO</span>{opcao(modelos, modelo, (v) => { setModelo(v); setVersao(null); setVersoes([]); }, 'modelos')}</label>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 10, alignItems: 'end' }}>
                        <label><span className="text-muted" style={{ fontSize: '0.72rem' }}>ANO FABRICAÇÃO</span>
                            <input style={sel} type="number" value={anoFab} onChange={(e) => { setAnoFab(e.target.value); setVersao(null); }} /></label>
                        <label><span className="text-muted" style={{ fontSize: '0.72rem' }}>ANO MODELO</span>
                            <input style={sel} type="number" value={anoMod} onChange={(e) => { setAnoMod(e.target.value); setVersao(null); }} /></label>
                        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: '0.82rem', paddingBottom: 8 }}>
                            <input type="checkbox" checked={zeroKm} onChange={(e) => setZeroKm(e.target.checked)} /> 0 km
                        </label>
                    </div>
                    <label><span className="text-muted" style={{ fontSize: '0.72rem' }}>VERSÃO</span>{opcao(versoes, versao, setVersao, 'versoes')}</label>
                    <div style={{
                        fontSize: '0.78rem', lineHeight: 1.45, padding: '8px 10px', borderRadius: 8,
                        background: 'color-mix(in srgb, #f59e0b 12%, transparent)', color: 'var(--text-primary)',
                    }}>
                        Isto envia os dados de <strong>{ficha.nome_completo}</strong> para os bancos ativos da loja e usa
                        1 consulta do plano (se o CPF ainda não foi simulado este mês).
                    </div>
                    <button className="btn-primary" disabled={!pronto || enviando} onClick={enviar} style={{ justifyContent: 'center' }}>
                        {enviando ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> : <Landmark size={15} />}
                        Enviar para os bancos
                    </button>
                </div>
            </div>
        </div>
    );
};

// ── Resultado da simulação + envio ao cliente ───────────────────────────────

const ROTULO_SIM = {
    queued: 'Na fila', processing: 'Consultando os bancos', completed: 'Concluída', partial: 'Concluída (parcial)',
    failed: 'Falhou', expired: 'Expirada', sem_resposta: 'Sem resposta',
};

function textoParaCliente(ficha, carro, melhores, nomeBanco, dinheiro) {
    const primeiro = String(ficha.nome_completo || '').split(' ')[0];
    const nomeCarro = carro ? `${carro.model}${carro.year ? ` ${carro.year}` : ''}` : 'carro';
    const linhas = melhores.map((p) =>
        `• ${p.parcelas}x de ${dinheiro(p.valor_parcela)} (${nomeBanco(p.banco)}${p.taxa_mensal != null ? `, ${String(p.taxa_mensal).replace('.', ',')}% a.m.` : ''})`);
    return `${primeiro}, saiu a simulação do seu financiamento do ${nomeCarro}, com entrada de ${dinheiro(ficha.valor_entrada, { max: 0 })}:\n\n`
        + `${linhas.join('\n')}\n\n`
        + 'São condições de simulação, ainda sujeitas à aprovação de crédito do banco. Qual delas fica melhor pra você?';
}

export const Simulacoes = ({ ficha, carro, bancos, recarregarFicha, versao }) => {
    const { addToast, session } = useAppContext();
    const { dinheiro } = useDinheiro();
    const zinix = useZinix();
    const [lista, setLista] = useState([]);
    const [verTodas, setVerTodas] = useState(false);
    const [texto, setTexto] = useState(null);
    const [enviando, setEnviando] = useState(false);

    const nomeBanco = useCallback((code) => (bancos || []).find((b) => b.code === code)?.name || String(code).toUpperCase(), [bancos]);

    const carregar = useCallback(async () => {
        const { data } = await supabase.from('simulacoes_financiamento')
            .select('*').eq('ficha_id', ficha.id).order('created_at', { ascending: false }).limit(5);
        setLista(data || []);
    }, [ficha.id]);

    useEffect(() => { carregar(); }, [carregar, versao]);

    // Enquanto alguma estiver em andamento, pergunta a cada 20 s — o intervalo
    // que a Zinix exige. O cron faz o mesmo em segundo plano; isto só deixa a
    // tela viva pra quem está olhando.
    const andamento = lista.find((s) => !ESTADOS_FINAIS.has(s.status) && s.status !== 'sem_resposta');
    useEffect(() => {
        if (!andamento) return;
        const t = setInterval(async () => {
            try {
                const { simulacao } = await zinix('consultar', { simulacao_id: andamento.id });
                setLista((prev) => prev.map((s) => (s.id === simulacao.id ? simulacao : s)));
                if (ESTADOS_FINAIS.has(simulacao.status)) recarregarFicha?.();
            } catch { /* o cron segue acompanhando */ }
        }, 20_000);
        return () => clearInterval(t);
    }, [andamento, zinix, recarregarFicha]);

    const atual = lista[0];
    const todas = useMemo(() => propostas(atual?.resultado?.results), [atual]);
    const melhores = useMemo(() => melhorPorPrazo(todas), [todas]);

    if (!atual) return null;

    const resultados = atual.resultado?.results || [];
    const semProposta = resultados.filter((r) => r.status !== 'completed' || !(r.conditions || []).length);
    const progresso = atual.resultado?.progress;

    const enviarAoCliente = async () => {
        if (!ficha.conversation_id) { addToast('Esta ficha não tem conversa ligada.', 'error'); return; }
        setEnviando(true);
        try {
            const r = await fetch(`${SUPABASE_URL}/functions/v1/send-agent-message`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token}` },
                body: JSON.stringify({ conversation_id: ficha.conversation_id, text: texto }),
            });
            const corpo = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(corpo.error || corpo.aviso || 'Não foi possível enviar.');
            addToast('Enviado ao cliente pelo WhatsApp.', 'success');
            setTexto(null);
        } catch (e) {
            addToast(e.message, 'error');
        }
        setEnviando(false);
    };

    return (
        <div style={{ marginTop: 14, padding: '12px 14px', borderRadius: 12, border: '1px solid var(--border)' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Landmark size={16} />
                <strong style={{ fontSize: '0.9rem' }}>Simulação nos bancos</strong>
                <span className="status-badge" style={{ background: 'var(--input-bg)', color: 'var(--text-primary)' }}>
                    {andamento && <Loader2 size={11} style={{ animation: 'spin 1s linear infinite' }} />}
                    {ROTULO_SIM[atual.status] || atual.status}
                    {andamento && progresso ? ` · ${progresso.finished_banks}/${progresso.expected_banks} bancos` : ''}
                </span>
                <span className="text-muted" style={{ fontSize: '0.75rem', marginLeft: 'auto' }}>
                    {new Date(atual.created_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                </span>
            </div>

            {andamento && (
                <p className="text-muted" style={{ fontSize: '0.8rem', marginTop: 8 }}>
                    Os bancos levam até uns 3 minutos. Pode sair da tela: avisamos quando voltar.
                </p>
            )}

            {!andamento && melhores.length > 0 && (
                <>
                    <div style={{ overflowX: 'auto', marginTop: 10 }}>
                        <table style={{ width: '100%', fontSize: '0.82rem', borderCollapse: 'collapse' }}>
                            <thead>
                                <tr className="text-muted" style={{ textAlign: 'left', fontSize: '0.72rem' }}>
                                    <th style={{ padding: 4 }}>Prazo</th><th>Parcela</th><th>Banco</th><th>Taxa a.m.</th><th>CET a.a.</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(verTodas ? todas : melhores).map((p, i) => (
                                    <tr key={`${p.banco}-${p.parcelas}-${i}`} style={{ borderTop: '1px solid var(--border)' }}>
                                        <td style={{ padding: '6px 4px' }}>{p.parcelas}x</td>
                                        <td style={{ fontWeight: 700 }}>{dinheiro(p.valor_parcela)}</td>
                                        <td>{nomeBanco(p.banco)}</td>
                                        <td>{p.taxa_mensal != null ? `${String(p.taxa_mensal).replace('.', ',')}%${p.taxa_estimada ? '*' : ''}` : '—'}</td>
                                        <td>{p.cet_anual != null ? `${String(p.cet_anual).replace('.', ',')}%` : '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8, alignItems: 'center' }}>
                        {todas.length > melhores.length && (
                            <button className="btn-secondary" style={{ fontSize: '0.78rem', padding: '4px 10px' }} onClick={() => setVerTodas((v) => !v)}>
                                {verTodas ? 'Só a melhor de cada prazo' : `Ver todas as ${todas.length} ofertas`}
                            </button>
                        )}
                        {todas.some((p) => p.taxa_estimada) && <span className="text-muted" style={{ fontSize: '0.72rem' }}>* taxa estimada pela Zinix</span>}
                        <button className="btn-primary" style={{ marginLeft: 'auto' }}
                            onClick={() => setTexto(textoParaCliente(ficha, carro, melhores, nomeBanco, dinheiro))}>
                            <Send size={14} /> Mandar ao cliente
                        </button>
                    </div>
                </>
            )}

            {!andamento && melhores.length === 0 && (
                <p style={{ fontSize: '0.82rem', marginTop: 8 }}>
                    Nenhum banco devolveu proposta.
                    {atual.erro?.message ? ` ${atual.erro.message}` : ''}
                </p>
            )}

            {!andamento && semProposta.length > 0 && (
                <details style={{ marginTop: 8, fontSize: '0.78rem' }}>
                    <summary className="text-muted" style={{ cursor: 'pointer' }}>
                        {semProposta.length} {semProposta.length === 1 ? 'banco não retornou' : 'bancos não retornaram'} proposta
                    </summary>
                    <ul style={{ marginTop: 6, paddingLeft: 16, listStyle: 'disc', lineHeight: 1.5 }}>
                        {semProposta.map((r) => (
                            <li key={r.bank}>
                                <strong>{nomeBanco(r.bank)}</strong>: {r.status === 'rejected' ? 'recusou' : r.status}
                                {(r.issues || []).slice(0, 2).map((x, i) => <span key={i} className="text-muted"> · {x.message}</span>)}
                                {r.error?.message && <span className="text-muted"> · {r.error.message}</span>}
                            </li>
                        ))}
                    </ul>
                </details>
            )}

            {texto !== null && (
                <div style={{ marginTop: 12 }}>
                    <p className="text-muted" style={{ fontSize: '0.75rem', marginBottom: 4 }}>
                        Confira e ajuste antes de mandar. Os bancos que recusaram não aparecem.
                    </p>
                    <textarea rows={8} value={texto} onChange={(e) => setTexto(e.target.value)}
                        style={{ ...sel, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.45 }} />
                    <div style={{ display: 'flex', gap: 8, marginTop: 8, justifyContent: 'flex-end' }}>
                        <button className="btn-secondary" onClick={() => setTexto(null)}>Cancelar</button>
                        <button className="btn-primary" onClick={enviarAoCliente} disabled={enviando || !texto.trim()}>
                            {enviando ? <Loader2 size={14} style={{ animation: 'spin 1s linear infinite' }} /> : <Send size={14} />}
                            Enviar pelo WhatsApp
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};
