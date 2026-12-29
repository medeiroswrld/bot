import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import { useAppContext } from '../context/AppContext.jsx';
import { supabase } from '../lib/supabase.js';
import { NOME_DO_CANAL, canalCaido, tokenDoInstagramDesde } from '../lib/canalCaido.js';

// Faixa no topo do sistema quando um canal parou de entregar mensagens.
// A regra do que conta como "parou" está em lib/canalCaido.js.

// Só olha o último dia: falha antiga não é notícia, e a consulta fica pequena.
const JANELA_MS = 24 * 60 * 60 * 1000;
// As últimas enviadas por canal. Bem acima do mínimo da regra, para "desde
// quando" apontar o começo da sequência de falhas e não só as três últimas.
const QUANTAS = 40;
const A_CADA_MS = 5 * 60 * 1000;

const hora = (iso) => {
  const d = new Date(iso);
  const hoje = new Date().toDateString() === d.toDateString();
  const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return hoje ? `${hm} de hoje` : `${hm} de ${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })}`;
};

const AvisoCanal = () => {
  const { user, companySettings } = useAppContext();
  const [caidos, setCaidos] = useState([]);

  // Só pergunta pelos canais que a loja conectou.
  const temInstagram = Boolean(companySettings?.ig_user_id);
  const temMessenger = Boolean(companySettings?.fb_page_id);
  // Quando o Instagram foi conectado pela última vez. Muda assim que a loja
  // reconecta, e aí o aviso reconfere na hora (está nas dependências abaixo).
  const igTokenDesde = tokenDoInstagramDesde(companySettings?.ig_token_expira_em);

  useEffect(() => {
    if (!user?.id) return undefined;
    let vivo = true;
    const canais = ['whatsapp', ...(temInstagram ? ['instagram'] : []), ...(temMessenger ? ['messenger'] : [])];

    const conferir = async () => {
      if (document.hidden) return;
      const desde = new Date(Date.now() - JANELA_MS).toISOString();
      const achados = [];
      // Um pedido por canal: num pedido só, o volume do WhatsApp empurraria as
      // poucas mensagens do Instagram para fora do limite.
      for (const canal of canais) {
        const { data, error } = await supabase
          .from('messages')
          .select('created_at, wa_status, wa_error, conversation_id, conversations!inner(channel, user_id)')
          .eq('conversations.user_id', user.id)
          .eq('conversations.channel', canal)
          .not('wa_status', 'is', null)
          .gte('created_at', desde)
          .order('created_at', { ascending: false })
          .limit(QUANTAS);
        // Erro na consulta não vira aviso: melhor calar do que alarmar à toa.
        if (error) continue;
        const r = canalCaido(data ?? [], canal === 'instagram' ? igTokenDesde : null);
        if (r) achados.push({ canal, ...r });
      }
      if (vivo) setCaidos(achados);
    };

    conferir();
    const t = setInterval(conferir, A_CADA_MS);
    return () => { vivo = false; clearInterval(t); };
  }, [user?.id, temInstagram, temMessenger, igTokenDesde]);

  if (caidos.length === 0) return null;

  return (
    <>
      {caidos.map((c) => (
        <div key={c.canal} role="alert" style={{
          margin: '10px 20px 0', padding: '10px 14px', borderRadius: 10,
          background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c',
          fontSize: '0.85rem', lineHeight: 1.5, display: 'flex', gap: 8, alignItems: 'flex-start',
        }}>
          <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            <strong>O {NOME_DO_CANAL[c.canal]} parou de entregar mensagens.</strong>{' '}
            As últimas {c.falhas} respostas, desde {hora(c.desde)}, não chegaram aos clientes.{' '}
            {c.token
              ? 'A Meta recusou o acesso da loja: é preciso conectar o canal de novo.'
              : 'Confira a conexão do canal.'}{' '}
            As mensagens que falharam não são reenviadas sozinhas.{' '}
            <Link to="/assistente/canais" style={{ color: '#b91c1c', fontWeight: 700, textDecoration: 'underline' }}>
              Abrir Canais
            </Link>
          </span>
        </div>
      ))}
    </>
  );
};

export default AvisoCanal;
