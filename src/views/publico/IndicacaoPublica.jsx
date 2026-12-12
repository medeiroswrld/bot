// Páginas públicas da campanha de indicação (sem login, fora do AppProvider).
//
//   /i/:codigo         — o amigo abre o link do cliente e se cadastra
//   /participar/:slug  — link geral (stories, balcão): a pessoa vira participante
//   /posicao/:token    — página privada do participante com a posição dele
//
// O App.jsx manda as três rotas pra cá; a escolha é feita pelo caminho.
import './indicacao-publica.css';
import TelaConvite from './TelaConvite.jsx';
import TelaParticipar from './TelaParticipar.jsx';
import TelaPosicao from './TelaPosicao.jsx';
import { Aviso } from './pecas.jsx';

function lerRota() {
    const caminho = typeof window !== 'undefined' ? window.location.pathname : '';
    const m = /^\/(i|participar|posicao)\/([^/]+)\/?$/.exec(caminho);
    if (!m) return null;
    let valor = m[2];
    try { valor = decodeURIComponent(valor); } catch { /* mantém cru */ }
    return { tipo: m[1], valor: valor.trim() };
}

export default function IndicacaoPublica() {
    const rota = lerRota();
    if (!rota || !rota.valor) {
        return <Aviso titulo="Link não encontrado" texto="Confira se o link está completo." />;
    }
    // `key` refaz a tela do zero se o caminho mudar (não muda nesta página,
    // mas evita estado preso de um link no outro).
    if (rota.tipo === 'i') return <TelaConvite key={rota.valor} codigo={rota.valor} />;
    if (rota.tipo === 'participar') return <TelaParticipar key={rota.valor} slug={rota.valor} />;
    return <TelaPosicao key={rota.valor} token={rota.valor} />;
}
