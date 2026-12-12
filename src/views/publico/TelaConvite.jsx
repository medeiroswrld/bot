// /i/:codigo — o amigo abre o link que o cliente mandou.
import { useEffect, useRef, useState } from 'react';
import { MessageCircle, Loader2, CheckCircle2 } from 'lucide-react';
import {
    chamarIndicacao, idDoVisitante, whatsappValido, mascararWhatsapp, mensagemSituacao,
} from './indicacaoApi.js';
import {
    Moldura, Carregando, Aviso, Erro, BlocoPremio, Armadilha, Consentimento, ConviteInstagram,
} from './pecas.jsx';

const OPCOES_TROCA = [
    { valor: 'sim', rotulo: 'Sim', envio: true },
    { valor: 'nao', rotulo: 'Não', envio: false },
    { valor: 'talvez', rotulo: 'Ainda não sei', envio: null },
];

export default function TelaConvite({ codigo }) {
    const [dados, setDados] = useState(null);       // resposta do 'convite'
    const [carregando, setCarregando] = useState(true);

    const [nome, setNome] = useState('');
    const [whatsapp, setWhatsapp] = useState('');
    const [cidade, setCidade] = useState('');
    const [instagram, setInstagram] = useState('');
    const [troca, setTroca] = useState('');
    const [consentimento, setConsentimento] = useState(false);
    const [site, setSite] = useState('');

    const [enviando, setEnviando] = useState(false);
    const [erro, setErro] = useState('');
    const [resultado, setResultado] = useState(null); // { codigo_confirmacao, wa_link }
    const enviandoRef = useRef(false);

    useEffect(() => {
        let cancelado = false;
        chamarIndicacao('convite', { codigo }).then((r) => {
            if (cancelado) return;
            setDados(r);
            setCarregando(false);
            // O clique é contado por POST DEPOIS que a página abriu de verdade.
            // A prévia de link do WhatsApp só baixa o HTML e não roda JS, então
            // não conta. O servidor trava 1 por visitante por dia.
            if (r?.ok && r.campanha?.aberta) {
                chamarIndicacao('clique', { codigo, visitante: idDoVisitante() });
            }
        });
        return () => { cancelado = true; };
    }, [codigo]);

    if (carregando) return <Carregando />;

    if (!dados?.ok) {
        return (
            <Aviso loja={dados?.loja} titulo="Link não encontrado"
                texto={dados?.mensagem || 'Confira se o link está completo, do jeito que você recebeu.'} />
        );
    }

    const { campanha, loja, convidante } = dados;
    const bloqueio = mensagemSituacao(campanha);
    if (!campanha?.aberta || bloqueio) {
        return <Aviso loja={loja} titulo={campanha?.nome || 'Campanha de indicação'} texto={bloqueio} />;
    }

    const cidades = Array.isArray(campanha.cidades) ? campanha.cidades.filter(Boolean) : [];

    const enviar = async (e) => {
        e.preventDefault();
        if (enviandoRef.current) return;
        setErro('');
        if (nome.trim().length < 2) return setErro('Escreva seu nome.');
        if (!whatsappValido(whatsapp)) return setErro('Confira o WhatsApp: DDD e número, ex. (15) 99999-0000.');
        if (!cidade.trim()) return setErro('Informe sua cidade.');
        if (!consentimento) return setErro('Marque a autorização para continuar.');

        enviandoRef.current = true;
        setEnviando(true);
        const opcao = OPCOES_TROCA.find((o) => o.valor === troca);
        const r = await chamarIndicacao('cadastrar', {
            codigo,
            nome: nome.trim(),
            whatsapp,
            cidade: cidade.trim(),
            instagram: instagram.trim(),
            quer_trocar_carro: opcao ? opcao.envio : null,
            consentimento,
            site,
        });
        enviandoRef.current = false;
        setEnviando(false);
        if (!r?.ok) return setErro(r?.mensagem || 'Não deu certo agora. Tente de novo.');
        setResultado(r);
    };

    // ── Depois do cadastro: confirmar pelo WhatsApp ──────────────────────────
    if (resultado) {
        return (
            <Moldura loja={loja}>
                <div className="ind-sucesso">
                    <CheckCircle2 size={34} aria-hidden="true" />
                    <h1>Falta só um passo</h1>
                    <p>
                        Sua indicação <strong>só vale depois que você mandar a mensagem</strong> pelo
                        WhatsApp. Envie do <strong>mesmo número</strong> que você informou aqui.
                    </p>
                </div>
                <a className="ind-botao ind-botao-whats" href={resultado.wa_link}
                    target="_blank" rel="noopener noreferrer">
                    <MessageCircle size={20} aria-hidden="true" /> Confirmar no WhatsApp
                </a>
                <p className="ind-mudo ind-pequeno ind-centro">
                    A mensagem já vem pronta com o código {resultado.codigo_confirmacao}. É só tocar em enviar.
                </p>
                <ConviteInstagram instagram={campanha.instagram} />
            </Moldura>
        );
    }

    // ── Formulário ──────────────────────────────────────────────────────────
    return (
        <Moldura loja={loja}>
            <div className="ind-cabeca">
                <p className="ind-chapeu">{campanha.nome}</p>
                <h1>{convidante ? `${convidante} te convidou` : 'Você foi convidado'}</h1>
                <p className="ind-mudo">Preencha seus dados e confirme pelo WhatsApp. Leva menos de um minuto.</p>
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

                <label className="ind-campo">
                    <span>Cidade</span>
                    {cidades.length > 0 ? (
                        <select value={cidade} onChange={(e) => setCidade(e.target.value)}>
                            <option value="">Escolha</option>
                            {cidades.map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                    ) : (
                        <input type="text" autoComplete="address-level2" value={cidade} maxLength={80}
                            onChange={(e) => setCidade(e.target.value)} />
                    )}
                </label>

                <label className="ind-campo">
                    <span>@ do Instagram <em>(opcional)</em></span>
                    <input type="text" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                        placeholder="@seuperfil" value={instagram} maxLength={60}
                        onChange={(e) => setInstagram(e.target.value)} />
                </label>

                <fieldset className="ind-campo ind-opcoes">
                    <legend>Pensa em trocar de carro?</legend>
                    <div className="ind-opcoes-linha">
                        {OPCOES_TROCA.map((o) => (
                            <label key={o.valor} className={`ind-opcao${troca === o.valor ? ' ind-opcao-on' : ''}`}>
                                <input type="radio" name="troca" value={o.valor}
                                    checked={troca === o.valor} onChange={() => setTroca(o.valor)} />
                                {o.rotulo}
                            </label>
                        ))}
                    </div>
                </fieldset>

                <Armadilha valor={site} aoMudar={setSite} />
                <Consentimento marcado={consentimento} aoMudar={setConsentimento} loja={loja} />

                <Erro>{erro}</Erro>

                <button type="submit" className="ind-botao" disabled={!consentimento || enviando}>
                    {enviando ? <><Loader2 className="ind-gira" size={18} aria-hidden="true" /> Enviando…</> : 'Continuar'}
                </button>
            </form>
        </Moldura>
    );
}
