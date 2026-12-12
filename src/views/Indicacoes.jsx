// Aba "Indicações": campanhas de indicação da loja (migration 130).
//
// A loja cria a campanha aqui, testa, ativa e acompanha. O cliente final nunca
// vê esta tela: ele usa as páginas públicas (/i, /participar, /posicao).
//
// Regras de status (ativar exige regulamento etc., apurada trava tudo) moram
// no BANCO (trigger da 130). A tela só mostra o erro que ele devolve.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Gift, Plus, Copy, Pencil, Trash2, ChevronLeft } from 'lucide-react';
import { useAppContext } from '../context/AppContext.jsx';
import { supabase } from '../lib/supabase.js';
import { listaDeTexto } from '../lib/indicacao.js';
import { STATUS_CAMPANHA, fmtDataHora } from './indicacoes/comum.js';
import { Etiqueta, Modal } from './indicacoes/componentes.jsx';
import PainelCampanha from './indicacoes/PainelCampanha.jsx';

const BASE_PADRAO = 'https://amply.ia.br';

// datetime-local trabalha em horário local sem fuso; o banco em timestamptz.
const paraInputLocal = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const doInputLocal = (v) => (v ? new Date(v).toISOString() : null);

// Próximos passos possíveis a partir de cada status. `apurada` sai da aba
// Apuração, depois de gerar o resultado.
const PROXIMOS = {
    rascunho:  [{ para: 'teste', rotulo: 'Começar teste' }],
    teste:     [{ para: 'ativa', rotulo: 'Ativar campanha' }, { para: 'rascunho', rotulo: 'Voltar a rascunho' }],
    ativa:     [{ para: 'encerrada', rotulo: 'Encerrar agora' }],
    encerrada: [],
    apurada:   [],
};

const linkGeral = (c) => `${(c.base_url || BASE_PADRAO).replace(/\/+$/, '')}/participar/${c.slug}`;

