// Conferência de seguidores do Instagram.
//
// A loja baixa os dados na Central de Contas (Seguidores e seguindo, "desde o
// início", formato JSON) e envia o ZIP inteiro ou os arquivos followers_*.json.
// A leitura é toda no navegador; ao banco vai só a lista de @.
//
// SEGUIR NÃO DÁ PONTO: a Meta proíbe oferecer algo de valor em troca de
// seguidor. Isto é só métrica interna.
import { useEffect, useState } from 'react';
import { Upload, Info } from 'lucide-react';
import { useAppContext } from '../../context/AppContext.jsx';
import { supabase } from '../../lib/supabase.js';
import { contarSituacaoFollow, ehArquivoDeSeguidores, extrairSeguidores } from '../../lib/indicacao.js';
import { lerZip, inflarNoNavegador } from '../../lib/zip.js';
import { SITUACAO_FOLLOW, fmtDataHora } from './comum.js';
import { Numero } from './componentes.jsx';

/** Lê os arquivos escolhidos (ZIP ou JSON) e devolve os @ únicos. */
async function lerArquivos(arquivos) {
    const textos = [];
    for (const arq of arquivos) {
        const nome = arq.name.toLowerCase();
        if (nome.endsWith('.zip')) {
            const dentro = await lerZip(await arq.arrayBuffer(), inflarNoNavegador, ehArquivoDeSeguidores);
            for (const d of dentro) textos.push({ nome: d.nome, texto: new TextDecoder('utf-8').decode(d.dados) });
        } else if (ehArquivoDeSeguidores(arq.name)) {
            textos.push({ nome: arq.name, texto: await arq.text() });
        }
        // following.json e qualquer outro arquivo: ignorados de propósito.
    }
    if (!textos.length) {
        throw new Error('Não achei nenhum arquivo followers_*.json. Envie o ZIP da Central de Contas ou os arquivos followers_1.json, followers_2.json…');
    }
    const todos = new Set();
    let descartados = 0;
    for (const t of textos) {
        const r = extrairSeguidores(t.texto);
        r.usuarios.forEach((u) => todos.add(u));
        descartados += r.descartados;
    }
    return { usuarios: [...todos], arquivos: textos.length, descartados };
}

