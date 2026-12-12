import { useState, useMemo, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    Megaphone, Plus, X, Trash2, Send, ChevronRight, ChevronLeft,
    Users, CheckCircle2, AlertCircle, Loader2, FileText, UserMinus
} from 'lucide-react';
import { useAppContext } from '../context/AppContext.jsx';
import { supabase } from '../lib/supabase.js';
import { classificarIdade, DIAS_CLIENTE_NOVO } from '../lib/leads.js';
import { normalizarTelefone, formatarTelefone } from '../lib/phone.js';

const CAMP_STATUS = {
    draft:     { label: 'Rascunho',   color: '#64748b', bg: '#f1f5f9' },
    scheduled: { label: 'Agendada',   color: '#2563eb', bg: '#eff6ff' },
    sending:   { label: 'Enviando',   color: '#d97706', bg: '#fff7ed' },
    completed: { label: 'Concluída',  color: '#059669', bg: '#ecfdf5' },
    failed:    { label: 'Falhou',     color: '#dc2626', bg: '#fef2f2' },
    cancelled: { label: 'Cancelada',  color: '#64748b', bg: '#f1f5f9' },
};

const LEAD_STATUSES = ['novo', 'atendimento', 'proposta', 'negociacao', 'vendido', 'perdido'];
const COST_PER_CONV = { MARKETING: 0.40, UTILITY: 0.15, AUTHENTICATION: 0.15 };
const fmtBRL = (n) => `R$ ${Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const varCount = (tpl) => (tpl?.body_variables?.length ?? 0);

// Telefone só com dígitos. Mesma função do `refinarPublico` no send-campaign,
// de propósito: "(15) 99999-9999" e "5515999999999" são a mesma pessoa, e a
// tela tem que contar igual ao que o servidor vai mandar.
const soDigitos = (p) => String(p ?? '').replace(/\D/g, '');

// Chave pra comparar com quem respondeu SAIR (migration 129): ignora o nono
// dígito, igual a `chaveTelefone` do servidor (_shared/telefone.ts).
const chaveDescadastro = (p) => {
    const n = normalizarTelefone(p);
    return n.ok ? n.chave : soDigitos(p).replace(/^00/, '');
};

const StatusBadge = ({ status }) => {
    const c = CAMP_STATUS[status] ?? CAMP_STATUS.draft;
    return <span className="status-badge" style={{ background: c.bg, color: c.color }}>{c.label}</span>;
};

// ─── Wizard ───────────────────────────────────────────────────────────────────
const CampaignWizard = ({ onClose }) => {
    const navigate = useNavigate();
    const { messageTemplates, leads, vehicleInterests, appointments, createCampaign, sendCampaign } = useAppContext();
    const approvedTemplates = useMemo(() => (messageTemplates || []).filter(t => t.status === 'approved'), [messageTemplates]);

    const [step, setStep] = useState(1);
    const [name, setName] = useState('');
    const [templateId, setTemplateId] = useState('');
    const [vars, setVars] = useState({});
    const [audienceType, setAudienceType] = useState('all_leads');
    const [statuses, setStatuses] = useState([]);
    const [daysInactive, setDaysInactive] = useState(30);
    const [interestModel, setInterestModel] = useState('');
    const [customPhones, setCustomPhones] = useState('');
    // Público "veio de anúncio". `adEscolhido` é o headline; vazio = todos.
    // Separado por anúncio porque eles não pedem a mesma mensagem — quem
    // clicou em "quero consignar meu veículo" quer VENDER, e um convite de
    // feirão pra comprar é a mensagem errada pra ele.
    const [adEscolhido, setAdEscolhido] = useState('');
    const [anuncios, setAnuncios] = useState([]);           // [{ headline, leads }]
    const [leadsDeAnuncio, setLeadsDeAnuncio] = useState(new Set());
    const [carregandoAds, setCarregandoAds] = useState(false);
    const [sending, setSending] = useState(false);
    // Refinamentos: combinam com QUALQUER público acima, em vez de virarem
    // opções novas na lista (senão "base importada" × "antigos" × "não recebeu"
    // viraria uma dezena de radios).
    const [idade, setIdade] = useState('todos');            // todos | novos | antigos
    const [excluirJaRecebeu, setExcluirJaRecebeu] = useState('nenhum');
    const [excluirDias, setExcluirDias] = useState(7);
    // Teto por disparo. Existe por causa de número novo: recém-conectado começa
    // em 250 conversas iniciadas pela empresa por 24h na Meta, e mandar a base
    // inteira de uma vez é padrão de banimento. 0 = sem teto.
    const [limite, setLimite] = useState(0);
    // Arte deste disparo, quando o template tem cabeçalho de imagem. Vazio usa
    // a imagem de exemplo do próprio template — assim nunca sai sem imagem, que
    // é o que faria a Meta recusar a mensagem inteira.
    const [headerImage, setHeaderImage] = useState('');
    const [jaReceberam, setJaReceberam] = useState(new Set());
    // Quem respondeu SAIR. A loja só LÊ (RLS da 129); quem grava é o webhook.
    const [descadastrados, setDescadastrados] = useState(new Set());
    // Campanha de indicação: o `{{link_indicacao}}` vira o link pessoal de
    // cada destinatário (o servidor cria o participante pelo telefone).
    const [indicacoesCamp, setIndicacoesCamp] = useState([]);
    const [indicacaoId, setIndicacaoId] = useState('');

    useEffect(() => {
        let cancelado = false;
        (async () => {
            const { data, error } = await supabase
                .from('indicacao_campanhas')
                .select('id, nome, status, inicio, fim, base_url')
                .in('status', ['teste', 'ativa'])
                .order('criado_em', { ascending: false });
            if (cancelado) return;
            // Sem a migration 130 a tabela não existe: só não mostra a opção.
            if (error) { console.warn('[Campaigns] indicacao_campanhas:', error.message); return; }
            setIndicacoesCamp(data || []);
        })();
        return () => { cancelado = true; };
    }, []);

    useEffect(() => {
        let cancelado = false;
        (async () => {
            const { data, error } = await supabase
                .from('contatos_descadastrados').select('telefone_chave');
            if (cancelado) return;
            // Falhou: o contador fica sem descontar, mas o servidor confere de
            // novo antes de mandar — ninguém que saiu recebe por causa disso.
            if (error) { console.error('[Campaigns] contatos_descadastrados:', error.message); return; }
            setDescadastrados(new Set((data || []).map(r => r.telefone_chave)));
        })();
        return () => { cancelado = true; };
    }, []);

    const template = approvedTemplates.find(t => t.id === templateId) || null;

    // Telefones que já receberam, pro contador da tela bater com o que o
    // servidor vai fazer. Mesma regra do refinarPublico no send-campaign.
    useEffect(() => {
        if (excluirJaRecebeu === 'nenhum') { setJaReceberam(new Set()); return; }
        let cancelado = false;
        (async () => {
            // `tentado` lê a mesma view que o servidor (migration 125), que
            // junta as quatro portas de template. Ler de fonte diferente da do
            // servidor foi o que fez o contador divergir em 24/11.
            if (excluirJaRecebeu === 'tentado') {
                const { data, error } = await supabase
                    .from('telefones_ja_alcancados').select('telefone');
                if (cancelado) return;
                if (error) { console.error('[Campaigns] telefones_ja_alcancados:', error.message); return; }
                setJaReceberam(new Set((data || []).map(r => soDigitos(r.telefone))));
                return;
            }
            let cq = supabase.from('campaigns').select('id');
            if (excluirJaRecebeu === 'este_template' && templateId) cq = cq.eq('template_id', templateId);
            const { data: camps } = await cq;
            const ids = (camps || []).map(c => c.id);
            if (!ids.length) { if (!cancelado) setJaReceberam(new Set()); return; }

            // `sent` é estado de PASSAGEM: o webhook promove pra `delivered` e
            // `read`. Perguntar só por ele encontrava quase ninguém — na
            // campanha de 23/11 eram 137 delivered, 34 read e 3 sent, então o
            // filtro reconheceu 3 de 174 e o disparo seguinte repetiu 129
            // pessoas. `failed` fica fora (não chegou) e `pending` também
            // (nem saiu — essa gente precisa entrar no próximo).
            let sq = supabase.from('campaign_sends')
                .select('customer_phone').in('campaign_id', ids);
            // `tentado` não filtra status, igual ao servidor: é o que faz as
            // falhas entrarem na exclusão. O contador tem que bater com o que
            // vai sair de verdade.
            if (excluirJaRecebeu !== 'tentado') sq = sq.in('status', ['sent', 'delivered', 'read']);
            if (excluirJaRecebeu === 'qualquer') {
                sq = sq.gte('sent_at', new Date(Date.now() - (Number(excluirDias) || 7) * 86400000).toISOString());
            }
            const { data } = await sq;
            // Por DÍGITOS, igual o servidor faz. Comparando a string crua, o
            // contador da tela divergia do que ia sair de verdade sempre que o
            // cadastro tinha máscara diferente do histórico.
            if (!cancelado) setJaReceberam(new Set((data || []).map(s => soDigitos(s.customer_phone))));
        })();
        return () => { cancelado = true; };
    }, [excluirJaRecebeu, excluirDias, templateId]);

    /**
     * Carrega os anúncios que geraram lead, e quais leads vieram de cada um.
     *
     * Uma consulta só, trazendo `headline` + `lead_id`, e o agrupamento é
     * feito aqui. Pedir a contagem por anúncio ao servidor seria uma chamada
     * por anúncio, e a lista do seletor precisa dos dois números de qualquer
     * jeito (quantos no total e quantos do escolhido).
     */
    useEffect(() => {
        if (audienceType !== 'leads_by_ad') return;
        let cancelado = false;
        setCarregandoAds(true);
        (async () => {
            const { data, error } = await supabase
                .from('ad_referrals')
                .select('headline, lead_id')
                .not('lead_id', 'is', null);
            if (cancelado) return;
            setCarregandoAds(false);
            if (error) { console.error('[Campaigns] ad_referrals:', error.message); return; }

            const porAnuncio = new Map();
            for (const r of (data || [])) {
                const h = String(r.headline ?? '').trim() || '(sem título)';
                if (!porAnuncio.has(h)) porAnuncio.set(h, new Set());
                porAnuncio.get(h).add(String(r.lead_id));
            }
            setAnuncios([...porAnuncio.entries()]
                .map(([headline, ids]) => ({ headline, leads: ids.size }))
                .sort((a, b) => b.leads - a.leads));
        })();
        return () => { cancelado = true; };
    }, [audienceType]);

    // Os lead_ids do anúncio escolhido (ou de todos). Derivado da mesma
    // consulta acima, via `anuncios` — mas precisa dos ids, não da contagem,
    // então relê. Barato: a tabela é pequena e isto só roda neste público.
    useEffect(() => {
        if (audienceType !== 'leads_by_ad') { setLeadsDeAnuncio(new Set()); return; }
        let cancelado = false;
        (async () => {
            let q = supabase.from('ad_referrals').select('lead_id').not('lead_id', 'is', null);
            if (adEscolhido) q = q.eq('headline', adEscolhido);
            const { data, error } = await q;
            if (cancelado) return;
            if (error) { console.error('[Campaigns] leads do anúncio:', error.message); return; }
            setLeadsDeAnuncio(new Set((data || []).map(r => String(r.lead_id))));
        })();
        return () => { cancelado = true; };
    }, [audienceType, adEscolhido]);

    const audienceFilter = useMemo(() => {
        // Os refinamentos viajam junto com o filtro do público, pra qualquer tipo.
        const refino = {
            idade, excluir_ja_recebeu: excluirJaRecebeu, excluir_dias: Number(excluirDias) || 7,
            ...(Number(limite) > 0 ? { limite: Number(limite) } : {}),
        };
        switch (audienceType) {
            case 'leads_by_status': return { ...refino, statuses };
            case 'leads_inactive': return { ...refino, days_inactive: Number(daysInactive) || 30 };
            case 'leads_by_interest_vehicle': return { ...refino, model: interestModel };
            case 'leads_by_source': return { ...refino, sources: ['importacao'] };
            case 'leads_by_ad': return { ...refino, ad: adEscolhido };
            case 'evento_agendados': return { ...refino, so_futuras: true };
            case 'custom_phones': return { ...refino, phones: customPhones.split('\n').map(p => p.replace(/\D/g, '')).filter(Boolean) };
            default: return refino;
        }
    }, [audienceType, statuses, daysInactive, interestModel, customPhones, adEscolhido, idade, excluirJaRecebeu, excluirDias, limite]);

    // Público base, antes dos refinamentos (client-side, a partir do context).
    const publicoBase = useMemo(() => {
        const withPhone = (leads || []).filter(l => l.phone);
        switch (audienceType) {
            case 'all_leads': return withPhone;
            case 'leads_by_status': return withPhone.filter(l => statuses.includes(l.status));
            case 'leads_inactive': {
                const cutoff = Date.now() - (Number(daysInactive) || 30) * 86400000;
                return withPhone.filter(l => new Date(l.date || 0).getTime() < cutoff);
            }
            case 'leads_by_source': return withPhone.filter(l => l.source === 'importacao');
            case 'leads_by_ad': return withPhone.filter(l => leadsDeAnuncio.has(String(l.id)));
            default: return [];
        }
    }, [audienceType, leads, statuses, daysInactive, leadsDeAnuncio]);

    // Mesmas regras do refinarPublico no send-campaign — o contador tem que
    // bater com o que vai sair de verdade, senão o lojista dispara achando que
    // são 30 e saem 12.
    const publicoFinal = useMemo(() => publicoBase.filter(l => {
        if (idade !== 'todos' && classificarIdade(l) !== idade) return false;
        if (excluirJaRecebeu !== 'nenhum' && jaReceberam.has(soDigitos(l.phone))) return false;
        return true;
    }), [publicoBase, idade, excluirJaRecebeu, jaReceberam]);

    // Telefones do público, antes do dedup. Os três casos abaixo não vêm de
    // `leads`, então não passam pelos refinamentos de idade/já-recebeu.
    const telefonesDoPublico = useMemo(() => {
        if (audienceType === 'leads_by_interest_vehicle') {
            return (vehicleInterests || [])
                .filter(v => v.status === 'active' && (v.model || '').toLowerCase().includes(interestModel.toLowerCase()))
                .map(v => v.customer_phone);
        }
        if (audienceType === 'custom_phones') return audienceFilter.phones;
        if (audienceType === 'evento_agendados') {
            // Mesma regra do resolveAudience: visita de evento, não cancelada,
            // e só as que ainda vão acontecer (so_futuras).
            const hoje = new Date().toISOString().slice(0, 10);
            return (appointments || [])
                .filter(a => a.evento_id && ['agendado', 'confirmado'].includes(a.status) && a.date >= hoje)
                .map(a => a.phone);
        }
        return publicoFinal.map(l => l.phone);
    }, [audienceType, vehicleInterests, interestModel, audienceFilter, appointments, publicoFinal]);

    // Dedup por DÍGITOS — a MESMA regra do refinarPublico no send-campaign.
    //
    // Sem isto o contador mente, e mente para baixo do que importa: a base de
    // uma loja real tinha 1215 leads e 706 pessoas (509 repetidos, um número
    // aparecendo 304 vezes). O lojista dispararia achando que são 1215 e sairiam
    // 706 — exatamente o descasamento que esta tela foi feita pra evitar.
    // Isso é um telefone? MESMA regra do refinarPublico (10 a 13 dígitos).
    //
    // Lead de Instagram/Messenger guarda o IGSID no campo telefone, e IGSID tem
    // 16-17 dígitos. Mandar WhatsApp pra ele é falha garantida, e falha machuca
    // a qualidade do número. A tela tem que contar igual ao servidor, senão
    // volta a mentir.
    const comTelefoneReal = useMemo(() => telefonesDoPublico.filter((p) => {
        const d = String(p ?? '').replace(/\D/g, '');
        return d.length >= 10 && d.length <= 13;
    }), [telefonesDoPublico]);

    const semTelefoneReal = telefonesDoPublico.length - comTelefoneReal.length;

    const unicos = useMemo(() => {
        const vistos = new Set();
        return comTelefoneReal.filter((p) => {
            const chave = String(p ?? '').replace(/\D/g, '');
            if (!chave || vistos.has(chave)) return false;
            vistos.add(chave);
            return true;
        });
    }, [comTelefoneReal]);

    const duplicadosRemovidos = comTelefoneReal.length - unicos.length;

    // Quem respondeu SAIR sai ANTES do teto, igual ao servidor. Lembrete de
    // visita (público "quem agendou" + modelo UTILITY) não é oferta e passa.
    const ehLembrete = audienceType === 'evento_agendados' && template?.category === 'UTILITY';
    const semDescadastrados = useMemo(() => (
        ehLembrete || !descadastrados.size
            ? unicos
            : unicos.filter((p) => !descadastrados.has(chaveDescadastro(p)))
    ), [unicos, descadastrados, ehLembrete]);
    const pediramParaSair = unicos.length - semDescadastrados.length;

    const audienceCount = useMemo(() => {
        const teto = Number(limite) || 0;
        return teto > 0 ? Math.min(semDescadastrados.length, teto) : semDescadastrados.length;
    }, [semDescadastrados, limite]);

    const cortadosPeloTeto = Math.max(0, semDescadastrados.length - audienceCount);
    const removidosPeloRefino = publicoBase.length - publicoFinal.length;

    const estCost = audienceCount * (COST_PER_CONV[template?.category] ?? 0.15);

    // ── Indicação ─────────────────────────────────────────────────────────
    // A trava de verdade é o servidor (send-campaign recusa e não manda nada);
    // aqui é pra o lojista não montar o disparo inteiro e descobrir no fim.
    const usaLink = Object.values(vars).some((v) => String(v ?? '').includes('{{link_indicacao}}'));
    const indicacaoEscolhida = indicacoesCamp.find((c) => c.id === indicacaoId) || null;
    const problemaIndicacao = (() => {
        if (!usaLink && !indicacaoId) return '';
        if (!indicacaoEscolhida) return 'Escolha a campanha de indicação do link.';
        const agora = new Date();
        if (indicacaoEscolhida.fim && agora > new Date(indicacaoEscolhida.fim)) return 'Esta campanha de indicação já terminou.';
        if (indicacaoEscolhida.status === 'ativa' && indicacaoEscolhida.inicio && agora < new Date(indicacaoEscolhida.inicio)) {
            return 'Esta campanha de indicação ainda não começou.';
        }
        if (indicacaoEscolhida.status === 'teste' && audienceType !== 'custom_phones') {
            return 'Campanha em teste: só dá pra disparar para "Números avulsos". Ative a campanha para mandar para a base.';
        }
        return '';
    })();
    const linkExemplo = indicacaoEscolhida
        ? `${String(indicacaoEscolhida.base_url || 'https://amply.ia.br').replace(/\/+$/, '')}/i/joao-7k2p`
        : 'https://amply.ia.br/i/joao-7k2p';

    const canNext = () => {
        if (step === 1) return !!templateId && !!name.trim();
        if (step === 2) {
            return Array.from({ length: varCount(template) }).every((_, i) => (vars[i + 1] ?? '').trim())
                && (!usaLink || !!indicacaoEscolhida);
        }
        if (step === 3) return audienceCount > 0 && !problemaIndicacao;
        return true;
    };

    const previewText = useMemo(() => {
        let txt = template?.body_text || '';
        for (let i = 1; i <= varCount(template); i++) {
            txt = txt.replaceAll(`{{${i}}}`, vars[i] || `{{${i}}}`);
        }
        return txt.replace(/\{\{primeiro_nome\}\}/g, 'João').replace(/\{\{nome_cliente\}\}/g, 'João Silva')
            .replace(/\{\{link_indicacao\}\}/g, linkExemplo);
    }, [template, vars, linkExemplo]);

    const handleFire = async () => {
        setSending(true);
        try {
            const camp = await createCampaign({
                name: name.trim(),
                template_id: templateId,
                audience_type: audienceType,
                audience_filter: audienceFilter,
                // `header_image` viaja junto com as variáveis numeradas. O
                // send-campaign filtra chaves não-numéricas antes de montar os
                // parâmetros do corpo, então ela não vira variável de corpo.
                // `indicacao_campanha_id` idem: chave não numérica, ignorada na
                // montagem do corpo. Só vai quando o texto usa o link.
                template_variables: {
                    ...vars,
                    ...(headerImage.trim() ? { header_image: headerImage.trim() } : {}),
                    ...(usaLink && indicacaoId ? { indicacao_campanha_id: indicacaoId } : {}),
                },
            });
            onClose();
            sendCampaign(camp.id); // dispara em background; status atualiza via realtime
            navigate(`/campanhas/${camp.id}`);
        } catch {
            setSending(false);
        }
    };

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal-content" onClick={e => e.stopPropagation()} style={{ maxWidth: 720 }}>
                <div className="modal-header">
                    <h2>Novo disparo — Passo {step} de 4</h2>
                    <button className="close-btn" onClick={onClose}><X size={24} /></button>
                </div>

                {/* STEP 1: template */}
                {step === 1 && (
                    <div className="settings-form">
                        <div className="form-group">
                            <label>Nome da campanha *</label>
                            <input type="text" value={name} onChange={e => setName(e.target.value)} placeholder="Ex: Reativação outubro" />
                        </div>
                        <label style={{ fontWeight: 600, fontSize: '0.85rem' }}>Escolha um template aprovado</label>
                        {approvedTemplates.length === 0 ? (
                            <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-secondary)' }}>
                                <FileText size={36} style={{ opacity: 0.4, marginBottom: 8 }} />
                                <p>Você precisa de um template aprovado primeiro.</p>
                                <button className="btn-primary" style={{ marginTop: 8 }} onClick={() => { onClose(); navigate('/templates'); }}>Ir para Templates →</button>
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                                {approvedTemplates.map(t => (
                                    <button key={t.id} type="button" onClick={() => setTemplateId(t.id)}
                                        style={{ textAlign: 'left', padding: 12, borderRadius: 8, cursor: 'pointer',
                                            border: templateId === t.id ? '2px solid var(--primary)' : '1px solid var(--border)',
                                            background: templateId === t.id ? 'var(--bg-card)' : 'transparent' }}>
                                        <p style={{ margin: 0, fontWeight: 600 }}>{t.display_name}</p>
                                        <p style={{ margin: '2px 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)' }}>{t.category} • {t.body_text.slice(0, 80)}…</p>
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {/* STEP 2: variáveis */}
                {step === 2 && (
                    <div className="settings-form">
                        {['IMAGE', 'VIDEO', 'DOCUMENT'].includes(String(template?.header_type || '').toUpperCase()) && (
                            <div className="form-group" style={{ marginBottom: 16 }}>
                                <label>Arte deste disparo (opcional)</label>
                                {template?.header_content && (
                                    <img src={headerImage.trim() || template.header_content} alt=""
                                        style={{ display: 'block', maxWidth: 220, borderRadius: 8, border: '1px solid var(--border)', marginBottom: 8 }} />
                                )}
                                <input type="text" value={headerImage}
                                    onChange={e => setHeaderImage(e.target.value)}
                                    placeholder="Cole a URL de outra imagem, ou deixe vazio" />
                                <small className="text-muted" style={{ fontSize: '0.78rem', lineHeight: 1.5, display: 'block' }}>
                                    Vazio usa a imagem aprovada do template (acima). Trocar a arte aqui
                                    <strong> não exige nova aprovação</strong> — é por isso que o template
                                    aprovado serve todo feirão.
                                </small>
                            </div>
                        )}
                        {varCount(template) === 0 ? (
                            <p className="text-muted">Esse template não tem variáveis. Pode seguir.</p>
                        ) : (
                            <>
                                <p className="text-muted" style={{ fontSize: '0.82rem' }}>
                                    Use texto fixo, ou os marcadores <code>{'{{primeiro_nome}}'}</code> / <code>{'{{nome_cliente}}'}</code> que são substituídos por destinatário.
                                    {indicacoesCamp.length > 0 && (
                                        <> Para a campanha de indicação, use <code>{'{{link_indicacao}}'}</code>: cada
                                        pessoa recebe um link só dela, e quem ela indicar conta pontos para ela.</>
                                    )}
                                </p>
                                {Array.from({ length: varCount(template) }).map((_, i) => {
                                    const v = template.body_variables[i];
                                    return (
                                        <div className="form-group" key={i}>
                                            <label>{`{{${i + 1}}} — ${v?.name || 'variável'}`}</label>
                                            <input type="text" value={vars[i + 1] ?? ''} onChange={e => setVars(p => ({ ...p, [i + 1]: e.target.value }))}
                                                placeholder={v?.example || `Valor para {{${i + 1}}}`} />
                                        </div>
                                    );
                                })}
                            </>
                        )}
                        {(usaLink || indicacaoId) && (
                            <div className="form-group" style={{ marginTop: 12 }}>
                                <label>Campanha de indicação do link *</label>
                                {indicacoesCamp.length === 0 ? (
                                    <small style={{ color: '#dc2626', fontSize: '0.8rem' }}>
                                        Nenhuma campanha de indicação em teste ou ativa. Crie uma em Marketing → Indicações.
                                    </small>
                                ) : (
                                    <select value={indicacaoId} onChange={e => setIndicacaoId(e.target.value)}>
                                        <option value="">Escolha…</option>
                                        {indicacoesCamp.map(c => (
                                            <option key={c.id} value={c.id}>
                                                {c.nome} {c.status === 'teste' ? '(em teste)' : ''}
                                            </option>
                                        ))}
                                    </select>
                                )}
                                <small className="text-muted" style={{ fontSize: '0.78rem', lineHeight: 1.5, display: 'block' }}>
                                    O link do exemplo abaixo é ilustrativo. Cada pessoa recebe o próprio, e quem já
                                    recebeu antes ganha o mesmo link de novo. Em teste, só vale para números avulsos.
                                </small>
                            </div>
                        )}
                        <div style={{ marginTop: 12, background: '#e5ddd5', borderRadius: 10, padding: 12 }}>
                            <div style={{ background: '#fff', borderRadius: 8, padding: '8px 10px', maxWidth: 320 }}>
                                <p style={{ margin: 0, fontSize: '0.85rem', color: '#111', whiteSpace: 'pre-wrap' }}>{previewText}</p>
                            </div>
                        </div>
                    </div>
                )}

                {/* STEP 3: público */}
                {step === 3 && (
                    <div className="settings-form">
                        {[
                            ['all_leads', 'Todos os leads'],
                            ['leads_by_source', 'Base importada (clientes antigos)'],
                            ['leads_by_ad', 'Veio de anúncio'],
                            ['leads_by_status', 'Leads em determinados status'],
                            ['leads_inactive', 'Leads inativos há X dias'],
                            ['leads_by_interest_vehicle', 'Lista de espera por modelo'],
                            ['evento_agendados', 'Quem agendou visita no feirão'],
                            ['custom_phones', 'Lista de números customizada'],
                        ].map(([val, label]) => (
                            <label key={val} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', cursor: 'pointer' }}>
                                <input type="radio" name="aud" checked={audienceType === val} onChange={() => setAudienceType(val)} />
                                <span>{label}</span>
                            </label>
                        ))}

                        {audienceType === 'leads_by_status' && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                                {LEAD_STATUSES.map(s => (
                                    <button key={s} type="button" className={`inv-filter-btn ${statuses.includes(s) ? 'active' : ''}`}
                                        onClick={() => setStatuses(prev => prev.includes(s) ? prev.filter(x => x !== s) : [...prev, s])}>
                                        {s}
                                    </button>
                                ))}
                            </div>
                        )}
                        {audienceType === 'leads_inactive' && (
                            <div className="form-group" style={{ marginTop: 8 }}>
                                <label>Dias sem interação</label>
                                <input type="number" value={daysInactive} onChange={e => setDaysInactive(e.target.value)} min={1} style={{ maxWidth: 120 }} />
                            </div>
                        )}
                        {audienceType === 'leads_by_ad' && (
                            <div className="form-group">
                                <label>Qual anúncio</label>
                                {carregandoAds ? (
                                    <p className="text-muted" style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                                        <Loader2 size={13} style={{ animation: 'spin 1s linear infinite' }} /> Lendo os anúncios...
                                    </p>
                                ) : anuncios.length === 0 ? (
                                    <p className="text-muted" style={{ fontSize: '0.8rem' }}>
                                        Nenhum lead veio de anúncio ainda. A origem começa a ser gravada quando alguém
                                        clica num anúncio que abre o WhatsApp.
                                    </p>
                                ) : (
                                    <>
                                        <select value={adEscolhido} onChange={e => setAdEscolhido(e.target.value)}>
                                            <option value="">Todos os anúncios</option>
                                            {anuncios.map(a => (
                                                <option key={a.headline} value={a.headline}>
                                                    {a.headline} ({a.leads})
                                                </option>
                                            ))}
                                        </select>
                                        {/* O aviso existe porque "todos os anúncios" quase nunca é o
                                            que a loja quer: quem clicou em "quero consignar meu
                                            veículo" quer VENDER o carro, e receberia um convite pra
                                            comprar. O número junto é o que faz a pessoa reparar. */}
                                        <small className="text-muted" style={{ fontSize: '0.78rem', lineHeight: 1.5, display: 'block', marginTop: 6 }}>
                                            Cada anúncio trouxe gente com intenção diferente — quem clicou em
                                            consignar quer <strong>vender</strong>, não comprar. Escolher o anúncio
                                            costuma valer mais que mandar pros {anuncios.reduce((s, a) => s + a.leads, 0)} de uma vez.
                                        </small>
                                    </>
                                )}
                            </div>
                        )}

                        {audienceType === 'leads_by_interest_vehicle' && (
                            <div className="form-group" style={{ marginTop: 8 }}>
                                <label>Modelo procurado</label>
                                <input type="text" value={interestModel} onChange={e => setInterestModel(e.target.value)} placeholder="Ex: Civic" />
                            </div>
                        )}
                        {audienceType === 'evento_agendados' && (
                            <p className="text-muted" style={{ fontSize: '0.82rem', marginTop: 8, lineHeight: 1.5 }}>
                                Pega quem tem <strong>visita marcada</strong> num dia do evento e ainda
                                vai acontecer. O bot marca essas visitas sozinho, pela data. Use com um
                                template de <strong>lembrete</strong>, não com a peça promocional: quem
                                já agendou não precisa ser convidado de novo.
                            </p>
                        )}
                        {audienceType === 'custom_phones' && (
                            <div className="form-group" style={{ marginTop: 8 }}>
                                <label>Números (um por linha, com DDD)</label>
                                <textarea rows={4} value={customPhones} onChange={e => setCustomPhones(e.target.value)} placeholder={'5515999998888\n5511988887777'} style={{ fontFamily: 'monospace' }} />
                            </div>
                        )}

                        {/* Teto por disparo — proteção de número novo */}
                        <div className="form-group" style={{ marginTop: 16 }}>
                            <label>Enviar no máximo (0 = sem limite)</label>
                            <input type="number" value={limite} min={0}
                                onChange={e => setLimite(e.target.value)} style={{ maxWidth: 140 }} />
                            <small className="text-muted" style={{ fontSize: '0.78rem', lineHeight: 1.5, display: 'block' }}>
                                Número de WhatsApp <strong>recém-conectado</strong> começa em
                                <strong> 250 conversas por 24h</strong> na Meta. Mandar uma base grande de
                                uma vez num número novo estoura o teto e é padrão de banimento. Mande em
                                lotes (ex.: 100 por dia) e marque <em>“já recebeu”</em> abaixo pra não
                                repetir ninguém.
                            </small>
                        </div>

                        {/* Refinamentos — combinam com qualquer público acima */}
                        {audienceType !== 'custom_phones' && audienceType !== 'leads_by_interest_vehicle' && (
                            <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
                                <p style={{ margin: '0 0 8px', fontWeight: 600, fontSize: '0.85rem' }}>Refinar</p>

                                <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 4 }}>
                                    Tempo de cadastro
                                </label>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 12 }}>
                                    {[
                                        ['todos', 'Todos'],
                                        ['novos', `Novos (até ${DIAS_CLIENTE_NOVO} dias)`],
                                        ['antigos', `Antigos (+${DIAS_CLIENTE_NOVO} dias)`],
                                    ].map(([val, label]) => (
                                        <button key={val} type="button" className={`inv-filter-btn ${idade === val ? 'active' : ''}`} onClick={() => setIdade(val)}>
                                            {label}
                                        </button>
                                    ))}
                                </div>

                                <label style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 4 }}>
                                    Quem já recebeu
                                </label>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                    {[
                                        ['nenhum', 'Pode repetir'],
                                        ['este_template', 'Pular quem já recebeu ESTE template'],
                                        ['qualquer', 'Pular quem recebeu qualquer disparo recente'],
                                        // Mais largo que os outros: tira até quem a loja tentou e
                                        // a mensagem não chegou. É o "manda só pra quem nunca
                                        // recebeu nada" — e evita insistir em número sem WhatsApp,
                                        // que não entrega e ainda derruba a qualidade do número.
                                        ['tentado', 'Só quem nunca recebeu NADA (nem tentativa)'],
                                    ].map(([val, label]) => (
                                        <button key={val} type="button" className={`inv-filter-btn ${excluirJaRecebeu === val ? 'active' : ''}`} onClick={() => setExcluirJaRecebeu(val)}>
                                            {label}
                                        </button>
                                    ))}
                                </div>
                                {excluirJaRecebeu === 'qualquer' && (
                                    <div className="form-group" style={{ marginTop: 8 }}>
                                        <label>Últimos quantos dias</label>
                                        <input type="number" value={excluirDias} onChange={e => setExcluirDias(e.target.value)} min={1} style={{ maxWidth: 120 }} />
                                    </div>
                                )}
                            </div>
                        )}

                        <div style={{ marginTop: 12, padding: 12, borderRadius: 8, background: 'var(--bg-card)', display: 'flex', alignItems: 'center', gap: 8 }}>
                            <Users size={18} style={{ color: 'var(--primary)' }} />
                            <div>
                                <div><strong>{audienceCount}</strong> {audienceCount === 1 ? 'pessoa vai' : 'pessoas vão'} receber</div>
                                {removidosPeloRefino > 0 && (
                                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                                        {removidosPeloRefino} {removidosPeloRefino === 1 ? 'ficou' : 'ficaram'} de fora pelo refino
                                        {' '}(de {publicoBase.length} no total)
                                    </div>
                                )}
                                {/* Dizer POR QUE o número caiu. Sem isto parece que o sistema
                                    perdeu gente, e o lojista desconfia do contador. */}
                                {semTelefoneReal > 0 && (
                                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                                        {semTelefoneReal} sem telefone válido (contato de Instagram/Messenger
                                        ou cadastro errado) — WhatsApp não alcança
                                    </div>
                                )}
                                {duplicadosRemovidos > 0 && (
                                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                                        {duplicadosRemovidos} {duplicadosRemovidos === 1 ? 'cadastro repetido' : 'cadastros repetidos'} do mesmo telefone
                                        {' '}— cada pessoa recebe uma vez só
                                    </div>
                                )}
                                {pediramParaSair > 0 && (
                                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                                        {pediramParaSair} {pediramParaSair === 1 ? 'pediu' : 'pediram'} para não receber mais ofertas (respondeu SAIR)
                                    </div>
                                )}
                                {cortadosPeloTeto > 0 && (
                                    <div style={{ fontSize: '0.78rem', color: '#d97706', marginTop: 2 }}>
                                        {cortadosPeloTeto} {cortadosPeloTeto === 1 ? 'fica' : 'ficam'} para o próximo lote (teto de {limite})
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                )}

                {/* STEP 4: revisão */}
                {step === 4 && (
                    <div className="settings-form">
                        <div style={{ background: '#e5ddd5', borderRadius: 10, padding: 12, marginBottom: 12 }}>
                            <div style={{ background: '#fff', borderRadius: 8, padding: '8px 10px', maxWidth: 320 }}>
                                <p style={{ margin: 0, fontSize: '0.85rem', color: '#111', whiteSpace: 'pre-wrap' }}>{previewText}</p>
                            </div>
                        </div>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                            <div><p className="text-muted" style={{ fontSize: '0.72rem' }}>DESTINATÁRIOS</p><p style={{ fontWeight: 700 }}>{audienceCount}</p></div>
                            <div><p className="text-muted" style={{ fontSize: '0.72rem' }}>CUSTO ESTIMADO</p><p style={{ fontWeight: 700, color: '#d97706' }}>{fmtBRL(estCost)}</p></div>
                        </div>
                        <p className="text-muted" style={{ fontSize: '0.75rem', marginTop: 8 }}>
                            {template?.category} ≈ {fmtBRL(COST_PER_CONV[template?.category] ?? 0.15)}/conversa. O custo real é cobrado pela Meta por conversa de 24h.
                        </p>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, color: '#d97706', fontSize: '0.8rem' }}>
                            <AlertCircle size={15} /> O envio respeita ~1s entre mensagens (limite Meta). {audienceCount} envios ≈ {Math.ceil(audienceCount * 1.1)}s.
                        </div>
                    </div>
                )}

                {step >= 3 && problemaIndicacao && (
                    <p style={{ display: 'flex', alignItems: 'center', gap: 6, color: '#dc2626', fontSize: '0.82rem', marginTop: 10 }}>
                        <AlertCircle size={15} /> {problemaIndicacao}
                    </p>
                )}

                {/* Footer nav */}
                <div className="modal-footer" style={{ marginTop: 16, justifyContent: 'space-between' }}>
                    <button className="btn-secondary" onClick={() => step === 1 ? onClose() : setStep(step - 1)} disabled={sending}>
                        {step === 1 ? 'Cancelar' : <><ChevronLeft size={15} /> Voltar</>}
                    </button>
                    {step < 4 ? (
                        <button className="btn-primary" onClick={() => setStep(step + 1)} disabled={!canNext()} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                            Próximo <ChevronRight size={15} />
                        </button>
                    ) : (
                        <button className="btn-primary" onClick={handleFire} disabled={sending || audienceCount === 0 || !!problemaIndicacao} style={{ display: 'flex', alignItems: 'center', gap: 6, background: '#059669' }}>
                            {sending ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> : <Send size={15} />} Disparar agora
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};

/**
 * Confirmação genérica.
 *
 * `confirmLabel` e `danger` nasceram porque o componente tinha "Excluir" e o
 * vermelho CRAVADOS: reaproveitado pra confirmar um disparo, ele perguntava
 * "Disparar agora?" e oferecia um botão vermelho escrito **Excluir**. Além de
 * errado, é o tipo de coisa que faz a pessoa clicar em Cancelar com medo — ou
 * pior, clicar achando que está apagando.
 *
 * O padrão continua sendo Excluir/vermelho pra não mexer em quem já usava.
 */
const ConfirmModal = ({ message, onConfirm, onCancel, confirmLabel = 'Excluir', danger = true }) => (
    <div className="modal-overlay" onClick={onCancel}>
        <div className="modal-content modal-sm" onClick={e => e.stopPropagation()}>
            <div style={{ padding: '1.5rem', textAlign: 'center' }}>
                <p style={{ fontSize: '1rem', fontWeight: 600, marginBottom: '1.5rem', lineHeight: 1.4 }}>{message}</p>
                <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center' }}>
                    <button className="btn-secondary" onClick={onCancel}>Cancelar</button>
                    <button className="btn-primary" style={{ background: danger ? '#ef4444' : '#059669' }} onClick={onConfirm}>
                        {confirmLabel}
                    </button>
                </div>
            </div>
        </div>
    </div>
);

// ─── Quem pediu pra sair ──────────────────────────────────────────────────────
// Lista quem respondeu SAIR/PARAR (migration 129). Só leitura, de propósito:
// a saída é do cliente, e quem desfaz é ele mesmo respondendo VOLTAR. Se a
// loja pudesse tirar alguém daqui, o descadastro viraria opcional.
// O banco guarda só a chave do telefone (sem o nono dígito); nome e telefone
// completo vêm do lead com a mesma chave, quando existe.
const PainelDescadastrados = () => {
    const { leads } = useAppContext();
    const [linhas, setLinhas] = useState(null);   // null = carregando
    const [erro, setErro] = useState('');
    const [aberto, setAberto] = useState(false);
    const [ultimos30, setUltimos30] = useState(0);

    useEffect(() => {
        let cancelado = false;
        (async () => {
            const { data, error } = await supabase
                .from('contatos_descadastrados')
                .select('telefone_chave, criado_em')
                .order('criado_em', { ascending: false });
            if (cancelado) return;
            if (error) {
                console.error('[Campaigns] painel descadastrados:', error.message);
                setErro('Não consegui carregar a lista agora. Recarregue a página.');
                setLinhas([]);
                return;
            }
            const agora = Date.now();
            setLinhas(data || []);
            setUltimos30((data || []).filter(
                (l) => agora - new Date(l.criado_em).getTime() < 30 * 864e5,
            ).length);
        })();
        return () => { cancelado = true; };
    }, []);

    const leadPorChave = useMemo(() => {
        const m = new Map();
        for (const l of leads || []) {
            if (!l.phone) continue;
            const k = chaveDescadastro(l.phone);
            if (k && !m.has(k)) m.set(k, l);
        }
        return m;
    }, [leads]);

    // Chave "55DD12345678" vira "(DD) 1234-5678" — sem o nono dígito, que o
    // banco não guarda. Só usada quando não há lead pra mostrar o número real.
    const telefoneDaChave = (k) => {
        const m = /^55(\d{2})(\d{4})(\d{4})$/.exec(k);
        return m ? `(${m[1]}) ${m[2]}-${m[3]}` : k;
    };
    const fmtData = (iso) => new Date(iso).toLocaleDateString('pt-BR', {
        day: '2-digit', month: '2-digit', year: 'numeric',
    });

    if (linhas === null) return null;
    const total = linhas.length;

    return (
        <div className="card" style={{ marginBottom: '1rem', padding: '14px 16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <UserMinus size={20} style={{ color: '#92400e' }} />
                <div style={{ flex: 1, minWidth: 220 }}>
                    <div style={{ fontWeight: 600 }}>
                        {total === 0
                            ? 'Ninguém pediu para sair'
                            : `${total} ${total === 1 ? 'pessoa pediu' : 'pessoas pediram'} para não receber ofertas`}
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                        {total > 0 && <>{ultimos30} nos últimos 30 dias · </>}
                        Quem responde SAIR ou PARAR fica fora dos disparos, aniversário,
                        lista de espera e follow-up. Para voltar, a própria pessoa responde VOLTAR.
                    </div>
                </div>
                {total > 0 && (
                    <button className="btn-secondary" onClick={() => setAberto((v) => !v)}
                        style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        {aberto ? 'Esconder lista' : 'Ver lista'}
                        <ChevronRight size={16} style={{ transform: aberto ? 'rotate(90deg)' : 'none' }} />
                    </button>
                )}
            </div>

            {erro && (
                <p style={{ fontSize: '0.82rem', color: '#dc2626', margin: '10px 0 0' }}>{erro}</p>
            )}

            {aberto && total > 0 && (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', marginTop: 12 }}>
                    <thead>
                        <tr style={{ borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                            <th style={{ padding: '8px 4px', fontWeight: 600 }}>Nome</th>
                            <th style={{ padding: '8px 4px', fontWeight: 600 }}>Telefone</th>
                            <th style={{ padding: '8px 4px', fontWeight: 600 }}>Pediu em</th>
                        </tr>
                    </thead>
                    <tbody>
                        {linhas.map((l) => {
                            const lead = leadPorChave.get(l.telefone_chave);
                            return (
                                <tr key={l.telefone_chave} style={{ borderBottom: '1px solid var(--border)' }}>
                                    <td style={{ padding: '8px 4px' }}>
                                        {lead?.name || <span style={{ color: 'var(--text-secondary)' }}>Sem cadastro</span>}
                                    </td>
                                    <td style={{ padding: '8px 4px' }}>
                                        {lead?.phone
    ? formatarTelefone(normalizarTelefone(lead.phone).e164 || lead.phone)
    : telefoneDaChave(l.telefone_chave)}
                                    </td>
                                    <td style={{ padding: '8px 4px', color: 'var(--text-secondary)' }}>{fmtData(l.criado_em)}</td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            )}
        </div>
    );
};

// ─── Página ───────────────────────────────────────────────────────────────────
const Campaigns = () => {
    const navigate = useNavigate();
    const { campaigns, deleteCampaign, sendCampaign, companySettings } = useAppContext();
    const [wizard, setWizard] = useState(false);
    // Disparo nao entra no teste de 7 dias (migration 107). A trava de verdade
    // e no servidor; isto aqui so evita o beco sem saida de montar a campanha
    // inteira e descobrir no clique de enviar.
    const semDisparo = companySettings?.disparos_contratado === false;
    const emTeste = companySettings?.assinatura_status === 'trial';
    const [confirmDeleteId, setConfirmDeleteId] = useState(null);
    // Campanha que o lojista pediu pra disparar/retomar — guardada inteira (e
    // não só o id) porque a confirmação mostra o nome.
    const [confirmFire, setConfirmFire] = useState(null);
    const [disparando, setDisparando] = useState(false);

    const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';

    return (
        <div className="view-content">
            <header className="view-header-flex">
                <div className="view-header">
                    <h1>Disparos em massa</h1>
                    <p>Dispare mensagens em massa usando templates aprovados pela Meta.</p>
                </div>
                <button className="btn-primary" onClick={() => setWizard(true)}
                    disabled={semDisparo}
                    title={semDisparo ? 'Disparo em massa não está incluído neste momento.' : undefined}
                    style={{ display: 'flex', alignItems: 'center', gap: 6,
                             opacity: semDisparo ? 0.5 : 1,
                             cursor: semDisparo ? 'not-allowed' : 'pointer' }}>
                    <Plus size={18} /> Novo disparo
                </button>
            </header>

            {semDisparo && (
                <p style={{ fontSize: '0.84rem', color: '#0369a1', background: '#e0f2fe',
                            border: '1px solid #bae6fd', borderRadius: 10,
                            padding: '11px 14px', lineHeight: 1.55, marginBottom: '1rem' }}>
                    {emTeste
                        ? <>O disparo em massa <strong>não entra no teste</strong> — cada mensagem
                           enviada assim é cobrada pela Meta por template. O atendimento automático
                           está liberado normalmente nos seus 7 dias.{' '}</>
                        : <>O envio em massa não faz parte do seu plano.{' '}</>}
                    <a href="/plano" style={{ color: '#0369a1', fontWeight: 600 }}>Ver os planos</a>.
                </p>
            )}

            <PainelDescadastrados />

            <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
                {(campaigns || []).length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '4rem 2rem', color: 'var(--text-secondary)' }}>
                        <Megaphone size={48} style={{ opacity: 0.3, marginBottom: 16 }} />
                        <h3 style={{ fontWeight: 700, marginBottom: 4 }}>Nenhuma campanha ainda</h3>
                        <p>Crie sua primeira campanha pra falar com sua base.</p>
                    </div>
                ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                        <thead>
                            <tr style={{ borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Disparo</th>
                                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Status</th>
                                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Enviadas</th>
                                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Lidas</th>
                                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Criada</th>
                                <th style={{ padding: '12px 16px', fontWeight: 600, textAlign: 'right' }}>Ações</th>
                            </tr>
                        </thead>
                        <tbody>
                            {campaigns.map(c => (
                                <tr key={c.id} style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer' }} onClick={() => navigate(`/campanhas/${c.id}`)}>
                                    <td style={{ padding: '12px 16px' }}>
                                        <p style={{ margin: 0, fontWeight: 600 }}>{c.name}</p>
                                        <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{c.template?.display_name}</p>
                                    </td>
                                    <td style={{ padding: '12px 16px' }}><StatusBadge status={c.status} /></td>
                                    <td style={{ padding: '12px 16px' }}>{c.sent_count}/{c.recipients_count}</td>
                                    <td style={{ padding: '12px 16px' }}>{c.read_count}</td>
                                    <td style={{ padding: '12px 16px', color: 'var(--text-secondary)' }}>{fmtDate(c.created_at)}</td>
                                    <td style={{ padding: '12px 16px', textAlign: 'right' }} onClick={e => e.stopPropagation()}>
                                        {/* Disparar / retomar.
                                            SÓ `draft` e `sending`, e isso é a parte importante:
                                            • `draft`     — nunca saiu, seguro.
                                            • `sending`   — travou no meio; até aqui NÃO HAVIA como
                                              retomar pela tela, e campanha parada ficava `sending`
                                              pra sempre em silêncio.
                                            • `completed` fica de fora porque não há `pending`: a
                                              função reconstruiria o público e mandaria TUDO de novo.
                                            • `cancelled` fica de fora de propósito. Cancelar foi uma
                                              decisão de parar; os `pending` dela são exatamente as
                                              pessoas que alguém escolheu não incomodar. Um clique
                                              aqui desfaria isso sem querer. */}
                                        {(c.status === 'draft' || c.status === 'sending') && !semDisparo && (
                                            <button className="inv-action-btn"
                                                title={c.status === 'draft' ? 'Disparar esta campanha' : 'Retomar o envio parado'}
                                                style={{ color: '#059669' }}
                                                onClick={() => setConfirmFire(c)}><Send size={15} /></button>
                                        )}
                                        <button className="inv-action-btn" title="Excluir" style={{ color: '#dc2626' }} onClick={() => setConfirmDeleteId(c.id)}><Trash2 size={15} /></button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>

            {wizard && <CampaignWizard onClose={() => setWizard(false)} />}
            {confirmFire && (
                <ConfirmModal
                    message={confirmFire.status === 'draft'
                        ? `Disparar "${confirmFire.name}" agora? As mensagens saem de verdade, e isso não tem como desfazer.`
                        : `Retomar o envio de "${confirmFire.name}"? Só sai pra quem ainda está na fila — ninguém recebe duas vezes.`}
                    confirmLabel={confirmFire.status === 'draft' ? 'Disparar' : 'Retomar'}
                    danger={false}
                    onCancel={() => setConfirmFire(null)}
                    onConfirm={async () => {
                        if (disparando) return;
                        setDisparando(true);
                        const alvo = confirmFire.id;
                        setConfirmFire(null);
                        await sendCampaign(alvo);
                        setDisparando(false);
                    }} />
            )}
            {confirmDeleteId && (
                <ConfirmModal message="Excluir esta campanha e seu histórico de envios?"
                    onCancel={() => setConfirmDeleteId(null)}
                    onConfirm={async () => { await deleteCampaign(confirmDeleteId); setConfirmDeleteId(null); }} />
            )}
        </div>
    );
};

export default Campaigns;
