import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Loader2, Search, X } from 'lucide-react';
import { supabase } from '../lib/supabase.js';
import { useAppContext } from '../context/AppContext.jsx';
import { pedeCustoNaVenda } from '../lib/trancaFinanceiro.js';

// Vendas já registradas sem o cliente que comprou. Enquanto a venda não tem
// dono, o anúncio que trouxe o cliente aparece com faturamento zero.

const SEM_CADASTRO = 'sem-cadastro';
const NO_MAXIMO = 6;
const digitos = (v) => String(v ?? '').replace(/\D/g, '');
// Gravada à meia-noite UTC: no fuso do Brasil sairia o dia anterior.
const dataDaVenda = (c) => (c.sold_at ? new Date(c.sold_at).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '');

const procurar = (leads, busca) => {
    const termo = busca.trim().toLowerCase();
    if (termo.length < 2) return [];
    const numeros = digitos(termo);
    return leads
        .filter((l) => !(l.status === 'vendido' && l.sold_car_id))
        .filter((l) => String(l.name ?? '').toLowerCase().includes(termo)
            || (numeros.length >= 3 && digitos(l.phone).includes(numeros)))
        .slice(0, NO_MAXIMO);
};

function Opcao({ marcada, aoEscolher, titulo, detalhe }) {
    return (
        <button type="button" role="radio" aria-checked={marcada} className={`resolver-opcao ${marcada ? 'marcada' : ''}`} onClick={aoEscolher}>
            <span className="resolver-bola" aria-hidden="true">{marcada && <Check size={12} />}</span>
            <span>
                <strong>{titulo}</strong>
                {detalhe && <span className="tabela-nota">{detalhe}</span>}
            </span>
        </button>
    );
}

function QuemComprou({ carro, leads, simbolo, aoSalvar }) {
    const [sugestoes, setSugestoes] = useState(null);
    const [busca, setBusca] = useState(carro.buyer_name ?? '');
    const [escolha, setEscolha] = useState(null);
    const [custo, setCusto] = useState('');
    const [salvando, setSalvando] = useState(false);
    const pedeCusto = pedeCustoNaVenda(carro);

    useEffect(() => {
        let vivo = true;
        supabase.rpc('provaveis_compradores', { p_car_id: carro.id }).then(({ data, error }) => {
            // Falhou: fica a busca, que resolve do mesmo jeito.
            if (vivo) setSugestoes(error ? [] : data ?? []);
        });
        return () => { vivo = false; };
    }, [carro.id]);

    const provaveis = useMemo(() => (sugestoes ?? [])
        .map((s) => ({ ...s, lead: leads.find((l) => l.id === s.lead_id) }))
        .filter((s) => s.lead), [sugestoes, leads]);
    const achados = useMemo(() => procurar(leads, busca), [leads, busca]);
    const buscando = busca.trim().length >= 2;
    const lista = buscando ? achados.map((lead) => ({ lead })) : provaveis;

    const salvar = async () => {
        setSalvando(true);
        const deu = await aoSalvar(carro, escolha === SEM_CADASTRO ? null : escolha, Number(custo) > 0 ? Number(custo) : null);
        if (!deu) setSalvando(false);
    };

    return (
        <div className="resolver-corpo">
            <label className="resolver-busca">
                <Search size={15} aria-hidden="true" />
                <input type="text" value={busca} placeholder="Buscar por nome ou telefone" aria-label="Buscar cliente"
                    onChange={(e) => { setBusca(e.target.value); setEscolha(null); }} />
            </label>

            {!buscando && provaveis.length > 0 && <p className="resolver-legenda">Falaram deste carro</p>}
            <div role="radiogroup" aria-label="Quem comprou">
                {lista.map(({ lead, agendou, veio_de_anuncio: deAnuncio }) => (
                    <Opcao key={lead.id} marcada={escolha === lead.id} aoEscolher={() => setEscolha(lead.id)} titulo={lead.name}
                        detalhe={[lead.phone || 'sem telefone', agendou && 'agendou visita', deAnuncio && 'veio de anúncio'].filter(Boolean).join(' · ')} />
                ))}
                {sugestoes === null && !buscando && <p className="resolver-legenda">Procurando quem falou deste carro…</p>}
                {sugestoes !== null && !lista.length && (
                    <p className="resolver-legenda">
                        {buscando ? 'Nenhum cliente com esse nome ou telefone.'
                            : 'Ninguém perguntou deste carro nos últimos 60 dias. Busque pelo nome ou telefone.'}
                    </p>
                )}
                <Opcao marcada={escolha === SEM_CADASTRO} aoEscolher={() => setEscolha(SEM_CADASTRO)}
                    titulo="Não era cliente cadastrado" detalhe="Veio direto na loja, por indicação ou por outro caminho" />
            </div>

            <div className="resolver-rodape">
                {pedeCusto && (
                    <label>
                        Quanto a loja pagou neste carro ({simbolo})
                        <input type="number" min="0" inputMode="decimal" placeholder="Opcional, serve para o lucro" value={custo}
                            onChange={(e) => setCusto(e.target.value)} />
                    </label>
                )}
                <button type="button" className="btn-primary" disabled={!escolha || salvando} onClick={salvar}>
                    {salvando ? 'Salvando…' : 'Salvar'}
                </button>
            </div>
        </div>
    );
}

