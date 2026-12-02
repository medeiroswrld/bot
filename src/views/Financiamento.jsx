import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
    Loader2, RefreshCw, Copy, MessageCircle, Eye, EyeOff, ShieldCheck, ShieldX, Send, Trash2, Landmark,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext.jsx';
import { supabase } from '../lib/supabase.js';
import { useDinheiro } from '../lib/useDinheiro.js';
import { PainelIntegracao, SimularModal, Simulacoes } from './FinanciamentoZinix.jsx';
import {
    cpfValido, soDigitos, mascararCpf, parseDataNascimento, normalizarEmail, normalizarUf,
    normalizarPrazos, camposFaltando,
} from '../../supabase/functions/_shared/fichaFinanciamento.ts';

// Ficha de financiamento (migration 127).
//
// O assistente monta a ficha no WhatsApp; aqui a loja confere e decide mandar
// pros bancos. Fase 1: copiar os dados pro portal do banco. Fase 2: o botão
// "Simular nos bancos" chama a Zinix — cada clique é uma consulta paga, por
// isso ele é humano e só libera com a ficha completa, autorizada e com sexo e
// carro definidos.

const STATUS = {
    coletando:     { label: 'Coletando',     bg: '#fff7ed', color: '#c2410c' },
    pronta:        { label: 'Pronta',        bg: '#ecfdf5', color: '#047857' },
    enviada:       { label: 'Enviada',       bg: '#eef2ff', color: '#4338ca' },
    com_resultado: { label: 'Com resultado', bg: '#f0f9ff', color: '#0369a1' },
    descartada:    { label: 'Descartada',    bg: '#f1f5f9', color: '#64748b' },
};

const FILTROS = [
    ['pronta', 'Prontas'],
    ['coletando', 'Coletando'],
    ['enviada', 'Enviadas'],
    ['descartada', 'Descartadas'],
    ['todas', 'Todas'],
];

const ROTULO_FALTA = {
    nome_completo: 'nome completo', cpf: 'CPF', data_nascimento: 'nascimento', email: 'e-mail',
    cidade_uf: 'cidade/UF', tem_cnh: 'CNH', valor_entrada: 'entrada', prazos: 'prazo',
};

const dataBR = (iso) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('pt-BR') : '—');
const dataHoraBR = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const cpfFormatado = (c) => (c && c.length === 11 ? `${c.slice(0, 3)}.${c.slice(3, 6)}.${c.slice(6, 9)}-${c.slice(9)}` : (c || '—'));

// Status recalculado depois de uma edição do vendedor. Só mexe em fichas
// ainda abertas — enviada e descartada são decisões de uma pessoa.
function statusDepoisDeEditar(f) {
    if (f.status !== 'coletando' && f.status !== 'pronta') return f.status;
    return camposFaltando(f).length === 0 && f.autorizado_em ? 'pronta' : 'coletando';
}

const inputStyle = {
    width: '100%', padding: '0.55rem 0.75rem', borderRadius: 10, border: '1px solid var(--border)',
    background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.85rem', boxSizing: 'border-box',
};
const labelStyle = { fontSize: '0.7rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.4px', marginBottom: 3, display: 'block' };

const Campo = ({ label, children, aviso }) => (
    <label style={{ display: 'block' }}>
        <span style={labelStyle}>{label}</span>
        {children}
        {aviso && <span style={{ fontSize: '0.7rem', color: '#b45309', marginTop: 2, display: 'block' }}>{aviso}</span>}
    </label>
);

