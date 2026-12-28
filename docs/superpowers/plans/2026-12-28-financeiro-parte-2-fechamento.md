# Financeiro, parte 2: fechamento do mês — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a loja abre o Financeiro, resolve o que falta e fecha o mês, com contas de todo mês e gasto de anúncios entrando sozinhos.

**Architecture:** a conta do mês é feita por uma única função no banco, usada para mostrar e para fechar. A tela só desenha o que ela devolve. Contas de todo mês e anúncios viram lançamentos comuns em `financial_entries`, então Caixa, ficha do carro e fechamento leem a mesma coisa.

**Tech Stack:** Supabase (Postgres 17, RLS, plpgsql), React 19 + Vite, testes SQL em PGlite e testes JS com `node` puro.

**Spec:** `docs/superpowers/specs/2026-12-28-financeiro-trancado-design.md`, seções 4 e 5.

## Global Constraints

- Plano aprovado pelo João em 28/12/2026. O ramo `feat/financeiro-fechamento` nasce do `feat/financeiro-trancado` já revisado. A **publicação** só acontece depois da parte 1 no ar e junta na `main`.
- Migrações 144, 145 e 146. A 142 é da tela de Anúncios, já publicada, e a 143 é da parte 1. Conferir os números livres em todos os ramos antes de criar.
- Nada em produção, nenhum push e nenhum pacote novo durante as tarefas. Publicar é a Task 8, com ok do João em cada passo.
- Toda tabela nova: RLS "é da sua loja", mais as regras restritivas `mfa_ok()` e `financeiro_liberado()`, como na 141. Toda função `security definer`: `set search_path = ''`, começa conferindo `mfa_ok()` e `financeiro_liberado()`, e revoga `public` e `anon`.
- Trancado: a função do fechamento recusa com `42501`. Nunca devolve zeros no lugar dos valores.
- Uma venda nunca falha por causa do financeiro.
- Valores nunca vão para log nem para mensagem de erro.
- Textos em português simples, sem as palavras "competência", "provisão", "DRE", "conciliação". Dinheiro sempre com centavos.
- "Mês" é `date` no dia 1. "Hoje" usa `company_settings.timezone`, e `America/Sao_Paulo` quando vazio.
- Nos testes SQL, depois de aplicar a 144, `hoje_da_loja()` é trocada por uma versão que lê `current_setting('teste.hoje', true)`. Sem isso os testes mudariam de resultado com o calendário. A versão real tem um teste próprio, antes da troca.
- A tela de fechamento abre só com: mês, "Falta resolver", lucro, botão de fechar e "Ver detalhes".

## Fatos da produção (28/12/2026, só leitura)

- 63 carros vendidos, 69 em estoque, 15 arquivados. **Só 1 tem valor de compra.** Preencher esses valores precisa ser rápido, senão não há lucro para fechar.
- 63 lançamentos: 59 de venda, 2 de compra (1 de carro já apagado), 2 de Internet. 4 vendas não têm lançamento.
- Toda venda tem data e valor. A data é sempre meia-noite UTC. Não existe tela para desfazer venda.
- Gasto de anúncios: 1 loja, desde 21/11/2026. 438 cliques, dos quais 87 são de clientes com carro anotado. A maior parte do gasto vai aparecer como "sem carro definido".

## Review Focus

1. **Conta vencendo no dia 31 em mês curto, ou imposto que vence no mês seguinte:** vence no último dia do mês, e conta no mês a que se refere. (Task 1)
2. **Dois aparelhos abrindo o Financeiro ao mesmo tempo:** cada conta entra uma vez só. (Task 1)
3. **Venda com data de um mês já fechado:** a venda é registrada e conta no próximo mês aberto. (Task 4)
4. **Os números mudam entre a pessoa ver o lucro e apertar Fechar:** o sistema não fecha e pede para conferir de novo. (Task 4)
5. **Loja sem nenhum valor de compra:** a tela mostra o que falta e "Ainda não dá para saber o lucro", nunca um lucro de R$ 0,00 nem o preço inteiro como lucro. (Tasks 3 e 5)

