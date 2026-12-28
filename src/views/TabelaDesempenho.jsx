import { useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { ordenar } from '../lib/anuncios.js';

const PRIMEIRAS = 25;

/** O número e, embaixo, quanto custou cada um (ou outra nota curta). */
export const Contagem = ({ n, nota, cor }) => (
    <>
        <span style={{ fontWeight: 600, color: cor }}>{n ?? 0}</span>
        {nota && <span className="tabela-nota">{nota}</span>}
    </>
);

/**
 * Tabela das abas de Anúncios: toca no título da coluna, ordena por ela.
 *
 * `colunas`: [{ id, nome, valor: (linha) => número|texto|null, celula?: (linha) => nó }].
 * A primeira é a do nome e fica parada quando a tabela rola para o lado.
 */
export function TabelaOrdenavel({ colunas, linhas, chave, inicial, vazio, nome, mais = 'linhas' }) {
    const [ordem, setOrdem] = useState(inicial);
    const [todas, setTodas] = useState(false);

    if (!linhas.length) return <div className="tabela-vazia">{vazio}</div>;

    const coluna = colunas.find((c) => c.id === ordem.id) ?? colunas[0];
    const ordenadas = ordenar(linhas, coluna.valor, ordem.sentido);
    const visiveis = todas ? ordenadas : ordenadas.slice(0, PRIMEIRAS);

    // Número começa do maior, nome começa do A: é o que se procura primeiro.
    const tocar = (c) => setOrdem((o) => (o.id === c.id
        ? { id: c.id, sentido: o.sentido === 'asc' ? 'desc' : 'asc' }
        : { id: c.id, sentido: c === colunas[0] ? 'asc' : 'desc' }));

    return (
        <>
            <div className="tabela-rolagem">
                <table className="tabela-ordenavel" aria-label={nome}>
                    <thead>
                        <tr>
                            {colunas.map((c) => {
                                const ativa = c.id === coluna.id;
                                const Seta = ordem.sentido === 'asc' ? ArrowUp : ArrowDown;
                                return (
                                    <th key={c.id} scope="col"
                                        aria-sort={ativa ? (ordem.sentido === 'asc' ? 'ascending' : 'descending') : 'none'}>
                                        <button type="button" className={ativa ? 'ativa' : ''} onClick={() => tocar(c)}>
                                            {c.nome}
                                            {ativa && <Seta size={12} aria-hidden="true" />}
                                        </button>
                                    </th>
                                );
                            })}
                        </tr>
                    </thead>
                    <tbody>
                        {visiveis.map((l) => (
                            <tr key={chave(l)}>
                                {colunas.map((c) => <td key={c.id}>{(c.celula ?? c.valor)(l) ?? '—'}</td>)}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {ordenadas.length > visiveis.length && (
                <button type="button" className="kanban-ver-mais" style={{ margin: '0.75rem 1rem', width: 'calc(100% - 2rem)' }}
                    onClick={() => setTodas(true)}>
                    Ver {ordenadas.length - visiveis.length === 1 ? 'mais 1' : `mais ${ordenadas.length - visiveis.length}`} {mais}
                </button>
            )}
        </>
    );
}
