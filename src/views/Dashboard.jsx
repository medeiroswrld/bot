import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    MessageCircle, Users, Calendar, CarFront,
    ChevronRight, Bot
} from 'lucide-react';
import { useAppContext, getTodayStr } from '../context/AppContext.jsx';
import PrimeirosPassos from './PrimeirosPassos.jsx';
import TempoRespostaResumo from './TempoRespostaResumo.jsx';
import { GraficoDeLinha, BarrasDoFunil } from './Graficos.jsx';
import { supabase } from '../lib/supabase.js';
import { useDinheiro } from '../lib/useDinheiro.js';

const STATUS_LABELS = {
    novo:        { label: 'Novo',           color: '#3b82f6', bg: '#eff6ff' },
    atendimento: { label: 'Em Atendimento', color: '#d97706', bg: '#fff7ed' },
    proposta:    { label: 'Proposta',        color: '#b45309', bg: '#fef3c7' },
    negociacao:  { label: 'Negociação',      color: '#4338ca', bg: '#e0e7ff' },
    vendido:     { label: 'Vendido',         color: '#059669', bg: '#ecfdf5' },
    perdido:     { label: 'Perdido',         color: '#dc2626', bg: '#fef2f2' },
};

const MetricCard = ({ icon, label, value, color, bg }) => (
    <div className="metric-card card">
        <div className="metric-icon" style={{ background: bg, color }}>{icon}</div>
        <div className="metric-info">
            <span className="metric-label">{label}</span>
            <h3 className="metric-value">{value}</h3>
        </div>
    </div>
);

// ─── useCountUp ───────────────────────────────────────────────────────────────

const useCountUp = (target, duration = 900) => {
    const [count, setCount] = useState(0);
    useEffect(() => {
        if (!target) { setCount(0); return; }
        let frameId;
        const start = Date.now();
        const tick = () => {
            const progress = Math.min((Date.now() - start) / duration, 1);
            const eased = 1 - Math.pow(1 - progress, 3); // ease-out cúbico
            setCount(Math.round(target * eased));
            if (progress < 1) { frameId = requestAnimationFrame(tick); }
        };
        frameId = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frameId);
    }, [target, duration]);
    return count;
};

// Topo de um cartão de gráfico: o que é, à esquerda; os números do período, à
// direita. Os números usam a cor de texto — a cor da série fica no traço.
const CabecalhoGrafico = ({ titulo, sub, numeros = [] }) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, marginBottom: '1rem' }}>
        <div>
            <h2 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 700, color: 'var(--text-primary)' }}>{titulo}</h2>
            <p style={{ margin: '2px 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{sub}</p>
        </div>
        <div style={{ display: 'flex', gap: '1.5rem' }}>
            {numeros.map((n) => (
                <div key={n.legenda} style={{ textAlign: 'right' }}>
                    <span style={{ fontSize: '1.6rem', fontWeight: 700, color: 'var(--text-primary)', lineHeight: 1 }}>{n.valor}</span>
                    <p style={{ margin: '2px 0 0', fontSize: '0.7rem', color: 'var(--text-secondary)' }}>{n.legenda}</p>
                </div>
            ))}
        </div>
    </div>
);

// Eixo em reais sem centavos e abreviado: "R$ 150 mil" cabe; "R$ 150.000,00" não.
const fmtEixoBRL = (v) => (v === 0 ? '0' : new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 }).format(v));

// ─── Dashboard ────────────────────────────────────────────────────────────────

const DAY_NAMES = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