## Arquivos

| Arquivo | Papel |
|---|---|
| `supabase/migrations/144_lancamentos_do_mes.sql` | mês e situação do lançamento, contas de todo mês, gasto de anúncios como lançamento |
| `supabase/migrations/145_anuncios_por_carro.sql` | parte de cada carro no gasto, por mês |
| `supabase/migrations/146_fechamento_do_mes.sql` | a conta do mês, fechar, reabrir, proteção do mês fechado |
| `supabase/tests/fechamento.sql.test.mjs` | testes das três |
| `src/lib/fechamento.js` + `.test.mjs` | textos, linhas e mês inicial, sem React |
| `src/context/useFechamento.js` | chamadas do fechamento |
| `src/views/Fechamento.jsx` | a tela |
| `src/views/ContasDeTodoMes.jsx`, `ValoresDeCompra.jsx`, `LancarGasto.jsx` | janelas |
| `src/views/Financeiro.jsx` | vira duas abas: Fechamento e Caixa |

---

### Task 1: Lançamento com mês e situação, e contas que entram sozinhas

**Files:**
- Create: `supabase/migrations/144_lancamentos_do_mes.sql`
- Create: `supabase/tests/esqueleto.mjs` (o esqueleto do Supabase e os ajudantes `sessao`, `q`, `um`, tirados de `financeiro.sql.test.mjs`, que passa a importá-los)
- Test: `supabase/tests/fechamento.sql.test.mjs`

**Interfaces — Produces:**
- `financial_entries`: `mes date not null` (dia 1), `situacao text not null default 'confirmado'` (`para_conferir` | `confirmado` | `descartado`), `previsto boolean not null default false`, `nao_repetido boolean not null default false`.
- `recurring_expenses`: `valor_muda boolean not null default false`, `vence_mes_seguinte boolean not null default false`, `desde date not null default` (dia 1 do mês atual).
- `public.dia_da_venda(timestamptz) returns date` já existe (142): usar, sem criar outra.
- `public.hoje_da_loja() returns date`.
- `public.financeiro_preparar_mes(p_mes date) returns void`.
- `ref` das contas: `fixo:<id>:<AAAA-MM>` (a mesma de hoje). `ref` dos anúncios: `anuncios:<AAAA-MM>`, categoria `Anúncios`.

- [ ] **Step 1: Mover o esqueleto** para `esqueleto.mjs`. `node supabase/tests/financeiro.sql.test.mjs` continua em `47 casos ok`.
- [ ] **Step 2: Escrever os testes que falham:**
  - lançamento antigo recebe `mes` = mês da `data` e fica `confirmado`; lançamento novo sem `mes` também; `mes` fora do dia 1 é ajustado para o dia 1;
  - Aluguel 2.500, dia 5, valor fixo: `preparar('2027-01-01')` cria 1 lançamento `confirmado`, `data` 2027-01-05, valor 2500. Rodar de novo não cria outro;
  - Energia, `valor_muda`, 600: entra `para_conferir` com 600. Confirmada com 640, no mês seguinte vem com 640;
  - Imposto, dia 20, `vence_mes_seguinte`: em `mes` 2027-01-01, `data` é 2027-02-20;
  - dia 31 em fevereiro de 2027: `data` 2027-02-28;
  - `hoje_da_loja()` às 01h UTC de 01/02 é 31/01 para São Paulo e 01/02 para Lisboa;
  - conta com `desde` em fevereiro não entra em janeiro; `preparar` de mês futuro não cria nada; conta inativa não entra;
  - `descartado` não volta ao preparar de novo;
  - anúncios: gastos de 10,50 e 20,25 em janeiro criam `anuncios:2027-01` com 30,75. Mais 5,00 e preparar de novo: 35,75, ainda um só. Sem gasto, sem lançamento;
  - trancado, `preparar` recusa com `42501`; a loja B não enxerga nem cria nada da loja A.
