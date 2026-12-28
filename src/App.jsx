import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { Routes, Route, Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, CarFront, Users, Calendar, Settings,
  Bell, LogOut, Loader2, MessageCircle, Bot,
  Sun, Moon, Megaphone, Menu, LifeBuoy, Lock, Wallet, CreditCard, AlertCircle,
  ChevronDown, PanelLeftClose, PanelLeftOpen,
} from 'lucide-react';
import './App.css';
import PortaoFinanceiro, { AvisoFinanceiroAberto } from './views/PortaoFinanceiro.jsx';

import { AppProvider, useAppContext } from './context/AppContext.jsx';
import { precisaDesafio } from './lib/doisFatores.js';
import { estadoDaConta, rotaLiberadaNoBloqueio } from './lib/bloqueio.js';

const Dashboard    = lazy(() => import('./views/Dashboard.jsx'));
const AdminPanel   = lazy(() => import('./views/AdminPanel.jsx'));
const PlanosPublico = lazy(() => import('./views/PlanosPublico.jsx'));
const Inventory    = lazy(() => import('./views/Inventory.jsx'));
const Leads        = lazy(() => import('./views/Leads.jsx'));
const Agenda       = lazy(() => import('./views/Agenda.jsx'));
const SoldCars     = lazy(() => import('./views/SoldCars.jsx'));
const SettingsView = lazy(() => import('./views/Settings.jsx'));
const Login        = lazy(() => import('./views/Login.jsx'));
const DesafioMFA   = lazy(() => import('./views/DesafioMFA.jsx'));
const NovaSenha    = lazy(() => import('./views/NovaSenha.jsx'));
const EscolherPlano = lazy(() => import('./views/EscolherPlano.jsx'));
const Conversations = lazy(() => import('./views/Conversations.tsx'));
const BotSettings  = lazy(() => import('./views/BotSettings.jsx'));
const WaitingList  = lazy(() => import('./views/WaitingList.jsx'));
const Financiamento = lazy(() => import('./views/Financiamento.jsx'));
const Templates    = lazy(() => import('./views/Templates.jsx'));
const Campaigns    = lazy(() => import('./views/Campaigns.jsx'));
const CampaignDetails = lazy(() => import('./views/CampaignDetails.jsx'));
const Indicacoes   = lazy(() => import('./views/Indicacoes.jsx'));
// Páginas públicas da campanha de indicação (sem login). Ver IndicacaoPublica.jsx.
const IndicacaoPublica = lazy(() => import('./views/publico/IndicacaoPublica.jsx'));
const Financeiro   = lazy(() => import('./views/Financeiro.jsx'));
const Anuncios     = lazy(() => import('./views/Anuncios.jsx'));
const Plano        = lazy(() => import('./views/Plano.jsx'));
// Componentes inteiros que viviam dentro da rolagem de Configuracoes e agora
// sao montados na aba a que pertencem.
const VitrineWhatsApp = lazy(() => import('./views/VitrineWhatsApp.jsx'));
const OutrosContratos = lazy(() => import('./views/OutrosContratos.jsx'));
const NotaFiscal      = lazy(() => import('./views/NotaFiscal.jsx'));
const DoisFatores     = lazy(() => import('./views/DoisFatores.jsx'));
const ResultadosAssistente = lazy(() => import('./views/ResultadosAssistente.jsx'));
const VendasDoAssistente   = lazy(() => import('./views/VendasDoAssistente.jsx'));
const TempoResposta        = lazy(() => import('./views/TempoResposta.jsx'));
// Pergunta, uma semana antes, se a loja abre no feriado. Lazy: o calendário
// só baixa depois que a tela já abriu.
const AvisoFeriado         = lazy(() => import('./views/AvisoFeriado.jsx'));
const AvisoCanal           = lazy(() => import('./views/AvisoCanal.jsx'));
// Rota de RETORNO do Instagram: o navegador sai do CRM, autoriza no
// instagram.com e volta aqui com o `code`. Precisa ser rota de verdade porque a
// URI é registrada no painel da Meta e conferida por ela a cada conexão.
const RetornoInstagram = lazy(() =>
  import('./views/ConectarInstagram.jsx').then((m) => ({ default: m.RetornoInstagram })));

// ─── Sidebar ─────────────────────────────────────────────────────────────────

