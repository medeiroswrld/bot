import React, { useRef, useState } from 'react';
import { Lock, LockOpen, Loader2, AlertCircle, X } from 'lucide-react';
import { useAppContext } from '../context/AppContext.jsx';
import { limparSenha, mantemSenha, conferirSenhasNovas, telaDoPortao, SEM_CONEXAO } from '../lib/trancaFinanceiro.js';

// A porta do Financeiro. Quem tranca de verdade é o banco; aqui se pede a senha.

const girando = { animation: 'spin 1s linear infinite' };
const botaoCheio = { width: '100%', marginTop: '1rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8 };
// `type="password"` faria o navegador oferecer para salvar a senha (ele ignora o
// autoComplete), e aí ela viria preenchida para qualquer um no computador da loja.
const campoSecreto = { type: 'text', inputMode: 'numeric', autoComplete: 'off' };
const escondido = { WebkitTextSecurity: 'disc' };
const campoSenha = {
  ...escondido,
  width: '100%', textAlign: 'center', fontSize: '1.6rem', letterSpacing: '0.4rem', padding: '0.6rem',
  fontFamily: 'monospace', background: 'var(--card-bg)', color: 'var(--color-text-main)',
  caretColor: 'var(--accent)', border: '1px solid var(--border)', borderRadius: 10,
};

const Erro = ({ texto }) => (
  <p role="alert" style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: '0.82rem', color: '#dc2626', marginTop: 10, lineHeight: 1.4 }}>
    <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 1 }} /> {texto}
  </p>
);

const Cartao = ({ texto, children }) => (
  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '60vh', padding: '1.5rem' }}>
    <div className="card" style={{ width: '100%', maxWidth: 380, padding: '2rem', textAlign: 'center' }}>
      <Lock size={40} style={{ color: 'var(--accent)' }} />
      <h2 style={{ margin: '0.75rem 0 0.25rem' }}>Financeiro</h2>
      {texto && (
        <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', lineHeight: 1.5, marginBottom: '1.5rem' }}>{texto}</p>
      )}
      {children}
    </div>
  </div>
);

const PedirSenha = () => {
  const { tranca, abrirFinanceiro } = useAppContext();
  const [senha, setSenha] = useState('');
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const campo = useRef(null);

  const enviar = async (e) => {
    e.preventDefault();
    if (senha.length !== 6 || enviando) return;
    setErro('');
    setEnviando(true);
    const { ok, mensagem } = await abrirFinanceiro(senha);
    setEnviando(false);
    if (!mantemSenha(mensagem)) setSenha('');
    if (ok) return;
    setErro(mensagem);
    campo.current?.focus();
  };

  return (
    <Cartao texto={tranca.fechouSozinho
      ? 'Fechou sozinho por segurança. Digite a senha para voltar.'
      : 'Digite a senha de 6 números'}>
      <form onSubmit={enviar}>
        {/* readOnly, e não disabled, para o foco continuar no campo. */}
        <input
          ref={campo} {...campoSecreto} autoFocus
          aria-label="Senha de 6 números"
          value={senha} readOnly={enviando}
          onChange={(e) => setSenha(limparSenha(e.target.value))}
          style={campoSenha}
        />
        {erro && <Erro texto={erro} />}
        <button className="btn-primary" type="submit" disabled={enviando || senha.length !== 6} style={botaoCheio}>
          {enviando && <Loader2 size={18} style={girando} />} Abrir
        </button>
      </form>
      <p style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '1.25rem' }}>
        Esqueceu? Fale com a Amply.
      </p>
    </Cartao>
  );
};

// A leitura do estado falhou: não dá para saber se a loja tem senha.
const SemConexao = () => {
  const { lerTranca } = useAppContext();
  const [tentando, setTentando] = useState(false);

  const tentar = async () => {
    setTentando(true);
    await lerTranca();
    setTentando(false);
  };

  return (
    <Cartao>
      <Erro texto={SEM_CONEXAO} />
      <button type="button" className="btn-primary" onClick={tentar} disabled={tentando} style={botaoCheio}>
        {tentando && <Loader2 size={18} style={girando} />} Tentar de novo
      </button>
    </Cartao>
  );
};

