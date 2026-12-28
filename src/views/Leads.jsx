import React, { useState, useEffect } from 'react';
import {
    Search, List, LayoutGrid, X, Phone, MessageSquare, Users, Trash2, Upload, Archive, CheckCircle2, Circle
} from 'lucide-react';
import { useAppContext, formatDateStr } from '../context/AppContext.jsx';
import { supabase } from '../lib/supabase.js';
import ImportContacts from './ImportContacts.jsx';
import { classificarIdade, IDADE_ROTULO, DIAS_CLIENTE_NOVO } from '../lib/leads.js';
import {
    ETAPAS as STATUS_MAP, MOTIVOS_PERDA, OUTRO_MOTIVO, QUEM_QUALIFICOU,
    motivoFinal, contarMotivos, itensDaRegra, temVisita,
} from '../lib/funil.js';

const ConfirmModal = ({ message, onConfirm, onCancel }) => (
    <div className="modal-overlay" onClick={onCancel}>
        <div className="modal-content modal-sm" onClick={e => e.stopPropagation()}>
            <div style={{ padding: '1.5rem', textAlign: 'center' }}>
                <p style={{ fontSize: '1rem', fontWeight: 600, marginBottom: '1.5rem', lineHeight: 1.4 }}>{message}</p>
                <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center' }}>
                    <button className="btn-secondary" onClick={onCancel}>Cancelar</button>
                    <button className="btn-primary" style={{ background: '#ef4444' }} onClick={onConfirm}>Excluir</button>
                </div>
            </div>
        </div>
    </div>
);

// Cards renderizados por coluna antes do "ver mais".
const CARDS_POR_COLUNA = 25;

// "Perdido" só sai daqui com motivo. É a única hora em que alguém sabe por quê.
const MotivoPerdaModal = ({ lead, onConfirm, onCancel }) => {
    const [motivo, setMotivo] = useState('');
    const [texto, setTexto] = useState('');
    const pronto = motivoFinal(motivo, texto);
    return (
        <div className="modal-overlay" onClick={onCancel}>
            <div className="modal-content modal-sm" role="dialog" aria-labelledby="titulo-perda" onClick={e => e.stopPropagation()}>
                <div className="modal-header">
                    <h2 id="titulo-perda">Por que perdemos?</h2>
                    <button className="close-btn" aria-label="Fechar" onClick={onCancel}><X size={24} /></button>
                </div>
                <p className="text-muted" style={{ fontSize: '0.85rem', marginBottom: '1rem' }}>{lead?.name}</p>
                <div className="motivos-perda" role="radiogroup" aria-labelledby="titulo-perda">
                    {MOTIVOS_PERDA.map(m => (
                        <button key={m} type="button" role="radio" aria-checked={motivo === m}
                            className={`motivo-perda ${motivo === m ? 'ativo' : ''}`} onClick={() => setMotivo(m)}>
                            {m}
                        </button>
                    ))}
                </div>
                {motivo === OUTRO_MOTIVO && (
                    <div className="form-group" style={{ marginTop: '1rem' }}>
                        <label htmlFor="motivo-outro">O que aconteceu?</label>
                        <input id="motivo-outro" type="text" autoFocus maxLength={120} value={texto} onChange={e => setTexto(e.target.value)} />
                    </div>
                )}
                <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', marginTop: '1.25rem' }}>
                    <button className="btn-secondary" onClick={onCancel}>Cancelar</button>
                    <button className="btn-primary" disabled={!pronto} onClick={() => onConfirm(pronto)}>Marcar como perdido</button>
                </div>
            </div>
        </div>
    );
};

// O que falta para o lead contar como qualificado. A regra vive no banco (139);
// aqui ela aparece escrita, pra equipe saber o que perguntar.
const Qualificacao = ({ lead, visitou }) => {
    const itens = itensDaRegra(lead, visitou);
    const data = lead.qualificado_em && formatDateStr(lead.qualificado_em);
    return (
        <div className="qualificacao">
            <p className="qualificacao-titulo">
                {data ? `Qualificado em ${data}` : 'Para virar qualificado'}
                {data && <span> · {QUEM_QUALIFICOU[lead.qualificado_por] ?? 'cumpriu a regra'}</span>}
            </p>
            {itens.map(i => (
                <p key={i.texto} className={`qualificacao-item ${i.feito ? 'feito' : ''}`}>
                    {i.feito ? <CheckCircle2 size={15} /> : <Circle size={15} />} {i.texto}
                </p>
            ))}
            {lead.qualificado_por === 'recusado' && (
                <p className="qualificacao-nota">A equipe voltou este lead, então ele não qualifica sozinho. Para qualificar, mude o status.</p>
            )}
        </div>
    );
};