const FichaDetalhe = ({ ficha, carros, onSalvar, onStatus, salvando, zinix, onSimulada }) => {
    const { dinheiro } = useDinheiro();
    const [f, setF] = useState(ficha);
    const [verCpf, setVerCpf] = useState(false);
    const [erros, setErros] = useState({});

    const set = (k, v) => setF((p) => ({ ...p, [k]: v }));

    const salvar = () => {
        const e = {};
        const patch = {
            nome_completo: String(f.nome_completo || '').trim().replace(/\s+/g, ' ') || null,
            cidade: String(f.cidade || '').trim() || null,
            tem_cnh: f.tem_cnh === '' ? null : f.tem_cnh,
            car_id: f.car_id || null,
            observacao: String(f.observacao || '').trim() || null,
        };
        if (f.cpf) { if (cpfValido(f.cpf)) patch.cpf = soDigitos(f.cpf); else e.cpf = 'CPF inválido'; } else patch.cpf = null;
        if (f.data_nascimento) {
            const iso = parseDataNascimento(f.data_nascimento);
            if (iso) patch.data_nascimento = iso; else e.data_nascimento = 'Data inválida';
        } else patch.data_nascimento = null;
        if (f.email) { const m = normalizarEmail(f.email); if (m) patch.email = m; else e.email = 'E-mail inválido'; } else patch.email = null;
        if (f.uf) { const u = normalizarUf(f.uf); if (u) patch.uf = u; else e.uf = 'UF inválida'; } else patch.uf = null;
        patch.valor_entrada = f.valor_entrada === '' || f.valor_entrada == null ? null : Number(f.valor_entrada);
        const prazos = normalizarPrazos(String(f.prazos_txt ?? (f.prazos || []).join(', ')).split(/[^\d]+/).filter(Boolean));
        patch.prazos = prazos.length ? prazos : null;
        // Sexo mexido aqui é decisão do vendedor e o assistente não sobrescreve.
        if ((f.sexo || null) !== (ficha.sexo || null)) {
            patch.sexo = f.sexo || null;
            patch.sexo_origem = f.sexo ? 'vendedor' : null;
        }
        const carro = carros.find((c) => c.id === patch.car_id);
        if (patch.car_id !== ficha.car_id) patch.valor_veiculo = carro?.price ?? null;

        setErros(e);
        if (Object.keys(e).length) return;
        onSalvar(ficha.id, { ...patch, status: statusDepoisDeEditar({ ...ficha, ...patch }) });
    };

    const copiar = async () => {
        const carro = carros.find((c) => c.id === f.car_id);
        const linhas = [
            `Nome: ${ficha.nome_completo || ''}`,
            `CPF: ${cpfFormatado(ficha.cpf)}`,
            `Nascimento: ${dataBR(ficha.data_nascimento)}`,
            `Sexo: ${ficha.sexo === 'male' ? 'Masculino' : ficha.sexo === 'female' ? 'Feminino' : ''}`,
            `E-mail: ${ficha.email || ''}`,
            `Celular: ${ficha.telefone || ''}`,
            `Cidade: ${ficha.cidade || ''}/${ficha.uf || ''}`,
            `CNH: ${ficha.tem_cnh === true ? 'Sim' : ficha.tem_cnh === false ? 'Não' : ''}`,
            carro ? `Veículo: ${carro.brand} ${carro.model} ${carro.version || ''} ${carro.year || ''}`.trim() : null,
            ficha.valor_veiculo ? `Valor: ${dinheiro(ficha.valor_veiculo, { max: 0 })}` : null,
            `Entrada: ${ficha.valor_entrada != null ? dinheiro(ficha.valor_entrada, { max: 0 }) : ''}`,
            `Prazos: ${(ficha.prazos || []).join(', ')} meses`,
        ].filter(Boolean);
        try { await navigator.clipboard.writeText(linhas.join('\n')); } catch { /* sem permissão de área de transferência */ }
    };

    const faltaCliente = camposFaltando(ficha);
    const faltaLoja = [!ficha.sexo && 'sexo', !ficha.car_id && 'carro'].filter(Boolean);
    const podeSimular = faltaCliente.length === 0 && ficha.autorizado_em && faltaLoja.length === 0;
    const integracaoPronta = !!(zinix?.chave && zinix?.legal_entity_id);
    const editado = JSON.stringify({ ...f, prazos_txt: undefined }) !== JSON.stringify({ ...ficha, prazos_txt: undefined });
    const [modal, setModal] = useState(false);
    const [versaoSim, setVersaoSim] = useState(0);

    const carrosOrdenados = carros.filter((c) => c.status !== 'vendido' || c.id === f.car_id);

    return (
        <div style={{ borderTop: '1px solid var(--border)', marginTop: 14, paddingTop: 14 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 12 }}>
                <Campo label="Nome completo">
                    <input style={inputStyle} value={f.nome_completo || ''} onChange={(e) => set('nome_completo', e.target.value)} />
                </Campo>
                <Campo label="CPF" aviso={erros.cpf}>
                    <div style={{ display: 'flex', gap: 6 }}>
                        <input style={inputStyle} value={verCpf ? (f.cpf || '') : (f.cpf ? mascararCpf(f.cpf) : '')}
                            readOnly={!verCpf} onChange={(e) => set('cpf', e.target.value)} />
                        <button type="button" className="btn-secondary" style={{ padding: '0 10px' }}
                            title={verCpf ? 'Esconder' : 'Mostrar e editar'} onClick={() => setVerCpf((v) => !v)}>
                            {verCpf ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                    </div>
                </Campo>
                <Campo label="Nascimento" aviso={erros.data_nascimento}>
                    <input style={inputStyle} type="date" value={f.data_nascimento || ''} onChange={(e) => set('data_nascimento', e.target.value)} />
                </Campo>
                <Campo label={`Sexo${ficha.sexo_origem === 'nome' ? ' (pelo nome — confira)' : ''}`}
                    aviso={!f.sexo ? 'Nome não deixa claro: marque antes de simular' : null}>
                    <select style={{ ...inputStyle, borderColor: !f.sexo ? '#f59e0b' : 'var(--border)' }}
                        value={f.sexo || ''} onChange={(e) => set('sexo', e.target.value)}>
                        <option value="">— escolher —</option>
                        <option value="male">Masculino</option>
                        <option value="female">Feminino</option>
                    </select>
                </Campo>
                <Campo label="E-mail" aviso={erros.email}>
                    <input style={inputStyle} value={f.email || ''} onChange={(e) => set('email', e.target.value)} />
                </Campo>
                <Campo label="Celular">
                    <input style={inputStyle} value={f.telefone || ''} readOnly />
                </Campo>
                <Campo label="Cidade">
                    <input style={inputStyle} value={f.cidade || ''} onChange={(e) => set('cidade', e.target.value)} />
                </Campo>
                <Campo label="UF" aviso={erros.uf}>
                    <input style={inputStyle} maxLength={2} value={f.uf || ''} onChange={(e) => set('uf', e.target.value.toUpperCase())} />
                </Campo>
                <Campo label="Tem CNH">
                    <select style={inputStyle} value={f.tem_cnh === true ? 'sim' : f.tem_cnh === false ? 'nao' : ''}
                        onChange={(e) => set('tem_cnh', e.target.value === 'sim' ? true : e.target.value === 'nao' ? false : '')}>
                        <option value="">—</option>
                        <option value="sim">Sim</option>
                        <option value="nao">Não</option>
                    </select>
                </Campo>
                <Campo label="Veículo" aviso={!f.car_id ? 'Escolha o carro antes de simular' : null}>
                    <select style={inputStyle} value={f.car_id || ''} onChange={(e) => set('car_id', e.target.value)}>
                        <option value="">— escolher —</option>
                        {carrosOrdenados.map((c) => (
                            <option key={c.id} value={c.id}>
                                {`${c.brand} ${c.model} ${c.version || ''} ${c.year || ''} — ${dinheiro(c.price, { max: 0 })}`.replace(/\s+/g, ' ')}
                            </option>
                        ))}
                    </select>
                </Campo>
                <Campo label="Entrada (R$)">
                    <input style={inputStyle} type="number" min="0" value={f.valor_entrada ?? ''} onChange={(e) => set('valor_entrada', e.target.value)} />
                </Campo>
                <Campo label="Prazos (meses)">
                    <input style={inputStyle} value={f.prazos_txt ?? (f.prazos || []).join(', ')}
                        placeholder="36, 48, 60" onChange={(e) => set('prazos_txt', e.target.value)} />
                </Campo>
            </div>

            <div style={{ marginTop: 12 }}>
                <span style={labelStyle}>Observação da loja</span>
                <textarea rows={2} style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
                    value={f.observacao || ''} onChange={(e) => set('observacao', e.target.value)} />
            </div>

            {/* Registro da autorização: o texto que o cliente viu e o que ele respondeu, lidos da conversa. */}
            <div style={{
                marginTop: 12, padding: '10px 12px', borderRadius: 10, fontSize: '0.8rem', lineHeight: 1.45,
                // Cor por mistura com transparente, não fundo claro fixo: no tema
                // escuro o texto herda cor clara e sumia em cima do verde-claro.
                background: ficha.autorizado_em ? 'color-mix(in srgb, #10b981 12%, transparent)'
                    : ficha.recusou_em ? 'color-mix(in srgb, #ef4444 12%, transparent)' : 'var(--input-bg)',
                border: '1px solid var(--border)', color: 'var(--text-primary)',
            }}>
                {ficha.autorizado_em ? (
                    <>
                        <strong style={{ color: '#10b981', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <ShieldCheck size={15} /> Autorizou em {dataHoraBR(ficha.autorizado_em)}
                        </strong>
                        <div style={{ marginTop: 4 }}><em>Pergunta:</em> {ficha.autorizacao_pergunta}</div>
                        <div><em>Resposta:</em> {ficha.autorizacao_resposta}</div>
                    </>
                ) : ficha.recusou_em ? (
                    <>
                        <strong style={{ color: '#ef4444', display: 'flex', alignItems: 'center', gap: 6 }}>
                            <ShieldX size={15} /> Não autorizou ({dataHoraBR(ficha.recusou_em)})
                        </strong>
                        <div style={{ marginTop: 4 }}><em>Resposta:</em> {ficha.autorizacao_resposta}</div>
                    </>
                ) : (
                    <span className="text-muted">Ainda sem autorização do cliente. Sem ela, a ficha não pode ir para os bancos.</span>
                )}
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 14 }}>
                <button className="btn-primary" onClick={salvar} disabled={salvando}>
                    {salvando ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> : null} Salvar alterações
                </button>
                <button className="btn-secondary" onClick={copiar} title="Copia os dados pra colar no portal do banco">
                    <Copy size={15} /> Copiar dados
                </button>
                {ficha.conversation_id && (
                    <Link className="btn-secondary" to={`/conversas?c=${ficha.conversation_id}`}>
                        <MessageCircle size={15} /> Abrir conversa
                    </Link>
                )}
                {/* Só simula o que está SALVO: o que vai pro banco é a ficha do
                    banco de dados, não o rascunho da tela. */}
                {(() => {
                    const bloqueio = !integracaoPronta ? 'A integração com a Zinix ainda não está ativa (veja o quadro no topo)'
                        : ficha.status === 'descartada' ? 'Ficha descartada'
                        : !podeSimular ? `Falta: ${[...faltaCliente.map((k) => ROTULO_FALTA[k]), ...(ficha.autorizado_em ? [] : ['autorização']), ...faltaLoja].join(', ')}`
                        : editado ? 'Salve as alterações antes de simular' : null;
                    return (
                        <button className={bloqueio ? 'btn-secondary' : 'btn-primary'} disabled={!!bloqueio} title={bloqueio || 'Envia aos bancos ativos da loja'}
                            style={bloqueio ? { opacity: 0.55, cursor: 'not-allowed' } : { background: '#059669' }}
                            onClick={() => setModal(true)}>
                            <Landmark size={15} /> Simular nos bancos
                        </button>
                    );
                })()}
                {(ficha.status === 'pronta' || ficha.status === 'coletando') && (
                    <button className="btn-secondary" onClick={() => onStatus(ficha.id, 'enviada')}>
                        <Send size={15} /> Marcar como enviada
                    </button>
                )}
                {ficha.status !== 'descartada' ? (
                    <button className="btn-secondary" style={{ color: '#b91c1c' }} onClick={() => onStatus(ficha.id, 'descartada')}>
                        <Trash2 size={15} /> Descartar
                    </button>
                ) : (
                    <button className="btn-secondary" onClick={() => onStatus(ficha.id, statusDepoisDeEditar({ ...ficha, status: 'coletando' }))}>
                        Reabrir
                    </button>
                )}
            </div>

            <Simulacoes ficha={ficha} carro={carros.find((c) => c.id === ficha.car_id)} bancos={zinix?.bancos}
                recarregarFicha={onSimulada} versao={versaoSim} />

            {modal && (
                <SimularModal ficha={ficha} carro={carros.find((c) => c.id === ficha.car_id)}
                    onFechar={() => setModal(false)}
                    onEnviada={() => { setVersaoSim((v) => v + 1); onSimulada?.(); }} />
            )}
        </div>
    );
};

const Financiamento = () => {
    const { user, inventory, soldCars, companySettings, refreshCompanySettings, addToast } = useAppContext();
    const { dinheiro } = useDinheiro();
    const [fichas, setFichas] = useState([]);
    const [carregando, setCarregando] = useState(true);
    const [filtro, setFiltro] = useState('pronta');
    const [aberta, setAberta] = useState(null);
    const [salvando, setSalvando] = useState(false);
    const [zinix, setZinix] = useState(null);
    const [mudandoChave, setMudandoChave] = useState(false);

    const carros = useMemo(() => [...(inventory || []), ...(soldCars || [])], [inventory, soldCars]);
    const ativa = companySettings?.ficha_financiamento_ativa === true;

    const carregar = useCallback(async () => {
        if (!user?.id) return;
        setCarregando(true);
        const { data, error } = await supabase
            .from('fichas_financiamento')
            .select('*')
            .eq('user_id', user.id)
            .order('updated_at', { ascending: false })
            .limit(300);
        if (error) addToast('Não consegui carregar as fichas.', 'error');
        else setFichas(data || []);
        setCarregando(false);
    }, [user?.id, addToast]);

    useEffect(() => { carregar(); }, [carregar]);

    // Abre na aba que tem coisa: sem ficha pronta, mostra as que estão sendo coletadas.
    useEffect(() => {
        if (!carregando && filtro === 'pronta' && fichas.length && !fichas.some((f) => f.status === 'pronta')) setFiltro('todas');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [carregando]);

    const contagem = useMemo(() => {
        const c = { todas: fichas.length };
        for (const f of fichas) c[f.status] = (c[f.status] || 0) + 1;
        return c;
    }, [fichas]);

    const visiveis = filtro === 'todas' ? fichas : fichas.filter((f) => f.status === filtro);

    const salvar = async (id, patch) => {
        setSalvando(true);
        const { data, error } = await supabase
            .from('fichas_financiamento')
            .update({ ...patch, updated_at: new Date().toISOString() })
            .eq('id', id)
            .select('*')
            .single();
        setSalvando(false);
        if (error) { addToast('Não consegui salvar a ficha.', 'error'); return; }
        setFichas((prev) => prev.map((f) => (f.id === id ? data : f)));
        addToast('Ficha salva.', 'success');
    };

    const mudarStatus = (id, status) => salvar(id, { status });

    const alternarAssistente = async () => {
        setMudandoChave(true);
        const { error } = await supabase
            .from('company_settings')
            .update({ ficha_financiamento_ativa: !ativa })
            .eq('user_id', user.id);
        setMudandoChave(false);
        if (error) { addToast('Não consegui mudar a configuração.', 'error'); return; }
        await refreshCompanySettings?.();
        addToast(!ativa ? 'O assistente vai montar a ficha no WhatsApp.' : 'O assistente parou de pedir os dados da ficha.', 'success');
    };

    return (
        <div className="view-content">
            <header className="view-header-flex" style={{ gap: 12, flexWrap: 'wrap' }}>
                <div className="view-header">
                    <h1>Financiamento</h1>
                    <p>Fichas que o assistente montou no WhatsApp. Confira os dados e mande para os bancos.</p>
                </div>
                <button className="btn-secondary" onClick={carregar} disabled={carregando}>
                    <RefreshCw size={15} style={carregando ? { animation: 'spin 1s linear infinite' } : undefined} /> Atualizar
                </button>
            </header>

            <PainelIntegracao onEstado={setZinix} />

            <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', padding: '14px 18px' }}>
                <div style={{ flex: '1 1 280px', fontSize: '0.85rem', lineHeight: 1.5 }}>
                    <strong>Assistente monta a ficha no WhatsApp</strong>
                    <div className="text-muted" style={{ fontSize: '0.8rem' }}>
                        {ativa
                            ? 'Ligado: quando o cliente quiser financiar, o assistente pede nome completo, CPF, nascimento, e-mail, cidade, CNH, entrada e prazo, e pede autorização para enviar aos bancos.'
                            : 'Desligado: o assistente só anota entrada e prazo, sem pedir CPF.'}
                    </div>
                </div>
                <button className={ativa ? 'btn-secondary' : 'btn-primary'} onClick={alternarAssistente} disabled={mudandoChave}>
                    {mudandoChave ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> : null}
                    {ativa ? 'Desligar' : 'Ligar'}
                </button>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {FILTROS.map(([k, rot]) => (
                    <button key={k} onClick={() => setFiltro(k)}
                        className={filtro === k ? 'btn-primary' : 'btn-secondary'}
                        style={{ padding: '6px 14px', fontSize: '0.8rem' }}>
                        {rot} <span style={{ opacity: 0.75 }}>{contagem[k] || 0}</span>
                    </button>
                ))}
            </div>

            {carregando ? (
                <div className="card" style={{ textAlign: 'center' }}><Loader2 style={{ animation: 'spin 1s linear infinite' }} /></div>
            ) : visiveis.length === 0 ? (
                <div className="card text-muted" style={{ textAlign: 'center', fontSize: '0.9rem' }}>
                    {fichas.length === 0
                        ? (ativa ? 'Nenhuma ficha ainda. Elas aparecem aqui quando um cliente pedir financiamento no WhatsApp.'
                                 : 'Nenhuma ficha ainda. Ligue o assistente acima para ele começar a montar as fichas.')
                        : 'Nenhuma ficha neste filtro.'}
                </div>
            ) : visiveis.map((ficha) => {
                const s = STATUS[ficha.status] || STATUS.coletando;
                const carro = carros.find((c) => c.id === ficha.car_id);
                const falta = camposFaltando(ficha).map((k) => ROTULO_FALTA[k]);
                const expandida = aberta === ficha.id;
                return (
                    <div key={ficha.id} className="card" style={{ padding: '14px 18px' }}>
                        <div onClick={() => setAberta(expandida ? null : ficha.id)}
                            style={{ cursor: 'pointer', display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'baseline' }}>
                            <div style={{ flex: '1 1 260px', minWidth: 0 }}>
                                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                                    <strong style={{ fontSize: '0.95rem' }}>{ficha.nome_completo || 'Sem nome ainda'}</strong>
                                    <span className="status-badge" style={{ background: s.bg, color: s.color }}>{s.label}</span>
                                    {ficha.autorizado_em && <span className="status-badge" style={{ background: '#ecfdf5', color: '#047857' }}><ShieldCheck size={11} /> Autorizou</span>}
                                    {ficha.recusou_em && !ficha.autorizado_em && <span className="status-badge" style={{ background: '#fef2f2', color: '#b91c1c' }}>Não autorizou</span>}
                                </div>
                                <div className="text-muted" style={{ fontSize: '0.8rem', marginTop: 4, lineHeight: 1.5 }}>
                                    {carro ? `${carro.brand} ${carro.model} ${carro.year || ''}` : 'Carro não definido'}
                                    {ficha.valor_veiculo ? ` · ${dinheiro(ficha.valor_veiculo, { max: 0 })}` : ''}
                                    {ficha.valor_entrada != null ? ` · entrada ${dinheiro(ficha.valor_entrada, { max: 0 })}` : ''}
                                    {ficha.prazos?.length ? ` · ${ficha.prazos.join('/')}x` : ''}
                                </div>
                                <div className="text-muted" style={{ fontSize: '0.78rem', marginTop: 2 }}>
                                    {ficha.cpf ? `CPF ${mascararCpf(ficha.cpf)}` : 'sem CPF'}
                                    {ficha.data_nascimento ? ` · nasc. ${dataBR(ficha.data_nascimento)}` : ''}
                                    {ficha.cidade ? ` · ${ficha.cidade}/${ficha.uf || '?'}` : ''}
                                    {ficha.tem_cnh != null ? ` · CNH ${ficha.tem_cnh ? 'sim' : 'não'}` : ''}
                                </div>
                                {falta.length > 0 && ficha.status === 'coletando' && (
                                    <div style={{ fontSize: '0.78rem', marginTop: 4, color: '#b45309' }}>Falta: {falta.join(', ')}</div>
                                )}
                            </div>
                            <div className="text-muted" style={{ fontSize: '0.75rem' }}>{dataHoraBR(ficha.updated_at)}</div>
                        </div>
                        {expandida && (
                            <FichaDetalhe key={`${ficha.id}-${ficha.updated_at}`} ficha={ficha} carros={carros} salvando={salvando}
                                onSalvar={salvar} onStatus={mudarStatus} zinix={zinix} onSimulada={carregar} />
                        )}
                    </div>
                );
            })}
        </div>
    );
};

export default Financiamento;
