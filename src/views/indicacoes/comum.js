// Constantes e funções da aba "Indicações" (sem React).

export const STATUS_CAMPANHA = {
    rascunho:  { label: 'Rascunho',  color: '#64748b', bg: '#f1f5f9' },
    teste:     { label: 'Em teste',  color: '#2563eb', bg: '#eff6ff' },
    ativa:     { label: 'Ativa',     color: '#059669', bg: '#ecfdf5' },
    encerrada: { label: 'Encerrada', color: '#d97706', bg: '#fff7ed' },
    apurada:   { label: 'Apurada',   color: '#7c3aed', bg: '#f5f3ff' },
};

export const STATUS_INDICACAO = {
    pendente:   { label: 'Pendente',   color: '#d97706', bg: '#fff7ed' },
    confirmada: { label: 'Confirmada', color: '#059669', bg: '#ecfdf5' },
    invalida:   { label: 'Inválida',   color: '#dc2626', bg: '#fef2f2' },
};

export const SITUACAO_FOLLOW = {
    ja_seguia:       'Já seguia',
    seguiu:          'Seguiu',
    saiu:            'Deixou de seguir',
    nao_encontrado:  'Não encontrado',
    sem_arroba:      'Não informou o @',
    sem_conferencia: 'Ainda não conferido',
};

export const fmtDataHora = (iso) => iso
    ? new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—';

/**
 * Lê TODAS as linhas de uma consulta. O PostgREST devolve no máximo 1000 por
 * vez: sem paginar, uma campanha grande mostraria números menores que os reais
 * — e calados.
 * @param {(de: number, ate: number) => PromiseLike<{data, error}>} consulta
 */
export async function buscarTudo(consulta, lote = 1000) {
    const tudo = [];
    for (let de = 0; ; de += lote) {
        const { data, error } = await consulta(de, de + lote - 1);
        if (error) return { data: null, error };
        tudo.push(...(data ?? []));
        if (!data || data.length < lote) return { data: tudo, error: null };
    }
}

export function baixarArquivo(nome, conteudo, tipo = 'text/csv;charset=utf-8') {
    const url = URL.createObjectURL(new Blob([conteudo], { type: tipo }));
    const a = document.createElement('a');
    a.href = url;
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const estiloTabela = { width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' };
export const th = { padding: '10px 12px', fontWeight: 600, textAlign: 'left', color: 'var(--text-secondary)', borderBottom: '1px solid var(--border)' };
export const td = { padding: '10px 12px', borderBottom: '1px solid var(--border)' };