const LeadDrawer = ({ lead, onClose, onStatusChange }) => {
    const { updateLead, inventory, appointments, soldCars } = useAppContext();
    const [savedField, setSavedField] = useState(null);

    // Origem buscada aqui, e não junto da lista de leads, de propósito: a lista
    // carrega centenas de linhas e um embed a mais já zerou essa tela uma vez
    // (duas FKs pra `cars`). Uma consulta por ficha aberta custa nada.
    const [origem, setOrigem] = useState(null);
    useEffect(() => {
        if (!lead?.id) { setOrigem(null); return; }
        let vivo = true;
        supabase
            .from('ad_referrals')
            .select('headline, body, source_id, source_type, ctwa_clid, created_at')
            .eq('lead_id', lead.id)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle()
            .then(({ data }) => { if (vivo) setOrigem(data ?? null); });
        return () => { vivo = false; };
    }, [lead?.id]);

    if (!lead) return null;
    const TRADE_FIELDS = [
        ['trade_in_model', 'Modelo'],
        ['trade_in_year', 'Ano'],
        ['trade_in_km', 'Quilometragem'],
        ['trade_in_ownership_time', 'Tempo de posse'],
        ['trade_in_owner_rating', 'Nota do dono (0-10)'],
        ['trade_in_payment_preference', 'Forma de pagamento'],
        ['trade_in_difference_payment', 'Diferença (como paga)'],
    ];
    const hasTradeIn = [...TRADE_FIELDS.map(f => f[0]), 'trade_in_extra_info'].some(f => (lead[f] || '').toString().trim());
    const s = STATUS_MAP[lead.status] || STATUS_MAP.novo;

    // Interesse e compra são coisas diferentes: é comum o cliente procurar um
    // carro e levar outro. Mostrar os dois lado a lado é o que revela isso — e
    // é a diferença entre "o que atraiu" e "o que fechou".
    const carroComprado = lead.sold_car_id
        ? (soldCars || []).find(c => c.id === lead.sold_car_id)
        : null;
    const comprou = carroComprado
        ? `${carroComprado.brand} ${carroComprado.model} ${carroComprado.version || ''}`.trim()
        : (lead.sold_car_id ? 'veículo já removido' : '');
    return (
        <div className="drawer-overlay" onClick={onClose}>
            <div className="drawer-content" onClick={e => e.stopPropagation()}>
                <div className="drawer-header">
                    <h2>Detalhes do Lead</h2>
                    <button className="close-btn" onClick={onClose}><X size={20} /></button>
                </div>
                <div className="drawer-body">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', marginBottom: '2rem' }}>
                        <div className="item-avatar" style={{ width: 56, height: 56, fontSize: '1.1rem' }}>{lead.avatar}</div>
                        <div>
                            <h3 style={{ fontWeight: 700, fontSize: '1.15rem' }}>{lead.name}</h3>
                            <span className="status-badge" style={{ background: s.bg, color: s.color }}>{s.label}</span>
                        </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '1.25rem', marginBottom: '2rem' }}>
                        {[
                            ['Telefone', lead.phone],
                            ['Interesse', lead.car],
                            ...(comprou ? [['Comprou', comprou]] : []),
                            ['Renda Declarada', lead.income],
                            ['Entrada Disponível', lead.entry],
                            ['Captado em', formatDateStr(lead.date)]
                        ].map(([label, value]) => (
                            <div key={label}>
                                <p className="text-muted" style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '0.25rem' }}>{label}</p>
                                <p style={{ fontWeight: 600 }}>{value}</p>
                            </div>
                        ))}
                    </div>

                    {origem && (
                        <div style={{
                            marginBottom: '1.5rem', padding: '0.9rem 1rem',
                            background: '#eef2ff', borderRadius: 12, borderLeft: '3px solid #6366f1',
                        }}>
                            <p style={{ fontSize: '0.7rem', fontWeight: 700, color: '#4338ca', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '0.4rem' }}>
                                Veio de anúncio
                            </p>
                            <p style={{ fontWeight: 600, fontSize: '0.9rem', lineHeight: 1.35 }}>
                                {origem.headline || 'Anúncio sem título'}
                            </p>
                            {origem.body && (
                                <p className="text-muted" style={{ fontSize: '0.78rem', marginTop: '0.25rem', lineHeight: 1.4 }}>
                                    {origem.body}
                                </p>
                            )}
                            <p className="text-muted" style={{ fontSize: '0.68rem', fontFamily: 'monospace', marginTop: '0.4rem' }}>
                                {origem.source_type || 'ad'} {origem.source_id}
                                {/* Sem clique não há conversão pra devolver. Dizer isso aqui evita
                                    a pergunta "por que esse não aparece no relatório da Meta". */}
                                {!origem.ctwa_clid && ' · sem identificador de clique'}
                            </p>
                        </div>
                    )}

                    <div style={{ marginBottom: '1.5rem' }}>
                        <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748b', display: 'block', marginBottom: '0.5rem' }}>Atualizar Status</label>
                        <select value={lead.status} onChange={e => onStatusChange(lead.id, e.target.value)}
                            style={{ width: '100%', padding: '0.75rem 1rem', borderRadius: 12, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                            {Object.entries(STATUS_MAP).map(([key, val]) => (
                                <option key={key} value={key}>{val.label}</option>
                            ))}
                        </select>
                        {lead.status === 'perdido' && lead.motivo_perda && (
                            <p style={{ fontSize: '0.8rem', color: '#b91c1c', marginTop: 6 }}>Motivo: {lead.motivo_perda}</p>
                        )}
                    </div>

                    {!['vendido', 'perdido'].includes(lead.status) && (
                        <Qualificacao lead={lead} visitou={temVisita(lead, appointments)} />
                    )}

                    <div className="form-group">
                        <label htmlFor="lead-carro">Carro de interesse</label>
                        <select id="lead-carro" value={lead.car_id || ''} onChange={e => updateLead(lead.id, { car_id: e.target.value })}>
                            <option value="">Ainda não definido</option>
                            {/* O carro pode já ter saído do estoque: sem esta opção o campo pareceria vazio. */}
                            {lead.car_id && !(inventory || []).some(c => c.id === lead.car_id) && <option value={lead.car_id}>{lead.car}</option>}
                            {(inventory || []).filter(c => c.status !== 'arquivado' || c.id === lead.car_id).map(c => (
                                <option key={c.id} value={c.id}>{[c.brand, c.model, c.version, c.year].filter(Boolean).join(' ')}</option>
                            ))}
                        </select>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                        {[['cidade', 'Cidade', 'Onde mora'], ['prazo_compra', 'Quando quer comprar', 'Ex: este mês']].map(([campo, rotulo, exemplo]) => (
                            <div className="form-group" key={campo}>
                                <label htmlFor={`lead-${campo}`}>{rotulo}</label>
                                <input id={`lead-${campo}`} type="text" key={lead[campo]} defaultValue={lead[campo]} placeholder={exemplo}
                                    onBlur={e => { if (e.target.value.trim() !== lead[campo]) updateLead(lead.id, { [campo]: e.target.value.trim() }); }} />
                            </div>
                        ))}
                    </div>

                    <div style={{ marginBottom: '1.5rem' }}>
                        <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748b', display: 'block', marginBottom: '0.5rem' }}>Data de aniversário</label>
                        <input
                            type="date"
                            defaultValue={lead.birth_date || ''}
                            onBlur={e => { if (e.target.value !== (lead.birth_date || '')) updateLead(lead.id, { birth_date: e.target.value }); }}
                            style={{ width: '100%', padding: '0.75rem 1rem', borderRadius: 12, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.9rem', boxSizing: 'border-box' }}
                        />
                        <p style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: 4 }}>Usado pela mensagem automática de aniversário (se ativada em Configurações).</p>
                    </div>

                    {/* Qualificação FORD — editável pelo atendente */}
                    <div style={{ marginBottom: '1.5rem' }}>
                        <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748b', display: 'block', marginBottom: '0.5rem' }}>Qualificação do Cliente</label>
                        {[
                            ['family_info',     '👨‍👩‍👧 Família'],
                            ['occupation',      '💼 Ocupação'],
                            ['recreation_info', '🎯 Recreação'],
                            ['financial_info',  '💰 Capacidade Financeira'],
                        ].map(([field, label]) => (
                            <div key={field} style={{ marginBottom: '0.75rem' }}>
                                <p style={{ fontSize: '0.75rem', color: '#94a3b8', marginBottom: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
                                    {label}
                                    {savedField === field && <span style={{ color: '#10b981', fontSize: '0.7rem', fontWeight: 600 }}>✓ salvo</span>}
                                </p>
                                <textarea
                                    rows={2}
                                    defaultValue={lead[field] || ''}
                                    placeholder="—"
                                    onBlur={e => {
                                        if (e.target.value !== (lead[field] || '')) {
                                            updateLead(lead.id, { [field]: e.target.value });
                                            setSavedField(field);
                                            setTimeout(() => setSavedField(s => (s === field ? null : s)), 1500);
                                        }
                                    }}
                                    style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.85rem', resize: 'vertical', fontFamily: 'inherit', boxSizing: 'border-box' }}
                                />
                            </div>
                        ))}
                    </div>

                    {/* Carro pra Troca — editável pelo atendente */}
                    <div style={{ marginBottom: '1.5rem' }}>
                        <label style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748b', display: 'block', marginBottom: '0.5rem' }}>🚗 Carro pra Troca</label>
                        {!hasTradeIn ? (
                            <p style={{ fontSize: '0.8rem', color: '#94a3b8', fontStyle: 'italic' }}>Cliente não mencionou troca de carro.</p>
                        ) : (
                            <>
                                {TRADE_FIELDS.map(([field, label]) => (
                                    <div key={field} style={{ marginBottom: '0.6rem' }}>
                                        <p style={{ fontSize: '0.75rem', color: '#94a3b8', marginBottom: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
                                            {label}
                                            {savedField === field && <span style={{ color: '#10b981', fontSize: '0.7rem', fontWeight: 600 }}>✓ salvo</span>}
                                        </p>
                                        <input
                                            type="text"
                                            defaultValue={lead[field] || ''}
                                            placeholder="—"
                                            onBlur={e => {
                                                if (e.target.value !== (lead[field] || '')) {
                                                    updateLead(lead.id, { [field]: e.target.value });
                                                    setSavedField(field);
                                                    setTimeout(() => setSavedField(s => (s === field ? null : s)), 1500);
                                                }
                                            }}
                                            style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.85rem', boxSizing: 'border-box' }}
                                        />
                                    </div>
                                ))}
                                <div style={{ marginBottom: '0.6rem' }}>
                                    <p style={{ fontSize: '0.75rem', color: '#94a3b8', marginBottom: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
                                        Informações extras
                                        {savedField === 'trade_in_extra_info' && <span style={{ color: '#10b981', fontSize: '0.7rem', fontWeight: 600 }}>✓ salvo</span>}
                                    </p>
                                    <textarea
                                        rows={3}
                                        defaultValue={lead.trade_in_extra_info || ''}
                                        placeholder="—"
                                        onBlur={e => {
                                            if (e.target.value !== (lead.trade_in_extra_info || '')) {
                                                updateLead(lead.id, { trade_in_extra_info: e.target.value });
                                                setSavedField('trade_in_extra_info');
                                                setTimeout(() => setSavedField(s => (s === 'trade_in_extra_info' ? null : s)), 1500);
                                            }
                                        }}
                                        style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: '0.85rem', resize: 'vertical', fontFamily: 'inherit', boxSizing: 'border-box' }}
                                    />
                                </div>
                            </>
                        )}
                    </div>
                </div>
                <div className="drawer-footer">
                    <button className="btn-secondary" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }} onClick={() => alert('Simulação: Iniciando chamada telefônica...')}>
                        <Phone size={16} /> Ligar
                    </button>
                    <button className="btn-primary" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: '#25D366' }} onClick={() => alert(`Simulação: Iniciando conversa de WhatsApp com ${lead.phone}`)}>
                        <MessageSquare size={16} /> WhatsApp
                    </button>
                </div>
            </div>
        </div>
    );
};