// Telas do mesmo assunto ficam num item só da barra lateral.
// `path` é pra onde o item leva; `tabs` (quando existe) são os SUBITENS que
// abrem embaixo dele, na própria barra. Já foram abas no topo da página, mas
// ali só via as opções quem já tinha entrado no grupo.
const NAV_ITEMS = [
  // `cobre`: páginas que abrem a partir do Início e mantêm o item aceso.
  { name: 'Início',    icon: <LayoutDashboard size={18} />, path: '/', cobre: ['/', '/tempo-de-resposta'] },
  {
    name: 'Veículos',  icon: <CarFront size={18} />,        path: '/estoque',
    tabs: [
      { name: 'Estoque',  path: '/estoque' },
      { name: 'Vendidos', path: '/vendidos' },
    ],
  },
  {
    name: 'Clientes',  icon: <Users size={18} />,           path: '/leads',
    tabs: [
      { name: 'Leads',           path: '/leads' },
      { name: 'Lista de Espera', path: '/lista-de-espera' },
      { name: 'Financiamento',   path: '/financiamento' },
    ],
  },
  { name: 'Financeiro', icon: <Wallet size={18} />,         path: '/financeiro' },
  { name: 'Agenda',    icon: <Calendar size={18} />,        path: '/agenda' },
  {
    name: 'Conversas', icon: <MessageCircle size={18} />,   path: '/conversas' },
  {
    name: 'Marketing', icon: <Megaphone size={18} />,       path: '/campanhas',
    tabs: [
      { name: 'Disparos em massa', path: '/campanhas' },
      { name: 'Indicações', path: '/indicacoes' },
      { name: 'Templates', path: '/templates' },
      { name: 'Anúncios',  path: '/anuncios' },
    ],
  },
  // Tudo do assistente num lugar só.
  //
  // Antes isto estava partido entre três telas sem relação aparente: as
  // instruções e o FAQ aqui; como o bot responde, a equipe e os canais
  // enterrados na rolagem de Configurações; e os resultados pendurados no
  // Início, entre os números de venda. O lojista que queria mexer no bot
  // tinha de saber de cor em qual das três olhar.
  {
    name: 'Assistente',  icon: <Bot size={18} />,        path: '/assistente',
    tabs: [
      { name: 'Comportamento', path: '/assistente' },
      { name: 'Conhecimento',  path: '/assistente/conhecimento' },
      { name: 'Canais',        path: '/assistente/canais' },
      { name: 'Resultados',    path: '/assistente/resultados' },
    ],
  },
  // Plano fica FORA de Configurações de propósito. Enterrado no fim de uma
  // rolagem de 16 seções, o estado da assinatura era a última coisa que o
  // lojista achava — e é a primeira que ele procura quando o bot para.
  { name: 'Plano',         icon: <CreditCard size={18} />, path: '/plano' },
  {
    name: 'Configurações', icon: <Settings size={18} />,   path: '/configuracoes',
    tabs: [
      { name: 'Loja',       path: '/configuracoes' },
      { name: 'Documentos', path: '/configuracoes/documentos' },
      { name: 'Conta',      path: '/configuracoes/conta' },
    ],
  },
];

// Todos os caminhos que um item cobre (o próprio + os das abas).
const itemPaths = (item) => item.cobre ?? (item.tabs ? item.tabs.map((t) => t.path) : [item.path]);

// Casa um caminho com um subitem. Exato, ou prefixo seguido de barra.
//
// `startsWith` cru não serve porque os caminhos são ANINHADOS: com
// `/assistente` e `/assistente/canais` no mesmo grupo, estar em canais
// acenderia os dois. Prefixo com barra separa as duas coisas, e `/campanhas`
// continua aceso em `/campanhas/123`, que é o motivo de não ser só igualdade.
const casaAba = (pathname, base) =>
  pathname === base || pathname.startsWith(base + '/');

// O subitem aberto: o mais longo entre os que casam. `/assistente` casa com
// tudo que começa por ele; o certo é sempre o mais específico.
const subitemAtivo = (item, pathname) =>
  item.tabs
    .filter((t) => casaAba(pathname, t.path))
    .sort((a, b) => b.path.length - a.path.length)[0]?.path;

