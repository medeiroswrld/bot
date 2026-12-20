import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw, Clock, AlertTriangle, Trophy, Info } from 'lucide-react';
import { useAppContext } from '../context/AppContext.jsx';
import { supabase } from '../lib/supabase.js';
import {
  MINIMO_PARA_RANQUEAR, SEM_NOME, fmtMin, montarRanking, resumirEsperas, estaEsperando,
} from '../lib/tempoResposta.js';

// Quanto tempo a equipe leva para responder quem o assistente passou adiante.
//
// A conta inteira está em `esperas_da_equipe` (migration 133); o agrupamento
// por vendedor, em lib/tempoResposta.js. Aqui só se mostra. As regras que o
// dono pediu "com cuidado":
//
//   * "ok", "obrigado", "👍" do cliente não abrem espera — ninguém precisa
//     responder isso.
//   * Conversa encerrada ou devolvida ao bot à mão com o cliente falando por
//     último não conta contra ninguém: foi decisão de gente.
//   * Devolvida pelo cron (ninguém respondeu a tempo) aparece numa coluna à
//     parte e não entra na média: o cliente foi atendido pelo assistente.
//   * Só o horário de funcionamento conta. Mensagem das 22h respondida às
//     9h05 foi respondida em 5 minutos.

const PERIODOS = [
  { id: 'hoje', rotulo: 'Hoje' },
  { id: '7', rotulo: '7 dias' },
  { id: '30', rotulo: '30 dias' },
];

const inicioDoPeriodo = (id) => {
  const d = new Date();
  if (id === 'hoje') { d.setHours(0, 0, 0, 0); return d; }
  d.setDate(d.getDate() - Number(id));
  return d;
};

const corDoTempo = (m) => {
  if (m == null) return 'var(--text-secondary)';
  if (m <= 5) return '#059669';
  if (m <= 15) return '#d97706';
  return '#dc2626';
};

const Numero = ({ rotulo, valor, cor, dica, icone }) => (
  <div className="card" style={{ padding: '12px 14px', minWidth: 130, flex: '1 1 130px' }} title={dica}>
    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 5 }}>
      {icone}{rotulo}
    </div>
    <div style={{ fontSize: '1.45rem', fontWeight: 700, color: cor, fontVariantNumeric: 'tabular-nums' }}>{valor}</div>
  </div>
);

