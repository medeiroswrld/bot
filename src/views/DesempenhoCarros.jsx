import { useState } from 'react';
import { Th, Td, Contagem } from './TabelaDesempenho.jsx';

const DIA = 86400000;
const PRIMEIROS = 25;
const SITUACAO = {
    available: 'à venda', reserved: 'reservado', incoming: 'chegando', sold: 'vendido',
};

// Um carro por linha (view carro_desempenho, migration 139).
export default function DesempenhoCarros({ carros, brl }) {
    const [todos, setTodos] = useState(false);
    const [agora] = useState(() => Date.now());

    const lista = carros
        .filter(c => c.status !== 'arquivado')
        .sort((a, b) => b.interessados - a.interessados || String(b.entrou_em).localeCompare(String(a.entrou_em)));
    const visiveis = todos ? lista : lista.slice(0, PRIMEIROS);

    if (!lista.length) {
        return <p className="text-muted" style={{ padding: '2.5rem 1.5rem', textAlign: 'center' }}>Nenhum carro cadastrado ainda.</p>;
    }

    return (
        <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                <thead>
                    <tr style={{ background: 'var(--input-bg)' }}>
                        <Th esquerda>Carro</Th>
                        <Th>Interessados</Th>
                        <Th>Qualificados</Th>
                        <Th>Visitas</Th>
                        <Th>Anúncio (estimado)</Th>
                        <Th>Preço</Th>
                        <Th>Margem</Th>
                    </tr>
                </thead>
                <tbody>
                    {visiveis.map(c => {
                        const vendido = c.status === 'sold';
                        const fim = vendido && c.sold_at ? new Date(c.sold_at).getTime() : agora;
                        const dias = Math.max(0, Math.floor((fim - new Date(c.entrou_em).getTime()) / DIA));
                        return (
                            <tr key={c.car_id} style={{ borderTop: '1px solid var(--border)' }}>
                                <Td esquerda>
                                    <p style={{ fontWeight: 600 }}>{[c.brand, c.model, c.version].filter(Boolean).join(' ')} <span className="text-muted" style={{ fontWeight: 400 }}>{c.year}</span></p>
                                    <p className="text-muted" style={{ fontSize: '0.74rem' }}>
                                        {vendido ? `vendido em ${dias} dia${dias === 1 ? '' : 's'}` : `${SITUACAO[c.status] ?? c.status} há ${dias} dia${dias === 1 ? '' : 's'}`}
                                    </p>
                                </Td>
                                <Td><Contagem n={c.interessados} nota={c.de_anuncio > 0 ? `${c.de_anuncio} de anúncio` : ''} /></Td>
                                <Td><Contagem n={c.qualificados} /></Td>
                                <Td><Contagem n={c.visitas} /></Td>
                                <Td>{Number(c.custo_anuncio) > 0 ? brl(c.custo_anuncio) : '—'}</Td>
                                <Td>{brl(vendido ? c.sold_price : c.price)}</Td>
                                <Td forte cor={c.margem == null ? undefined : c.margem >= 0 ? '#059669' : '#dc2626'}>
                                    {c.margem == null ? '—' : brl(c.margem)}
                                </Td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
            {lista.length > visiveis.length && (
                <button type="button" className="kanban-ver-mais" style={{ margin: '0.75rem 1rem', width: 'calc(100% - 2rem)' }} onClick={() => setTodos(true)}>
                    Ver os outros {lista.length - visiveis.length} carros
                </button>
            )}
        </div>
    );
}