- [ ] **Step 3: Rodar e ver falhar.** `node supabase/tests/fechamento.sql.test.mjs` → erro "column mes does not exist".
- [ ] **Step 4: Escrever a 144.** Inserir com `on conflict (user_id, ref) where ref is not null do nothing`; só o de anúncios atualiza o valor, e nunca muda a `situacao`. "Valor do mês passado" é o do último lançamento `confirmado` com a mesma conta, senão `recurring_expenses.valor`. As contas já cadastradas em Energia elétrica, Água e esgoto e Impostos passam a `valor_muda = true`. Bloco "Para voltar atrás" no fim.
- [ ] **Step 5: Rodar e ver passar,** aplicando a 144 duas vezes. Os outros testes SQL continuam verdes.
- [ ] **Step 6: Commit** `feat(financeiro): contas de todo mês e anúncios entram sozinhos (144)`

### Task 2: Quanto cada carro gastou de anúncio no mês

**Files:** Create `supabase/migrations/145_anuncios_por_carro.sql`. Test: `supabase/tests/fechamento.sql.test.mjs`.

**Interfaces:**
- Consumes: `ad_insights(user_id, ad_id, dia, spend)`, `ad_referrals(user_id, source_id, lead_id, ctwa_clid, created_at)`, `lead_carros(user_id, lead_id, car_id)`.
- Produces: view `public.anuncio_gasto_por_carro (user_id uuid, mes date, car_id uuid, valor numeric)`, `security_invoker`. `car_id` nulo = "sem carro definido". `carro_desempenho.custo_anuncio` passa a ser a soma dela, para as duas telas darem o mesmo número.

**A conta, por mês e por anúncio:** gasto ÷ clientes distintos que clicaram naquele anúncio naquele mês (só com `ctwa_clid`, como hoje). A parte do cliente ÷ carros que ele viu. Cada pedaço é cortado em centavos com `trunc(x, 2)`. A linha sem carro é `total do mês − soma dos pedaços`: assim nunca fica negativa e a soma sempre bate.

- [ ] **Step 1: Testes que falham:**
  - anúncio com 100,00 e 2 clientes; o cliente 1 viu os carros X e Y, o cliente 2 não viu nenhum: X 25,00, Y 25,00, sem carro 50,00;
  - 100,00 e 3 clientes, todos no carro X: X 99,99, sem carro 0,01;
  - gasto num mês sem nenhum clique: tudo em "sem carro definido";
  - cliente que clicou em dezembro não leva gasto de janeiro;
  - clique às 23h de 31/01 no horário da loja (`company_settings.timezone`) conta em janeiro;
  - para cada mês, `sum(valor)` da view = `sum(spend)`;
  - a loja B não aparece para a loja A; `carro_desempenho.custo_anuncio` do carro X = soma dele na view.
- [ ] **Step 2: Rodar e ver falhar** → "relation anuncio_gasto_por_carro does not exist".
- [ ] **Step 3: Escrever a 145.** Recriar `carro_desempenho` com as mesmas colunas, na mesma ordem e com o comentário novo.
- [ ] **Step 4: Rodar e ver passar.** Commit `feat(financeiro): gasto de anúncio por carro e por mês (145)`

### Task 3: A conta do mês

**Files:** Create `supabase/migrations/146_fechamento_do_mes.sql`. Test: `supabase/tests/fechamento.sql.test.mjs`.

**Interfaces — Produces:** `public.fechamento_do_mes(p_mes date) returns jsonb`, `stable`, `security invoker`:

```json
{ "mes": "2027-01-01", "acabou": true, "fechado": null,
  "pendencias": [
    {"tipo":"conta","id":"…","categoria":"Energia elétrica","valor":640,"valor_de":"mes_passado","de_outro_mes":null},
    {"tipo":"previsto","id":"…","categoria":"Impostos e taxas diversas","mes":"2026-12-01","valor":2000},
    {"tipo":"carro_sem_custo","car_id":"…","nome":"Onix 2020"},
    {"tipo":"marketing_repetido","id":"…","valor":1500} ],
  "totais": {"carros":3,"vendas":180000,"compras":150000,"gastos_carros":8000,"receitas_carros":0,
    "gastos_de_vendidos_antes":0,"despesas_loja":9000,"anuncios":1500,"impostos":2000,
    "imposto_previsto":true,"outras_receitas":0,"lucro":9500},
  "despesas": [{"categoria":"Aluguel","valor":2500}],
  "carros": [{"car_id":"…","nome":"…","venda":60000,"compra":48000,"gastos":1500,"receitas":0,"lucro":10500}],
  "previstos_do_mes": [{"id":"…","categoria":"Impostos e taxas diversas","valor":2000}],
  "anuncios_por_carro": [{"car_id":null,"nome":null,"valor":50}],
  "estoque": {"carros":12,"valor":410000,"sem_custo":2} }
```

**Regras:**
- Só conta lançamento `confirmado`.
- Mês da venda = o maior entre `mes` do lançamento `venda:<id>` e o mês de `dia_da_venda(sold_at)`. Só carros com `status = 'sold'`.
- Carro vendido no mês entra com venda, compra e todos os lançamentos dele até aquele mês. Lançamento de carro vendido antes conta no próprio mês, em `gastos_de_vendidos_antes`. Lançamento de carro não vendido só aparece em `estoque`.
- Nunca somam: `compra:*`, `venda:*` e receitas em Entradas, Parcela de entrada e Financiamentos. Receita "Venda de veículos" **com** carro também não.
- Carro vendido sem valor de compra fica fora de todos os totais e entra em `pendencias`.
- `impostos` = despesas menos receitas de "Impostos e taxas diversas" sem carro.
- A pendência `previsto` lista só os previstos de meses **anteriores**. Os do próprio mês vão em `previstos_do_mes`: um imposto previsto não pode deixar o mês eternamente com pendência.
- `valor_de` é `mes_passado` quando já houve um valor confirmado, senão `cadastro`. `de_outro_mes` é o mês da conta (`AAAA-MM`, tirado da `ref`) quando ela veio de um mês fechado.
- Carro com `sold_price` vazio ou zero também fica fora dos totais, com a pendência `carro_sem_preco`.
- `anuncios_por_carro` vem vazio se o lançamento de anúncios do mês não está `confirmado`.
- `marketing_repetido` só existe se há `anuncios:*` confirmado no mês e o lançamento não está marcado `nao_repetido`.
- `estoque` não inclui vendidos nem arquivados.

- [ ] **Step 1: Testes que falham.** O principal monta o exemplo do desenho e confere `lucro = 9500`. Outros:
  - peça paga em novembro de carro vendido em janeiro conta em janeiro, e em nenhum outro mês;
  - multa de fevereiro desse carro conta em fevereiro;
  - somando os lucros de nov a fev, cada despesa aparece exatamente uma vez;
  - Financiamento de 40.000 num carro vendido por 60.000 não muda o lucro;
  - retorno do banco de 1.200 ligado ao carro soma no lucro dele; sem carro, em `outras_receitas`;
  - `para_conferir` e `descartado` não contam;
  - carro sem custo: `totais.carros` não o conta e ele aparece em `pendencias`;
  - loja só com carros sem custo: `carros = 0`, `lucro` igual a menos as despesas, pendências listadas;
  - as 3 formas de venda sem lançamento, com lançamento e com lançamento movido de mês;
  - mais de 1.000 lançamentos no mês somam todos;
  - trancado: `42501`. Loja B não vê a A.
- [ ] **Step 2: Rodar e ver falhar.** **Step 3: Escrever a função.** **Step 4: Rodar e ver passar.**
- [ ] **Step 5: Commit** `feat(financeiro): a conta do mês num lugar só (146)`

### Task 4: Fechar, reabrir e o que chega atrasado

**Files:** Modify `supabase/migrations/146_fechamento_do_mes.sql`. Test: `supabase/tests/fechamento.sql.test.mjs`.

