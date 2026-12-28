import { useEffect, useRef, useState } from 'react';

// Gráficos do Início, desenhados em SVG na medida real do cartão.
//
// O que mudou em relação aos antigos, e por quê:
//   * O SVG era esticado para caber (preserveAspectRatio="none"), o que
//     deformava a linha e impedia qualquer texto dentro dele. Aqui a largura é
//     medida e o desenho é feito em pixels de verdade.
//   * Não havia eixo: dava para ver a forma, não o valor. Agora há escala com
//     números redondos e linhas de grade discretas.
//   * As cores vêm de variáveis (.grafico, em App.css), com um tom próprio
//     para o tema escuro, e os textos usam sempre a cor de texto — a cor da
//     série fica só no traço.

const useLargura = () => {
  const ref = useRef(null);
  const [largura, setLargura] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const obs = new ResizeObserver(([e]) => setLargura(Math.round(e.contentRect.width)));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  return [ref, largura];
};

// Marcas do eixo em números redondos (1, 2, 5 × 10ⁿ). `inteiro` impede passo
// quebrado em contagens: não existe meio lead.
const escalaRedonda = (maximo, { marcas = 4, inteiro = false } = {}) => {
  const alvo = Math.max(maximo, inteiro ? marcas : 1);
  const bruto = alvo / marcas;
  const pot = 10 ** Math.floor(Math.log10(bruto));
  let passo = [1, 2, 5, 10].map((m) => m * pot).find((p) => p >= bruto) ?? 10 * pot;
  if (inteiro) passo = Math.max(1, Math.round(passo));
  const topo = Math.ceil(alvo / passo) * passo;
  const lista = [];
  for (let v = 0; v <= topo + passo / 2; v += passo) lista.push(v);
  return { topo, lista };
};

const compacto = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });

// Tabela para leitor de tela: o mesmo dado do gráfico, sem depender do desenho.
const soLeitor = {
  position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
  overflow: 'hidden', clip: 'rect(0,0,0,0)', whiteSpace: 'nowrap', border: 0,
};

