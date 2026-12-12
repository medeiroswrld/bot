// /posicao/:token — página privada do participante (o token é longo e só ele
// recebe). Mostra posição, confirmadas, quanto falta e o ranking com primeiro
// nome + inicial. Nunca mostra telefone de ninguém.
import { useEffect, useState } from 'react';
import { Share2, Copy, Check, Trophy } from 'lucide-react';
import { chamarIndicacao, dataCurta } from './indicacaoApi.js';
import { Moldura, Carregando, Aviso, BlocoPremio } from './pecas.jsx';

export default function TelaPosicao({ token }) {
    const [dados, setDados] = useState(null);
    const [carregando, setCarregando] = useState(true);
    const [copiado, setCopiado] = useState(false);

    useEffect(() => {
        let cancelado = false;
        chamarIndicacao('posicao', { token }).then((r) => {
            if (cancelado) return;
            setDados(r);
            setCarregando(false);
        });
        return () => { cancelado = true; };
    }, [token]);

    if (carregando) return <Carregando />;
    if (!dados?.ok) {
        return (
            <Aviso loja={dados?.loja} titulo="Página não encontrada"
                texto={dados?.mensagem || 'Use o link que você recebeu no WhatsApp.'} />
        );
    }

    const { campanha, loja, nome, posicao, confirmadas, cadastros, falta_para_subir: falta, link, ranking } = dados;
    const encerrada = campanha?.situacao === 'encerrada';

    const copiar = async () => {
        try {
            await navigator.clipboard.writeText(link);
            setCopiado(true);
            setTimeout(() => setCopiado(false), 2500);
        } catch {
            window.prompt('Copie seu link:', link);
        }
    };

    const compartilhar = async () => {
        const texto = `Estou participando da campanha ${campanha?.nome || ''}${loja?.nome ? ` da ${loja.nome}` : ''}. Entra pelo meu link:`;
        if (navigator.share) {
            try {
                await navigator.share({ title: campanha?.nome || 'Indicação', text: texto, url: link });
                return;
            } catch (e) {
                if (e?.name === 'AbortError') return;   // a pessoa fechou o menu
            }
        }
        copiar();
    };

    let frase;
    if (dados.bloqueado) frase = 'Sua participação está em revisão pela loja.';
    else if (!confirmadas) frase = 'Ainda sem indicações confirmadas. Mande seu link pros amigos!';
    else if (posicao === 1) frase = 'Você está em 1º lugar!';
    else if (falta > 0) frase = `Faltam ${falta} ${falta === 1 ? 'indicação confirmada' : 'indicações confirmadas'} pra subir de posição.`;
    else frase = 'Continue indicando pra subir no ranking.';

    return (
        <Moldura loja={loja}>
            <div className="ind-cabeca">
                <p className="ind-chapeu">{campanha?.nome}</p>
                <h1>Olá, {nome}</h1>
            </div>

            <div className="ind-placar">
                <div>
                    <span className="ind-placar-num">{posicao && !dados.bloqueado ? `${posicao}º` : '–'}</span>
                    <span className="ind-placar-rot">posição</span>
                </div>
                <div>
                    <span className="ind-placar-num">{confirmadas ?? 0}</span>
                    <span className="ind-placar-rot">confirmadas</span>
                </div>
                <div>
                    <span className="ind-placar-num">{cadastros ?? 0}</span>
                    <span className="ind-placar-rot">cadastros</span>
                </div>
            </div>
            <p className="ind-centro">{frase}</p>
            <p className="ind-mudo ind-pequeno ind-centro">
                Só conta a indicação que o amigo confirma pelo WhatsApp.
                {encerrada ? ' A campanha já terminou.' : campanha?.fim ? ` Vale até ${dataCurta(campanha.fim)}.` : ''}
            </p>

            {!encerrada && link && (
                <section className="ind-link">
                    <span className="ind-mudo ind-pequeno">Seu link</span>
                    <code>{link}</code>
                    <div className="ind-link-acoes">
                        <button type="button" className="ind-botao" onClick={compartilhar}>
                            <Share2 size={18} aria-hidden="true" /> Compartilhar
                        </button>
                        <button type="button" className="ind-botao ind-botao-claro" onClick={copiar}>
                            {copiado ? <><Check size={18} aria-hidden="true" /> Copiado</> : <><Copy size={18} aria-hidden="true" /> Copiar</>}
                        </button>
                    </div>
                </section>
            )}

            {Array.isArray(ranking) && ranking.length > 0 && (
                <section className="ind-ranking">
                    <h2><Trophy size={18} aria-hidden="true" /> Ranking</h2>
                    <ol>
                        {ranking.map((r) => (
                            <li key={r.posicao} className={r.voce ? 'ind-voce' : undefined}>
                                <span className="ind-rk-pos">{r.posicao}º</span>
                                <span className="ind-rk-nome">{r.nome}{r.voce && <em> (você)</em>}</span>
                                <span className="ind-rk-total">{r.confirmadas}</span>
                            </li>
                        ))}
                    </ol>
                </section>
            )}

            <BlocoPremio campanha={campanha} />
        </Moldura>
    );
}