export default function ResolverVendas({ ids, fmt, aoLigar, aoFechar }) {
    const { soldCars, leads, addToast } = useAppContext();
    const carros = useMemo(() => {
        const porId = new Map((soldCars ?? []).map((c) => [c.id, c]));
        return ids.map((id) => porId.get(id)).filter(Boolean);
    }, [ids, soldCars]);
    const [prontos, setProntos] = useState(() => new Set());
    const [aberto, setAberto] = useState(null);

    const restantes = carros.filter((c) => !prontos.has(c.id));
    const atual = restantes.some((c) => c.id === aberto) || aberto === '' ? aberto : restantes[0]?.id;

    useEffect(() => {
        const tecla = (e) => { if (e.key === 'Escape') aoFechar(); };
        document.addEventListener('keydown', tecla);
        return () => document.removeEventListener('keydown', tecla);
    }, [aoFechar]);

    const salvar = async (carro, leadId, custo) => {
        const { error } = await supabase.rpc('ligar_venda', { p_car_id: carro.id, p_lead_id: leadId, p_custo: custo });
        if (error) {
            addToast(error.message || 'Não consegui salvar. Tente de novo.', 'error');
            return false;
        }
        setProntos((p) => new Set(p).add(carro.id));
        setAberto(null);
        addToast(leadId ? 'Venda ligada ao cliente.' : 'Anotado: não era cliente cadastrado.', 'success');
        aoLigar();
        return true;
    };

    return (
        <div className="modal-overlay" onClick={aoFechar}>
            <div className="modal-content resolver" role="dialog" aria-modal="true" aria-labelledby="resolver-titulo" onClick={(e) => e.stopPropagation()}>
                <div className="modal-header">
                    <h2 id="resolver-titulo">Quem comprou?</h2>
                    <button type="button" className="close-btn" onClick={aoFechar} aria-label="Fechar"><X size={24} /></button>
                </div>
                <p className="text-muted resolver-explica">
                    Escolha o cliente de cada venda. Se ele veio de um anúncio, a venda passa a contar nesse anúncio.
                </p>

                {restantes.length === 0 && prontos.size < ids.length ? (
                    <p className="resolver-fim"><Loader2 size={18} className="resolver-girando" aria-hidden="true" /> Carregando as vendas…</p>
                ) : restantes.length === 0 ? (
                    <p className="resolver-fim"><Check size={18} aria-hidden="true" /> Tudo certo: nenhuma venda deste período está sem cliente.</p>
                ) : restantes.map((c) => (
                    <div key={c.id} className="resolver-venda">
                        <button type="button" aria-expanded={atual === c.id} onClick={() => setAberto(atual === c.id ? '' : c.id)}>
                            <span>
                                <strong>{[c.brand, c.model].filter(Boolean).join(' ')}</strong> <span className="text-muted">{c.year}</span>
                                <span className="tabela-nota">
                                    {[`vendido em ${dataDaVenda(c)}`, c.sold_price > 0 && fmt.brl(c.sold_price), c.buyer_name && `comprador: ${c.buyer_name}`].filter(Boolean).join(' · ')}
                                </span>
                            </span>
                            <ChevronDown size={18} aria-hidden="true" />
                        </button>
                        {atual === c.id && <QuemComprou carro={c} leads={leads ?? []} simbolo={fmt.simbolo} aoSalvar={salvar} />}
                    </div>
                ))}
            </div>
        </div>
    );
}
