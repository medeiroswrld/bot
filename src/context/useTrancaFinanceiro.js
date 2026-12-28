import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase.js';
import {
  ESTADO_INICIAL, estadoDaResposta, estadoDoErro, fechar, visaoDaTranca, relogioValendo,
  expirou, deveRenovar, limiteLocal, ultimaRenovacaoDe, mensagemDaTentativa,
} from '../lib/trancaFinanceiro.js';

// A tranca do financeiro no navegador. O banco é quem barra; aqui se acompanha a
// liberação desta sessão e se tira os valores da memória quando ela acaba.

// Guarda só o id do usuário, para recarregar a página sem internet não reabrir o
// que a pessoa trancou. Nunca senha nem valor.
const CHAVE_PENDENTE = 'amply-trancar-pendente';
const lerPendente = () => {
  try { return sessionStorage.getItem(CHAVE_PENDENTE); } catch { return null; }
};
const guardarPendente = (userId) => {
  try {
    if (userId) sessionStorage.setItem(CHAVE_PENDENTE, userId);
    else sessionStorage.removeItem(CHAVE_PENDENTE);
  } catch { /* sem sessionStorage, vale o que está na memória */ }
};

// Falha de rede vira `error`, como as outras. Nada daqui vai para o log: os
// argumentos levam a senha.
const chamar = async (funcao, args) => {
  try { return await supabase.rpc(funcao, args); } catch (error) { return { data: null, error }; }
};

const VAZIO = { userId: null, estado: ESTADO_INICIAL };

const CONFERIR_A_CADA_MS = 60_000;
const ESPERA_DO_TRANCAR_MS = 5000;

// Se o pedido respondeu a tempo. Depois de o computador dormir, ele pode nunca
// responder.
const respondeu = (pedido) => new Promise((resolve) => {
  const limite = setTimeout(() => resolve(false), ESPERA_DO_TRANCAR_MS);
  Promise.resolve(pedido).then(() => { clearTimeout(limite); resolve(true); });
});