const Sidebar = ({ aberta = false, onFechar = () => {}, recolhida = false, onAlternar = () => {} }) => {
  const location = useLocation();
  const { logout, matchedCount, company, profile, tranca } = useAppContext();

  const [isDark, setIsDark] = useState(
    () => document.documentElement.classList.contains('dark'),
  );

  const toggleTheme = () => {
    const next = !isDark;
    setIsDark(next);
    document.documentElement.classList.toggle('dark', next);
    localStorage.setItem('amply-theme', next ? 'dark' : 'light');
  };

  // O suporte abre o WhatsApp com a loja JA identificada na mensagem. Sem isso
  // chega um numero desconhecido e a primeira troca serve so pra descobrir quem
  // esta falando — com varias lojas no mesmo sistema, isso custa caro.
  const nomeDaLoja = profile?.company_name || company?.name || '';
  const suporteHref = `https://wa.me/5515988372081?text=${encodeURIComponent(
    nomeDaLoja
      ? `Olá! Sou da ${nomeDaLoja} e preciso de ajuda com o Amply.`
      : 'Olá! Preciso de ajuda com o Amply.',
  )}`;

  // Item de grupo fica aceso quando QUALQUER uma das suas abas está aberta.
  const isActive = (item) =>
    itemPaths(item).some((p) =>
      p === '/' ? location.pathname === '/' : location.pathname.startsWith(p),
    );

  return (
    <aside className={`sidebar${aberta ? ' aberta' : ''}`}>
      {/* Logo */}
      <Link to="/" className="sidebar-logo-link">
        <img src="/logo.png" className="sidebar-logo-img" alt="" />
        <span className="sidebar-label sidebar-brand-label">Amply</span>
      </Link>

      {/* Navigation */}
      <nav className="sidebar-nav" data-tour="menu">
        <ul>
          {NAV_ITEMS.map((item) => {
            // O aviso da lista de espera agora vive no grupo que a contém.
            const showBadge = itemPaths(item).includes('/lista-de-espera') && matchedCount > 0;
            // O grupo aberto é sempre o da tela atual: clicar no item leva à
            // primeira tela dele, então não existe clique que só abre a lista.
            const aberto = Boolean(item.tabs) && isActive(item);
            const sub = aberto ? subitemAtivo(item, location.pathname) : null;
            const comCadeado = item.path === '/financeiro' && tranca.temSenha && tranca.trancado;
            return (
              <li key={item.name}>
                <Link
                  to={item.path}
                  className={`sidebar-nav-item${isActive(item) ? ' active' : ''}${aberto ? ' aberto' : ''}`}
                  onClick={onFechar}
                  data-tooltip={item.name}
                  data-tour={item.path}
                >
                  <span className="sidebar-nav-icon" style={{ position: 'relative' }}>
                    {comCadeado ? <Lock size={18} /> : item.icon}
                    {showBadge && (
                      <span style={{
                        position: 'absolute', top: -6, right: -8,
                        minWidth: 16, height: 16, padding: '0 4px',
                        borderRadius: 8, background: '#f59e0b', color: '#fff',
                        fontSize: '0.62rem', fontWeight: 700,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        lineHeight: 1,
                      }}>
                        {matchedCount}
                      </span>
                    )}
                  </span>
                  <span className="sidebar-label">{item.name}</span>
                  {item.tabs && <ChevronDown size={14} className="sidebar-seta" />}
                </Link>
                {aberto && (
                  <ul className="sidebar-sub">
                    {item.tabs.map((t) => (
                      <li key={t.path}>
                        <Link
                          to={t.path}
                          className={`sidebar-sub-item${t.path === sub ? ' active' : ''}`}
                          onClick={onFechar}
                        >
                          {t.name}
                          {t.path === '/lista-de-espera' && matchedCount > 0 && (
                            <span className="sidebar-sub-aviso">{matchedCount}</span>
                          )}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Footer */}
      <div className="sidebar-footer">
        <AvisoFinanceiroAberto />
        <a
          className="sidebar-footer-btn suporte-btn"
          href={suporteHref}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onFechar}
          data-tooltip="Suporte no WhatsApp"
          data-tour="suporte"
        >
          <span className="sidebar-nav-icon"><LifeBuoy size={17} /></span>
          <span className="sidebar-label">Suporte</span>
        </a>
        <button
          className="sidebar-footer-btn"
          onClick={toggleTheme}
          data-tooltip={isDark ? 'Modo Claro' : 'Modo Escuro'}
        >
          <span className="sidebar-nav-icon">
            {isDark ? <Sun size={17} /> : <Moon size={17} />}
          </span>
          <span className="sidebar-label">{isDark ? 'Modo Claro' : 'Modo Escuro'}</span>
        </button>
        <button
          className="sidebar-footer-btn recolher-btn"
          onClick={onAlternar}
          data-tooltip={recolhida ? 'Manter menu aberto' : 'Recolher menu'}
        >
          <span className="sidebar-nav-icon">
            {recolhida ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
          </span>
          <span className="sidebar-label">{recolhida ? 'Manter menu aberto' : 'Recolher menu'}</span>
        </button>
        <button
          type="button"
          className="sidebar-footer-btn logout-btn"
          onClick={(e) => { e.preventDefault(); logout(); }}
          data-tooltip="Sair"
        >
          <span className="sidebar-nav-icon"><LogOut size={17} /></span>
          <span className="sidebar-label">Sair</span>
        </button>
      </div>
    </aside>
  );
};

// ─── Header ──────────────────────────────────────────────────────────────────

const Header = ({ onAbrirMenu = () => {} }) => {
  const { company, profile } = useAppContext();
  const navigate = useNavigate();

  const displayName = profile?.company_name || company?.name || 'Minha Empresa';

  const getInitials = (name) => {
    if (!name) return 'ME';
    return name.trim().split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  };

  return (
    <header className="main-header">
      {/* So aparece no mobile (CSS): no desktop a barra lateral esta sempre visivel. */}
      <button className="menu-toggle" onClick={onAbrirMenu} aria-label="Abrir menu">
        <Menu size={20} />
      </button>
      <div className="header-actions">
        <button className="icon-btn"><Bell size={18} /></button>
        <div
          className="user-profile"
          onClick={() => navigate('/configuracoes')}
          title="Configurações"
        >
          <div className="profile-img">{getInitials(displayName)}</div>
          <div className="profile-info">
            <p className="profile-name">{displayName}</p>
            <p className="profile-role">Administrador</p>
          </div>
        </div>
      </div>
    </header>
  );
};

// ─── Authenticated app ────────────────────────────────────────────────────────

const PageLoader = () => (
  <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 60 }}>
    <Loader2 size={24} style={{ color: 'var(--accent)', animation: 'spin 1s linear infinite' }} />
  </div>
);

// Cabeçalho de uma aba. Cada uma diz o que é, porque a barra lateral só
// mostra o nome do grupo — "Assistente" não explica se você está vendo o
// comportamento dele ou os canais onde ele atende.
const Cabecalho = ({ titulo, texto }) => (
  <header className="view-header">
    <h1>{titulo}</h1>
    <p>{texto}</p>
  </header>
);

const AbaComportamento = () => (
  <SettingsView
    grupos={['bot-funcionamento', 'bot-comportamento', 'bot-equipe']}
    cabecalho={<Cabecalho titulo="Comportamento do assistente"
      texto="Quando ele responde, o que ele faz na conversa e quando passa para a equipe." />}
  />
);

const AbaConhecimento = () => (
  <>
    {/* As instruções e o FAQ vêm primeiro: é o que o lojista mexe toda semana.
        A vitrine é configuração de uma vez. */}
    <BotSettings />
    <div className="view-content" style={{ paddingTop: 0 }}>
      <VitrineWhatsApp />
    </div>
  </>
);

const AbaCanais = () => (
  <SettingsView
    grupos={['canal-wa', 'canal-social', 'notificacoes']}
    cabecalho={<Cabecalho titulo="Canais do assistente"
      texto="Onde ele atende: WhatsApp, Instagram e Messenger — e os avisos automáticos." />}
  />
);

const AbaResultados = () => (
  <div className="view-content">
    <Cabecalho titulo="Resultados do assistente"
      texto="O que o atendimento automático produziu: conversas, visitas e vendas atribuídas." />
    <ResultadosAssistente />
    <VendasDoAssistente />
  </div>
);

const AbaLoja = () => (
  <SettingsView grupos={['empresa', 'horario', 'pagamento']} />
);

const AbaDocumentos = () => (
  <SettingsView
    grupos={['contrato']}
    cabecalho={<Cabecalho titulo="Documentos"
      texto="Contrato de venda, outros modelos e nota fiscal." />}
    extras={<><OutrosContratos /><NotaFiscal /></>}
  />
);

const AbaConta = () => (
  <SettingsView
    grupos={['conta']}
    cabecalho={<Cabecalho titulo="Sua conta"
      texto="Senha e verificação em duas etapas." />}
    extras={<DoisFatores />}
  />
);

// Aviso de conta suspensa. Sem isso o lojista veria o bot mudo sem explicacao e
// abriria chamado achando que quebrou.
// Quantos dias faltam do teste.
//
// Teste que acaba em silencio e teste perdido: a loja descobre no dia em que o
// bot para, e a ultima impressao do produto vira uma porta fechada. O aviso
// aparece todo dia, e aperta no fim — nos ultimos dois dias ele muda de cor,
// porque e quando a decisao realmente acontece.
const AvisoTeste = () => {
  const { companySettings } = useAppContext();
  const navigate = useNavigate();

  if (companySettings?.assinatura_status !== 'trial') return null;
  const fim = companySettings?.trial_termina_em ? new Date(companySettings.trial_termina_em) : null;
  if (!fim) return null;

  // Vencido e "ultimo dia" NAO sao o mesmo estado, e o `Math.max(0, ...)`
  // juntava os dois em "0 dias".
  //
  // Existe uma janela de ate 16 horas entre as duas coisas: a trava confere
  // `trial_termina_em` no minuto, e o cron que vira o `assinatura_status` so
  // roda as 6h. Quem vence as 14h de terca fica a tarde inteira e a noite com
  // o bot JA mudo, o CRM ainda aberto, e este aviso dizendo que o assistente
  // para de responder "depois disso" — no futuro, como se ainda funcionasse.
  //
  // Bot calado sem explicacao e o defeito mais caro deste produto: o lojista
  // nao abre chamado, ele conclui que nao funciona.
  const venceu = fim.getTime() <= Date.now();
  const dias = Math.max(0, Math.ceil((fim - Date.now()) / 864e5));
  const apertando = venceu || dias <= 2;

  return (
    <div style={{
      margin: '10px 20px 0', padding: '10px 14px', borderRadius: 10,
      display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap',
      fontSize: '0.85rem', lineHeight: 1.5,
      background: apertando ? '#fffbeb' : 'color-mix(in srgb, var(--accent) 8%, transparent)',
      border: `1px solid ${apertando ? '#fde68a' : 'color-mix(in srgb, var(--accent) 26%, transparent)'}`,
      color: apertando ? '#92400e' : 'var(--text-primary)',
    }}>
      <span>
        {venceu
          ? <><strong>Seu teste terminou.</strong> O assistente parou de responder — mas as
             mensagens dos seus clientes continuam chegando e ficam em Conversas, nada se perde.</>
          : dias === 0
            ? <><strong>Hoje é o último dia do teste.</strong> Depois disso o assistente para de responder.</>
            : <><strong>{dias} {dias === 1 ? 'dia' : 'dias'}</strong> de teste {dias === 1 ? 'restante' : 'restantes'}.</>}
      </span>
      <button type="button" className="btn-primary"
        style={{ fontSize: '0.8rem', padding: '4px 12px', marginLeft: 'auto' }}
        onClick={() => navigate('/plano')}>
        {venceu ? 'Assinar agora' : 'Escolher plano'}
      </button>
    </div>
  );
};

const AvisoSuspensao = () => {
  const { companySettings } = useAppContext();
  const navigate = useNavigate();

  // Duas causas diferentes param o atendimento, e o lojista precisa saber QUAL
  // — porque a saida de cada uma e outra. Suspensao se resolve falando com o
  // suporte; assinatura se resolve com um clique dele mesmo.
  const suspenso = companySettings?.suspenso === true;
  const assinatura = companySettings?.assinatura_status;
  const devendo = assinatura === 'atrasada' || assinatura === 'cancelada' || assinatura === 'sem_assinatura';

  if (!suspenso && !devendo) return null;

  const podeResolverSozinho = !suspenso && devendo;

  return (
    <div style={{
      margin: '10px 20px 0', padding: '10px 14px', borderRadius: 10,
      background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c',
      fontSize: '0.85rem', lineHeight: 1.5,
    }}>
      {suspenso ? (
        <>
          <strong>Conta suspensa.</strong> O atendimento automático está pausado. As mensagens
          dos seus clientes continuam chegando e ficam em Conversas — nada se perde. Fale com o
          suporte para reativar.
        </>
      ) : (
        <>
          <strong>
            {assinatura === 'atrasada' ? 'Pagamento pendente.' : 'Assinatura inativa.'}
          </strong>{' '}
          O atendimento automático está pausado. As mensagens dos seus clientes continuam
          chegando e ficam em Conversas — nada se perde.
        </>
      )}
      {podeResolverSozinho && (
        <button
          onClick={() => navigate('/plano')}
          style={{
            marginLeft: 8, background: 'none', border: 'none', padding: 0,
            color: '#b91c1c', fontWeight: 700, textDecoration: 'underline',
            cursor: 'pointer', fontSize: '0.85rem',
          }}>
          Regularizar agora
        </button>
      )}
    </div>
  );
};

// ─── Conta bloqueada ──────────────────────────────────────────────────────────
//
// Tranca o PRODUTO e devolve o DADO: o lojista não mexe em estoque, disparo,
// agenda nem configuração, mas continua lendo as Conversas. Quem está
// escrevendo pra ele agora não vira prejuízo de cobrança — e o sistema não
// contradiz o que ele mesmo promete no aviso ("nada se perde").
const TelaBloqueio = ({ motivo, diasVencido }) => {
  const navigate = useNavigate();
  const porFatura = motivo === 'fatura';

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      textAlign: 'center', padding: '3rem 1.5rem', minHeight: '60vh', gap: '1rem',
    }}>
      <div style={{
        width: 64, height: 64, borderRadius: '50%', background: '#fef2f2',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}>
        <CreditCard size={30} style={{ color: '#b91c1c' }} />
      </div>

      <h1 style={{ fontSize: '1.4rem', fontWeight: 700, margin: 0 }}>
        {porFatura ? 'Fatura em aberto' : 'Conta bloqueada'}
      </h1>

      <p style={{ maxWidth: 460, color: 'var(--text-secondary)', lineHeight: 1.6, margin: 0 }}>
        {porFatura ? (
          <>
            O pagamento está em aberto
            {typeof diasVencido === 'number' ? ` há ${diasVencido} dias` : ''}.
            {' '}Regularize a fatura para voltar a usar o sistema.
          </>
        ) : (
          // Suspensão manual cobre mais de um caso (pendência de pagamento,
          // uso indevido). O texto cita a pendência sem afirmar valor nem
          // prazo — inventar número aqui seria mentir pro lojista.
          <>
            O acesso ao sistema está bloqueado por uma pendência na conta.
            Regularize com o suporte para reativar.
          </>
        )}
      </p>

      <p style={{ maxWidth: 460, color: 'var(--text-secondary)', fontSize: '0.88rem', lineHeight: 1.6, margin: 0 }}>
        <strong>Seus dados estão seguros.</strong> As mensagens dos seus clientes continuam
        chegando e você segue respondendo normalmente em Conversas — nada se perde.
      </p>

      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'center', marginTop: '0.5rem' }}>
        {porFatura && (
          <button className="btn-primary" onClick={() => navigate('/plano')}>
            Regularizar agora
          </button>
        )}
        <button className="btn-secondary" onClick={() => navigate('/conversas')}>
          Ir para Conversas
        </button>
      </div>
    </div>
  );
};

const AuthenticatedApp = () => {
  const location = useLocation();
  const [menuAberto, setMenuAberto] = useState(false);
  // No computador a barra fica aberta, com os nomes e os subitens à vista —
  // quem é novo não adivinha o que há atrás de um ícone. Quem prefere a tela
  // mais larga recolhe, e a escolha fica guardada neste navegador.
  const [menuRecolhido, setMenuRecolhido] = useState(
    () => localStorage.getItem('amply-menu-recolhido') === '1',
  );
  const alternarMenu = () => {
    const novo = !menuRecolhido;
    setMenuRecolhido(novo);
    localStorage.setItem('amply-menu-recolhido', novo ? '1' : '0');
  };
  const { user, companySettings, refreshCompanySettings } = useAppContext();
  const navigate = useNavigate();

  // Conta bloqueada por cobrança. `isento` nunca cai aqui — a regra está em
  // bloqueio.js e a proteção do parceiro é a PRIMEIRA condição dela.
  const bloqueio = estadoDaConta(companySettings);
  const trancado = bloqueio.bloqueada && !rotaLiberadaNoBloqueio(location.pathname);

  // Tour de boas-vindas, uma vez por loja.
  //
  // Espera meio segundo de proposito: as telas sao lazy e os cartoes do Inicio
  // montam depois do primeiro quadro. Abrir antes disso faria o tour descartar
  // justamente os passos que importam, porque os elementos ainda nao existem.
  //
  // So na tela de Inicio: comecar o tour por cima da tela de Estoque, porque
  // foi la que a pessoa caiu, e explicar a casa a partir do quarto dos fundos.
  const tourPedido = useRef(false);
  useEffect(() => {
    if (tourPedido.current) return;
    if (!companySettings || companySettings.tour_visto_em) return;

    tourPedido.current = true;
    let vivo = true;

    (async () => {
      // LEVA pro Início em vez de desistir.
      //
      // A versão anterior só disparava quando a rota já era '/', e quem
      // recarregou a página estando em Configurações nunca via o tour — que é
      // exatamente quem mais precisa dele.
      if (window.location.pathname !== '/') navigate('/');

      const { rodarTour, esperar } = await import('./lib/tour.js');

      // Espera o ALVO existir, em vez de apostar num tempo fixo. As telas são
      // lazy: 500ms acertava às vezes, e quando errava o tour se perdia para
      // sempre, porque nada fazia o efeito rodar de novo.
      const pronto = await esperar('[data-tour="/conversas"]', 8000);
      if (!vivo) return;
      if (!pronto) { tourPedido.current = false; return; }

      const abriu = rodarTour(user?.id, {
        navigate,
        aoFechar: () => refreshCompanySettings?.(),
      });
      if (!abriu) tourPedido.current = false;
    })().catch(() => { tourPedido.current = false; });

    return () => { vivo = false; };
    // `location.pathname` fica FORA das dependências de propósito: o próprio
    // tour navega entre telas, e reagir a isso reiniciaria o efeito no meio.
  }, [companySettings, user?.id, refreshCompanySettings, navigate]);

  // Fecha ao trocar de rota. Sem isso o drawer fica aberto por cima da tela
  // nova, e no celular ele cobre quase tudo.
  useEffect(() => { setMenuAberto(false); }, [location.pathname]);

  return (
    <div className={`app-container${menuRecolhido ? '' : ' menu-fixo'}`}>
      <Sidebar
        aberta={menuAberto}
        onFechar={() => setMenuAberto(false)}
        recolhida={menuRecolhido}
        onAlternar={alternarMenu}
      />
      {menuAberto && (
        <div className="sidebar-backdrop" onClick={() => setMenuAberto(false)} />
      )}
      <main className="main-content">
        <Header onAbrirMenu={() => setMenuAberto(true)} />
        <AvisoTeste />
        <AvisoSuspensao />
        {/* Canal (Instagram, WhatsApp, Messenger) que parou de entregar. */}
        <Suspense fallback={null}><AvisoCanal /></Suspense>
        {/* Nem por cima da tela de bloqueio, nem disputando a tela com o tour
            de boas-vindas (que ainda não terminou quando tour_visto_em é nulo). */}
        {!trancado && companySettings?.tour_visto_em && (
          <Suspense fallback={null}>
            <AvisoFeriado />
          </Suspense>
        )}
        <Suspense fallback={<PageLoader />}>
          <div key={location.pathname} className="page-transition">
            {trancado ? (
              <TelaBloqueio motivo={bloqueio.motivo} diasVencido={bloqueio.diasVencido} />
            ) : (
            <Routes location={location}>
              <Route path="/"              element={<Dashboard />} />
              <Route path="/estoque"       element={<Inventory />} />
              <Route path="/vendidos"      element={<SoldCars />} />
            <Route path="/financeiro" element={<PortaoFinanceiro><Financeiro /></PortaoFinanceiro>} />
            <Route path="/anuncios"   element={<Anuncios />} />
              <Route path="/leads"         element={<Leads />} />
              <Route path="/agenda"        element={<Agenda />} />
              <Route path="/conversas"     element={<Conversations />} />
              <Route path="/tempo-de-resposta" element={<TempoResposta />} />
              {/* Endereço antigo, de quando a página era uma aba de Conversas. */}
              <Route path="/conversas/tempo-de-resposta" element={<Navigate to="/tempo-de-resposta" replace />} />
              <Route path="/lista-de-espera" element={<WaitingList />} />
              <Route path="/financiamento"   element={<Financiamento />} />
              <Route path="/templates"     element={<Templates />} />
              <Route path="/campanhas"     element={<Campaigns />} />
              <Route path="/campanhas/:id" element={<CampaignDetails />} />
              <Route path="/indicacoes"    element={<Indicacoes />} />
              <Route path="/assistente"               element={<AbaComportamento />} />
              <Route path="/assistente/conhecimento"  element={<AbaConhecimento />} />
              <Route path="/assistente/canais"        element={<AbaCanais />} />
              <Route path="/assistente/resultados"    element={<AbaResultados />} />
              <Route path="/plano"         element={<Plano />} />
              <Route path="/configuracoes"            element={<AbaLoja />} />
              <Route path="/configuracoes/documentos" element={<AbaDocumentos />} />
              <Route path="/configuracoes/conta"      element={<AbaConta />} />
              <Route path="/conectar/instagram" element={<RetornoInstagram />} />
            </Routes>
            )}
          </div>
        </Suspense>
      </main>
    </div>
  );
};

// ─── Loading screen ───────────────────────────────────────────────────────────

const LoadingScreen = () => (
  <div className="login-layout" style={{ justifyContent: 'center', alignItems: 'center', background: 'var(--bg-app)' }}>
    <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px' }}>
      <img src="/logo.png" alt="Amply" style={{ width: 72, height: 72, borderRadius: 18, animation: 'pulse 1.5s ease-in-out infinite' }} />
      <Loader2 size={24} style={{ color: 'var(--accent)', animation: 'spin 1s linear infinite' }} />
    </div>
  </div>
);

// A checagem do 2FA falhou as três tentativas. Não libera e não tranca: mostra
// o que houve e deixa tentar de novo ou sair.
const FalhaVerificacao = ({ onTentar, onSair }) => (
  <div className="login-layout" style={{ justifyContent: 'center', alignItems: 'center', background: 'var(--bg-app)' }}>
    <div className="card" style={{ width: '100%', maxWidth: 380, padding: '2rem', textAlign: 'center' }}>
      <AlertCircle size={40} style={{ color: '#dc2626' }} />
      <h2 style={{ margin: '0.75rem 0 0.25rem' }}>Não consegui confirmar a verificação</h2>
      <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', lineHeight: 1.5 }}>
        Não deu para checar se a sua conta usa verificação em duas etapas. Confira a
        internet e tente de novo.
      </p>
      <button className="btn-primary" onClick={onTentar} style={{ width: '100%', marginTop: '1rem' }}>
        Tentar de novo
      </button>
      <button onClick={onSair}
        style={{ width: '100%', marginTop: '1rem', background: 'none', border: 'none', cursor: 'pointer',
                 color: 'var(--color-text-muted)', fontSize: '0.82rem', display: 'flex',
                 justifyContent: 'center', alignItems: 'center', gap: 6 }}>
        <LogOut size={14} /> Sair e usar outra conta
      </button>
    </div>
  </div>
);

// ─── Root ─────────────────────────────────────────────────────────────────────

const AppContent = () => {
  const {
    isAuthenticated, isLoading, precisaNovaSenha, companySettings, recarregarDados, logout,
  } = useAppContext();

  // Portao do segundo fator.
  //
  // O Supabase considera o usuario LOGADO assim que a senha confere — so que
  // numa sessao de nivel 'aal1'. Quem cadastrou aplicativo autenticador precisa
  // chegar em 'aal2', e sem este portao o sistema abriria inteiro com a senha
  // sozinha: o 2FA viraria enfeite.
  //
  // 'verificando' e o estado inicial de proposito. Assumir 'liberado' mostraria
  // o CRM por um instante antes de trocar pela tela do codigo — vazamento curto,
  // mas vazamento.
  //
  // A tela e so metade da trava: o banco e as edge functions tambem recusam
  // sessao aal1 de quem tem fator (migration 136, _shared/exigeMfa.ts). Este
  // portao existe para pedir o codigo; quem segura os dados e o servidor.
  const [etapa, setEtapa] = useState('verificando');
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    if (!isAuthenticated) { setEtapa('verificando'); return; }
    let vivo = true;
    precisaDesafio()
      .then((precisa) => { if (vivo) setEtapa(precisa ? 'desafio' : 'liberado'); })
      // `precisaDesafio` ja tentou 3 vezes. Falhou mesmo assim: NAO libera.
      // Liberar aqui fazia de um erro de rede um atalho por cima do codigo.
      // A tela de erro tem "Tentar de novo", entao ninguem fica trancado.
      .catch(() => { if (vivo) setEtapa('erro'); });
    return () => { vivo = false; };
  }, [isAuthenticated, tentativa]);

  const tentarDeNovo = () => { setEtapa('verificando'); setTentativa((n) => n + 1); };

  // O codigo conferiu: a sessao virou aal2. Tudo que o login carregou antes
  // veio vazio (o banco nao entrega em aal1), entao recarrega ANTES de abrir.
  const aoConfirmar = async () => {
    await recarregarDados();
    setEtapa('liberado');
  };

  if (isLoading) return <LoadingScreen />;
  if (!isAuthenticated) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <Login />
      </Suspense>
    );
  }
  if (precisaNovaSenha) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <NovaSenha />
      </Suspense>
    );
  }
  // Conta NOVA, que nunca pagou, escolhe o plano antes de entrar.
  //
  // A regra tem duas metades, e a segunda importa mais que a primeira:
  //
  //   nunca pagou      -> escolhe o plano agora (nao ha o que acessar ainda)
  //   ja pagou um dia  -> NUNCA cai aqui, mesmo em atraso ou cancelada
  //
  // Quem ja foi cliente mantem o CRM acessivel com o aviso no topo. Segurar o
  // estoque e os leads de uma loja como refem de fatura e o tipo de coisa que
  // vira reclamacao publica — e o bot ja esta pausado, que e pressao suficiente.
  //
  // `isento` fica de fora por definicao: e quem paga por fora.
  const assinatura = companySettings?.assinatura_status;
  const nuncaPagou = !companySettings?.ultimo_pagamento_em;
  if (companySettings && assinatura === 'sem_assinatura' && nuncaPagou) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <EscolherPlano />
      </Suspense>
    );
  }

  if (etapa === 'verificando') return <LoadingScreen />;
  if (etapa === 'erro') return <FalhaVerificacao onTentar={tentarDeNovo} onSair={logout} />;
  if (etapa === 'desafio') {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <DesafioMFA onConfirmado={aoConfirmar} />
      </Suspense>
    );
  }
  return <AuthenticatedApp />;
};

