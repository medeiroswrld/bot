import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, ChevronRight } from 'lucide-react';
import { corDoTempo, estaEsperando, fmtMin, resumirEsperas } from '../lib/tempoResposta.js';
import { useEsperasDaEquipe } from '../lib/useEsperasDaEquipe.js';

// Resumo do tempo de resposta no Início: os números da equipe toda nos
// últimos 7 dias e quem está esperando agora. O ranking por vendedor e a
// explicação da conta ficam na página completa (/tempo-de-resposta).

// Mais que isso empurra o resto do Início para baixo; o restante vira "+N".
const MAX_ESPERANDO = 3;

const Numero = ({ rotulo, valor, cor, dica }) => (
  <div style={{ flex: '1 1 120px', minWidth: 0 }} title={dica}>
    <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{rotulo}</div>
    <div style={{ fontSize: '1.35rem', fontWeight: 700, color: cor, fontVariantNumeric: 'tabular-nums' }}>{valor}</div>
  </div>
);

const TempoRespostaResumo = () => {
  const navigate = useNavigate();
  const { esperas, erro, recarregar } = useEsperasDaEquipe('7');

  const resumo = useMemo(() => resumirEsperas(esperas ?? []), [esperas]);
  const esperandoAgora = useMemo(
    () => (esperas ?? [])
      .filter(estaEsperando)
      .sort((a, b) => Number(b.minutos) - Number(a.minutos)),
    [esperas],
  );

  const semDados = esperas !== null && resumo.respondidas === 0
    && resumo.devolvidas === 0 && esperandoAgora.length === 0;

  return (
    <section className="dashboard-section card">
      <div className="section-title">
        <h2>
          Tempo de resposta da equipe
          <span style={{ fontWeight: 400, fontSize: '0.78rem', color: 'var(--text-secondary)', marginLeft: 8 }}>
            últimos 7 dias
          </span>
        </h2>
        <button className="btn-text" onClick={() => navigate('/tempo-de-resposta')}>
          Ver ranking <ChevronRight size={16} />
        </button>
      </div>

      {erro && (
        <p className="text-muted" style={{ margin: 0 }}>
          {erro}{' '}
          <button className="btn-text" style={{ display: 'inline' }} onClick={recarregar}>Tentar de novo</button>
        </p>
      )}

      {!erro && esperas === null && <p className="text-muted" style={{ margin: 0 }}>Carregando…</p>}

      {!erro && semDados && (
        <p className="text-muted" style={{ margin: 0 }}>
          Nenhuma resposta medida nos últimos 7 dias. Os números aparecem conforme a equipe atende.
        </p>
      )}

      {!erro && esperas !== null && !semDados && (
        <>
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <Numero rotulo="Metade responde em até"
              valor={fmtMin(resumo.mediana)} cor={corDoTempo(resumo.mediana)}
              dica="Mediana: metade das respostas saiu em até esse tempo, contando só o horário de funcionamento." />
            <Numero rotulo="Respondidas em até 5 min" valor={resumo.ate5 == null ? '—' : `${resumo.ate5}%`} />
            <Numero rotulo="Esperando agora" valor={esperandoAgora.length}
              cor={esperandoAgora.length ? '#dc2626' : undefined}
              dica="Clientes com mensagem sem resposta numa conversa que está com a equipe." />
            <Numero rotulo="Voltaram pro assistente" valor={resumo.devolvidas}
              dica="Ninguém respondeu a tempo e o assistente reassumiu sozinho. Não entra na média." />
          </div>

          {esperandoAgora.length > 0 && (
            <ul style={{ listStyle: 'none', margin: '14px 0 0', padding: 0 }}>
              {esperandoAgora.slice(0, MAX_ESPERANDO).map((e) => (
                <li key={`${e.conversation_id}-${e.inicio}`}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
                  <AlertTriangle size={15} style={{ color: '#dc2626', flexShrink: 0 }} />
                  <strong style={{ minWidth: 0 }}>{e.cliente}</strong>
                  <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                    {e.atendente ? `com ${e.atendente}` : 'ninguém assumiu'}
                  </span>
                  <span style={{ marginLeft: 'auto', fontWeight: 600, color: corDoTempo(Number(e.minutos)) }}>
                    há {fmtMin(e.minutos)}
                  </span>
                  <Link className="btn-secondary" to={`/conversas?c=${e.conversation_id}`}
                    style={{ padding: '4px 10px', fontSize: '0.8rem' }}>
                    Abrir
                  </Link>
                </li>
              ))}
              {esperandoAgora.length > MAX_ESPERANDO && (
                <li style={{ padding: '8px 0 0', borderTop: '1px solid var(--border)', fontSize: '0.82rem' }}>
                  <Link to="/tempo-de-resposta">
                    +{esperandoAgora.length - MAX_ESPERANDO} esperando — ver todos
                  </Link>
                </li>
              )}
            </ul>
          )}
        </>
      )}
    </section>
  );
};

export default TempoRespostaResumo;