const FormCampanha = ({ inicial, numeroSugerido, onSalvar, onFechar }) => {
    const [f, setF] = useState(() => ({
        nome: inicial?.nome ?? '',
        inicio: paraInputLocal(inicial?.inicio),
        fim: paraInputLocal(inicial?.fim),
        premio_texto: inicial?.premio_texto ?? '',
        regulamento_url: inicial?.regulamento_url ?? '',
        numero_autorizacao: inicial?.numero_autorizacao ?? '',
        cidades: (inicial?.cidades ?? []).join('\n'),
        instagram: inicial?.instagram ? `@${inicial.instagram}` : '',
        whatsapp_numero: inicial?.whatsapp_numero ?? numeroSugerido ?? '',
        telefones_funcionarios: (inicial?.telefones_funcionarios ?? []).join('\n'),
        base_url: inicial?.base_url ?? BASE_PADRAO,
    }));
    const [salvando, setSalvando] = useState(false);
    const [erro, setErro] = useState('');
    const muda = (k) => (e) => setF((v) => ({ ...v, [k]: e.target.value }));

    const salvar = async () => {
        if (f.nome.trim().length < 3) { setErro('Dê um nome para a campanha.'); return; }
        setSalvando(true);
        setErro('');
        const msg = await onSalvar({
            nome: f.nome.trim(),
            inicio: doInputLocal(f.inicio),
            fim: doInputLocal(f.fim),
            premio_texto: f.premio_texto.trim() || null,
            regulamento_url: f.regulamento_url.trim() || null,
            numero_autorizacao: f.numero_autorizacao.trim() || null,
            cidades: listaDeTexto(f.cidades),
            instagram: f.instagram.trim() || null,
            whatsapp_numero: f.whatsapp_numero.trim() || null,
            telefones_funcionarios: listaDeTexto(f.telefones_funcionarios),
            base_url: f.base_url.trim() || BASE_PADRAO,
        });
        setSalvando(false);
        if (msg) setErro(msg);
    };

    const campo = (k, rotulo, props = {}, dica) => (
        <div className="form-group">
            <label>{rotulo}</label>
            <input value={f[k]} onChange={muda(k)} {...props} />
            {dica && <small style={{ color: 'var(--text-secondary)' }}>{dica}</small>}
        </div>
    );

    return (
        <Modal titulo={inicial ? 'Editar campanha de indicação' : 'Nova campanha de indicação'} onFechar={onFechar} largura={640}
            rodape={<>
                <button className="btn-secondary" onClick={onFechar}>Cancelar</button>
                <button className="btn-primary" onClick={salvar} disabled={salvando}>{salvando ? 'Salvando…' : 'Salvar'}</button>
            </>}>
            {erro && <p className="error-message" style={{ color: '#dc2626', marginTop: 0 }}>{erro}</p>}
            {campo('nome', 'Nome da campanha *', { placeholder: 'Ex.: Indique e ganhe uma viagem' })}
            <div className="form-row" style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 200 }}>{campo('inicio', 'Início', { type: 'datetime-local' })}</div>
                <div style={{ flex: 1, minWidth: 200 }}>{campo('fim', 'Fim', { type: 'datetime-local' })}</div>
            </div>
            {campo('premio_texto', 'Prêmio', { placeholder: 'Ex.: Viagem para 2 pessoas' }, 'Só aparece na página quando a campanha está ativa.')}
            {campo('regulamento_url', 'Link do regulamento', { placeholder: 'https://…' })}
            {campo('numero_autorizacao', 'Número da autorização', { placeholder: 'Ex.: SECAP/ME nº …' })}
            {campo('whatsapp_numero', 'WhatsApp da loja que recebe a confirmação',
                { placeholder: '55 15 99999-9999' },
                numeroSugerido ? 'Preenchido com o número conectado. O amigo manda o código para este número.' : 'O amigo manda o código de confirmação para este número.')}
            {campo('instagram', '@ do Instagram da loja', { placeholder: '@sualoja' },
                'Só para convidar a seguir. Seguir NÃO dá ponto e não é condição para nada.')}
            <div className="form-group">
                <label>Cidades que valem (uma por linha)</label>
                <textarea rows={3} value={f.cidades} onChange={muda('cidades')} placeholder={'Sorocaba\nVotorantim'} style={{ width: '100%' }} />
                <small style={{ color: 'var(--text-secondary)' }}>Vazio = qualquer cidade. Indicação de cidade fora da lista fica inválida.</small>
            </div>
            <div className="form-group">
                <label>Telefones da equipe (um por linha)</label>
                <textarea rows={3} value={f.telefones_funcionarios} onChange={muda('telefones_funcionarios')} style={{ width: '100%' }} />
                <small style={{ color: 'var(--text-secondary)' }}>Indicação de funcionário fica inválida.</small>
            </div>
            {campo('base_url', 'Endereço dos links', {}, 'Deixe como está, a não ser que a loja tenha domínio próprio apontado para o sistema.')}
            <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: 0 }}>
                Para <strong>ativar</strong> é preciso: início, fim, link do regulamento, número da autorização e WhatsApp da loja.
            </p>
        </Modal>
    );
};

