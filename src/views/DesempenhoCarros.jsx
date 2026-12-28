import { useState } from 'react';
import { Contagem, TabelaOrdenavel } from './TabelaDesempenho.jsx';

const DIA = 86400000;
const SITUACAO = {
    available: 'à venda', reserved: 'reservado', incoming: 'chegando', sold: 'vendido',
};

const nomeDoCarro = (c) => [c.brand, c.model, c.version].filter(Boolean).join(' ');
const num = (v) => (v == null ? null : Number(v));

// Um carro por linha (view carro_desempenho, migration 139). Conta a vida do
// carro no estoque, então não segue o período da tela.
export default function DesempenhoCarros({ carros, brl }) {
    const [agora] = useState(() => Date.now());

    const situacao = (c) => {
        const vendido = c.status === 'sold';
        const fim = vendido && c.sold_at ? new Date(c.sold_at).getTime() : agora;
        const dias = Math.max(0, Math.floor((fim - new Date(c.entrou_em).getTime()) / DIA));
        return `${vendido ? 'vendido em' : `${SITUACAO[c.status] ?? c.status} há`} ${dias} dia${dias === 1 ? '' : 's'}`;
    };
    const preco = (c) => num(c.status === 'sold' ? c.sold_price : c.price);

    const colunas = [
        { id: 'nome', nome: 'Carro', valor: nomeDoCarro, celula: (c) => (
            <>
                <strong>{nomeDoCarro(c)}</strong> <span className="text-muted">{c.year}</span>
                <span className="tabela-nota">{situacao(c)}</span>
            </>
        ) },
        { id: 'interessados', nome: 'Interessados', valor: (c) => c.interessados,
            celula: (c) => <Contagem n={c.interessados} nota={c.de_anuncio > 0 ? `${c.de_anuncio} de anúncio` : ''} /> },
        { id: 'visitas', nome: 'Visitas', valor: (c) => c.visitas },
        { id: 'qualificados', nome: 'Qualificados', valor: (c) => c.qualificados },
        { id: 'custo', nome: 'Anúncio (estimado)', valor: (c) => num(c.custo_anuncio) || null,
            celula: (c) => (Number(c.custo_anuncio) > 0 ? brl(c.custo_anuncio) : null) },
        { id: 'preco', nome: 'Preço', valor: preco, celula: (c) => (preco(c) == null ? null : brl(preco(c))) },
        { id: 'margem', nome: 'Margem', valor: (c) => num(c.margem), celula: (c) => (c.margem == null ? null
            : <strong className={c.margem >= 0 ? 'valor-bom' : 'valor-ruim'}>{brl(c.margem)}</strong>) },
    ];

    return (
        <TabelaOrdenavel nome="Desempenho por carro" colunas={colunas} linhas={carros.filter((c) => c.status !== 'arquivado')}
            chave={(c) => c.car_id} inicial={{ id: 'interessados', sentido: 'desc' }} mais="carros"
            vazio={<p className="text-muted">Nenhum carro cadastrado ainda.</p>} />
    );
}
