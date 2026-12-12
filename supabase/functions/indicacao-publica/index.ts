// indicacao-publica — o único caminho das páginas públicas da indicação.
//
// /i/:codigo, /participar/:slug e /posicao/:token abrem SEM login. O navegador
// nunca toca as tabelas: chama esta função, que valida tudo no servidor e
// chama as funções `indicacao_*` do banco (migration 130) com a service_role.
//
// O que sai daqui é o mínimo: nome de quem convidou (só o primeiro), dados da
// campanha e da loja. NUNCA telefone — nem do participante, nem do amigo.
//
// Deploy com --no-verify-jwt: quem chama não tem conta (e a chave pública do
// projeto pode nem ser um JWT). A proteção é outra:
//   - limite de tentativas por origem (HMAC do IP; o IP nunca é gravado);
//   - campo armadilha `site`, que pessoa deixa vazio e robô preenche;
//   - códigos aleatórios de 8 símbolos (32^8), inviáveis de adivinhar.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { linkWhatsApp, mensagemDeErro, textoConfirmacao } from '../_shared/indicacao.ts';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// Por origem, por hora. Uma família inteira cadastrando do mesmo Wi-Fi cabe;
// um robô não.
const LIMITE_CADASTROS_HORA = 12;
const LIMITE_PARTICIPAR_HORA = 6;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type DB = any;

