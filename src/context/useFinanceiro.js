import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import { useTrancaFinanceiro } from './useTrancaFinanceiro.js';
import { edicaoVista, edicaoSemVer, digitouCusto } from '../lib/trancaFinanceiro.js';

// Os valores do financeiro em memória: lançamentos, despesas fixas e o custo de
// cada carro. Tudo o que entra ou sai dessa memória passa por aqui.
export function useFinanceiro({ userId, addToast }) {
  const [financialEntries, setFinancialEntries] = useState([]);
  const [recurringExpenses, setRecurringExpenses] = useState([]);
  // Uma resposta só entra na memória se a geração não mudou (a área não abriu
  // nem trancou desde o pedido) E a área está aberta agora. Só a geração não
  // basta: um pedido feito depois de trancar já nasce com a nova, e o banco pode
  // continuar aberto se o trancar não chegou até ele.
  const geracaoFinRef = useRef(0);
  // Por ref porque as cargas são declaradas antes da tranca. Até ela existir,
  // vale trancado.
  const estaTrancadoRef = useRef(() => true);
  const podeGuardar = useCallback(
    (geracao) => geracao === geracaoFinRef.current && !estaTrancadoRef.current(),
    [],
  );
  // Valor de compra por carro (`carros_custo`, migration 141).
  const [custos, setCustos] = useState({});

  const fetchFinancialEntries = useCallback(async (userId) => {
    const geracao = geracaoFinRef.current;
    const { data: rows, error } = await supabase
      .from('financial_entries')
      .select('*')
      .eq('user_id', userId)
      .order('data', { ascending: false });
    if (error) {
      console.error('[FIN] erro ao buscar lancamentos:', error.message);
      return;
    }
    if (!podeGuardar(geracao)) return;
    setFinancialEntries(rows ?? []);
  }, [podeGuardar]);

  const fetchRecurringExpenses = useCallback(async (userId) => {
    const geracao = geracaoFinRef.current;
    const { data: rows, error } = await supabase
      .from('recurring_expenses')
      .select('*')
      .eq('user_id', userId)
      .order('dia', { ascending: true, nullsFirst: false });
    if (error) {
      console.error('[FIN] erro ao buscar despesas fixas:', error.message);
      return;
    }
    if (!podeGuardar(geracao)) return;
    setRecurringExpenses(rows ?? []);
  }, [podeGuardar]);

  const fetchCustos = useCallback(async (userId) => {
    const geracao = geracaoFinRef.current;
    const { data: rows, error } = await supabase
      .from('carros_custo')
      .select('car_id, valor, observacoes')
      .eq('user_id', userId);
    if (error) {
      console.error('[FIN] erro ao buscar custos:', error.code);
      return;
    }
    if (!podeGuardar(geracao)) return;
    setCustos(Object.fromEntries(
      (rows ?? []).map(r => [r.car_id, { valor: r.valor, observacoes: r.observacoes }])
    ));
  }, [podeGuardar]);

  const esvaziarFinanceiro = useCallback(() => {
    geracaoFinRef.current += 1;
    setFinancialEntries([]);
    setRecurringExpenses([]);
    setCustos({});
  }, []);

  const carregarFinanceiro = useCallback(async (userId) => {
    geracaoFinRef.current += 1;
    const geracao = geracaoFinRef.current;
    // Trancou (ou abriu de novo) no meio: o resto desta carga não se pede.
    for (const buscar of [fetchFinancialEntries, fetchRecurringExpenses, fetchCustos]) {
      if (geracao !== geracaoFinRef.current) return;
      await buscar(userId);
    }
  }, [fetchFinancialEntries, fetchRecurringExpenses, fetchCustos]);

  // Depois de salvar um carro, o custo guardado aqui ficou velho.
  const esquecerCusto = useCallback((carId) => {
    setCustos(prev => {
      const resto = { ...prev };
      delete resto[carId];
      return resto;
    });
  }, []);

  const {
    tranca, abrir, trancar, usou, trocar, lerEstado, estaTrancado,
  } = useTrancaFinanceiro({ userId, aoAbrir: carregarFinanceiro, aoTrancar: esvaziarFinanceiro });
  useEffect(() => { estaTrancadoRef.current = estaTrancado; }, [estaTrancado]);

  // Os campos de custo para salvar a edição de um carro. `custos` é o de quando o
  // salvar começou; o que se lê aqui não vai para o estado nem para o log.
  const custoDaEdicao = async (carId, dados, visto) => {
    if (visto) return edicaoVista(dados, custos[carId], !estaTrancado());
    if (!digitouCusto(dados)) return {};
    const { data: linha, error } = await supabase
      .from('carros_custo')
      .select('valor, observacoes')
      .eq('car_id', carId)
      .eq('user_id', userId)
      .maybeSingle();
    // PGRST205: a tabela ainda não existe (banco sem a 141).
    if (error && error.code !== 'PGRST205') throw error;
    return edicaoSemVer(dados, linha);
  };

  const addFinancialEntry = async (entrada) => {
    if (!userId) return null;
    const linha = {
      user_id: userId,
      car_id: entrada.car_id || null,
      tipo: entrada.tipo,
      categoria: String(entrada.categoria || '').trim(),
      valor: Number(entrada.valor) || 0,
      descricao: entrada.descricao || null,
      data: entrada.data || new Date().toISOString().slice(0, 10),
      origem: entrada.origem || 'manual',
      ref: entrada.ref || null,
    };
    const geracao = geracaoFinRef.current;
    const { data: nova, error } = await supabase
      .from('financial_entries').insert([linha]).select().single();

    if (error) {
      // Conflito de `ref` significa que o lancamento automatico ja existe. Nao e
      // erro: e a idempotencia funcionando (vender, desfazer e vender de novo
      // nao pode gerar dois lancamentos).
      if (error.code === '23505') return null;
      console.error('[FIN] erro ao lancar:', error.message);
      addToast('Nao consegui salvar o lancamento.', 'error');
      return null;
    }
    if (podeGuardar(geracao)) setFinancialEntries(prev => [nova, ...prev]);
    return nova;
  };

  // ── Despesas fixas ────────────────────────────────────────────────────────

  const saveRecurringExpense = async (fixa) => {
    if (!userId) return null;
    const geracao = geracaoFinRef.current;
    const linha = {
      user_id: userId,
      categoria: String(fixa.categoria || '').trim(),
      valor: Number(fixa.valor) || 0,
      descricao: fixa.descricao || null,
      dia: fixa.dia ? Number(fixa.dia) : null,
      ativo: fixa.ativo !== false,
    };
    const q = fixa.id
      ? supabase.from('recurring_expenses').update(linha).eq('id', fixa.id).eq('user_id', userId)
      : supabase.from('recurring_expenses').insert([linha]);

    const { data: salva, error } = await q.select().single();
    if (error) {
      console.error('[FIN] erro ao salvar despesa fixa:', error.message);
      addToast('Nao consegui salvar a despesa fixa.', 'error');
      return null;
    }
    if (!podeGuardar(geracao)) return salva;
    setRecurringExpenses(prev => fixa.id
      ? prev.map(f => (f.id === salva.id ? salva : f))
      : [...prev, salva]);
    return salva;
  };

  const removeRecurringExpense = async (id) => {
    if (!userId) return;
    const { error } = await supabase
      .from('recurring_expenses').delete().eq('id', id).eq('user_id', userId);
    if (error) {
      addToast('Nao consegui excluir a despesa fixa.', 'error');
      return;
    }
    setRecurringExpenses(prev => prev.filter(f => f.id !== id));
  };

  /**
   * Lanca as fixas ativas de um mes (AAAA-MM).
   *
   * O `ref` "fixo:<id>:<mes>" e o que impede lancar o mesmo mes duas vezes —
   * inclusive dois usuarios da loja clicando junto, porque a unicidade esta no
   * banco e nao numa checagem daqui.
   */
  const lancarFixasDoMes = async (mes) => {
    const ativas = recurringExpenses.filter(f => f.ativo);
    if (!ativas.length) return 0;

    let criadas = 0;
    for (const f of ativas) {
      const dia = String(Math.min(Number(f.dia) || 1, 28)).padStart(2, '0');
      const nova = await addFinancialEntry({
        tipo: 'despesa',
        categoria: f.categoria,
        valor: f.valor,
        descricao: f.descricao,
        data: `${mes}-${dia}`,
        origem: 'manual',
        ref: `fixo:${f.id}:${mes}`,
      });
      if (nova) criadas += 1;
    }
    if (criadas) addToast(`${criadas} despesa(s) fixa(s) lancada(s).`, 'success');
    else addToast('As fixas deste mes ja estavam lancadas.', 'info');
    return criadas;
  };

  const removeFinancialEntry = async (id) => {
    if (!userId) return;
    const { error } = await supabase
      .from('financial_entries').delete().eq('id', id).eq('user_id', userId);
    if (error) {
      console.error('[FIN] erro ao excluir:', error.message);
      addToast('Nao consegui excluir o lancamento.', 'error');
      return;
    }
    setFinancialEntries(prev => prev.filter(l => l.id !== id));
  };

  return {
    financialEntries, recurringExpenses, custos,
    fetchFinancialEntries, fetchRecurringExpenses, fetchCustos, esvaziarFinanceiro, esquecerCusto, custoDaEdicao,
    addFinancialEntry, removeFinancialEntry, saveRecurringExpense, removeRecurringExpense, lancarFixasDoMes,
    tranca, abrir, trancar, usou, trocar, lerEstado, estaTrancado,
  };
}
