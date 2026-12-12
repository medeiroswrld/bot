// /participar/:slug — link geral pra stories e balcão. A pessoa entra na
// campanha e recebe o próprio link na conversa do WhatsApp, depois de
// confirmar do próprio número.
import { useEffect, useRef, useState } from 'react';
import { MessageCircle, Loader2, CheckCircle2 } from 'lucide-react';
import { chamarIndicacao, whatsappValido, mascararWhatsapp, mensagemSituacao } from './indicacaoApi.js';
import {
    Moldura, Carregando, Aviso, Erro, BlocoPremio, Armadilha, Consentimento, ConviteInstagram,
} from './pecas.jsx';

export default function TelaParticipar({ slug }) {
    const [dados, setDados] = useState(null);
    const [carregando, setCarregando] = useState(true);

    const [nome, setNome] = useState('');
    const [whatsapp, setWhatsapp] = useState('');
    const [consentimento, setConsentimento] = useState(false);
    const [site, setSite] = useState('');

    const [enviando, setEnviando] = useState(false);
    const [erro, setErro] = useState('');
    const [resultado, setResultado] = useState(null);
    const enviandoRef = useRef(false);

    useEffect(() => {
        let cancelado = false;
        chamarIndicacao('campanha', { slug }).then((r) => {
            if (cancelado) return;
            setDados(r);
            setCarregando(false);
        });
        return () => { cancelado = true; };
    }, [slug]);

    if (carregando) return <Carregando />;

    if (!dados?.ok) {
        return (
            <Aviso loja={dados?.loja} titulo="Campanha não encontrada"
                texto={dados?.mensagem || 'Confira se o link está completo.'} />
        );
    }

    const { campanha, loja } = dados;
    const bloqueio = mensagemSituacao(campanha);
    if (!campanha?.aberta || bloqueio) {
        return <Aviso loja={loja} titulo={campanha?.nome || 'Campanha de indicação'} texto={bloqueio} />;
    }

    const enviar = async (e) => {
        e.preventDefault();
        if (enviandoRef.current) return;
        setErro('');
        if (nome.trim().length < 2) return setErro('Escreva seu nome.');
        if (!whatsappValido(whatsapp)) return setErro('Confira o WhatsApp: DDD e número, ex. (15) 99999-0000.');
        if (!consentimento) return setErro('Marque a autorização para continuar.');

        enviandoRef.current = true;
        setEnviando(true);
        const r = await chamarIndicacao('participar', {
            slug, nome: nome.trim(), whatsapp, consentimento, site,
        });
        enviandoRef.current = false;
        setEnviando(false);
        if (!r?.ok) return setErro(r?.mensagem || 'Não deu certo agora. Tente de novo.');
        setResultado(r);
    };

    if (resultado) {
        return (
            <Moldura loja={loja}>
                <div className="ind-sucesso">
                    <CheckCircle2 size={34} aria-hidden="true" />
                    <h1>Agora confirme pelo WhatsApp</h1>
                    <p>
                        Mande a mensagem do <strong>mesmo número</strong> que você informou. Na
                        conversa você recebe o <strong>seu link pessoal</strong> pra indicar amigos.
                    </p>
                </div>
                <a className="ind-botao ind-botao-whats" href={resultado.wa_link}
                    target="_blank" rel="noopener noreferrer">
                    <MessageCircle size={20} aria-hidden="true" /> Confirmar no WhatsApp
                </a>
                <p className="ind-mudo ind-pequeno ind-centro">
                    A mensagem já vem pronta com o código {resultado.codigo_confirmacao}.
                </p>
                <ConviteInstagram instagram={campanha.instagram} />
            </Moldura>
        );
    }

    return (
        <Moldura loja={loja}>
            <div className="ind-cabeca">
                <p className="ind-chapeu">Campanha de indicação</p>
                <h1>{campanha.nome}</h1>
                <p className="ind-mudo">
                    Participe e receba seu link pessoal. Indique quantos amigos quiser.
                </p>
            </div>

            <BlocoPremio campanha={campanha} />

            <form className="ind-form" onSubmit={enviar} noValidate>
                <label className="ind-campo">
                    <span>Seu nome</span>
                    <input type="text" autoComplete="name" value={nome} maxLength={80}
                        onChange={(e) => setNome(e.target.value)} />
                </label>
                <label className="ind-campo">
                    <span>Seu WhatsApp</span>
                    <input type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="(15) 99999-0000"
                        value={whatsapp} onChange={(e) => setWhatsapp(mascararWhatsapp(e.target.value))} />
                </label>

                <Armadilha valor={site} aoMudar={setSite} />
                <Consentimento marcado={consentimento} aoMudar={setConsentimento} loja={loja} />

                <Erro>{erro}</Erro>

                <button type="submit" className="ind-botao" disabled={!consentimento || enviando}>
                    {enviando ? <><Loader2 className="ind-gira" size={18} aria-hidden="true" /> Enviando…</> : 'Quero participar'}
                </button>
            </form>
        </Moldura>
    );
}
