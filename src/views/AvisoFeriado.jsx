// Aviso de feriado: uma semana antes, pergunta se a loja abre no dia.
//
// Existe porque a loja esquece de marcar o feriado, e o assistente segue
// convidando cliente pra visitar num dia em que ninguém vai estar lá (foi o
// Natal de 2026 na DSC). A resposta vira uma exceção de agenda — a mesma da
// tela de Configurações — e é ela que o assistente e a Agenda respeitam.
// Quais datas entram, e como cada resposta vira exceção: lib/feriados.js.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarDays, X } from 'lucide-react';
import { supabase } from '../lib/supabase.js';
import { useAppContext } from '../context/AppContext.jsx';
import {
  DIAS_DE_ANTECEDENCIA, feriadosParaPerguntar, excecaoParaResposta, horarioDoDia,
  hojeNoFuso, somaDiasIso, rotuloData, quantoFalta,
} from '../lib/feriados.js';

// "Responder depois" vale até fechar a aba: a pergunta volta na próxima vez
// que abrirem o sistema, sem insistir a cada troca de tela.
const CHAVE_ADIADOS = 'amply-feriados-adiados';

function lerAdiados() {
  try {
    return new Set(JSON.parse(sessionStorage.getItem(CHAVE_ADIADOS) || '[]'));
  } catch {
    return new Set();
  }
}

function adiar(data) {
  try {
    const s = lerAdiados();
    s.add(data);
    sessionStorage.setItem(CHAVE_ADIADOS, JSON.stringify([...s]));
  } catch {
    // Navegador sem sessionStorage (aba anônima restrita): só não lembra.
  }
}

export default function AvisoFeriado() {
  const { user, companySettings, addToast } = useAppContext();
  const navigate = useNavigate();
  const [pendentes, setPendentes] = useState([]);
  const [salvando, setSalvando] = useState(false);
  const userId = user?.id;

  useEffect(() => {
    if (!userId || !companySettings) return undefined;
    let vivo = true;
    const hoje = hojeNoFuso(companySettings.timezone || 'America/Sao_Paulo');
    supabase
      .from('schedule_exceptions')
      .select('date')
      .eq('user_id', userId)
      .gte('date', hoje)
      .lte('date', somaDiasIso(hoje, DIAS_DE_ANTECEDENCIA))
      .then(({ data, error }) => {
        // Sem a lista não dá pra saber o que já foi respondido: melhor não
        // perguntar do que perguntar de novo o que a loja já disse.
        if (!vivo || error) return;
        const respondidas = new Set((data ?? []).map((e) => e.date));
        const adiados = lerAdiados();
        setPendentes(
          feriadosParaPerguntar({ hojeIso: hoje, settings: companySettings, respondidas })
            .filter((f) => !adiados.has(f.data))
            .map((f) => ({ ...f, falta: quantoFalta(hoje, f.data) })),
        );
      });
    return () => { vivo = false; };
  }, [userId, companySettings]);

  const atual = pendentes[0];
  if (!atual) return null;

  const proximo = () => setPendentes((p) => p.slice(1));

  const responder = async (resposta) => {
    if (salvando) return;
    setSalvando(true);
    const linha = { user_id: userId, ...excecaoParaResposta(atual, resposta, companySettings) };
    const { error } = await supabase
      .from('schedule_exceptions')
      .upsert(linha, { onConflict: 'user_id,date' });
    setSalvando(false);
    if (error) {
      addToast?.('Não consegui salvar a resposta. Tente de novo.', 'error');
      return;
    }
    addToast?.(
      resposta === 'fechada'
        ? `Anotado: fechada em ${rotuloData(atual.data)}. O assistente não marca visita nesse dia.`
        : `Anotado: abre normal em ${rotuloData(atual.data)}.`,
      'success',
    );
    proximo();
  };

  const depois = () => { adiar(atual.data); proximo(); };
  const outroHorario = () => { adiar(atual.data); proximo(); navigate('/configuracoes'); };

  const horario = horarioDoDia(companySettings, atual.data);
  const titulo = atual.tipo === 'vespera' ? 'Data especial chegando' : 'Feriado chegando';

  return (
    <div className="modal-overlay" onClick={depois}>
      <div
        className="modal-content"
        style={{ maxWidth: 460 }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="aviso-feriado-titulo"
      >
        <div className="modal-header">
          <h2 id="aviso-feriado-titulo" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <CalendarDays size={22} /> {titulo}
          </h2>
          <button className="close-btn" onClick={depois} aria-label="Responder depois">
            <X size={22} />
          </button>
        </div>

        <p style={{ margin: '0 0 6px', fontSize: '1rem', lineHeight: 1.5 }}>
          <strong>{rotuloData(atual.data)}</strong> ({atual.falta}) é <strong>{atual.nome}</strong>
          {atual.tipo === 'facultativo' ? ' (ponto facultativo)' : ''}.
        </p>
        <p style={{ margin: '0 0 8px', fontSize: '1.05rem', fontWeight: 700 }}>
          A loja vai abrir nesse dia?
        </p>
        <p className="text-muted" style={{ fontSize: '0.85rem', margin: '0 0 18px', lineHeight: 1.5 }}>
          Se fechar, o assistente não marca visita nesse dia e explica pro cliente que a loja
          está fechada.
        </p>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            className="btn-primary"
            disabled={salvando}
            onClick={() => responder('fechada')}
            style={{ flex: 1, minWidth: 170 }}
          >
            Vai estar fechada
          </button>
          <button
            className="btn-secondary"
            disabled={salvando}
            onClick={() => responder('abre')}
            style={{ flex: 1, minWidth: 170 }}
          >
            Abre normal{horario ? ` (${horario.inicio}–${horario.fim})` : ''}
          </button>
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
          <button className="btn-text" onClick={outroHorario}>
            Horário diferente? Ajustar nas Configurações
          </button>
          <button className="btn-text" onClick={depois}>Responder depois</button>
        </div>
      </div>
    </div>
  );
}
