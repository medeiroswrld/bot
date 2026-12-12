// Peças comuns das três páginas públicas da indicação.
import { Loader2, AlertCircle, ExternalLink, Instagram } from 'lucide-react';
import { dataCurta } from './indicacaoApi.js';

/** Moldura: logo e nome da loja no topo, conteúdo, rodapé discreto. */
export function Moldura({ loja, children }) {
    const nome = loja?.nome || '';
    return (
        <div className="ind-pagina">
            <main className="ind-cartao">
                {(loja?.logo_url || nome) && (
                    <header className="ind-topo">
                        {loja?.logo_url && (
                            <img className="ind-logo" src={loja.logo_url} alt={nome ? `Logo ${nome}` : 'Logo da loja'} />
                        )}
                        {nome && <span className="ind-loja">{nome}</span>}
                    </header>
                )}
                {children}
            </main>
            <footer className="ind-rodape">Campanha de indicação · Amply</footer>
        </div>
    );
}

export function Carregando() {
    return (
        <div className="ind-pagina">
            <div className="ind-carregando" role="status" aria-live="polite">
                <Loader2 className="ind-gira" size={28} aria-hidden="true" />
                <span>Carregando…</span>
            </div>
        </div>
    );
}

/** Tela inteira de aviso (código inválido, encerrada, não começou). */
export function Aviso({ loja, titulo, texto }) {
    return (
        <Moldura loja={loja}>
            <div className="ind-aviso">
                <AlertCircle size={36} aria-hidden="true" />
                <h1>{titulo}</h1>
                {texto && <p>{texto}</p>}
            </div>
        </Moldura>
    );
}

export function Erro({ children }) {
    if (!children) return null;
    return <p className="ind-erro" role="alert">{children}</p>;
}

/**
 * Prêmio e regulamento. Só aparece com a campanha ATIVA — o servidor manda
 * esses campos nulos em teste, então basta checar se vieram.
 */
export function BlocoPremio({ campanha }) {
    if (!campanha?.premio && !campanha?.regulamento_url) return null;
    const fim = dataCurta(campanha?.fim);
    return (
        <section className="ind-premio">
            {campanha.premio && (
                <p><strong>Prêmio:</strong> {campanha.premio}</p>
            )}
            {fim && <p className="ind-mudo">Vale até {fim}.</p>}
            {campanha.regulamento_url && (
                <p className="ind-mudo">
                    <a href={campanha.regulamento_url} target="_blank" rel="noopener noreferrer">
                        Ler o regulamento <ExternalLink size={13} aria-hidden="true" />
                    </a>
                    {campanha.numero_autorizacao && <> · Autorização {campanha.numero_autorizacao}</>}
                </p>
            )}
        </section>
    );
}

/**
 * Campo armadilha. Humano não vê e deixa vazio; robô que preenche tudo se
 * entrega. Fica fora da tela (não `display:none`, que alguns robôs pulam).
 */
export function Armadilha({ valor, aoMudar }) {
    return (
        <div className="ind-armadilha" aria-hidden="true">
            <label>
                Site
                <input type="text" name="site" tabIndex={-1} autoComplete="off"
                    value={valor} onChange={(e) => aoMudar(e.target.value)} />
            </label>
        </div>
    );
}

/** Consentimento: começa DESMARCADO e diz para que os dados servem. */
export function Consentimento({ marcado, aoMudar, loja }) {
    const quem = loja?.nome ? `a ${loja.nome}` : 'a loja';
    return (
        <label className="ind-consentimento">
            <input type="checkbox" checked={marcado} onChange={(e) => aoMudar(e.target.checked)} />
            <span>
                Autorizo {quem} a usar meus dados para participar desta campanha e entrar
                em contato comigo pelo WhatsApp sobre ela.
            </span>
        </label>
    );
}

/**
 * Convite pro Instagram. Texto NEUTRO de propósito: a Meta proíbe oferecer
 * algo em troca de seguidor, e seguir não conta ponto nem é condição.
 */
export function ConviteInstagram({ instagram }) {
    if (!instagram) return null;
    const usuario = String(instagram).replace(/^@/, '');
    return (
        <section className="ind-insta">
            <p>Quer acompanhar as novidades da loja? Estamos no Instagram.</p>
            <a className="ind-botao ind-botao-claro" href={`https://instagram.com/${usuario}`}
                target="_blank" rel="noopener noreferrer">
                <Instagram size={18} aria-hidden="true" /> @{usuario}
            </a>
            <p className="ind-mudo ind-pequeno">É opcional e não muda nada na campanha.</p>
        </section>
    );
}