function resposta(corpo: unknown, status = 200): Response {
  return new Response(JSON.stringify(corpo), {
    status, headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

function falha(erro: string, status = 200): Response {
  // 200 com ok:false de propósito pros erros de regra: a página mostra a
  // `mensagem` em vez de cair no tratamento genérico de erro de rede.
  return resposta({ ok: false, erro, mensagem: mensagemDeErro(erro) }, status);
}

function texto(v: unknown, max: number): string {
  return String(v ?? '').trim().slice(0, max);
}

async function hmac(chave: string, dado: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(chave), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(dado));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function ipDe(req: Request): string {
  return (req.headers.get('cf-connecting-ip')
    ?? req.headers.get('x-forwarded-for')?.split(',')[0]
    ?? req.headers.get('x-real-ip')
    ?? '').trim();
}

/** Lê o resultado jsonb de uma função do banco, lendo o `error`. */
async function rpc(supabase: DB, nome: string, args: Record<string, unknown>): Promise<DB> {
  const { data, error } = await supabase.rpc(nome, args);
  if (error) throw new Error(`${nome}: ${error.message}`);
  return data;
}

async function tentativasRecentes(supabase: DB, tabela: string, origem: string): Promise<number> {
  const umaHora = new Date(Date.now() - 3600_000).toISOString();
  const { count, error } = await supabase
    .from(tabela)
    .select('id', { count: 'exact', head: true })
    .eq('origem_hash', origem)
    .gte('criado_em', umaHora);
  if (error) throw new Error(`contagem de tentativas: ${error.message}`);
  return count ?? 0;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return falha('requisicao_invalida', 405);

  let corpo: Record<string, unknown>;
  try {
    corpo = await req.json();
  } catch {
    return falha('requisicao_invalida', 400);
  }
  if (!corpo || typeof corpo !== 'object') return falha('requisicao_invalida', 400);

  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
  // Chave do HMAC: um segredo que já existe no servidor e nunca sai dele.
  const segredo = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? 'indicacao';
  const acao = texto(corpo.acao, 20);

  try {
    switch (acao) {
      case 'convite': {
        const r = await rpc(supabase, 'indicacao_convite', { p_codigo: texto(corpo.codigo, 40) });
        return r?.ok ? resposta(r) : falha(r?.erro ?? 'codigo_invalido');
      }

      case 'clique': {
        // Conta no máximo 1 por visitante por dia (índice único no banco).
        // O hash mistura IP, navegador e o id que a página guarda: limpar o
        // navegador não basta pra inflar, e o IP nunca é gravado.
        const visitante = texto(corpo.visitante, 64);
        if (visitante.length < 8) return resposta({ ok: false });
        const h = await hmac(segredo, `clique|${ipDe(req)}|${req.headers.get('user-agent') ?? ''}|${visitante}`);
        const contou = await rpc(supabase, 'indicacao_registrar_clique', {
          p_codigo: texto(corpo.codigo, 40), p_visitante_hash: h,
        });
        return resposta({ ok: true, contou: contou === true });
      }

      case 'cadastrar': {
        if (texto(corpo.site, 200)) return falha('requisicao_invalida');   // armadilha
        const origem = await hmac(segredo, `origem|${ipDe(req)}`);
        if (await tentativasRecentes(supabase, 'indicacoes', origem) >= LIMITE_CADASTROS_HORA) {
          return falha('muitas_tentativas', 429);
        }
        const quer = corpo.quer_trocar_carro;
        const r = await rpc(supabase, 'indicacao_cadastrar', {
          p_codigo: texto(corpo.codigo, 40),
          p_nome: texto(corpo.nome, 80),
          p_telefone: texto(corpo.whatsapp, 30),
          p_cidade: texto(corpo.cidade, 80),
          p_instagram: texto(corpo.instagram, 120),
          p_quer_trocar: quer === true ? true : quer === false ? false : null,
          p_consentimento: corpo.consentimento === true,
        });
        if (!r?.ok) return falha(r?.erro ?? 'interno');

        const { error: errOrigem } = await supabase.from('indicacoes')
          .update({ origem_hash: origem })
          .eq('codigo_confirmacao', r.codigo_confirmacao)
          .is('origem_hash', null);
        if (errOrigem) console.warn('[indicacao-publica] origem não gravada:', errOrigem.message);

        return resposta({
          ok: true,
          codigo_confirmacao: r.codigo_confirmacao,
          whatsapp_numero: r.whatsapp_numero,
          wa_link: linkWhatsApp(r.whatsapp_numero, textoConfirmacao('IND', r.codigo_confirmacao)),
        });
      }

      case 'campanha': {
        const r = await rpc(supabase, 'indicacao_campanha_por_slug', { p_slug: texto(corpo.slug, 40) });
        return r?.ok ? resposta(r) : falha(r?.erro ?? 'campanha_invalida');
      }

      case 'participar': {
        if (texto(corpo.site, 200)) return falha('requisicao_invalida');   // armadilha
        const origem = await hmac(segredo, `origem|${ipDe(req)}`);
        if (await tentativasRecentes(supabase, 'indicacao_participantes', origem) >= LIMITE_PARTICIPAR_HORA) {
          return falha('muitas_tentativas', 429);
        }
        const r = await rpc(supabase, 'indicacao_participar_iniciar', {
          p_slug: texto(corpo.slug, 40),
          p_nome: texto(corpo.nome, 80),
          p_telefone: texto(corpo.whatsapp, 30),
          p_consentimento: corpo.consentimento === true,
        });
        if (!r?.ok) return falha(r?.erro ?? 'interno');

        const { error: errOrigem } = await supabase.from('indicacao_participantes')
          .update({ origem_hash: origem })
          .eq('codigo_participacao', r.codigo_confirmacao)
          .is('origem_hash', null);
        if (errOrigem) console.warn('[indicacao-publica] origem não gravada:', errOrigem.message);

        return resposta({
          ok: true,
          codigo_confirmacao: r.codigo_confirmacao,
          whatsapp_numero: r.whatsapp_numero,
          wa_link: linkWhatsApp(r.whatsapp_numero, textoConfirmacao('PAR', r.codigo_confirmacao)),
        });
      }

      case 'posicao': {
        const r = await rpc(supabase, 'indicacao_posicao', { p_token: texto(corpo.token, 80) });
        return r?.ok ? resposta(r) : falha(r?.erro ?? 'token_invalido');
      }

      default:
        return falha('requisicao_invalida', 400);
    }
  } catch (e) {
    console.error(`[indicacao-publica] ${acao}:`, e instanceof Error ? e.message : String(e));
    return falha('interno', 500);
  }
});