function App() {
  // O painel do administrador e um app A PARTE: nao passa pelo AppProvider nem
  // pelo shell do CRM, e usa sessao propria (storageKey diferente, ver
  // supabaseAdmin.js). Assim da pra estar logado como lojista no CRM e como
  // administrador no /admin ao mesmo tempo, no mesmo navegador — antes um
  // derrubava o outro, e o painel abria logado com a conta errada.
  // Precos ANTES do login, e fora do AppProvider.
  //
  // Quem esta comparando fornecedor nao cria conta para descobrir quanto custa
  // — ele fecha a aba. Ate agora o preco so aparecia depois do cadastro, e e
  // justamente de quem compara que vem a recusa por preco.
  //
  // Fora do provider porque nao precisa de sessao nenhuma: a pagina le a mesma
  // tabela `planos` que o sistema cobra, com politica de leitura anonima.
  if (typeof window !== 'undefined' && window.location.pathname.startsWith('/planos')) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <PlanosPublico />
      </Suspense>
    );
  }

  // Campanha de indicação: o link que o cliente manda pros amigos. Quem abre
  // NÃO tem conta, então fica fora do AppProvider e do login, como /planos.
  // Os dados vêm da Edge Function `indicacao-publica`; o navegador nunca lê
  // as tabelas direto.
  if (typeof window !== 'undefined' && /^\/(i|participar|posicao)\/[^/]+\/?$/.test(window.location.pathname)) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <IndicacaoPublica />
      </Suspense>
    );
  }

  if (typeof window !== 'undefined' && window.location.pathname.startsWith('/admin')) {
    return (
      <Suspense fallback={<LoadingScreen />}>
        <AdminPanel />
      </Suspense>
    );
  }

  return (
    <AppProvider>
      <AppContent />
    </AppProvider>
  );
}

export default App;