**Interfaces — Produces:**
- Tabela `financeiro_fechamentos (id, user_id, mes, resumo jsonb, fechado_em, reaberto_em)`, um único fechamento ativo por loja e mês. A loja só lê; quem escreve são as funções.
- `financeiro_fechar_mes(p_mes date, p_lucro_visto numeric) returns jsonb` (o resumo guardado).
- `financeiro_reabrir_mes(p_mes date) returns void`.
- `financeiro_valor_certo(p_id uuid, p_valor numeric) returns date` (o mês em que a diferença entrou).
- `fechamento_do_mes(...)`: `fechado` vira `{"em": "…", "resumo": {…}}`.
- Gatilho `trg_mes_fechado` em `financial_entries`.

**Regras do gatilho:** inserir num mês fechado leva `mes` para o próximo mês aberto e mantém a `data`. Mudar ou apagar lançamento de mês fechado é recusado com "Este mês está fechado. Reabra para mudar.". Passam: `car_id` virar nulo (carro apagado), mudar só `previsto`, `nao_repetido` ou `descricao`, e apagar a conta da loja inteira.

**Fechar com conta por conferir:** ela não entrou no lucro, então vai junto para o próximo mês aberto e aparece lá como "Energia elétrica de janeiro". Nada se perde e nada trava.

- [ ] **Step 1: Testes que falham:**
  - fechar guarda o resumo; fechar de novo é recusado com "Este mês já está fechado.";
  - `p_lucro_visto` diferente do atual: "Os números mudaram. Confira de novo.", e nada é fechado;
  - fecha a partir do último dia do mês; antes disso: "Este mês ainda não acabou.";
  - despesa com data de janeiro fechado entra com `mes` fevereiro e `data` original. Com fevereiro também fechado, vai para março;
  - a equipe, trancada, vende um carro com data de janeiro fechado: a venda é gravada e conta em fevereiro;
  - apagar um carro vendido em janeiro fechado funciona, e o resumo guardado não muda;
  - apagar a loja em `auth.users` funciona com meses fechados;
  - imposto previsto de 2.000 em janeiro fechado, valor certo 2.300: janeiro intacto e despesa de 300 em fevereiro, "Diferença de janeiro/2027". Com 1.800: receita de 200. Rodar duas vezes não duplica. Com janeiro aberto: só troca o valor;
  - reabrir libera, registra `reaberto_em`, e fechar de novo cria outro registro;
  - conta `para_conferir` em janeiro, fechado assim mesmo: passa para fevereiro com `de_outro_mes = '2027-01'`, e confirmá-la reduz o lucro de fevereiro;
  - anúncios: `preparar` num mês fechado não muda nada;
  - trancado, as três funções recusam. Um `insert` direto em `financeiro_fechamentos` pelo login da loja é recusado.
- [ ] **Step 2: Rodar e ver falhar.** **Step 3: Escrever.** **Step 4: Rodar e ver passar.**
- [ ] **Step 5: Commit** `feat(financeiro): fechar e reabrir o mês (146)`

### Task 5: Textos, dados da tela e contas já existentes

**Files:**
- Create: `src/lib/fechamento.js`, `src/lib/fechamento.test.mjs`, `src/context/useFechamento.js`
- Modify: `src/lib/financeiro.js`, `src/context/useFinanceiro.js`

**Interfaces — Produces:**
- `mesInicial(hoje, mesesFechados) → 'AAAA-MM'`: o mês passado até o dia 15, se não está fechado; senão o atual.
- `textoDaPendencia(p, brl) → { titulo, acoes: [{ id, rotulo }] }`.
- `linhasDaConta(totais) → [{ rotulo, valor }]`, sem as linhas zeradas.
- `tituloDoLucro(dados) → string`: "Lucro de janeiro"; com o mês em andamento, "Lucro de janeiro até agora"; se só há carros sem valor de compra, "Ainda não dá para saber o lucro".
- `mudouDepoisDeFechar(dados) → number | null`.
- `useFechamento(mes) → { dados, carregando, erro, recarregar, confirmar(id, valor, previsto), descartar(id), naoERepetido(id), valorCerto(id, valor), informarCusto(carId, valor), fechar(), reabrir() }`. Ao trocar de mês: `financeiro_preparar_mes`, depois `fechamento_do_mes`. Resposta que chega depois de trocar de mês ou de trancar é ignorada.
- `buscarMesesFechados() → ['AAAA-MM']`, lido de `financeiro_fechamentos` com `reaberto_em` nulo.
- Ao abrir o Financeiro, em qualquer aba, prepara o mês passado e o atual: assim o Caixa também recebe as contas de um mês em que ninguém entrou.
- `financeiro.js`: `CATEGORIAS_PARTE_DA_VENDA`, `categoriaMudaDeValor(categoria)`, categoria `Telefone`. `contaDoVeiculo` deixa de somar as partes da venda.