const Dashboard = () => {
    const navigate = useNavigate();
    const { leads, appointments, inventory, soldCars, user } = useAppContext();
    const { dinheiro } = useDinheiro();
    const fmtBRL = (v) => dinheiro(v, { max: 0 });

    const todayStr = getTodayStr();

    // ── Conversas do Supabase ─────────────────────────────────────────────────
    const [conversations, setConversations] = useState([]);
    const [loadingConvs, setLoadingConvs] = useState(true);

    useEffect(() => {
        if (!user?.id) return;
        const controller = new AbortController();
        // Watchdog: se a query pendurar (conexão morta após dormir a aba), aborta e solta o spinner.
        const timer = setTimeout(() => { controller.abort(); setLoadingConvs(false); }, 10000);
        supabase
            .from('conversations')
            .select('id, customer_name, customer_phone, status, last_message_at')
            .eq('user_id', user.id)
            .neq('status', 'closed')
            .order('last_message_at', { ascending: false })
            .limit(5)
            .abortSignal(controller.signal)
            .then(({ data }) => {
                if (controller.signal.aborted) return;
                setConversations(data ?? []);
            })
            .catch(() => { /* abort/erro: ignora */ })
            .finally(() => {
                clearTimeout(timer);
                if (!controller.signal.aborted) setLoadingConvs(false);
            });
        return () => { clearTimeout(timer); controller.abort(); };
    }, [user?.id]);

    // ── Métricas calculadas ───────────────────────────────────────────────────

    const newLeadsToday = leads.filter(l => (l.date ?? '').substring(0, 10) === todayStr).length;
    const activeConvs   = conversations.filter(c => c.status !== 'closed');
    const convsToday    = conversations.filter(c => (c.last_message_at ?? '').substring(0, 10) === todayStr).length;
    const todayAppts    = appointments.filter(a => a.date === todayStr);
    const availableCars = inventory.filter(c => c.status === 'disponivel').length;

    const leadsByStatus = Object.keys(STATUS_LABELS).map(key => ({
        key,
        ...STATUS_LABELS[key],
        count: leads.filter(l => l.status === key).length,
    }));

    // ── Dados dos gráficos ────────────────────────────────────────────────────
    const [periodo, setPeriodo] = useState(7);

    const dias = Array.from({ length: periodo }, (_, i) => {
        const d = new Date();
        d.setDate(d.getDate() - (periodo - 1 - i));
        const hoje = i === periodo - 1;
        return {
            date: d.toISOString().substring(0, 10),
            // Semana cabe com o nome do dia; num mês, só a data distingue.
            rotulo: hoje ? 'Hoje' : periodo === 7
                ? DAY_NAMES[d.getDay()]
                : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }),
            titulo: d.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' }),
        };
    });

    // Conta uma vez por dia em vez de varrer a lista inteira para cada dia:
    // com milhares de leads e 30 dias, a diferença aparece.
    const leadsNoDia = new Map();
    for (const l of leads) {
        const k = (l.date ?? '').substring(0, 10);
        leadsNoDia.set(k, (leadsNoDia.get(k) ?? 0) + 1);
    }
    const receitaNoDia = new Map();
    const vendasNoDia = new Map();
    for (const c of soldCars) {
        const k = (c.sold_at ?? '').substring(0, 10);
        receitaNoDia.set(k, (receitaNoDia.get(k) ?? 0) + (Number(c.sold_price) || 0));
        vendasNoDia.set(k, (vendasNoDia.get(k) ?? 0) + 1);
    }

    const pontosLeads   = dias.map((d) => ({ ...d, valor: leadsNoDia.get(d.date) ?? 0 }));
    const pontosReceita = dias.map((d) => ({ ...d, valor: receitaNoDia.get(d.date) ?? 0 }));
    const leadsNoPeriodo   = pontosLeads.reduce((a, p) => a + p.valor, 0);
    const receitaNoPeriodo = pontosReceita.reduce((a, p) => a + p.valor, 0);
    const vendasNoPeriodo  = dias.reduce((a, d) => a + (vendasNoDia.get(d.date) ?? 0), 0);

    // Todas as etapas, na ordem do caminho da venda — as zeradas também, para
    // o funil não mudar de formato conforme o dia.
    const funil = leadsByStatus.map((s) => ({
        chave: s.key, nome: s.label, valor: s.count, apagado: s.key === 'perdido',
    }));

    // ── Animações de contagem ─────────────────────────────────────────────────
    const countLeadsPeriodo = useCountUp(leadsNoPeriodo);
    const countLeadsTotal   = useCountUp(leads.length);
    const countRevenue      = useCountUp(receitaNoPeriodo);
    const countSales        = useCountUp(vendasNoPeriodo);

    // ─────────────────────────────────────────────────────────────────────────

    return (
        <div className="view-content">
            <header className="view-header">
                <h1>Início</h1>
                <p>Resumo operacional da sua concessionária — {new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}.</p>
            </header>

            {/* Fica ACIMA das métricas de propósito: numa loja que acabou de
                entrar, todas elas são zero, e zero no topo da primeira tela diz
                "aqui não acontece nada". A lista diz o que fazer para que
                acontecam. Some sozinha quando os quatro passos estiverem feitos. */}
            <PrimeirosPassos />

            {/* Os paineis do assistente sairam daqui e viraram a aba
                Resultados, dentro de Assistente.
                Aqui eles disputavam espaco com as metricas de operacao da loja
                — conversas, leads, estoque — e o lojista lia os dois conjuntos
                como se medissem a mesma coisa. Junto do resto do assistente,
                "407 pessoas atendidas" responde a pergunta que ele foi fazer:
                esse negocio esta funcionando? */}

            {/* ── Métricas principais ──────────────────────────────────────── */}
            <div className="metrics-grid">
                <MetricCard icon={<MessageCircle size={22} />} label="Conversas ativas"    value={loadingConvs ? '...' : activeConvs.length} color="#6366f1" bg="#eef2ff" />
                <MetricCard icon={<MessageCircle size={22} />} label="Conversas hoje"      value={loadingConvs ? '...' : convsToday}         color="#8b5cf6" bg="#f5f3ff" />
                <MetricCard icon={<Users size={22} />}         label="Leads novos hoje"    value={newLeadsToday}                              color="#3b82f6" bg="#eff6ff" />
                <MetricCard icon={<Calendar size={22} />}      label="Visitas hoje"         value={todayAppts.length}                          color="#f59e0b" bg="#fef3c7" />
                <MetricCard icon={<CarFront size={22} />}      label="Veículos disponíveis" value={availableCars}                              color="#10b981" bg="#ecfdf5" />
                <MetricCard icon={<Users size={22} />}         label="Total de leads"       value={leads.length}                               color="#64748b" bg="#f1f5f9" />
            </div>

            {/* Veio do menu Conversas: é número de gestão da loja, não uma
                aba de conversa. O ranking completo abre pelo "Ver ranking". */}
            <TempoRespostaResumo />

            {/* ── Gráficos ─────────────────────────────────────────────────── */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: '-0.75rem' }}>
                <h2 style={{ margin: 0, fontSize: '1rem', fontWeight: 700 }}>Desempenho</h2>
                <div className="periodo-botoes" role="group" aria-label="Período dos gráficos">
                    {[7, 30].map((n) => (
                        <button key={n} type="button" className={periodo === n ? 'ativo' : ''}
                            aria-pressed={periodo === n} onClick={() => setPeriodo(n)}>
                            {n} dias
                        </button>
                    ))}
                </div>
            </div>

            <div className="graficos-dupla">
                <div className="card" style={{ padding: '1.5rem' }}>
                    <CabecalhoGrafico titulo="Novos leads" sub={`Últimos ${periodo} dias`}
                        numeros={[{ valor: countLeadsPeriodo.toLocaleString('pt-BR'), legenda: 'no período' }]} />
                    <GraficoDeLinha pontos={pontosLeads} inteiro nome="Novos leads"
                        formatar={(v) => `${v.toLocaleString('pt-BR')} ${v === 1 ? 'lead' : 'leads'}`}
                        vazio="Nenhum lead novo neste período." />
                </div>

                <div className="card" style={{ padding: '1.5rem' }}>
                    <CabecalhoGrafico titulo="Funil de leads" sub="Quantos estão em cada etapa"
                        numeros={[{ valor: countLeadsTotal.toLocaleString('pt-BR'), legenda: 'leads no total' }]} />
                    {leads.length > 0 ? (
                        <BarrasDoFunil itens={funil} total={leads.length} />
                    ) : (
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 192, color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                            Nenhum lead cadastrado ainda.
                        </div>
                    )}
                </div>
            </div>

            <div className="card" style={{ padding: '1.5rem' }}>
                <CabecalhoGrafico titulo="Faturamento" sub={`Vendas dos últimos ${periodo} dias`}
                    numeros={[
                        { valor: fmtBRL(countRevenue), legenda: 'receita no período' },
                        { valor: countSales.toLocaleString('pt-BR'), legenda: vendasNoPeriodo === 1 ? 'venda' : 'vendas' },
                    ]} />
                <GraficoDeLinha pontos={pontosReceita} colunas cor="var(--serie-2)" nome="Faturamento"
                    formatar={fmtBRL} formatarEixo={fmtEixoBRL}
                    vazio="Nenhuma venda registrada neste período." />
            </div>

            <div className="dashboard-grid">
                {/* ── Agendamentos de hoje ────────────────────────────────── */}
                <section className="dashboard-section card">
                    <div className="section-title">
                        <h2>Visitas Hoje</h2>
                        <button className="btn-text" onClick={() => navigate('/agenda')}>
                            Ver agenda <ChevronRight size={16} />
                        </button>
                    </div>
                    <div className="visit-list">
                        {todayAppts.length === 0 ? (
                            <p className="text-muted" style={{ padding: '1rem' }}>
                                Nenhuma visita agendada para hoje.
                            </p>
                        ) : (
                            todayAppts
                                .sort((a, b) => a.time.localeCompare(b.time))
                                .map(a => (
                                    <div key={a.id} className="list-item">
                                        <div className="item-avatar">
                                            {(a.customer ?? 'C').substring(0, 2).toUpperCase()}
                                        </div>
                                        <div className="item-details">
                                            <p className="item-name">{a.customer}</p>
                                            <p className="item-meta">{a.time}{a.car ? ` • ${a.car}` : ''}</p>
                                        </div>
                                        <span className="status-badge" style={{
                                            background: a.status === 'confirmado' ? '#ecfdf5' : '#eff6ff',
                                            color: a.status === 'confirmado' ? '#10b981' : '#3b82f6',
                                            textTransform: 'capitalize',
                                        }}>
                                            {a.status}
                                        </span>
                                    </div>
                                ))
                        )}
                    </div>
                </section>

                {/* ── Últimas conversas ───────────────────────────────────── */}
                <section className="dashboard-section card">
                    <div className="section-title">
                        <h2>Últimas Conversas Ativas</h2>
                        <button className="btn-text" onClick={() => navigate('/conversas')}>
                            Ver todas <ChevronRight size={16} />
                        </button>
                    </div>
                    <div className="lead-list">
                        {loadingConvs ? (
                            <p className="text-muted" style={{ padding: '1rem' }}>Carregando...</p>
                        ) : activeConvs.length === 0 ? (
                            <p className="text-muted" style={{ padding: '1rem' }}>Nenhuma conversa ativa no momento.</p>
                        ) : (
                            activeConvs.slice(0, 5).map(conv => {
                                const statusMap = {
                                    bot:     { label: 'Bot',      color: '#6366f1', bg: '#eef2ff' },
                                    pending: { label: 'Pendente', color: '#d97706', bg: '#fff7ed' },
                                    human:   { label: 'Humano',   color: '#10b981', bg: '#ecfdf5' },
                                };
                                const s    = statusMap[conv.status] ?? statusMap.bot;
                                const name = conv.customer_name ?? conv.customer_phone;
                                const ago  = (() => {
                                    if (!conv.last_message_at) return '';
                                    const mins = Math.floor((Date.now() - new Date(conv.last_message_at).getTime()) / 60000);
                                    if (mins < 1)  return 'agora';
                                    if (mins < 60) return `${mins}m atrás`;
                                    const hrs = Math.floor(mins / 60);
                                    if (hrs < 24)  return `${hrs}h atrás`;
                                    return `${Math.floor(hrs / 24)}d atrás`;
                                })();
                                return (
                                    <div key={conv.id} className="list-item" style={{ cursor: 'pointer' }}
                                        onClick={() => navigate(`/conversas?c=${conv.id}`)}>
                                        <div className="item-avatar" style={{ background: s.color, color: '#fff' }}>
                                            {name.substring(0, 2).toUpperCase()}
                                        </div>
                                        <div className="item-details">
                                            <p className="item-name">{name}</p>
                                            <p className="item-meta">{conv.customer_phone}{ago ? ` • ${ago}` : ''}</p>
                                        </div>
                                        <span className="status-badge" style={{ background: s.bg, color: s.color }}>
                                            {conv.status === 'bot' ? <><Bot size={11} style={{ marginRight: 3 }} />{s.label}</> : s.label}
                                        </span>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </section>
            </div>
        </div>
    );
};

export default Dashboard;
