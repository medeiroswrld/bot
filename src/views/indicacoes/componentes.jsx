// Componentes pequenos da aba "Indicações".
import { useState } from 'react';
import { X } from 'lucide-react';

export const Etiqueta = ({ mapa, valor }) => {
    const c = mapa[valor] ?? { label: valor ?? '—', color: '#64748b', bg: '#f1f5f9' };
    return <span className="status-badge" style={{ background: c.bg, color: c.color }}>{c.label}</span>;
};

export const Modal = ({ titulo, onFechar, children, rodape, largura = 560 }) => (
    <div className="modal-overlay" onClick={onFechar}>
        <div className="modal-content" style={{ maxWidth: largura, width: '100%' }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
                <h2 style={{ margin: 0, fontSize: '1.1rem' }}>{titulo}</h2>
                <button className="close-btn" onClick={onFechar} aria-label="Fechar"><X size={20} /></button>
            </div>
            <div style={{ padding: '1rem 1.25rem', maxHeight: '70vh', overflowY: 'auto' }}>{children}</div>
            {rodape && <div className="modal-footer">{rodape}</div>}
        </div>
    </div>
);

/** Pede o motivo antes de invalidar ou restaurar. Sem motivo, não deixa seguir. */
export const MotivoModal = ({ titulo, explicacao, botao, onConfirmar, onFechar }) => {
    const [motivo, setMotivo] = useState('');
    const [salvando, setSalvando] = useState(false);
    const valido = motivo.trim().length >= 3;
    return (
        <Modal titulo={titulo} onFechar={onFechar} largura={460}
            rodape={<>
                <button className="btn-secondary" onClick={onFechar}>Cancelar</button>
                <button className="btn-primary" disabled={!valido || salvando}
                    onClick={async () => { setSalvando(true); await onConfirmar(motivo.trim()); setSalvando(false); }}>
                    {salvando ? 'Salvando…' : botao}
                </button>
            </>}>
            {explicacao && <p style={{ marginTop: 0, color: 'var(--text-secondary)', fontSize: '0.9rem' }}>{explicacao}</p>}
            <div className="form-group">
                <label>Motivo (fica registrado)</label>
                <textarea rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)}
                    placeholder="Ex.: conferi com o cliente pelo telefone" style={{ width: '100%' }} />
            </div>
        </Modal>
    );
};

export const Numero = ({ rotulo, valor, cor, dica }) => (
    <div className="card" style={{ padding: '12px 14px', minWidth: 120, flex: '1 1 120px' }} title={dica}>
        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>{rotulo}</div>
        <div style={{ fontSize: '1.5rem', fontWeight: 700, color: cor }}>{valor}</div>
    </div>
);