// ─── Linha no tempo ──────────────────────────────────────────────────────────
//
// `pontos`: [{ rotulo, titulo, valor }] — `rotulo` vai no eixo (curto), `titulo`
// no balão (por extenso). Uma série só: quem diz o que é plotado é o título do
// cartão, então não há legenda.
//
// `colunas` troca a linha por colunas. É o certo para valores que acontecem em
// dias soltos (vendas): a linha ligaria um dia de venda ao zero do dia
// seguinte e desenharia um serrote que sugere queda onde só houve um dia sem
// venda.
//
// Dois gráficos empilhados podem dividir o mesmo dia em foco: `foco` diz qual é
// e `aoFocar` avisa quando muda. `semDias` tira os rótulos do de cima.
export const GraficoDeLinha = ({
  pontos, cor = 'var(--serie-1)', formatar = (v) => v.toLocaleString('pt-BR'),
  formatarEixo, inteiro = false, colunas = false, nome = 'Valor', vazio = 'Sem registros no período.',
  altura: H = 208, semDias = false, passo = 'dia', foco: focoDeFora, aoFocar,
}) => {
  const [ref, W] = useLargura();
  const [focoProprio, setFocoProprio] = useState(null);
  const sobre = aoFocar ? focoDeFora : focoProprio;
  const setSobre = aoFocar ?? setFocoProprio;
  const m = { cima: 12, direita: 14, baixo: semDias ? 8 : 26, esquerda: 46 };
  const eixo = formatarEixo ?? ((v) => (v >= 10000 ? compacto.format(v) : v.toLocaleString('pt-BR')));

  const tudoZero = pontos.every((p) => !p.valor);
  const { topo, lista } = escalaRedonda(Math.max(...pontos.map((p) => p.valor), 0), { inteiro });
  const larguraUtil = Math.max(W - m.esquerda - m.direita, 1);
  const alturaUtil = H - m.cima - m.baixo;
  const faixa = larguraUtil / pontos.length;
  const x = (i) => (colunas
    ? m.esquerda + (i + 0.5) * faixa
    : m.esquerda + (pontos.length === 1 ? larguraUtil / 2 : (i / (pontos.length - 1)) * larguraUtil));
  const y = (v) => m.cima + alturaUtil - (v / topo) * alturaUtil;

  const linha = pontos.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.valor).toFixed(1)}`).join(' ');
  const base = y(0);
  const area = `${linha} L${x(pontos.length - 1).toFixed(1)},${base} L${x(0).toFixed(1)},${base} Z`;

  // Coluna: no máximo 24px, com 2px de respiro entre vizinhas; topo
  // arredondado e pé reto, apoiado na linha de base.
  const larguraColuna = Math.max(Math.min(24, faixa - 2), 1);
  const coluna = (i, v) => {
    const topoY = y(v);
    const r = Math.min(4, larguraColuna / 2, base - topoY);
    const x0 = x(i) - larguraColuna / 2;
    const x1 = x0 + larguraColuna;
    return `M${x0},${base} V${topoY + r} Q${x0},${topoY} ${x0 + r},${topoY} H${x1 - r} Q${x1},${topoY} ${x1},${topoY + r} V${base} Z`;
  };

  // Rótulos do eixo X: todos quando cabem; senão um a cada N, contando a
  // partir do último, que é o que a pessoa mais quer ler ("Hoje").
  const cabem = Math.max(Math.floor(larguraUtil / 52), 2);
  const cada = Math.ceil(pontos.length / cabem);
  const mostra = (i) => (pontos.length - 1 - i) % cada === 0;

  const aoMover = (e) => {
    const caixa = e.currentTarget.getBoundingClientRect();
    const px = e.clientX - caixa.left - m.esquerda;
    const i = colunas
      ? Math.floor(px / faixa)
      : pontos.length === 1 ? 0 : Math.round((px / larguraUtil) * (pontos.length - 1));
    setSobre(Math.min(Math.max(i, 0), pontos.length - 1));
  };

  const ultimo = pontos.length - 1;
  const foco = sobre ?? ultimo;

  return (
    <div ref={ref} className="grafico" style={{ position: 'relative' }}>
      {W > 0 && tudoZero && (
        <div style={{ height: H, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
          {vazio}
        </div>
      )}

      {W > 0 && !tudoZero && (
        <svg width={W} height={H} role="img" aria-label={`${nome} por ${passo}`}
          style={{ display: 'block', touchAction: 'pan-y' }}
          onPointerMove={aoMover} onPointerDown={aoMover} onPointerLeave={() => setSobre(null)}>
          {lista.map((v) => (
            <g key={v}>
              <line x1={m.esquerda} x2={W - m.direita} y1={y(v)} y2={y(v)}
                stroke={v === 0 ? 'var(--grafico-eixo)' : 'var(--grafico-grade)'} strokeWidth="1" />
              <text x={m.esquerda - 8} y={y(v)} dy="0.32em" textAnchor="end" className="grafico-marca">
                {eixo(v)}
              </text>
            </g>
          ))}

          {!semDias && pontos.map((p, i) => mostra(i) && (
            <text key={i} x={x(i)} y={H - 8} className="grafico-marca"
              textAnchor={colunas ? 'middle' : i === 0 ? 'start' : i === ultimo ? 'end' : 'middle'}
              style={i === foco && sobre != null ? { fill: 'var(--text-primary)', fontWeight: 600 } : undefined}>
              {p.rotulo}
            </text>
          ))}

          {colunas && pontos.map((p, i) => p.valor > 0 && (
            <path key={i} d={coluna(i, p.valor)} fill={cor}
              opacity={sobre == null || sobre === i ? 1 : 0.4} />
          ))}

          {!colunas && (
            <>
              <path d={area} fill={cor} opacity="0.1" />
              <path d={linha} fill="none" stroke={cor} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
              {sobre != null && (
                <line x1={x(sobre)} x2={x(sobre)} y1={m.cima} y2={base} stroke="var(--grafico-eixo)" strokeWidth="1" />
              )}
              {/* O ponto do dia em foco: o último, até o mouse escolher outro. */}
              <circle cx={x(foco)} cy={y(pontos[foco].valor)} r="5" fill={cor}
                stroke="var(--card-bg)" strokeWidth="2" />
            </>
          )}
        </svg>
      )}

      {W > 0 && !tudoZero && sobre != null && (
        <div className="grafico-balao" style={{
          // Vira para o outro lado perto da borda direita, para não sair do cartão.
          left: x(sobre) > W - 150 ? undefined : x(sobre) + 12,
          right: x(sobre) > W - 150 ? W - x(sobre) + 12 : undefined,
          top: Math.max(y(pontos[sobre].valor) - 22, 0),
        }}>
          <div className="grafico-balao-titulo">{pontos[sobre].titulo ?? pontos[sobre].rotulo}</div>
          <div className="grafico-balao-valor">
            <span className="grafico-chave" style={{ background: cor }} />
            {formatar(pontos[sobre].valor)}
          </div>
        </div>
      )}

      <table style={soLeitor}>
        <caption>{nome} por {passo}</caption>
        <thead><tr><th>{passo === 'dia' ? 'Dia' : 'Semana'}</th><th>{nome}</th></tr></thead>
        <tbody>
          {pontos.map((p, i) => (
            <tr key={i}><td>{p.titulo ?? p.rotulo}</td><td>{formatar(p.valor)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

// ─── Funil em barras horizontais ─────────────────────────────────────────────
//
// As etapas têm ordem natural (novo → vendido), então ficam nessa ordem e numa
// cor só: barras na mesma linha de base comparam melhor do que colunas de seis
// cores. `apagado` marca o que está fora do caminho da venda (perdidos).
export const BarrasDoFunil = ({ itens, total }) => {
  const [sobre, setSobre] = useState(null);
  const maior = Math.max(...itens.map((i) => i.valor), 1);

  return (
    <div className="grafico" role="list" aria-label="Leads por etapa do funil">
      {itens.map((item, i) => {
        const fatia = total ? Math.round((100 * item.valor) / total) : 0;
        return (
          <div key={item.chave} role="listitem" className="funil-linha"
            style={{ opacity: sobre == null || sobre === i ? 1 : 0.45 }}
            onPointerEnter={() => setSobre(i)} onPointerLeave={() => setSobre(null)}>
            <span className="funil-nome">{item.nome}</span>
            <span className="funil-trilho">
              {item.valor > 0 && (
                <span className="funil-barra" style={{
                  width: `max(${(100 * item.valor) / maior}%, 3px)`,
                  background: item.apagado ? 'var(--grafico-apagado)' : 'var(--serie-1)',
                }} />
              )}
            </span>
            <span className="funil-valor">
              {item.valor.toLocaleString('pt-BR')}
              <span className="funil-fatia">{fatia}%</span>
            </span>
          </div>
        );
      })}
    </div>
  );
};