export function useTrancaFinanceiro({ userId, aoAbrir, aoTrancar }) {
  const [guardado, setGuardado] = useState(VAZIO);
  // Ajuste durante o render: o estado de uma loja não sobrevive à saída dela.
  if (guardado.userId && guardado.userId !== userId) setGuardado(VAZIO);
  const estado = guardado.userId === userId ? guardado.estado : ESTADO_INICIAL;

  const estadoRef = useRef(VAZIO);
  const userIdRef = useRef(null);
  // Muda quando a pessoa abre, tranca ou troca de conta: resposta pedida antes é
  // descartada.
  const vezRef = useRef(0);
  const ultimaRef = useRef(0);
  const conferiuRef = useRef(0);
  // Nasce verdadeiro: o que a carga do login trouxer antes de o banco responder é
  // descartado, então a primeira resposta aberta busca os valores.
  const limpouRef = useRef(true);
  const abrindoRef = useRef(false);
  const trancandoRef = useRef(null);
  const pendenteRef = useRef(lerPendente());
  const avisosRef = useRef({ aoAbrir, aoTrancar });
  useEffect(() => { avisosRef.current = { aoAbrir, aoTrancar }; });

  const gravar = useCallback((uid, novo) => {
    estadoRef.current = { userId: uid, estado: novo };
    setGuardado(estadoRef.current);
  }, []);

  const estadoDe = useCallback(
    (uid) => (estadoRef.current.userId === uid ? estadoRef.current.estado : ESTADO_INICIAL),
    [],
  );

  const limpar = useCallback(() => {
    limpouRef.current = true;
    avisosRef.current.aoTrancar();
  }, []);

  const marcarPendente = useCallback((uid) => {
    pendenteRef.current = uid;
    guardarPendente(uid);
  }, []);

  const trancarNoBanco = useCallback(() => {
    const uid = userIdRef.current;
    trancandoRef.current = chamar('financeiro_trancar').then(({ error }) => {
      if (!error && pendenteRef.current === uid) marcarPendente(null);
    });
    return trancandoRef.current;
  }, [marcarPendente]);

  const trancar = useCallback(async (sozinho) => {
    const uid = userIdRef.current;
    const atual = estadoDe(uid);
    if (!uid || !atual.temSenha) return;
    vezRef.current += 1;
    // Os valores saem antes de falar com o banco: sem internet eles somem igual.
    limpar();
    gravar(uid, fechar(atual, sozinho));
    marcarPendente(uid);
    await trancarNoBanco();
  }, [estadoDe, limpar, gravar, marcarPendente, trancarNoBanco]);

  // `soSenhaNova` é a conferência da loja sem senha: se falhou ou ela continua
  // sem, nada muda.
  const ler = useCallback(async (soSenhaNova) => {
    const uid = userIdRef.current;
    if (!uid) return;
    const vez = vezRef.current;
    const { data, error } = await chamar('financeiro_estado');
    if (uid !== userIdRef.current || vez !== vezRef.current) return;
    // Com a senha sendo conferida, quem diz o estado é a resposta dela.
    if (abrindoRef.current) return;

    let novo = error ? estadoDoErro(error) : estadoDaResposta(data, new Date());
    if (soSenhaNova && (error || !novo.temSenha)) return;
    if (!error && pendenteRef.current === uid) {
      // O trancar não chegou ao banco: não reabre sozinho.
      if (novo.temSenha && novo.aberto) {
        novo = fechar(novo, false);
        trancarNoBanco();
      } else {
        marcarPendente(null);
      }
    }
    gravar(uid, novo);

    if (visaoDaTranca(novo).trancado) {
      limpar();
      return;
    }
    if (relogioValendo(novo)) ultimaRef.current = ultimaRenovacaoDe(novo.expiraEm);
    // Busca só se os valores não estão na memória: na primeira resposta e depois
    // de ter trancado.
    if (limpouRef.current) {
      limpouRef.current = false;
      avisosRef.current.aoAbrir(uid);
    }
  }, [gravar, limpar, marcarPendente, trancarNoBanco]);

  const lerEstado = useCallback(() => ler(false), [ler]);

  // A loja sem senha pode ganhar uma com esta aba aberta, e ninguém avisa a aba.
  const conferirSenhaNova = useCallback(async () => {
    const { carregando, erro, temSenha } = estadoDe(userIdRef.current);
    if (carregando || erro || temSenha) return;
    const agoraMs = Date.now();
    if (agoraMs - conferiuRef.current < CONFERIR_A_CADA_MS) return;
    conferiuRef.current = agoraMs;
    await ler(true);
  }, [estadoDe, ler]);

  // Entrar, sair ou trocar de loja.
  useEffect(() => {
    const anterior = userIdRef.current;
    userIdRef.current = userId;
    vezRef.current += 1;
    if (anterior !== userId) {
      estadoRef.current = VAZIO;
      // Uma senha ainda em conferência era da outra conta.
      abrindoRef.current = false;
    }
    if (anterior && anterior !== userId) limpar();
    if (userId) lerEstado();
  }, [userId, limpar, lerEstado]);

  // O relógio para enquanto o celular dorme, então o mesmo teste roda quando a
  // tela volta.
  const correndo = relogioValendo(estado);
  useEffect(() => {
    if (!correndo) return undefined;
    const conferir = () => {
      const atual = estadoDe(userIdRef.current);
      if (relogioValendo(atual) && expirou(atual.expiraEm, new Date())) trancar(true);
    };
    // A folga cobre o timer que dispara um pouco antes da hora.
    const relogio = setTimeout(conferir, Math.max(0, new Date(estado.expiraEm) - Date.now()) + 250);
    document.addEventListener('visibilitychange', conferir);
    window.addEventListener('focus', conferir);
    return () => {
      clearTimeout(relogio);
      document.removeEventListener('visibilitychange', conferir);
      window.removeEventListener('focus', conferir);
    };
  }, [correndo, estado.expiraEm, estadoDe, trancar]);

  // O que falhou por falta de internet: ler o estado ou trancar no banco.
  useEffect(() => {
    const tentarDeNovo = () => {
      const uid = userIdRef.current;
      if (!uid || abrindoRef.current) return;
      if (estadoDe(uid).erro) lerEstado();
      else if (pendenteRef.current === uid) trancarNoBanco();
    };
    window.addEventListener('focus', tentarDeNovo);
    window.addEventListener('online', tentarDeNovo);
    return () => {
      window.removeEventListener('focus', tentarDeNovo);
      window.removeEventListener('online', tentarDeNovo);
    };
  }, [estadoDe, lerEstado, trancarNoBanco]);

  useEffect(() => {
    const aoVoltar = () => { if (document.visibilityState === 'visible') conferirSenhaNova(); };
    window.addEventListener('focus', conferirSenhaNova);
    document.addEventListener('visibilitychange', aoVoltar);
    return () => {
      window.removeEventListener('focus', conferirSenhaNova);
      document.removeEventListener('visibilitychange', aoVoltar);
    };
  }, [conferirSenhaNova]);

  const abrir = useCallback(async (senha) => {
    const semConexao = () => ({ ok: false, mensagem: mensagemDaTentativa(null, new Date()) });
    const uid = userIdRef.current;
    if (!uid) return semConexao();
    abrindoRef.current = true;
    try {
      // Um trancar atrasado apagaria a liberação que vai nascer agora. Sem
      // resposta dele não se abre: vai outro, e a próxima tentativa espera esse.
      if (!await respondeu(trancandoRef.current)) {
        if (uid === userIdRef.current) trancarNoBanco();
        return semConexao();
      }
      const vez = vezRef.current;
      const { data, error } = await chamar('financeiro_abrir', { p_senha: String(senha) });
      if (error || !data) return semConexao();
      if (!data.ok) return { ok: false, mensagem: mensagemDaTentativa(data, new Date()) };
      if (uid !== userIdRef.current) return { ok: false, mensagem: '' };
      if (vez !== vezRef.current) {
        // Trancaram enquanto o banco conferia a senha.
        marcarPendente(uid);
        trancarNoBanco();
        return { ok: false, mensagem: '' };
      }
      vezRef.current += 1;
      marcarPendente(null);
      const agora = new Date();
      ultimaRef.current = agora.getTime();
      limpouRef.current = false;
      gravar(uid, {
        ...ESTADO_INICIAL, carregando: false, temSenha: true, aberto: true,
        expiraEm: limiteLocal(null, agora),
      });
      avisosRef.current.aoAbrir(uid);
      return { ok: true, mensagem: '' };
    } finally {
      abrindoRef.current = false;
    }
  }, [gravar, marcarPendente, trancarNoBanco]);

  // As telas do financeiro chamam a cada uso: quem está mexendo não é trancado.
  const usou = useCallback(async () => {
    const uid = userIdRef.current;
    const atual = estadoDe(uid);
    if (!uid) return;
    if (!relogioValendo(atual)) {
      await conferirSenhaNova();
      return;
    }
    if (expirou(atual.expiraEm, new Date())) {
      trancar(true);
      return;
    }
    const agoraMs = Date.now();
    if (!deveRenovar(ultimaRef.current, agoraMs)) return;
    const anterior = ultimaRef.current;
    ultimaRef.current = agoraMs;
    const vez = vezRef.current;
    const { data, error } = await chamar('financeiro_renovar');
    if (uid !== userIdRef.current || vez !== vezRef.current) return;
    if (error) {
      // Sem internet o limite daqui continua valendo; tenta no próximo uso.
      ultimaRef.current = anterior;
      return;
    }
    if (!data) {
      vezRef.current += 1;
      limpar();
      gravar(uid, fechar(estadoDe(uid), true));
      return;
    }
    gravar(uid, { ...estadoDe(uid), expiraEm: limiteLocal(null, new Date()) });
  }, [estadoDe, trancar, limpar, gravar, conferirSenhaNova]);

  const trocar = useCallback(async (atual, nova) => {
    const { data, error } = await chamar('financeiro_trocar_senha', {
      p_atual: String(atual), p_nova: String(nova),
    });
    if (error || !data) return { ok: false, mensagem: mensagemDaTentativa(null, new Date()) };
    if (data.ok) return { ok: true, mensagem: 'Senha trocada.' };
    return { ok: false, mensagem: mensagemDaTentativa(data, new Date()) };
  }, []);

  // Para quem decide depois de uma espera (upload, gravação): o `tranca` que a
  // função capturou pode estar velho.
  const estaTrancado = useCallback(
    () => visaoDaTranca(estadoDe(userIdRef.current)).trancado,
    [estadoDe],
  );

  const tranca = useMemo(() => visaoDaTranca(estado), [estado]);
  const trancarAgora = useCallback(() => trancar(false), [trancar]);

  return { tranca, abrir, trancar: trancarAgora, usou, trocar, lerEstado, estaTrancado };
}
