// Células das duas tabelas de Anúncios (por anúncio e por carro).

export const Th = ({ children, esquerda }) => (
    <th style={{
        padding: '0.75rem 1rem', textAlign: esquerda ? 'left' : 'right',
        fontWeight: 600, color: '#64748b', fontSize: '0.75rem',
        textTransform: 'uppercase', letterSpacing: '0.5px', whiteSpace: 'nowrap',
    }}>{children}</th>
);

export const Td = ({ children, esquerda, forte, cor }) => (
    <td style={{
        padding: '0.75rem 1rem', textAlign: esquerda ? 'left' : 'right', verticalAlign: 'top',
        fontWeight: forte ? 700 : undefined, color: cor, whiteSpace: esquerda ? undefined : 'nowrap',
    }}>{children}</td>
);

/** O número e, embaixo, quanto custou cada um (ou outra nota curta). */
export const Contagem = ({ n, nota, cor }) => (
    <>
        <span style={{ fontWeight: 600, color: cor }}>{n ?? 0}</span>
        {nota && <span className="text-muted" style={{ display: 'block', fontSize: '0.72rem', marginTop: 2 }}>{nota}</span>}
    </>
);