const CAMPOS_DA_TROCA = [['atual', 'Senha atual'], ['nova', 'Senha nova'], ['repetida', 'Repita a senha nova']];

const TrocarSenha = ({ onFechar }) => {
  const { trocarSenhaFinanceiro, addToast } = useAppContext();
  const [senhas, setSenhas] = useState({ atual: '', nova: '', repetida: '' });
  const [erro, setErro] = useState('');
  const [salvando, setSalvando] = useState(false);
  const completas = CAMPOS_DA_TROCA.every(([campo]) => senhas[campo].length === 6);

  const salvar = async (e) => {
    e.preventDefault();
    if (!completas || salvando) return;
    const diferentes = conferirSenhasNovas(senhas.nova, senhas.repetida);
    if (diferentes) { setErro(diferentes); return; }
    setErro('');
    setSalvando(true);
    const { ok, mensagem } = await trocarSenhaFinanceiro(senhas.atual, senhas.nova);
    setSalvando(false);
    if (!ok) { setErro(mensagem); return; }
    addToast(mensagem, 'success');
    onFechar();
  };

  return (
    <div className="modal-overlay" onClick={onFechar}>
      <div className="modal-content modal-sm" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Trocar senha</h2>
          <button type="button" className="close-btn" onClick={onFechar} aria-label="Fechar"><X size={24} /></button>
        </div>
        <form onSubmit={salvar}>
          {CAMPOS_DA_TROCA.map(([campo, rotulo], i) => (
            <div className="form-group" key={campo}>
              <label htmlFor={`financeiro-${campo}`}>{rotulo}</label>
              <input
                id={`financeiro-${campo}`} {...campoSecreto} autoFocus={i === 0}
                style={escondido}
                value={senhas[campo]}
                onChange={(e) => setSenhas((s) => ({ ...s, [campo]: limparSenha(e.target.value) }))}
              />
            </div>
          ))}
          {erro && <Erro texto={erro} />}
          <div className="modal-footer">
            <button className="btn-primary" type="submit" disabled={salvando || !completas}>
              {salvando && <Loader2 size={16} style={girando} />} Salvar
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

const Aberto = ({ children }) => {
  const { tranca, usouFinanceiro } = useAppContext();
  const [trocando, setTrocando] = useState(false);

  return (
    // `contents` não cria caixa: o Financeiro fica no mesmo lugar, e o uso
    // dentro dele renova o prazo.
    <div style={{ display: 'contents' }} onPointerDown={usouFinanceiro} onKeyDown={usouFinanceiro}>
      {tranca.temSenha && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', width: '100%', maxWidth: 1400, padding: '12px 32px 0' }}>
          <button type="button" onClick={() => setTrocando(true)}
            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: '0.8rem', textDecoration: 'underline', color: 'var(--text-secondary)' }}>
            Trocar senha
          </button>
        </div>
      )}
      {children}
      {trocando && <TrocarSenha onFechar={() => setTrocando(false)} />}
    </div>
  );
};

export default function PortaoFinanceiro({ children }) {
  const { tranca } = useAppContext();
  const tela = telaDoPortao(tranca);

  if (tela === 'carregando') {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 60 }}>
        <Loader2 size={24} style={{ color: 'var(--accent)', ...girando }} />
      </div>
    );
  }
  if (tela === 'semConexao') return <SemConexao />;
  if (tela === 'senha') return <PedirSenha />;
  return <Aberto>{children}</Aberto>;
}

// Na barra lateral, só na loja com senha e enquanto a área está aberta.
export function AvisoFinanceiroAberto() {
  const { tranca, trancarFinanceiro } = useAppContext();
  if (!tranca.temSenha || !tranca.aberto) return null;

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '0 12px', height: 32, color: 'var(--sidebar-text)' }}>
        <span className="sidebar-nav-icon"><LockOpen size={17} /></span>
        <span className="sidebar-label">Financeiro aberto</span>
      </div>
      <button type="button" className="sidebar-footer-btn" onClick={trancarFinanceiro} data-tooltip="Trancar">
        <span className="sidebar-nav-icon"><Lock size={17} /></span>
        <span className="sidebar-label">Trancar</span>
      </button>
    </>
  );
}
