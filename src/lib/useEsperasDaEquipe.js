import { useEffect, useState } from 'react';
import { useAppContext } from '../context/AppContext.jsx';
import { supabase } from './supabase.js';

// Leitura das esperas da equipe (`esperas_da_equipe`, migration 133), usada
// pela página do ranking e pelo resumo do Início. Fica num lugar só para os
// dois mostrarem sempre a mesma conta.

export const PERIODOS = [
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

export const useEsperasDaEquipe = (periodoInicial = '7') => {
  const { user } = useAppContext();
  const [periodo, setPeriodo] = useState(periodoInicial);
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

  return { periodo, escolherPeriodo, esperas, erro, carregando, recarregar };
};
