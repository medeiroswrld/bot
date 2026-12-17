import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';
import { sendWhatsAppTemplate } from '../_shared/sendTemplate.ts';
import { resolveWhatsAppToken } from '../_shared/whatsapp.ts';
import { maskPhone } from '../_shared/maskPII.ts';

import { buildCors } from '../_shared/cors.ts';
import { podeDisparar, COLUNAS_DISPARO } from '../_shared/botGuards.ts';
import { chavesDescadastradas, filtrarDescadastrados } from '../_shared/descadastro.ts';
import { exigirAgendador } from '../_shared/autorizacao.ts';

serve(async (req) => {
  const corsHeaders = buildCors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const negado = exigirAgendador(req, 'send-birthday-messages');
  if (negado) return negado;

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    const whatsappToken = Deno.env.get('WHATSAPP_TOKEN');
    if (!whatsappToken) {
      return new Response(JSON.stringify({ error: 'WHATSAPP_TOKEN não configurado nas Edge Function Secrets' }), {
        status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    /**
     * Dia e mes de hoje NO FUSO DA LOJA.
     *
     * Era calculado uma vez, no fuso de Brasilia, para todas as lojas. Duas
     * lojas em fusos diferentes podem estar em DIAS diferentes no mesmo
     * instante — e aniversario errado por um dia e pior que aniversario
     * nenhum, porque chega e chega errado.
     */
    const diaMesLocal = (tz: string) => {
      const p = new Intl.DateTimeFormat('pt-BR', {
        timeZone: tz || 'America/Sao_Paulo', day: '2-digit', month: '2-digit',
      }).format(new Date()).split('/');
      return { dia: Number(p[0]), mes: Number(p[1]) };
    };

    const { data: settingsList } = await supabase
      .from('company_settings')
      .select(`user_id, whatsapp_phone_number_id, birthday_template_id, birthday_enabled, company_name, ${COLUNAS_DISPARO}`)
      .eq('birthday_enabled', true)
      .not('birthday_template_id', 'is', null);

    if (!settingsList || settingsList.length === 0) {
      return new Response(JSON.stringify({ message: 'Nenhum user com aniversário ativo' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    let totalSent = 0;
    let totalFailed = 0;
    let totalDescadastrados = 0;

    for (const settings of settingsList) {
      const { dia: curDay, mes: curMonth } = diaMesLocal(String(settings.timezone ?? ''));
      // Aniversario e disparo em massa: entra no mesmo plano das campanhas.
      if (!podeDisparar(settings)) {
        console.log(`[birthday] user ${settings.user_id}: plano sem disparo — pulando`);
        continue;
      }
      const phoneNumberId = String(settings.whatsapp_phone_number_id ?? '');
      if (!phoneNumberId) continue;
      const token = await resolveWhatsAppToken(supabase, settings.user_id);

      const { data: template } = await supabase
        .from('message_templates')
        .select('*')
        .eq('id', settings.birthday_template_id)
        .eq('status', 'approved')
        .maybeSingle();
      if (!template) continue;

      const { data: leads } = await supabase
        .from('leads')
        .select('id, name, phone, birth_date')
        .eq('user_id', settings.user_id)
        .not('birth_date', 'is', null)
        .not('phone', 'is', null);

      const doDia = (leads ?? []).filter((l: { birth_date: string }) => {
        // birth_date é 'YYYY-MM-DD' — compara mês/dia direto sem timezone
        const [, m, d] = String(l.birth_date).split('-').map(Number);
        return m === curMonth && d === curDay;
      });

      // Quem respondeu SAIR não recebe parabéns de loja (é mensagem de
      // relacionamento, categoria de marketing). Se a consulta falhar, pula
      // ESTA loja hoje — as outras seguem. Amanhã não é mais aniversário, e
      // tudo bem: melhor perder um parabéns do que mandar pra quem pediu pra
      // não receber.
      let fora: Set<string>;
      try {
        fora = await chavesDescadastradas(supabase, settings.user_id, doDia.map((l: { phone: string }) => l.phone));
      } catch (e) {
        console.error(`[birthday] user ${settings.user_id}: não consegui conferir descadastro — loja pulada hoje:`, e instanceof Error ? e.message : String(e));
        continue;
      }
      const { manter: aniversariantes, retirados } = filtrarDescadastrados(doDia, (l: { phone: string }) => l.phone, fora);
      totalDescadastrados += retirados.length;

      console.log(`[birthday] user ${settings.user_id}: ${aniversariantes.length} aniversariante(s) hoje (${curDay}/${curMonth}), ${retirados.length} pediram pra sair`);

      // O template aniversario_cliente tem 2 variáveis ({{1}} nome, {{2}} empresa).
      // Mandar 1 só fazia a Meta rejeitar por contagem de parâmetros — o envio
      // de aniversário nunca chegava ao cliente.
      const companyName = String(settings.company_name ?? 'nossa loja');

      for (const lead of aniversariantes) {
        try {
          const firstName = String(lead.name ?? 'cliente').split(' ')[0];
          await sendWhatsAppTemplate({
            phone: lead.phone,
            templateName: template.meta_template_name,
            language: template.language,
            bodyParameters: [
              { type: 'text', text: firstName },
              { type: 'text', text: companyName },
            ],
            phoneNumberId,
            token,
          });
          totalSent++;
          await new Promise((r) => setTimeout(r, 1100));
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          console.error(`[birthday] erro pra ${maskPhone(lead.phone)}:`, msg);
          totalFailed++;
        }
      }
    }

    return new Response(JSON.stringify({ sent: totalSent, failed: totalFailed, descadastrados: totalDescadastrados }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error('[send-birthday] exception:', msg);
    return new Response(JSON.stringify({ error: msg }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
