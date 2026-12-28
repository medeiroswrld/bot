# Tela de Anúncios estilo UTMify: plano

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Execução na própria sessão.

**Goal:** trocar a tela de Anúncios por um painel com período, custo, retorno, funil e ligação das vendas aos clientes.

**Architecture:** `anuncios_painel(de, ate)` devolve um JSON com as somas; `src/lib/anuncios.js` (puro) calcula os
indicadores; a tela só desenha. `ligar_venda` grava cliente e custo numa transação.

**Tech Stack:** Postgres 17 (Supabase), React 19, SVG próprio, PGlite nos testes.

**Spec:** `docs/superpowers/specs/2026-12-28-anuncios-utmify-design.md`

## Global Constraints

- Sem dependência nova. `package-lock.json` não muda.
- Funções novas `security invoker`, `search_path = ''`, sem acesso de `anon`.
- Migration 142 (140 e 141 são de outra sessão). `AppContext.jsx` não muda.
- Textos em pt-BR. Dado que falta é "—".
- Nada de dado real de cliente em código ou teste.

## Review Focus

- Venda na meia-noite UTC cai no dia certo (tarefa 1).
- Loja sem nenhum gasto importado: leads aparecem, custos "—" (tarefas 1 e 2).
- Pessoa que clicou em dois anúncios não dobra o faturamento (tarefa 1).
- Cliente já ligado a outra venda não é roubado dela (tarefa 1).
- Trocar de período rápido não mostra a resposta do período anterior (tarefa 3).

## Tarefas

- [x] **1. Banco.** `supabase/migrations/142_anuncios_painel.sql`, teste `supabase/tests/anuncios.sql.test.mjs`.
  - `anuncios_painel(p_de date, p_ate date) returns jsonb`:
    `{desde, atualizado_em, total, dias:[{dia,gasto,leads}], anuncios:[…], vendas:[{car_id,valor,com_gasto}], sem_cliente:[car_id]}`
  - `total` e cada anúncio: `gasto, impressoes, cliques, leads, visitas, qualificados, vendas, faturamento`.
    `total.pagos` repete os de resultado só para anúncios com gasto. Anúncio tem ainda `id, nome, campanha, tipo, com_gasto`.
  - `ligar_venda(p_car_id uuid, p_lead_id uuid, p_custo numeric) returns void`. `p_lead_id` nulo = não era cadastrado.
- [x] **2. Contas.** `src/lib/anuncios.js`, teste `src/lib/anuncios.test.mjs`: `PERIODOS`, `intervalo`, `indicadores`,
  `porCampanha`, `ordenar`, `serieDiaria`, `etapasDoFunil`, `retorno`.
- [x] **3. Tela.** `Anuncios.jsx`, `AnunciosResumo.jsx`, `ResolverVendas.jsx`, `TabelaDesempenho.jsx` (tabela ordenável),
  `DesempenhoCarros.jsx`, `Graficos.jsx` (altura e dia em foco compartilhados), `App.css`.
- [x] **4. Conferência.** Testes, tipos, build e lint. Tela com dados inventados em claro, escuro e celular. Mostrar ao João.