- [ ] **Step 1: Testes que falham** para cada função acima, com os textos exatos:

| Pendência | Texto | Botões |
|---|---|---|
| `conta`, `mes_passado` | "Energia elétrica · mês passado R$ 640,00" | Confirmar, Mudar |
| `conta`, `cadastro` | "Energia elétrica · R$ 600,00?" | Confirmar, Mudar |
| `conta` com valor 0 | "Energia elétrica · quanto veio este mês?" | Informar |
| `conta` com `de_outro_mes` | "Energia elétrica de janeiro · …" | os mesmos |
| `previsto` | "Imposto de dezembro: já chegou o valor certo?" | Colocar valor |
| `carro_sem_custo` | "Onix 2020 vendido sem valor de compra" | Informar |
| `carro_sem_preco` | "Onix 2020 vendido sem valor de venda. Corrija na ficha dele, em Vendidos." | nenhum |
| `marketing_repetido` | "Marketing de R$ 1.500,00 é o mesmo gasto dos anúncios?" | É o mesmo, É outro |

  Mais de 3 carros sem valor de compra viram uma linha: "12 carros vendidos sem valor de compra" · Preencher. Um teste lê a 146 e confere que a lista de `CATEGORIAS_PARTE_DA_VENDA` é igual à do SQL.
- [ ] **Step 2: Rodar e ver falhar.** **Step 3: Implementar.**
  - `fetchFinancialEntries` busca só `situacao = 'confirmado'`: Caixa e ficha do carro nunca contam o que falta conferir.
  - `removeFinancialEntry`: com `ref` `fixo:` ou `anuncios:`, grava `descartado` em vez de apagar.
  - `saveRecurringExpense` com valor novo numa conta de valor fixo também corrige o lançamento do mês atual, se ele está confirmado e com o valor antigo.
  - `addFinancialEntry` avisa quando o mês mudou: "Janeiro já está fechado. Entrou em fevereiro."
  - `saveRecurringExpense` grava também `valor_muda` e `vence_mes_seguinte`.
  - `lancarFixasDoMes` fica até a Task 7, porque a tela atual ainda usa.
- [ ] **Step 4: Rodar e ver passar,** com `npm run build` e `npm run typecheck`. Commit `feat(financeiro): dados e textos do fechamento`

### Task 6: As janelas

**Files:** Create `src/views/ContasDeTodoMes.jsx`, `ValoresDeCompra.jsx`, `LancarGasto.jsx`. Modify `src/App.css`.

**Interfaces:**
- Consumes: `saveRecurringExpense`, `removeRecurringExpense`, `addFinancialEntry` (Task 5), `categoriaMudaDeValor`.
- Produces: `<ContasDeTodoMes aoFechar aoSalvar />`, `<ValoresDeCompra carros informarCusto aoFechar />`, `<LancarGasto mes aoFechar aoSalvar />`.