const Seguidores = ({ campanha, indicacoes, onImportou }) => {
    const { addToast } = useAppContext();
    const [importacoes, setImportacoes] = useState(null);
    const [lendo, setLendo] = useState(false);
    const [previa, setPrevia] = useState(null);   // { usuarios, arquivos, descartados }
    const [erro, setErro] = useState('');
    const [recarga, setRecarga] = useState(0);

    useEffect(() => {
        let cancelado = false;
        (async () => {
            const { data, error } = await supabase.from('indicacao_seguidores_importacoes')
                .select('id, total, arquivos, eh_base, criado_em')
                .eq('campanha_id', campanha.id).order('criado_em', { ascending: false });
            if (cancelado) return;
            if (error) { console.error('[Indicacoes] importacoes:', error.message); setImportacoes([]); return; }
            setImportacoes(data ?? []);
        })();
        return () => { cancelado = true; };
    }, [campanha.id, recarga]);

    const escolher = async (e) => {
        const arquivos = [...(e.target.files ?? [])];
        e.target.value = '';
        if (!arquivos.length) return;
        setErro('');
        setPrevia(null);
        setLendo(true);
        try {
            const r = await lerArquivos(arquivos);
            if (!r.usuarios.length) throw new Error('Os arquivos não têm nenhum seguidor. Nada foi importado — a importação anterior continua valendo.');
            setPrevia(r);
        } catch (err) {
            setErro(err instanceof Error ? err.message : String(err));
        } finally {
            setLendo(false);
        }
    };

    const importar = async () => {
        setLendo(true);
        const { data, error } = await supabase.rpc('indicacao_importar_seguidores', {
            p_campanha_id: campanha.id, p_usuarios: previa.usuarios, p_arquivos: previa.arquivos,
        });
        setLendo(false);
        if (error) { setErro(error.message); return; }
        addToast(`${data?.total ?? previa.usuarios.length} seguidores importados${data?.eh_base ? ' como lista base' : ''}.`, 'success');
        setPrevia(null);
        setRecarga((n) => n + 1);
        onImportou();
    };

    const contagem = contarSituacaoFollow(indicacoes);
    const ultima = importacoes?.[0];
    const base = importacoes?.find((i) => i.eh_base);
    const antesDoInicio = !campanha.inicio || new Date(campanha.inicio) > new Date();

    return (
        <div>
            <p style={{ fontSize: '0.84rem', color: '#92400e', background: '#fffbeb', border: '1px solid #fde68a',
                        borderRadius: 10, padding: '10px 14px', marginTop: 0 }}>
                <strong>Seguir não dá ponto</strong> e não é condição para participar. A Meta proíbe oferecer algo em troca de
                seguidores. Isto aqui é só para a loja saber quantos indicados passaram a seguir.
            </p>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: '1rem' }}>
                {Object.entries(SITUACAO_FOLLOW).map(([k, rotulo]) => (
                    <Numero key={k} rotulo={rotulo} valor={contagem[k] ?? 0} cor={k === 'seguiu' ? '#059669' : undefined} />
                ))}
            </div>

            <div className="card" style={{ padding: 16 }}>
                <h3 style={{ marginTop: 0, fontSize: '1rem' }}>Importar seguidores</h3>
                <ol style={{ margin: '0 0 12px', paddingLeft: 18, fontSize: '0.88rem', lineHeight: 1.6 }}>
                    <li>No Instagram da loja: Central de Contas → Suas informações e permissões → Baixar suas informações.</li>
                    <li>Escolha só <strong>Seguidores e seguindo</strong>, período <strong>desde o início</strong>, formato <strong>JSON</strong>.</li>
                    <li>Quando a Meta mandar o arquivo, envie o <strong>ZIP inteiro</strong> aqui (ou os arquivos followers_1.json, followers_2.json…).</li>
                </ol>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', display: 'flex', gap: 6 }}>
                    <Info size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>
                        A <strong>primeira importação feita antes do início</strong> da campanha vira a lista base: quem já estava nela
                        aparece como "Já seguia". Sem lista base não dá para separar quem já seguia de quem seguiu depois.
                        O formato do arquivo da Meta precisa ser conferido com um arquivo real da loja na primeira vez.
                    </span>
                </p>
                {antesDoInicio && !base && (
                    <p style={{ fontSize: '0.84rem', color: '#0369a1' }}>A campanha ainda não começou: importe agora para criar a lista base.</p>
                )}

                <label className="btn-secondary" style={{ display: 'inline-flex', gap: 6, alignItems: 'center', cursor: lendo ? 'wait' : 'pointer' }}>
                    <Upload size={16} /> {lendo ? 'Lendo…' : 'Escolher ZIP ou arquivos'}
                    <input type="file" accept=".zip,.json,application/zip,application/json" multiple hidden
                        disabled={lendo || campanha.status === 'apurada'} onChange={escolher} />
                </label>

                {erro && <p style={{ color: '#dc2626', marginBottom: 0 }}>{erro}</p>}

                {previa && (
                    <div style={{ marginTop: 12, padding: 12, borderRadius: 8, background: 'var(--bg-card)' }}>
                        <p style={{ margin: '0 0 8px' }}>
                            Encontrei <strong>{previa.usuarios.length}</strong> seguidores em {previa.arquivos} arquivo(s)
                            {previa.descartados > 0 && ` (${previa.descartados} itens sem @ reconhecível foram ignorados)`}.
                        </p>
                        <button className="btn-primary" onClick={importar} disabled={lendo}>Importar</button>
                        <button className="btn-text" onClick={() => setPrevia(null)} style={{ marginLeft: 8 }}>Cancelar</button>
                    </div>
                )}

                <div style={{ marginTop: 14, fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                    {importacoes === null ? 'Carregando…' : ultima ? (
                        <>
                            Última importação: <strong>{fmtDataHora(ultima.criado_em)}</strong>, {ultima.total} seguidores.
                            {' '}{base ? `Lista base de ${fmtDataHora(base.criado_em)} (${base.total}).` : 'Sem lista base.'}
                        </>
                    ) : 'Nenhuma importação ainda.'}
                </div>
            </div>
        </div>
    );
};

export default Seguidores;
