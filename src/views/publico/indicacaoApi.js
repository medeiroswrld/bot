// Cliente da Edge Function `indicacao-publica`.
//
// Página pública: NÃO usa src/lib/supabase.js de propósito. Aquele cliente
// cria uma sessão do GoTrue (auth) no navegador, e quem abre o link do amigo
// não tem conta nenhuma — só precisa de uma chamada HTTP com a chave anônima.
// O navegador nunca lê as tabelas: tudo passa pela função, que valida no
// servidor e devolve o mínimo (nunca telefone).

const URL_FUNCAO = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/indicacao-publica`;
const CHAVE = import.meta.env.VITE_SUPABASE_ANON_KEY;

const ERRO_REDE = 'Não consegui falar com o servidor. Confira sua internet e tente de novo.';

/**
 * Chama a função. Sempre resolve (nunca lança): devolve o JSON do servidor ou
 * `{ ok:false, erro:'rede', mensagem }`. Quem chama só olha `ok` e `mensagem`.
 */
export async function chamarIndicacao(acao, dados = {}) {
    try {
        const resp = await fetch(URL_FUNCAO, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                apikey: CHAVE,
                Authorization: `Bearer ${CHAVE}`,
            },
            body: JSON.stringify({ acao, ...dados }),
        });
        let json = null;
        try { json = await resp.json(); } catch { json = null; }
        if (!json || typeof json !== 'object') {
            return { ok: false, erro: 'resposta', mensagem: ERRO_REDE };
        }
        if (!resp.ok && json.ok !== false) {
            return { ok: false, erro: 'http', mensagem: json.mensagem || json.error || ERRO_REDE };
        }
        if (json.ok === false && !json.mensagem) {
            return { ...json, mensagem: 'Não deu certo agora. Tente de novo em instantes.' };
        }
        return json;
    } catch {
        return { ok: false, erro: 'rede', mensagem: ERRO_REDE };
    }
}

/**
 * Identificador anônimo deste navegador, pra contar no máximo 1 clique por
 * visitante por dia (o servidor faz o hash e a trava). Não identifica a pessoa.
 */
export function idDoVisitante() {
    const CHAVE_LS = 'amply_indicacao_visitante';
    try {
        let id = localStorage.getItem(CHAVE_LS);
        if (!id) {
            id = (crypto?.randomUUID?.() ?? `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`);
            localStorage.setItem(CHAVE_LS, id);
        }
        return id;
    } catch {
        // Navegador sem localStorage (aba anônima restrita): id só desta visita.
        return crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
    }
}

/** Só dígitos. Aceita "(15) 99999-0000", "+55 15 ...". */
export const soDigitos = (v) => String(v ?? '').replace(/\D/g, '');

/**
 * Validação básica do WhatsApp brasileiro: DDD + número (10 ou 11 dígitos),
 * aceitando o 55 na frente. O servidor confere de novo — isto só evita a ida
 * à toa com número claramente incompleto.
 */
export function whatsappValido(v) {
    let d = soDigitos(v);
    if (d.startsWith('55') && (d.length === 12 || d.length === 13)) d = d.slice(2);
    return d.length === 10 || d.length === 11;
}

/** Máscara leve enquanto digita: (15) 99999-0000. */
export function mascararWhatsapp(v) {
    const d = soDigitos(v).slice(0, 11);
    if (d.length <= 2) return d ? `(${d}` : '';
    if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
    if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
    return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

/** "2026-12-31T23:59:00Z" → "31/12/2026". */
export function dataCurta(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Mensagem pra cada situação da campanha que impede o formulário. */
export function mensagemSituacao(campanha) {
    const s = campanha?.situacao;
    if (s === 'nao_comecou') {
        const quando = dataCurta(campanha?.inicio);
        return quando
            ? `Esta campanha começa em ${quando}. Volte nesse dia!`
            : 'Esta campanha ainda não começou.';
    }
    if (s === 'encerrada') return 'Esta campanha já terminou. Obrigado pelo interesse!';
    if (s === 'aberta') return '';
    return 'Esta campanha não está disponível no momento.';
}