const Leads = () => {
    const { leads, updateLeadStatus, deleteLead, addToast } = useAppContext();
    const [search, setSearch] = useState('');
    const [filterStatus, setFilterStatus] = useState('todos');
    const [view, setView] = useState('kanban');
    // Guarda só o id: o lead muda enquanto a ficha está aberta (o banco qualifica
    // sozinho), e uma cópia mostraria o dado velho.
    const [abertoId, setAbertoId] = useState(null);
    const selectedLead = abertoId ? leads.find(l => l.id === abertoId) ?? null : null;
    const [perdendoId, setPerdendoId] = useState(null);
    const [draggedId, setDraggedId] = useState(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState(null);
    const [mostrarImportados, setMostrarImportados] = useState(false);
    const [importando, setImportando] = useState(false);
    const [filtroIdade, setFiltroIdade] = useState('todos');
    // Quantos cards cada coluna mostra. Renderizar 500 de uma vez trava a tela,
    // e ninguém arrasta o card nº 300 — quem procura alguém específico usa a
    // busca ou a visão de tabela.
    const [limites, setLimites] = useState({});

    // Mudou o filtro, o recorte é outro: volta as colunas ao tamanho inicial.
    useEffect(() => {
        setLimites({});
    }, [search, filterStatus, filtroIdade, mostrarImportados]);

    const handleDeleteLead = (id) => { setConfirmDeleteId(id); };
    const confirmDelete = () => {
        deleteLead(confirmDeleteId);
        if (abertoId === confirmDeleteId) setAbertoId(null);
        setConfirmDeleteId(null);
        addToast('Lead excluído.', 'success');
    };

    // A base importada fica ESCONDIDA por padrão. São milhares de contatos que
    // nunca falaram com a loja: se caírem no kanban junto com os leads do bot,
    // a coluna "Novo" vira um paredão e o vendedor perde a tela de trabalho.
    const importados = leads.filter(l => l.source === 'importacao').length;

    // Métrica de carteira: novo é quem entrou nos últimos 30 dias. Isso é o
    // TEMPO DE CADASTRO, não o status "Novo" do funil — um cliente pode estar
    // em Negociação e já ser "antigo" nesta régua.
    const porIdade = leads.reduce((acc, l) => {
        acc[classificarIdade(l)]++;
        return acc;
    }, { novo: 0, antigo: 0 });

    const filtered = leads.filter(l => {
        const matchSearch = `${l.name} ${l.car} ${l.phone} ${l.city}`.toLowerCase().includes(search.toLowerCase());
        const matchStatus = filterStatus === 'todos' || l.status === filterStatus;
        const matchOrigem = mostrarImportados || l.source !== 'importacao';
        const matchIdade = filtroIdade === 'todos' || classificarIdade(l) === filtroIdade;
        return matchSearch && matchStatus && matchOrigem && matchIdade;
    });

    const mudarStatus = async (id, newStatus, motivo) => {
        const ok = await updateLeadStatus(id, newStatus, motivo);
        if (ok) addToast(`Lead atualizado para "${STATUS_MAP[newStatus]?.label}".`, 'info');
    };
    // Todo caminho pra "perdido" passa por aqui: arrastar, tabela e ficha.
    const handleStatusChange = (id, newStatus) => {
        if (leads.find(l => l.id === id)?.status === newStatus) return;
        if (newStatus === 'perdido') setPerdendoId(id);
        else mudarStatus(id, newStatus);
    };

    const handleDragStart = (e, id) => { setDraggedId(id); e.dataTransfer.effectAllowed = 'move'; };
    const handleDragOver = (e) => e.preventDefault();
    const handleDrop = (e, newStatus) => {
        e.preventDefault();
        if (draggedId) { handleStatusChange(draggedId, newStatus); setDraggedId(null); }
    };

    const statusOrder = Object.keys(STATUS_MAP);
    const motivos = contarMotivos(filtered);

    return (
        <div className="view-content">
            <header className="view-header-flex">
                <div className="view-header">
                    <h1>Central de Leads</h1>
                    <p>
                        {leads.length} contato{leads.length !== 1 ? 's' : ''} ·{' '}
                        <strong style={{ color: IDADE_ROTULO.novo.cor }}>{porIdade.novo} novo{porIdade.novo !== 1 ? 's' : ''}</strong>
                        {' '}(até {DIAS_CLIENTE_NOVO} dias) ·{' '}
                        <strong>{porIdade.antigo} antigo{porIdade.antigo !== 1 ? 's' : ''}</strong>
                    </p>
                </div>
                <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
                    <div className="search-box">
                        <Search size={16} />
                        <input type="text" placeholder="Buscar lead..." value={search} onChange={e => setSearch(e.target.value)} />
                    </div>
                    <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)} style={{ padding: '0.65rem 1rem', borderRadius: 8, border: '1px solid var(--border)', outline: 'none', background: 'var(--card-bg)', color: 'var(--text-primary)' }}>
                        <option value="todos">Todos os Status</option>
                        {Object.entries(STATUS_MAP).map(([key, val]) => (
                            <option key={key} value={key}>{val.label}</option>
                        ))}
                    </select>
                    <select value={filtroIdade} onChange={e => setFiltroIdade(e.target.value)} style={{ padding: '0.65rem 1rem', borderRadius: 8, border: '1px solid var(--border)', outline: 'none', background: 'var(--card-bg)', color: 'var(--text-primary)' }}>
                        <option value="todos">Novos e antigos</option>
                        <option value="novo">Só novos (até {DIAS_CLIENTE_NOVO}d)</option>
                        <option value="antigo">Só antigos</option>
                    </select>
                    {importados > 0 && (
                        <button
                            className={mostrarImportados ? 'btn-primary' : 'btn-secondary'}
                            onClick={() => setMostrarImportados(v => !v)}
                            title="A base importada fica fora do funil do dia a dia"
                        >
                            <Archive size={15} /> Base importada ({importados})
                        </button>
                    )}
                    <button className="btn-secondary" onClick={() => setImportando(true)}>
                        <Upload size={15} /> Importar
                    </button>
                    <div className="view-toggle">
                        <button className={`toggle-btn ${view === 'table' ? 'active' : ''}`} onClick={() => setView('table')} title="Tabela"><List size={18} /></button>
                        <button className={`toggle-btn ${view === 'kanban' ? 'active' : ''}`} onClick={() => setView('kanban')} title="Kanban"><LayoutGrid size={18} /></button>
                    </div>
                </div>
            </header>

            {view === 'table' ? (
                <div className="leads-container card" style={{ padding: 0, overflow: 'hidden' }}>
                    <table className="modern-table">
                        <thead>
                            <tr>
                                <th>Lead</th>
                                <th>Interesse</th>
                                <th>Cidade</th>
                                <th>Status</th>
                                <th>Ações</th>
                            </tr>
                        </thead>
                        <tbody>
                            {filtered.map(lead => {
                                const s = STATUS_MAP[lead.status] || STATUS_MAP.novo;
                                return (
                                    <tr key={lead.id}>
                                        <td>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer' }} onClick={() => setAbertoId(lead.id)}>
                                                <div className="item-avatar">{lead.avatar}</div>
                                                <div>
                                                    <p className="lead-name">{lead.name}</p>
                                                    <p className="lead-phone">{lead.phone}</p>
                                                </div>
                                            </div>
                                        </td>
                                        <td data-label="Interesse"><span className="lead-car">{lead.car}</span></td>
                                        <td data-label="Cidade">{lead.city}</td>
                                        <td data-label="Status">
                                            <select value={lead.status} onChange={e => handleStatusChange(lead.id, e.target.value)}
                                                style={{ background: s.bg, color: s.color, border: 'none', padding: '0.35rem 0.75rem', borderRadius: 20, fontWeight: 600, fontSize: '0.8rem', cursor: 'pointer' }}>
                                                {Object.entries(STATUS_MAP).map(([key, val]) => (
                                                    <option key={key} value={key}>{val.label}</option>
                                                ))}
                                            </select>
                                        </td>
                                        <td data-label="Ações">
                                            <div className="table-actions">
                                                <button className="action-icon-btn" onClick={() => setAbertoId(lead.id)} title="Ver detalhes"><Users size={16} /></button>
                                                <button className="action-icon-btn whatsapp" title="Enviar mensagem" onClick={() => addToast('Simulação: Abrindo WhatsApp...', 'info')}><MessageSquare size={16} /></button>
                                                <button className="action-icon-btn" title="Excluir lead" onClick={e => { e.stopPropagation(); handleDeleteLead(lead.id); }} style={{ color: '#ef4444' }}><Trash2 size={16} /></button>
                                            </div>
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {filtered.length === 0 && (
                        <div style={{ textAlign: 'center', padding: '3rem' }}>
                            <p className="text-muted">Nenhum lead corresponde à busca.</p>
                        </div>
                    )}
                </div>
            ) : (
                <div className="lead-kanban-board">
                    {statusOrder.map(statusKey => {
                        const info = STATUS_MAP[statusKey];
                        const items = filtered.filter(l => l.status === statusKey);
                        const limite = limites[statusKey] ?? CARDS_POR_COLUNA;
                        const visiveis = items.slice(0, limite);
                        const restantes = items.length - visiveis.length;
                        return (
                            <div key={statusKey} className="lead-kanban-column"
                                onDragOver={handleDragOver}
                                onDrop={e => handleDrop(e, statusKey)}>
                                <div className="lead-kanban-col-header">
                                    <span className="column-dot" style={{ background: info.dot }}></span>
                                    <h3>{info.label}</h3>
                                    <span className="column-count">{items.length}</span>
                                </div>
                                {statusKey === 'perdido' && motivos.length > 0 && (
                                    <p className="kanban-motivos">
                                        {motivos.slice(0, 3).map(([m, n]) => <span key={m}><strong>{n}</strong> {m}</span>)}
                                    </p>
                                )}
                                <div className="lead-kanban-col-body">
                                    {visiveis.map(lead => (
                                        <div key={lead.id} className="lead-kanban-card card"
                                            draggable
                                            onDragStart={e => handleDragStart(e, lead.id)}
                                            onClick={() => setAbertoId(lead.id)}
                                            style={{ cursor: 'pointer' }}>
                                            <div className="lead-kanban-header">
                                                <strong>{lead.name}</strong>
                                                <div style={{ display: 'flex', gap: 4 }}>
                                                    <MessageSquare size={14} style={{ color: '#25D366', cursor: 'pointer' }} onClick={e => { e.stopPropagation(); addToast('Simulação: Abrindo WhatsApp...', 'info'); }} />
                                                    <Trash2 size={14} style={{ color: '#ef4444', cursor: 'pointer' }} onClick={e => { e.stopPropagation(); handleDeleteLead(lead.id); }} />
                                                </div>
                                            </div>
                                            <p className="lead-kanban-car">{lead.car}</p>
                                            {/* Na coluna "Qualificado" seria repetição. */}
                                            {lead.qualificado_em && !['qualificado', 'vendido', 'perdido'].includes(lead.status) && (
                                                <span className="selo-qualificado">Qualificado</span>
                                            )}
                                            {lead.status === 'perdido' && lead.motivo_perda && (
                                                <p className="lead-kanban-motivo">{lead.motivo_perda}</p>
                                            )}
                                            <div className="lead-kanban-meta">
                                                <span>{lead.phone}</span>
                                                {lead.cidade && <span>{lead.cidade}</span>}
                                                <span>{formatDateStr(lead.date)}</span>
                                            </div>
                                        </div>
                                    ))}
                                    {restantes > 0 && (
                                        <button
                                            type="button"
                                            className="kanban-ver-mais"
                                            onClick={() => setLimites(p => ({ ...p, [statusKey]: limite + CARDS_POR_COLUNA }))}
                                        >
                                            Ver mais {Math.min(restantes, CARDS_POR_COLUNA)} de {restantes}
                                        </button>
                                    )}
                                    {items.length === 0 && (
                                        <div className="empty-column">Arraste leads para cá</div>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {selectedLead && <LeadDrawer lead={selectedLead} onClose={() => setAbertoId(null)} onStatusChange={handleStatusChange} />}
            {perdendoId && (
                <MotivoPerdaModal
                    lead={leads.find(l => l.id === perdendoId)}
                    onCancel={() => setPerdendoId(null)}
                    onConfirm={(motivo) => { mudarStatus(perdendoId, 'perdido', motivo); setPerdendoId(null); }}
                />
            )}
            {confirmDeleteId && (
                <ConfirmModal
                    message="Tem certeza que deseja excluir este lead? Essa ação não pode ser desfeita."
                    onConfirm={confirmDelete}
                    onCancel={() => setConfirmDeleteId(null)}
                />
            )}
            {importando && <ImportContacts onClose={() => setImportando(false)} />}
        </div>
    );
};

export default Leads;