const Indicacoes = () => {
    const { user, addToast } = useAppContext();
    const [campanhas, setCampanhas] = useState(null);
    const [erroLista, setErroLista] = useState('');
    const [abertaId, setAbertaId] = useState(null);
    const [editando, setEditando] = useState(null);     // null | 'nova' | campanha
    const [numeroSugerido, setNumeroSugerido] = useState('');
    const [apagando, setApagando] = useState(null);

    const carregar = useCallback(async () => {
        const { data, error } = await supabase
            .from('indicacao_campanhas')
            .select('*')
            .order('criado_em', { ascending: false });
        if (error) {
            console.error('[Indicacoes] campanhas:', error.message);
            setErroLista('Não consegui carregar as campanhas. Recarregue a página.');
            setCampanhas([]);
            return;
        }
        setErroLista('');
        setCampanhas(data ?? []);
    }, []);

    useEffect(() => {
        let cancelado = false;
        (async () => {
            await carregar();
            // Sugestão do número que recebe a confirmação: o principal conectado.
            const { data, error } = await supabase
                .from('whatsapp_numbers')
                .select('numero, principal, ativo')
                .eq('ativo', true)
                .order('principal', { ascending: false })
                .limit(1);
            if (!cancelado && !error && data?.[0]?.numero) setNumeroSugerido(String(data[0].numero));
        })();
        return () => { cancelado = true; };
    }, [carregar]);

    const aberta = useMemo(() => (campanhas ?? []).find((c) => c.id === abertaId) ?? null, [campanhas, abertaId]);

    const salvar = async (campos) => {
        const ehNova = editando === 'nova';
        const q = ehNova
            ? supabase.from('indicacao_campanhas').insert({ ...campos, user_id: user?.id }).select('id').single()
            : supabase.from('indicacao_campanhas').update(campos).eq('id', editando.id).select('id').single();
        const { data, error } = await q;
        if (error) return error.message;
        addToast(ehNova ? 'Campanha criada.' : 'Campanha salva.', 'success');
        setEditando(null);
        await carregar();
        if (ehNova && data?.id) setAbertaId(data.id);
        return null;
    };

    const mudarStatus = async (c, para) => {
        const { error } = await supabase.from('indicacao_campanhas').update({ status: para }).eq('id', c.id);
        if (error) { addToast(error.message, 'error'); return; }
        addToast(`Campanha agora está: ${STATUS_CAMPANHA[para].label}.`, 'success');
        await carregar();
    };

    const apagar = async (c) => {
        const { error, count } = await supabase.from('indicacao_campanhas').delete({ count: 'exact' }).eq('id', c.id);
        setApagando(null);
        if (error) { addToast(error.message, 'error'); return; }
        if (!count) { addToast('Só dá para apagar campanha em rascunho ou em teste.', 'error'); return; }
        addToast('Campanha apagada.', 'success');
        if (abertaId === c.id) setAbertaId(null);
        await carregar();
    };

    const copiar = async (texto) => {
        try { await navigator.clipboard.writeText(texto); addToast('Link copiado.', 'success'); }
        catch { addToast('Não consegui copiar. Selecione o link e copie à mão.', 'error'); }
    };

    if (aberta) {
        return (
            <div className="view-content">
                <button className="btn-text" onClick={() => setAbertaId(null)}
                    style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 8 }}>
                    <ChevronLeft size={16} /> Todas as campanhas
                </button>
                <header className="view-header-flex" style={{ flexWrap: 'wrap', gap: 12 }}>
                    <div className="view-header">
                        <h1 style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            {aberta.nome} <Etiqueta mapa={STATUS_CAMPANHA} valor={aberta.status} />
                        </h1>
                        <p>{fmtDataHora(aberta.inicio)} até {fmtDataHora(aberta.fim)}</p>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {aberta.status !== 'apurada' && (
                            <button className="btn-secondary" onClick={() => setEditando(aberta)}
                                style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <Pencil size={16} /> Editar
                            </button>
                        )}
                        {(PROXIMOS[aberta.status] ?? []).map((p) => (
                            <button key={p.para} className={p.para === 'ativa' ? 'btn-primary' : 'btn-secondary'}
                                onClick={() => mudarStatus(aberta, p.para)}>{p.rotulo}</button>
                        ))}
                    </div>
                </header>

                <div className="card" style={{ padding: '12px 14px', marginBottom: '1rem', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                    <div style={{ flex: 1, minWidth: 240 }}>
                        <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                            Link geral (stories, balcão): a pessoa se inscreve e recebe o próprio link no WhatsApp
                        </div>
                        <code style={{ fontSize: '0.85rem', wordBreak: 'break-all' }}>{linkGeral(aberta)}</code>
                    </div>
                    <button className="btn-secondary" onClick={() => copiar(linkGeral(aberta))}
                        style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Copy size={16} /> Copiar
                    </button>
                </div>
                {aberta.status === 'teste' && (
                    <p style={{ fontSize: '0.84rem', color: '#0369a1', background: '#e0f2fe', border: '1px solid #bae6fd',
                                borderRadius: 10, padding: '10px 14px', marginTop: 0 }}>
                        Em teste, o disparo com link só sai para <strong>telefones avulsos</strong>, e a página não mostra prêmio
                        nem regulamento. Use para conferir o caminho inteiro com o seu celular antes de ativar.
                    </p>
                )}

                <PainelCampanha campanha={aberta} onMudou={carregar} />

                {editando && (
                    <FormCampanha inicial={editando === 'nova' ? null : editando} numeroSugerido={numeroSugerido}
                        onSalvar={salvar} onFechar={() => setEditando(null)} />
                )}
            </div>
        );
    }

    return (
        <div className="view-content">
            <header className="view-header-flex">
                <div className="view-header">
                    <h1>Indicações</h1>
                    <p>Cada cliente recebe um link só dele e indica quantos amigos quiser. Ganha quem tiver mais indicações confirmadas.</p>
                </div>
                <button className="btn-primary" onClick={() => setEditando('nova')}
                    style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Plus size={18} /> Nova campanha
                </button>
            </header>

            {erroLista && <p style={{ color: '#dc2626' }}>{erroLista}</p>}

            <div className="card" style={{ padding: 0, overflowX: 'auto' }}>
                {campanhas === null ? (
                    <p style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Carregando…</p>
                ) : campanhas.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: '4rem 2rem', color: 'var(--text-secondary)' }}>
                        <Gift size={48} style={{ opacity: 0.3, marginBottom: 16 }} />
                        <h3 style={{ fontWeight: 700, marginBottom: 4 }}>Nenhuma campanha de indicação</h3>
                        <p>Crie a primeira, teste com o seu celular e depois ative.</p>
                    </div>
                ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.875rem' }}>
                        <thead>
                            <tr style={{ borderBottom: '1px solid var(--border)', textAlign: 'left', color: 'var(--text-secondary)' }}>
                                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Campanha</th>
                                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Situação</th>
                                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Período</th>
                                <th style={{ padding: '12px 16px', fontWeight: 600, textAlign: 'right' }}>Ações</th>
                            </tr>
                        </thead>
                        <tbody>
                            {campanhas.map((c) => (
                                <tr key={c.id} style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer' }} onClick={() => setAbertaId(c.id)}>
                                    <td style={{ padding: '12px 16px', fontWeight: 600 }}>{c.nome}</td>
                                    <td style={{ padding: '12px 16px' }}><Etiqueta mapa={STATUS_CAMPANHA} valor={c.status} /></td>
                                    <td style={{ padding: '12px 16px', color: 'var(--text-secondary)' }}>
                                        {c.inicio ? `${fmtDataHora(c.inicio)} até ${fmtDataHora(c.fim)}` : 'Sem datas'}
                                    </td>
                                    <td style={{ padding: '12px 16px', textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                                        {['rascunho', 'teste'].includes(c.status) && (
                                            <button className="icon-btn" title="Apagar" onClick={() => setApagando(c)}>
                                                <Trash2 size={16} />
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>

            {editando && (
                <FormCampanha inicial={editando === 'nova' ? null : editando} numeroSugerido={numeroSugerido}
                    onSalvar={salvar} onFechar={() => setEditando(null)} />
            )}
            {apagando && (
                <Modal titulo="Apagar campanha?" onFechar={() => setApagando(null)} largura={420}
                    rodape={<>
                        <button className="btn-secondary" onClick={() => setApagando(null)}>Cancelar</button>
                        <button className="btn-primary" style={{ background: '#dc2626' }} onClick={() => apagar(apagando)}>Apagar</button>
                    </>}>
                    <p style={{ margin: 0 }}>
                        "{apagando.nome}" e tudo que foi registrado nela (links, cliques e indicações de teste) serão apagados.
                    </p>
                </Modal>
            )}
        </div>
    );
};

export default Indicacoes;
