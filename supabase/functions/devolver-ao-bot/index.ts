// devolver-ao-bot — devolve ao bot a conversa que o atendente abandonou.
//
// O atendente assume, responde uma ou duas vezes e some: cliente na loja,
// almoço, fim do expediente. A conversa trava em "humano" e o cliente do outro
// lado não recebe mais nada. Nada quebra, ninguém é avisado, e o lead morre em
// silêncio — que é o pior tipo de falha que este produto pode ter.
//
// Roda por cron. Cada loja escolhe se quer e depois de quantos minutos.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { botPodeResponder, COLUNAS_GUARDA } from '../_shared/botGuards.ts';
import { exigirAgendador } from '../_shared/autorizacao.ts';
import { ehDespedida } from '../_shared/retomada.ts';

const json = (d: unknown, s = 200) =>
  new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  const negado = exigirAgendador(req, 'devolver-ao-bot');
  if (negado) return negado;
  const supabase = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  // Só lojas que ligaram a devolução.
  // Le as travas junto: nao adianta devolver conversa pro bot de uma loja que
  // nao tem bot no plano, ou que esta suspensa. Sem isto, uma loja rebaixada
  // pra so-CRM teria o bot ressuscitado pelo cron.
  const { data: lojas, error: erroLojas } = await supabase
    .from('company_settings')
    .select(`user_id, auto_return_minutes, ${COLUNAS_GUARDA}`)
    .eq('auto_return_enabled', true);

  if (erroLojas) {
    console.error('[devolver] falha ao ler lojas:', erroLojas.message);
    return json({ error: erroLojas.message }, 500);
  }
  if (!lojas?.length) return json({ lojas: 0, devolvidas: 0 });

  let devolvidas = 0;
  const acionar: string[] = [];

  for (const loja of lojas) {
    if (!botPodeResponder(loja)) {
      console.log(`[devolver] loja ${loja.user_id} sem bot ativo — pulando`);
      continue;
    }
    const minutos = Math.max(1, Number(loja.auto_return_minutes) || 15);
    const limite = new Date(Date.now() - minutos * 60_000).toISOString();

    const { data: paradas, error } = await supabase
      .from('conversations')
      .select('id, customer_name')
      .eq('user_id', loja.user_id)
      .eq('status', 'human')
      .lt('last_message_at', limite);

    if (error) {
      console.error('[devolver] falha ao buscar conversas:', error.message);
      continue;
    }
    if (!paradas?.length) continue;

    for (const conv of paradas) {
      // Quem falou por último decide o que acontece depois de devolver.
      //
      // Cliente por último = ele está esperando resposta, e devolver sem
      // responder só troca a etiqueta. Atendente por último = a bola está com o
      // cliente; devolver em silêncio basta, e fazer o bot falar aqui seria ele
      // se intrometendo num assunto que não acompanhou.
      //
      // Cliente por último, mas só se despedindo ("obrigada", "até 🙏", "já
      // fiz negócio"): a conversa acabou. Fazer o bot falar ali era mandar o
      // link do grupo pra quem acabou de dizer que comprou em outro lugar.
      const { data: ultima } = await supabase
        .from('messages')
        .select('role, content')
        .eq('conversation_id', conv.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      const clienteFalouPorUltimo = ultima?.role === 'customer';
      const despediu = clienteFalouPorUltimo && ehDespedida(String(ultima?.content ?? ''));
      const clienteEsperando = clienteFalouPorUltimo && !despediu;

      const { error: erroUp } = await supabase
        .from('conversations')
        // `status_origem` diz ao histórico (migration 133) que foi o cron, e
        // não alguém no CRM. O tempo de resposta da equipe depende disso:
        // devolução automática com cliente esperando é "ninguém respondeu";
        // devolução à mão é decisão de gente e fica fora da conta.
        // A coluna nasce na 133: rodar a migration ANTES de publicar isto.
        .update({ status: 'bot', status_origem: 'devolucao_automatica' })
        .eq('id', conv.id)
        .eq('status', 'human');   // condição de corrida: se o atendente voltou
                                  // agora, a conversa já não está em 'human' e
                                  // este update não faz nada. Melhor perder a
                                  // devolução do que arrancar a conversa das
                                  // mãos de alguém que acabou de responder.

      if (erroUp) {
        console.error('[devolver] falha ao devolver:', erroUp.message);
        continue;
      }

      devolvidas++;
      if (clienteEsperando) acionar.push(conv.id);
      console.log(`[devolver] conversa ${conv.id} devolvida ao bot (${minutos}min, cliente esperando: ${clienteEsperando}${despediu ? ', cliente se despediu: bot fica quieto' : ''})`);
    }
  }

  // Aciona o bot para as que têm cliente esperando. Sequencial e com o
  // resultado ignorado de propósito: se uma falhar, as outras seguem.
  for (const id of acionar) {
    await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/process-conversation`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')}`,
      },
      body: JSON.stringify({ conversation_id: id }),
    }).catch((e) => console.warn('[devolver] falha ao acionar o bot:', e));
  }

  return json({ lojas: lojas.length, devolvidas, acionadas: acionar.length });
});