- [ ] **Step 1: Contas de todo mês:** na primeira vez, a lista já vem com Aluguel, Internet, Telefone, Energia elétrica, Água e esgoto, Contabilidade, Salários e comissões e Imposto (categoria `Impostos e taxas diversas`). A pessoa preenche só as que tem; linha sem valor e sem dia não é salva. Cada uma: valor, dia, "Muda de valor todo mês" (já marcado para energia, água, telefone e imposto) e "Vence no mês seguinte" (já marcado para imposto).
- [ ] **Step 2: Valores de compra:** todos os carros sem valor, vendidos no mês primeiro. Digitar, Enter, próximo. Cada linha salva sozinha e mostra se salvou ou não.
- [ ] **Step 3: Lançar gasto:** Valor, O que é, De qual carro (opcional), Data. "Mais opções": é uma entrada de dinheiro, mês a que se refere, valor previsto, descrição.
- [ ] **Step 4: Conferir no navegador** com dados falsos, em 1280 px e 390 px, claro e escuro: lista vazia, salvando, erro ao salvar, 60 carros sem valor. Guardar as imagens no relatório.
- [ ] **Step 5: Build, tipos e testes verdes.** Commit `feat(financeiro): janelas de contas, valores de compra e gasto`

### Task 7: A tela de fechamento

**Files:** Create `src/views/Fechamento.jsx`. Modify `src/views/Financeiro.jsx`, `src/views/CustosDoVeiculo.jsx`, `src/context/useFinanceiro.js`, `src/context/AppContext.jsx`, `src/App.css`.

**Interfaces — Consumes:** Task 5, Task 6 e `anuncio_gasto_por_carro` (Task 2).

- [ ] **Step 1: Fechamento,** com o desenho da seção 4 do spec. "Confirmar" resolve num toque; "Mudar" e "Informar" abrem o campo na própria linha, com Enter para salvar. Sem pendência: "Tudo certo para fechar." Fechar com pendência pede confirmação listando quais. Mês fechado mostra o resumo guardado, "Fechado em 02/02/2027", [Reabrir] e, se algo mudou, "Mudou depois do fechamento: R$ X".
- [ ] **Step 2: Ver detalhes:** a conta linha a linha, com [Colocar valor certo] nos previstos do mês, despesas por tipo, carros vendidos, anúncios por carro ("Estimativa: dividimos o gasto entre os carros que os clientes do anúncio viram"), dinheiro parado em estoque e [Imprimir] (`@media print` esconde menu e botões).
- [ ] **Step 3: Financeiro em duas abas:** Fechamento (primeira) e Caixa (a tela de hoje, sem o bloco de despesas fixas e com a janela nova de gasto). `lancarFixasDoMes` sai. Na ficha do carro: "Anúncios (estimado)" e, se vendido, "Lucro contando os anúncios".
- [ ] **Step 4: Conferir no navegador** com dados falsos, em 1280 px e 390 px, claro e escuro: loja vazia, só com pendências, tudo certo, fechada, fechada com diferença, sem conexão, e trancar com uma janela aberta. Guardar as imagens no relatório.
- [ ] **Step 5: Build, tipos e testes verdes.** Commit `feat(financeiro): tela de fechamento do mês`

### Task 8: Publicar e conferir

Cada passo em produção precisa do ok do João na hora. **Push na `main` publica o site sozinho.**

- [ ] **Step 1:** revisão final do ramo inteiro e todos os testes verdes.
- [ ] **Step 2: Só leitura:** 144, 145 e 146 ainda não existem; as definições de `carro_desempenho` e `dia_da_venda` na produção são as que o teste usou.
- [ ] **Step 3:** aplicar 144, 145 e 146 com `lock_timeout = '5s'`. O site antigo continua funcionando: as colunas novas têm valor padrão. Conferir: mesma quantidade e soma de lançamentos, todos com `mes`.
- [ ] **Step 4:** juntar na `main`. Conferir no endereço real com a conta de teste: preparar, confirmar uma conta, fechar e reabrir.
- [ ] **Step 5:** com uma loja escolhida pelo João, preencher contas e valores de compra e comparar o resultado com o fechamento que ela faz hoje.

**Para voltar atrás:** primeiro o site antigo, depois o bloco do fim da 146, da 145 e da 144. Os lançamentos `para_conferir` e `descartado` precisam sair antes, porque o site antigo contaria todos.