const th = { padding: '10px 12px', fontWeight: 600, textAlign: 'left', color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' };
const td = { padding: '10px 12px', borderBottom: '1px solid var(--border)', fontVariantNumeric: 'tabular-nums' };

const TempoResposta = () => {
  const { user, companySettings } = useAppContext();
  const [periodo, setPeriodo] = useState('7');
  const [esperas, setEsperas] = useState(null);
  const [erro, setErro] = useState(null);
  const [carregando, setCarregando] = useState(false);
  // Trocar este número pede uma nova leitura (botão, "tentar de novo", relógio).
  const [leitura, setLeitura] = useState(0);

  // A leitura mora no efeito, e o estado só muda DEPOIS da resposta: assim
  // período trocado no meio de uma leitura não deixa a resposta velha
  // sobrescrever a nova (`vivo`).
  useEffect(() => {
    if (!user?.id) return undefined;
    let vivo = true;
    (async () => {
      const { data, error } = await supabase.rpc('esperas_da_equipe', {
        p_desde: inicioDoPeriodo(periodo).toISOString(),
      });
      if (!vivo) return;
      setCarregando(false);
      if (error) {
        // PGRST202: a função não existe — a migration 133 ainda não rodou.
        setErro(error.code === 'PGRST202'
          ? 'A medição ainda não foi ativada neste banco. Falta rodar a atualização 133.'
          : 'Não foi possível carregar os tempos agora.');
        return;
      }
      setErro(null);
      setEsperas(data ?? []);
    })();
    return () => { vivo = false; };
  }, [user?.id, periodo, leitura]);

  // "Esperando agora" envelhece sozinho: lê de novo a cada minuto.
  useEffect(() => {
    const t = setInterval(() => setLeitura((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  const recarregar = () => { setCarregando(true); setLeitura((n) => n + 1); };
  const escolherPeriodo = (id) => {
    if (id === periodo) return;
    setCarregando(true);
    setPeriodo(id);
  };

  const time = companySettings?.team_members;
  const ranking = useMemo(
    () => montarRanking(esperas ?? [], Array.isArray(time) ? time : []),
    [esperas, time],
  );

  const resumo = useMemo(() => resumirEsperas(esperas ?? []), [esperas]);

  const esperandoAgora = useMemo(
    () => (esperas ?? [])
      .filter(estaEsperando)
      .sort((a, b) => Number(b.minutos) - Number(a.minutos)),
    [esperas],
  );

  const devolveEm = companySettings?.auto_return_enabled ? companySettings?.auto_return_minutes ?? 15 : null;

  return (
    <div className="view-content">
      <header className="view-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h1>Tempo de resposta da equipe</h1>
          <p>Quanto cada vendedor leva para responder o cliente depois que a conversa sai do assistente.</p>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {PERIODOS.map((p) => (
            <button key={p.id} onClick={() => escolherPeriodo(p.id)}
              className={periodo === p.id ? 'btn-primary' : 'btn-secondary'}
              style={{ padding: '6px 12px', fontSize: '0.85rem' }}>
              {p.rotulo}
            </button>
          ))}
          <button className="icon-btn" title="Atualizar" onClick={recarregar} disabled={carregando}>
            <RefreshCw size={16} style={carregando ? { animation: 'spin 1s linear infinite' } : undefined} />
          </button>
        </div>
      </header>

      {erro && (
        <div className="card" style={{ padding: 16 }}>
          <p style={{ color: '#dc2626', marginTop: 0 }}>{erro}</p>
          <button className="btn-secondary" onClick={recarregar}>Tentar de novo</button>
        </div>
      )}

      {!erro && esperas === null && (
        <p style={{ color: 'var(--text-secondary)' }}>Carregando…</p>
      )}

      {!erro && esperas !== null && (
        <>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Numero icone={<Clock size={13} />} rotulo="Metade responde em até"
              valor={fmtMin(resumo.mediana)} cor={corDoTempo(resumo.mediana)}
              dica="Mediana: metade das respostas saiu em até esse tempo, contando só o horário de funcionamento." />
            <Numero rotulo="Respondidas em até 5 min" valor={resumo.ate5 == null ? '—' : `${resumo.ate5}%`} />
            <Numero rotulo="Respostas medidas" valor={resumo.respondidas.toLocaleString('pt-BR')} />
            <Numero rotulo="Esperando agora" valor={esperandoAgora.length}
              cor={esperandoAgora.length ? '#dc2626' : undefined}
              dica="Clientes com mensagem sem resposta numa conversa que está com a equipe." />
            <Numero rotulo="Voltaram pro assistente" valor={resumo.devolvidas}
              dica={devolveEm
                ? `Ninguém respondeu em ${devolveEm} min e o assistente reassumiu sozinho. Não entra na média.`
                : 'Ninguém respondeu e o assistente reassumiu sozinho. Não entra na média.'} />
          </div>

          {esperandoAgora.length > 0 && (
            <section className="card" style={{ padding: 16 }}>
              <h3 style={{ marginTop: 0, fontSize: '1rem', display: 'flex', gap: 8, alignItems: 'center' }}>
                <AlertTriangle size={18} style={{ color: '#dc2626' }} /> Esperando resposta agora
              </h3>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {esperandoAgora.map((e) => (
                  <li key={`${e.conversation_id}-${e.inicio}`}
                    style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid var(--border)', flexWrap: 'wrap' }}>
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
              </ul>
            </section>
          )}

          <section className="card" style={{ padding: 0, overflowX: 'auto' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '12px 14px' }}>
              <Trophy size={18} style={{ color: '#d97706' }} />
              <h3 style={{ margin: 0, fontSize: '1rem' }}>Ranking</h3>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginLeft: 6 }}>
                quem responde mais rápido primeiro · mínimo de {MINIMO_PARA_RANQUEAR} respostas para entrar
              </span>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <thead>
                <tr>
                  <th style={th}>#</th>
                  <th style={th}>Vendedor</th>
                  <th style={th} title="Mediana: metade das respostas saiu em até esse tempo">Metade em até</th>
                  <th style={th}>Em até 5 min</th>
                  <th style={th}>Mais lenta</th>
                  <th style={th}>Respostas</th>
                  <th style={th} title="Ninguém respondeu e o assistente reassumiu sozinho. Não entra na média.">Voltaram pro assistente</th>
                  <th style={th}>Esperando agora</th>
                </tr>
              </thead>
              <tbody>
                {ranking.length === 0 && (
                  <tr>
                    <td style={{ ...td, color: 'var(--text-secondary)' }} colSpan={8}>
                      Nenhuma resposta medida neste período ainda. A medição começa a partir desta
                      atualização: os números aparecem conforme a equipe atende.
                    </td>
                  </tr>
                )}
                {ranking.map((l) => (
                  <tr key={l.nome} style={{ opacity: l.respondidas || l.esperando || l.devolvidas ? 1 : 0.55 }}>
                    <td style={{ ...td, fontWeight: 700 }}>{l.posicao ?? '—'}</td>
                    <td style={td}>
                      <strong style={l.semNome ? { fontWeight: 500, fontStyle: 'italic' } : undefined}>{l.nome}</strong>
                      {l.semNome && (
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                          conversas sem atendente marcado
                        </div>
                      )}
                      {!l.semNome && l.posicao == null && l.respondidas > 0 && (
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>poucas respostas para ranquear</div>
                      )}
                    </td>
                    <td style={{ ...td, fontWeight: 700, color: corDoTempo(l.mediana) }}>{fmtMin(l.mediana)}</td>
                    <td style={td}>{l.ate5 == null ? '—' : `${l.ate5}%`}</td>
                    <td style={td}>{fmtMin(l.maisLenta)}</td>
                    <td style={td}>{l.respondidas}</td>
                    <td style={td}>{l.devolvidas || '—'}</td>
                    <td style={{ ...td, color: l.esperando ? '#dc2626' : undefined, fontWeight: l.esperando ? 700 : undefined }}>
                      {l.esperando || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="card" style={{ padding: '14px 16px', fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.6 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 6 }}>
              <Info size={15} /> Como medimos
            </div>
            <ul style={{ margin: 0, paddingLeft: 18 }}>
              <li>O relógio começa quando o cliente manda mensagem numa conversa que está com a equipe, ou quando o assistente chama alguém.</li>
              <li>Conta só o horário de funcionamento da loja: mensagem das 22h respondida às 9h05 conta como 5 minutos.</li>
              <li>"Ok", "obrigado", "👍" e parecidos não contam — ninguém precisa responder isso.</li>
              <li>Conversa encerrada ou devolvida ao bot à mão, com o cliente falando por último, não conta contra ninguém
                {resumo.descartadas ? ` (${resumo.descartadas} neste período)` : ''}.</li>
              <li>"Voltaram pro assistente" são as que ninguém respondeu a tempo e o assistente reassumiu sozinho. Aparecem à parte e não entram na média.</li>
              <li>A resposta vai para o vendedor marcado na conversa (ou que se apresentou nela). Sem ninguém marcado, cai em "{SEM_NOME}".</li>
            </ul>
          </section>
        </>
      )}
    </div>
  );
};

export default TempoResposta;
