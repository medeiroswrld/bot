// Situação do envio de conversões para a Meta, em palavras de quem usa a tela.
//
// O servidor grava um código (ver supabase/functions/_shared/capi.ts). A tela da
// loja e o painel do administrador leem o mesmo código e dizem coisas
// diferentes: a loja só precisa saber se tem algo a fazer.

const BARRADA = ['app_sem_acesso', 'sem_permissao', 'token_invalido'];

/** @returns {{ tom: 'ok'|'espera'|'acao', texto: string } | null} null = sem WhatsApp conectado */
export function situacaoParaLoja(contas) {
    const lista = contas ?? [];
    if (!lista.length) return null;
    if (lista.every((c) => c.ligado === false)) {
        return { tom: 'espera', texto: 'O envio está desligado para a sua loja. Fale com o suporte para ligar.' };
    }
    const pior = lista.find((c) => ['sem_permissao', 'token_invalido'].includes(c.situacao))
        ?? lista.find((c) => c.situacao === 'app_sem_acesso')
        ?? lista.find((c) => c.situacao !== 'ok')
        ?? lista[0];
    if (['sem_permissao', 'token_invalido'].includes(pior.situacao)) {
        return { tom: 'acao', texto: 'Falta uma autorização da Meta. Abra Configurações e conecte o WhatsApp de novo: leva um minuto e as conversas continuam.' };
    }
    if (pior.situacao === 'app_sem_acesso') {
        return { tom: 'espera', texto: 'Aguardando a liberação da Meta. Você não precisa fazer nada: os eventos ficam guardados e saem sozinhos.' };
    }
    if (pior.situacao !== 'ok') {
        return { tom: 'espera', texto: 'Preparando a conexão com a Meta. Você não precisa fazer nada.' };
    }
    return lista.some((c) => c.ultimo_envio_em)
        ? { tom: 'ok', texto: 'Ligado. A Meta está recebendo o que acontece com quem clicou no anúncio.' }
        : { tom: 'ok', texto: 'Ligado. O primeiro envio acontece quando um cliente de anúncio qualificar, agendar ou comprar.' };
}

/** Selo do painel do administrador. */
export function situacaoParaAdmin(c) {
    if (!c) return { tom: 'nada', titulo: 'Sem conta de WhatsApp preparada para enviar conversões.' };
    const fila = c.na_fila ? ` ${c.na_fila} evento(s) na fila.` : '';
    if (c.ligado === false) return { tom: 'desligado', titulo: `Conversões desligadas. Clique para ligar.${fila}` };
    const motivo = {
        app_sem_acesso: 'O aplicativo da Amply ainda não tem acesso liberado na Meta.',
        sem_permissao:  'A loja precisa conectar o WhatsApp de novo para autorizar o envio.',
        token_invalido: 'A autorização da loja venceu. Ela precisa conectar o WhatsApp de novo.',
        temporario:     'A Meta não respondeu na última tentativa. O sistema tenta de novo sozinho.',
        novo:           'Ainda não foi preparada. O sistema faz isso em até 10 minutos.',
    }[c.situacao];
    if (motivo) return { tom: BARRADA.includes(c.situacao) ? 'barrado' : 'espera', titulo: `${motivo}${fila}` };
    return {
        tom: 'ok',
        titulo: (c.ultimo_envio_em ? 'Conversões chegando na Meta.' : 'Pronta. Aguardando o primeiro evento.') + `${fila} Clique para desligar.`,
    };
}

/** A Meta devolve um JSON; a tela mostra só a frase. */
export function mensagemDoErro(bruto) {
    const texto = String(bruto ?? '').trim();
    try {
        const e = JSON.parse(texto)?.error;
        return e?.error_user_msg || e?.message || texto;
    } catch {
        // Gravado cortado em 500 caracteres: o JSON pode vir sem o fim.
        return texto.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1] ?? texto;
    }
}
