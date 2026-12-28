# Financeiro, parte 1: senha e valor de compra protegido

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** abrir o Financeiro só com uma senha de 6 números e impedir que o login da loja leia valor de compra, gastos, lucro e margem sem ela.

**Architecture:** a senha é conferida no Postgres e libera a sessão daquele aparelho (`session_id` do JWT) por 30 minutos. Regras restritivas de RLS usam essa liberação, como a migração 136 faz com o 2FA. O valor de compra sai de `cars` para `carros_custo`, uma tabela trancada; um gatilho move o que a equipe digita.

**Tech Stack:** Supabase (Postgres, RLS, pgcrypto, Edge Functions em Deno), React 19 com Vite, testes em Node com PGlite.

**Spec:** `docs/superpowers/specs/2026-12-28-financeiro-trancado-design.md`, seções "Simples para quem usa", 1 e 2.

**Fora deste plano:** a tela de fechamento (parte 2) e o WhatsApp (parte 3). A tela Financeiro atual continua igual atrás da senha; a versão simples do mês chega na parte 2.

## Global Constraints

- Senha: exatamente 6 números, tratada sempre como texto. Recusar os seis iguais, `123456` e `654321`.
- Liberação de 30 minutos. Cinco erros seguidos bloqueiam por 15 minutos.
- Loja sem senha definida funciona como hoje.
- Senha errada **retorna** `ok: false`. Nunca `raise exception`: o rollback apagaria a contagem de erros.
- Toda tabela nova: RLS ligada, policy `exige_2fa` igual à da 136 e `revoke all` de `anon` e `authenticated` antes de conceder o mínimo.
- Toda função `security definer`: `set search_path = ''` e `revoke all ... from public, anon`.
- View recriada precisa de `security_invoker = true` e dos mesmos `grant`/`revoke`. A 112 perdeu isso e a 131 teve que consertar.
- Migrações podem rodar duas vezes sem erro.
- Senha e valores nunca vão para log.
- Textos de tela curtos, com palavras do dia a dia. Usar exatamente os textos deste plano.
- Commits locais na branch `feat/financeiro-trancado`. Push, migração em produção e publicação só com o ok do João.

## Review Focus

1. O dono abre no computador da loja e sai; a equipe continua usando o CRM. Deve trancar em 30 minutos, porque só o uso **dentro do Financeiro** renova. (Tarefa 3)
2. O celular dorme com a área aberta e acorda depois do prazo. Os valores não podem continuar na tela. (Tarefa 3)
3. A internet cai ao digitar a senha. A tela diz "Sem conexão", não "Senha errada". (Tarefa 3)
4. Senha começando com zero ou colada com espaço (`012 345`). Deve funcionar. (Tarefas 1 e 3)
5. A equipe informa o valor de um carro que já tem valor. O original fica, e a tela mostra "Já informado" em vez de fingir que salvou. (Tarefas 2 e 4)

## Arquivos

| Arquivo | Papel |
|---|---|
| `supabase/migrations/140_senha_do_financeiro.sql` | Senha, sessões liberadas e regras de acesso |
| `supabase/migrations/141_custo_protegido.sql` | `carros_custo`, gatilhos, cópia dos valores e views |
| `supabase/tests/financeiro.sql.test.mjs` | Testes das duas migrações em PGlite |
| `src/lib/trancaFinanceiro.js` e `.test.mjs` | Regras puras: senha, mensagens, prazo e custo |
| `src/context/useTrancaFinanceiro.js` | Estado da tranca e chamadas ao banco |
| `src/views/PortaoFinanceiro.jsx` | Tela da senha, aviso "aberto" e troca de senha |
| `supabase/functions/_shared/senhaFinanceiro.ts` e `.test.ts` | Gera a primeira senha |
| Alterados | `AppContext.jsx`, `App.jsx`, `Inventory.jsx`, `SoldCars.jsx`, `CustosDoVeiculo.jsx`, `Anuncios.jsx`, `AdminPanel.jsx`, `admin-metrics/index.ts`, `emitir-nf/index.ts` |

---

### Task 1: Senha no banco

**Files:**
- Create: `supabase/migrations/140_senha_do_financeiro.sql`
- Test: `supabase/tests/financeiro.sql.test.mjs`

**Interfaces:**
- Consumes: `public.mfa_ok()` (136), `financial_entries` (064), `recurring_expenses` (065).
- Produces:
  - `financeiro_acesso(user_id pk, senha_hash, tentativas, bloqueado_ate, atualizado_em)`
  - `financeiro_sessoes(session_id pk, user_id, expira_em)`
  - `financeiro_liberado() returns boolean`
  - `financeiro_estado() returns jsonb`: `{tem_senha, aberto, expira_em, bloqueado_ate}`
  - `financeiro_abrir(p_senha text) returns jsonb`: `{ok, expira_em, restam, bloqueado_ate}`
  - `financeiro_renovar() returns timestamptz`: nulo se já estiver fechado
  - `financeiro_trancar() returns void`
  - `financeiro_trocar_senha(p_atual text, p_nova text) returns jsonb`: `{ok, motivo, restam, bloqueado_ate}`, com `motivo` em `'atual_errada' | 'nova_invalida' | 'bloqueado'`
  - `admin_financeiro_definir_senha(p_user_id uuid, p_senha text) returns void`: só `service_role`
  - No teste: `sessao(uid, sid, fn)`, `q`, `um` e `caso`, no estilo de `exige2fa.sql.test.mjs`

- [ ] **Step 1: Criar a branch** `feat/financeiro-trancado` a partir da `main` atualizada. Se `fix/canal-desconectado` ainda não estiver na `main`, partir dela e avisar o João.

- [ ] **Step 2: Montar o banco de teste.** Usar `new PGlite({ extensions: { pgcrypto } })`, com `pgcrypto` de `@electric-sql/pglite/contrib/pgcrypto` criado no schema `extensions`. Copiar de `exige2fa.sql.test.mjs` os papéis, `auth.users`, `auth.mfa_factors`, `auth.jwt()` e `auth.uid()`. Criar `mfa_ok()` com o corpo da 136 e uma tabela `cars` mínima, depois rodar 064, 065 e a 140 **duas vezes**. As claims da sessão são `{ sub, role: 'authenticated', aal: 'aal1', session_id }`.

- [ ] **Step 3: Escrever os testes que falham.** `A` tem senha `048213`, `B` não tem; `S1` e `S2` são duas sessões de `A`. Cada loja tem um lançamento.

```js
await caso('loja sem senha: tudo como hoje', async () => {
  await sessao(B, SB, async () => {
    assert.equal((await um(`select public.financeiro_liberado() ok`)).ok, true);
    assert.equal((await q(`select * from public.financial_entries`)).length, 1);
  });
});

await caso('com senha e trancado: não lê nem grava', async () => {
  await sessao(A, S1, async () => {
    for (const t of ['financial_entries', 'recurring_expenses'])
      assert.equal((await q(`select * from public.${t}`)).length, 0, `${t} vazou`);
    await assert.rejects(db.query(
      `insert into public.financial_entries (user_id, tipo, categoria, valor) values ($1,'despesa','Luz',1)`, [A]),
      /row-level security/);
  });
});

await caso('ninguém lê a senha nem as sessões', async () => {
  await sessao(A, S1, async () => {
    for (const t of ['financeiro_acesso', 'financeiro_sessoes'])
      await assert.rejects(db.query(`select * from public.${t}`), /permission denied/);
    await assert.rejects(db.query(`select public.admin_financeiro_definir_senha($1,'999111')`, [A]), /permission denied/);
  });
});

await caso('senha certa abre só aquele aparelho; zero à esquerda conta', async () => {
  const r = await sessao(A, S1, () => um(`select public.financeiro_abrir('048213') r`));
  assert.equal(r.r.ok, true);
  await sessao(A, S1, async () => assert.equal((await q(`select * from public.financial_entries`)).length, 1));
  await sessao(A, S2, async () => assert.equal((await q(`select * from public.financial_entries`)).length, 0));
});

await caso('vence em 30 minutos e não renova depois de vencida', async () => {
  await db.query(`update public.financeiro_sessoes set expira_em = now() - interval '1 second' where session_id = $1`, [S1]);
  await sessao(A, S1, async () => {
    assert.equal((await um(`select public.financeiro_liberado() ok`)).ok, false);
    assert.equal((await um(`select public.financeiro_renovar() t`)).t, null);
  });
});

await caso('cinco erros bloqueiam, somando abrir e trocar senha; a certa não passa no bloqueio', async () => {
  const restam = [];
  for (const sql of [`financeiro_abrir('111222')`, `financeiro_trocar_senha('111222','777888')`,
                     `financeiro_abrir('111222')`, `financeiro_abrir('111222')`, `financeiro_abrir('111222')`])
    restam.push((await sessao(A, S1, () => um(`select public.${sql} r`))).r.restam);
  assert.deepEqual(restam, [4, 3, 2, 1, 0]);
  const r = (await sessao(A, S1, () => um(`select public.financeiro_abrir('048213') r`))).r;
  assert.equal(r.ok, false);
  assert.ok(r.bloqueado_ate);
});
```

  Mais quatro casos, com estas asserções:
  - `'trocar a senha fecha os outros aparelhos'`: com S1 e S2 abertas, trocar em S1 deixa `financeiro_liberado()` verdadeiro em S1 e falso em S2; a senha antiga deixa de abrir.
  - `'senha fraca é recusada'`: `'000000'`, `'123456'`, `'654321'`, `'12345'` e `'12a456'` retornam `motivo = 'nova_invalida'`, sem gastar tentativa. `admin_financeiro_definir_senha` levanta erro para as mesmas.
  - `'definir pelo admin limpa o bloqueio e fecha tudo'`: `tentativas = 0`, `bloqueado_ate` nulo e nenhuma sessão de A.
  - `'2FA pendente não abre'`: conta com fator verificado em `aal1` recebe erro `/duas etapas/` ao chamar `financeiro_abrir`.

- [ ] **Step 4: Rodar e ver falhar.** `node supabase/tests/financeiro.sql.test.mjs`. Esperado: erro de arquivo `140_senha_do_financeiro.sql` inexistente.

- [ ] **Step 5: Escrever a migração 140** com as interfaces acima. Decisões que os testes não mostram:
  - Hash com `extensions.crypt(senha, extensions.gen_salt('bf', 10))`.
  - Conferir a senha em uma função interna única, `financeiro_confere(p_user_id uuid, p_senha text) returns jsonb`, sem `grant`, usada por abrir e trocar. Ela lê a linha com `for update`, para tentativas simultâneas não furarem a contagem.
  - No quinto erro: `bloqueado_ate = now() + interval '15 minutes'` e `tentativas = 0`. Acerto zera as tentativas.
  - `financeiro_abrir` apaga as sessões vencidas da loja antes de gravar a nova.
  - `financeiro_liberado()` é `stable` e usada nas policies como `(select public.financeiro_liberado())`, igual à 136.
  - Policy restritiva `exige_financeiro`, `for all to authenticated`, em `financial_entries` e `recurring_expenses`.

- [ ] **Step 6: Rodar e ver passar.** Mesmo comando. Esperado: todos `ok` e código de saída 0. Rodar também `node supabase/tests/exige2fa.sql.test.mjs`, que deve continuar passando.

- [ ] **Step 7: Commit** `feat(financeiro): senha de 6 numeros conferida no banco`

---

### Task 2: Valor de compra fora de `cars`

**Files:**
- Create: `supabase/migrations/141_custo_protegido.sql`
- Test: `supabase/tests/financeiro.sql.test.mjs` (acrescentar)

**Interfaces:**
- Consumes: `financeiro_liberado()` e as funções de sessão do teste.
- Produces:
  - `carros_custo(car_id pk, user_id, valor numeric, observacoes text, atualizado_em)`. `authenticated` só tem `select`, com a policy da loja, `exige_2fa` e `exige_financeiro`.
  - `cars.custo_informado boolean not null default false`: a equipe lê; só o gatilho escreve.
  - `cars.purchase_price` e `cars.purchase_notes` continuam aceitando escrita e ficam sempre nulos.
  - `anuncio_desempenho`, `carro_desempenho` e `vendas_prontas_para_nf` com as mesmas colunas de hoje.

**Regras do gatilho `cars_guarda_custo()`**, `before insert or update`:

| Chegou | Área aberta ou loja sem senha | Trancada |
|---|---|---|
| Valor nulo | Não muda | Não muda |
| Valor maior que zero, sem valor guardado | Guarda | Guarda |
| Valor maior que zero, já há um guardado | Troca | Mantém o original |
| Valor zero | Apaga | Não muda |
| Observação nula | Não muda | Não muda |
| Observação vazia (`''`) | Apaga | Não muda |
| Observação com texto | Troca | Guarda; se já há uma, acrescenta em nova linha |

- [ ] **Step 1: Ampliar o banco de teste.** Criar `cars` com as colunas usadas pela 088 e pelas views, e as tabelas mínimas que as três views leem. Carregar `cria_veiculo_da_troca` da 088 com seu gatilho. Inserir **antes** da 141, todos da loja A: um carro vendido por 60000, com custo 48000 e observação (é o `CARRO_COM_CUSTO` e também o `VENDIDO_COM_CUSTO` dos testes), um com custo zero e um sem custo. Rodar a 141 duas vezes. Antes destes casos, redefinir a senha de A para `048213` pela função de admin, o que também fecha as sessões abertas na Task 1.

- [ ] **Step 2: Escrever os testes que falham:**

```js
await caso('cópia: todo custo maior que zero foi guardado e saiu de cars', async () => {
  assert.deepEqual(await um(`select count(*)::int n, sum(valor)::int total from public.carros_custo where valor > 0`), { n: 1, total: 48000 });
  assert.equal((await um(`select count(*)::int n from public.cars where purchase_price is not null or purchase_notes is not null`)).n, 0);
  assert.equal((await um(`select custo_informado c from public.cars where id = $1`, [CARRO_COM_CUSTO])).c, true);
});

await caso('equipe trancada: cadastra com custo, não vê de volta', async () => {
  await sessao(A, S1, async () => {
    const c = await um(`insert into public.cars (user_id, brand, model, year, price, purchase_price, status)
                        values ($1,'Fiat','Uno',2015,30000,22000,'available') returning *`, [A]);
    assert.equal(c.purchase_price, null);
    assert.equal(c.custo_informado, true);
    assert.equal((await q(`select * from public.carros_custo`)).length, 0);
  });
  assert.equal(Number((await um(`select valor from public.carros_custo order by atualizado_em desc limit 1`)).valor), 22000);
});

await caso('equipe trancada não troca nem apaga custo existente', async () => {
  await sessao(A, S1, () => q(`update public.cars set purchase_price = 1, custo_informado = false where id = $1`, [CARRO_COM_CUSTO]));
  await sessao(A, S1, () => q(`update public.cars set purchase_price = 0 where id = $1`, [CARRO_COM_CUSTO]));
  assert.equal(Number((await um(`select valor from public.carros_custo where car_id = $1`, [CARRO_COM_CUSTO])).valor), 48000);
  assert.equal((await um(`select custo_informado c from public.cars where id = $1`, [CARRO_COM_CUSTO])).c, true);
});

await caso('views: trancada não mostra lucro; aberta mostra', async () => {
  const ler = () => um(`select purchase_price, margem from public.carro_desempenho where car_id = $1`, [VENDIDO_COM_CUSTO]);
  assert.deepEqual(await sessao(A, S1, ler), { purchase_price: null, margem: null });
  await sessao(A, S1, () => q(`select public.financeiro_abrir('048213')`));
  assert.equal(Number((await sessao(A, S1, ler)).margem), 12000); // vendido por 60000, custo 48000
});
```

  Mais estes casos:
  - `'aberta: troca e apaga'`: valor 50000 substitui; valor 0 deixa `custo_informado` falso.
  - `'observação trancada acrescenta'`: `'A'` seguida de `'B'` vira `'A\nB'`.
  - `'venda pela equipe trancada lança no caixa uma vez'`: vender, voltar para `available` e vender de novo deixa uma linha `venda:<id>`, com `tipo = 'receita'`, `categoria = 'Venda de veículos'`, `origem = 'automatico'`, valor igual ao `sold_price` e data igual à de `sold_at` em UTC.
  - `'cadastro com custo lança a compra'`: uma linha `compra:<id>`, `categoria = 'Compra de veículos'`. Informar o custo depois, por edição ou venda, não lança.
  - `'troca pela equipe trancada'`: o carro da troca nasce com `custo_informado = true`, custo igual a `trade_in_value` e **sem** linha `compra:`.
  - `'anuncio_desempenho'`: trancada, `vendas_com_custo = 0` e `lucro = 0`; aberta, os valores reais.
  - `'views continuam com security_invoker'`: `pg_class.reloptions` das três contém `security_invoker`, e a loja B não vê carros de A.
  - `'excluir o carro apaga o custo'`.
  - `'authenticated não grava em carros_custo'`: insert e update recebem `/permission denied/`.

- [ ] **Step 3: Rodar e ver falhar.** `node supabase/tests/financeiro.sql.test.mjs`. Esperado: arquivo da 141 inexistente.

- [ ] **Step 4: Escrever a migração 141**, em uma transação, nesta ordem:
  1. `carros_custo`, com `car_id references cars(id) on delete cascade deferrable initially deferred`. Precisa ser adiada: o gatilho `before insert` grava o custo antes de o carro existir. Testado em PGlite.
  2. Coluna `custo_informado`.
  3. Cópia de `cars` com `on conflict do nothing`, seguida de um bloco `do` que compara quantidade e soma e levanta erro se divergirem. Só então esvaziar as colunas. Na segunda execução não há o que copiar, e isso não é erro.
  4. `cars_guarda_custo()` e o gatilho, ambos depois da cópia. `security definer`. Falha ao guardar custo **derruba** a gravação: perder o valor em silêncio é pior.
  5. `cars_lanca_no_caixa()`, `after insert or update of status`, `security definer`, com `on conflict (user_id, ref) where ref is not null do nothing`. Lança a compra só no insert com custo e sem `origem_troca_de`; a venda, na passagem para `sold` com `sold_price > 0`. Falha aqui vira `raise warning`, como na 088: não pode derrubar a venda.
  6. As três views. `anuncio_desempenho` e `carro_desempenho` são as da 139 com `c.purchase_price` trocado por `cc.valor`, de um `left join carros_custo cc on cc.car_id = c.id`. `vendas_prontas_para_nf` é a da 112 com `tem_preco_compra` igual a `c.custo_informado`.
  7. No fim, em comentário, o SQL para voltar atrás: remover os gatilhos, devolver `valor` e `observacoes` para `cars` e recriar as views da 139 e da 112.

- [ ] **Step 5: Rodar e ver passar.** Mesmo comando. Esperado: todos `ok`, incluindo os da Task 1.

- [ ] **Step 6: Commit** `feat(financeiro): valor de compra sai de cars e fica trancado`

---

### Task 3: Tranca no navegador

**Files:**
- Create: `src/lib/trancaFinanceiro.js`, `src/lib/trancaFinanceiro.test.mjs`, `src/context/useTrancaFinanceiro.js`
- Modify: `src/context/AppContext.jsx` (cargas nas linhas 479-560, `addInventoryCar` 872-915, `updateInventoryCar` 960-1010, `sellCar` 1347-1361, `value` a partir de 2307)

**Interfaces:**
- Consumes: as RPCs da Task 1, `carros_custo` e `cars.custo_informado`.
- Produces, em `src/lib/trancaFinanceiro.js`:
  - `limparSenha(texto) => string`: só dígitos, no máximo 6
  - `mensagemDaTentativa(resposta, agora) => string`
  - `expirou(expiraEm, agora) => boolean`
  - `deveRenovar(ultimaRenovacaoMs, agoraMs) => boolean`: verdadeiro a partir de 5 minutos
  - `comCusto(carro, custos) => carro`: preenche `purchase_price` e `purchase_notes`; sem custo guardado, mantém o que veio de `cars`
  - `custoParaGravar(valor, aberto) => number | null`
- Produces, em `useAppContext()`:
  - `tranca: { temSenha, aberto, trancado, expiraEm, fechouSozinho }`, com `trancado = temSenha && !aberto`
  - `abrirFinanceiro(senha) => Promise<{ ok, mensagem }>`
  - `trancarFinanceiro() => Promise<void>`
  - `usouFinanceiro() => void`
  - `trocarSenhaFinanceiro(atual, nova) => Promise<{ ok, mensagem }>`
  - `custos: Record<carId, { valor, observacoes }>`

- [ ] **Step 1: Escrever os testes que falham** em `src/lib/trancaFinanceiro.test.mjs`, no estilo de `canalCaido.test.mjs`:

```js
const agora = new Date('2026-12-28T12:00:00Z');
assert.equal(limparSenha(' 012 345 '), '012345');
assert.equal(limparSenha('1234567'), '123456');

assert.equal(mensagemDaTentativa({ ok: false, restam: 3 }, agora), 'Senha errada. Você ainda pode tentar 3 vezes.');
assert.equal(mensagemDaTentativa({ ok: false, restam: 1 }, agora), 'Senha errada. Você ainda pode tentar 1 vez.');
assert.equal(mensagemDaTentativa({ ok: false, restam: 0, bloqueado_ate: '2026-12-28T12:14:10Z' }, agora), 'Muitas tentativas. Tente de novo em 15 minutos.');
assert.equal(mensagemDaTentativa({ ok: false, bloqueado_ate: '2026-12-28T12:00:30Z' }, agora), 'Muitas tentativas. Tente de novo em 1 minuto.');
assert.equal(mensagemDaTentativa({ ok: false, motivo: 'nova_invalida' }, agora), 'Escolha outra senha. Essa é fácil de adivinhar.');
assert.equal(mensagemDaTentativa(null, agora), 'Sem conexão. Tente de novo.');

assert.equal(expirou('2026-12-28T11:59:59Z', agora), true);
assert.equal(expirou('2026-12-28T12:00:01Z', agora), false);
assert.equal(expirou(null, agora), true);
assert.equal(deveRenovar(0, 4 * 60_000), false);
assert.equal(deveRenovar(0, 5 * 60_000), true);

assert.equal(comCusto({ id: 'a', purchase_price: null }, { a: { valor: 48000, observacoes: 'x' } }).purchase_price, 48000);
assert.equal(comCusto({ id: 'a', purchase_price: 10 }, {}).purchase_price, 10); // antes da 141
assert.equal(custoParaGravar('', true), 0);      // dono apagou
assert.equal(custoParaGravar('', false), null);  // equipe deixou em branco
assert.equal(custoParaGravar(undefined, true), null);
assert.equal(custoParaGravar('48000.5', false), 48000.5);
```

- [ ] **Step 2: Rodar e ver falhar.** `node src/lib/trancaFinanceiro.test.mjs`. Esperado: módulo não encontrado.

- [ ] **Step 3: Implementar `src/lib/trancaFinanceiro.js`.** Rodar de novo; esperado: todos `ok`.

- [ ] **Step 4: Implementar `useTrancaFinanceiro({ userId, aoAbrir, aoTrancar })`.** Comportamento:
  - Lê `financeiro_estado` ao entrar. Se a RPC não existir (código `PGRST202`), considera a loja sem senha. Em outro erro, tenta de novo ao voltar o foco e mantém trancado.
  - Um relógio tranca no horário de `expiraEm`. O mesmo teste roda em `visibilitychange` e `focus`, porque o relógio para enquanto o celular dorme. Nos dois casos, `fechouSozinho = true`.
  - Trancar chama `aoTrancar` **antes** da RPC: os valores somem da tela mesmo sem internet.
  - `usouFinanceiro` chama `financeiro_renovar` quando `deveRenovar`. Resposta nula tranca.
  - Trocar de usuário ou sair zera tudo.

- [ ] **Step 5: Ligar no `AppContext`.**
  - `aoAbrir`: busca lançamentos, despesas fixas e custos. `aoTrancar`: esvazia os três.
  - Criar `fetchCustos(uid)`, que lê `car_id, valor, observacoes`, e chamá-lo depois de `fetchRecurringExpenses` nas três cargas (`carregarTudoRef`, `INITIAL_SESSION` e `SIGNED_IN`).
  - Em `addInventoryCar` e `updateInventoryCar`, usar `custoParaGravar(valor, !tranca.trancado)`. Depois de salvar ou vender com a área aberta, chamar `fetchCustos`.
  - Remover os `addFinancialEntry` de `compra:` e `venda:`, que agora são do banco. Com a área aberta, chamar `fetchFinancialEntries` no lugar.
  - Tirar `purchase_price` e `purchase_notes` do `console.log` de `addInventoryCar`.

- [ ] **Step 6: Conferir.** `npm run build` termina sem erro, `npx eslint` nos arquivos alterados não mostra erro novo e `grep -nE "ref: .(venda|compra):" src/context/AppContext.jsx` não encontra nada.

- [ ] **Step 7: Commit** `feat(financeiro): tranca no navegador e valores fora da memoria`

---

### Task 4: Telas simples

**Files:**
- Create: `src/views/PortaoFinanceiro.jsx`
- Modify: `src/App.jsx:681` e a barra lateral, `src/views/CustosDoVeiculo.jsx`, `src/views/Inventory.jsx` (180-189, 552, 604-612, 692, 1295-1345), `src/views/SoldCars.jsx:186`, `src/views/Anuncios.jsx:67-80`

**Interfaces:**
- Consumes: tudo que a Task 3 expõe em `useAppContext()`, mais `comCusto` e `limparSenha`.
- Produces: `PortaoFinanceiro({ children })` (padrão) e `AvisoFinanceiroAberto()` (nomeado).

- [ ] **Step 1: Tela da senha.** `PortaoFinanceiro` mostra `children` se não estiver trancado. Senão, só isto, centralizado, seguindo o visual de `DesafioMFA.jsx`:

```
            [cadeado]
           Financeiro
  Digite a senha de 6 números

          [ • • • • • • ]

            [  Abrir  ]

   Esqueceu? Fale com a Amply.
```

  - Campo `type="password"`, `inputMode="numeric"`, `autoComplete="off"`, valor por `limparSenha`. "Abrir" só habilita com 6 números; Enter funciona.
  - Erro abaixo do campo, com `role="alert"`; o campo limpa e recebe o foco. Em falta de conexão, mantém o que foi digitado.
  - Com `fechouSozinho`, o texto é "Fechou sozinho por segurança. Digite a senha para voltar."
  - Enquanto o estado carrega, mostra o carregamento padrão, nunca o conteúdo.

- [ ] **Step 2: Rota e aviso.** Em `App.jsx`, envolver a rota `/financeiro` com o portão. Dentro dele, `onPointerDown` e `onKeyDown` chamam `usouFinanceiro`; nenhuma outra tela chama. `AvisoFinanceiroAberto` aparece na barra lateral só com `temSenha && aberto`: "Financeiro aberto" e o botão "Trancar".

- [ ] **Step 3: Trocar senha.** No topo do Financeiro aberto, um link discreto "Trocar senha", só para loja com senha. Abre uma janela com "Senha atual", "Senha nova" e "Repita a senha nova", e o botão "Salvar". Se as novas diferem: "As senhas novas não são iguais." No sucesso: "Senha trocada."

- [ ] **Step 4: Ficha do carro.**
  - `CustosDoVeiculo` retorna `null` quando `tranca.trancado`, sem aviso. A conta usa `comCusto(car, custos)`.
  - No formulário do estoque, o carro inicial passa por `comCusto`. Trancado e com `custo_informado`, "Valor de compra" mostra o texto "Já informado" no lugar do campo, e o rótulo da observação vira "Acrescentar observação".
  - Na ficha de compra (1295-1345), usar `comCusto`.
  - Na venda, `pedeCusto = !car?.custo_informado && !(Number(car?.purchase_price) > 0)`.

- [ ] **Step 5: Anúncios.** Incluir `tranca.aberto` nas dependências do `useEffect` da linha 67, para o lucro sumir ou aparecer sem recarregar a página. Os "—" que já existem continuam.

- [ ] **Step 6: Conferir.** `npm run build` e `npx eslint` nos arquivos alterados. A conferência no navegador fica na Task 6, porque depende do banco.

- [ ] **Step 7: Commit** `feat(financeiro): tela da senha e ficha do carro sem valores para a equipe`

---

### Task 5: Primeira senha e nota fiscal

**Files:**
- Create: `supabase/functions/_shared/senhaFinanceiro.ts`, `supabase/functions/_shared/senhaFinanceiro.test.ts`
- Modify: `supabase/functions/admin-metrics/index.ts` (depois de `remover_2fa`, linha 171), `src/views/AdminPanel.jsx` (691 e 1058-1067), `supabase/functions/emitir-nf/index.ts` (70-80, 142 e 186)

**Interfaces:**
- Consumes: `admin_financeiro_definir_senha` e `carros_custo`.
- Produces: `gerarSenha(sortear?: () => number): string`; ação `financeiro_definir_senha` com `{ user_id }`, que responde `{ ok: true, senha }`.

- [ ] **Step 1: Escrever o teste que falha:**

```ts
Deno.test('gera 6 números, com zero à esquerda, e pula senha fraca', () => {
  const fila = [111111, 123456, 654321, 48213];
  assertEquals(gerarSenha(() => fila.shift()!), '048213');
  for (let i = 0; i < 200; i++) assertMatch(gerarSenha(), /^[0-9]{6}$/);
});
```

- [ ] **Step 2: Rodar e ver falhar.** `deno test supabase/functions/_shared/senhaFinanceiro.test.ts`. Esperado: módulo não encontrado.

- [ ] **Step 3: Implementar `gerarSenha`** com `crypto.getRandomValues` como sorteio padrão, entre 0 e 999999. Rodar de novo; esperado: `ok`.

- [ ] **Step 4: Ação no `admin-metrics`.** Exige `user_id`, gera, chama a RPC e devolve a senha uma única vez. O log registra a loja e quem pediu, nunca a senha.

- [ ] **Step 5: Botão no `/admin`.** "Senha financeiro", ao lado de "2FA" e no mesmo estilo. Confirmação: "Criar uma senha nova do Financeiro para {loja}? A senha atual deixa de funcionar. Confirme antes que está falando com o dono." Depois, mostra: "Senha do Financeiro: 048213. Passe só para o dono. Ela não aparece de novo."

- [ ] **Step 6: `emitir-nf`.** Buscar `valor` em `carros_custo` com o cliente `admin`, por `car_id` e `user_id`, e usar `custo?.valor ?? carro.purchase_price` nas linhas 142 e 186. A alternativa mantém a função certa antes da migração. Conferir com `deno check supabase/functions/emitir-nf/index.ts supabase/functions/admin-metrics/index.ts`, sem erro novo.

- [ ] **Step 7: Commit** `feat(financeiro): primeira senha pelo admin e nota lendo o custo protegido`

---

### Task 6: Publicar e conferir

Cada passo em produção precisa do ok do João na hora. Ordem ajustada pela revisão final: as funções vão antes do banco, porque a `emitir-nf` nova ainda sabe ler `cars.purchase_price`. O site é sempre o último.

- [x] **Step 1: Tudo verde.** `node supabase/tests/financeiro.sql.test.mjs`, `node supabase/tests/exige2fa.sql.test.mjs`, `node` em `src/lib/*.test.mjs` e `src/context/*.test.mjs`, `node --experimental-strip-types` em `supabase/functions/_shared/*.test.ts`, `npm run build` e `npm run typecheck`.

- [x] **Step 2: Conferir produção, só leitura.** Feito em 28/12/2026, às 13h30. Repetir as contagens logo antes do Step 4. Resultado:
  - Nada impede a publicação. `carros_custo` e as tabelas da 140 ainda não existem. `pgcrypto` está em `extensions`.
  - As três views e a `cria_veiculo_da_troca` são iguais às do repositório, e a 141 foi testada localmente por cima das definições da produção. Nenhuma outra view, função ou tarefa agendada cita os custos.
  - Gatilhos: só `trg_veiculo_da_troca` em `cars` e `protege_plano` em `company_settings`. `nf_base_modo` não tem valor padrão. `cars` não está na publicação do Realtime.
  - 147 carros em 4 lojas. Só 1 carro tem valor de compra, nenhum tem observação, nenhum tem custo sem loja. 63 lançamentos e 1 despesa fixa.
  - 1 loja emite nota. `emitir-nf` (v9) e `admin-metrics` (v40) estão com `verify_jwt` ligado e são iguais às da `main`.
  - O Postgres registra o texto do comando que falha, mas não os valores enviados pelo site (`log_parameter_max_length_on_error = 0`).
  - A tabela de histórico de migrações parou em abril, então ela não diz o que já foi aplicado.
  - **Push na `main` publica o site sozinho** (Vercel). Só juntar no Step 6.
  - Às 13h37 a tela nova de Anúncios e a `142_anuncios_painel.sql` foram publicadas por outra sessão, **antes** da 141. Já estão juntas neste ramo. A `ligar_venda` da 142 trocaria o custo guardado depois da 141, então a `143_ligar_venda_custo_guardado.sql` corrige e entra na mesma hora.

  O que foi conferido:
  - A 139 é a última migração aplicada, e `pgcrypto` está no schema `extensions`.
  - As três views estão como na 139 e na 112. Nenhuma outra view ou função criada à mão cita `purchase_price`, `purchase_notes`, `financial_entries` ou `recurring_expenses`.
  - Gatilhos de `cars` (no repositório só existe `trg_veiculo_da_troca`) e tabelas em `pg_publication_tables`.
  - Carros com custo ou observação e `user_id` nulo: precisa ser zero, senão a 141 para.
  - Quantidade e soma de `purchase_price > 0` por loja.
  - Quantas lojas têm `nf_ativo`, e o `verify_jwt` atual das duas funções, para manter igual.
  - Se o Postgres registra em log o texto dos comandos que falham.
  - Se o push na `main` publica o site sozinho. Se publicar, não juntar antes do Step 6.

- [ ] **Step 3: Publicar `emitir-nf` e `admin-metrics`.** Tudo continua como hoje.

- [ ] **Step 4: Aplicar 140, 141 e 143, nesta ordem e em seguida,** com `set lock_timeout = '5s'`. Sem senha definida, nada tranca. Conferir: mesma quantidade e soma em `carros_custo`; nenhum `purchase_price` ou `purchase_notes` preenchido em `cars`; `custo_informado` igual à contagem de `valor > 0`. Daqui até o Step 6 o CRM antigo mostra o valor de compra vazio, e um valor de compra ou uma observação digitados nele substituem os guardados (a janela de venda e a "Quem comprou?" pedem o valor em todo carro): fazer em seguida, fora do horário de movimento. Se a 141 ou a 142 rodar de novo, rodar a 143 outra vez.

- [ ] **Step 5: Conferir no navegador, local,** com uma conta de teste indicada pelo João e uma senha criada no `/admin`, em tela de computador e de celular:
  - loja sem senha, e loja com verificação em duas etapas: os custos aparecem depois do login;
  - sem a senha: estoque, ficha, venda e Anúncios não mostram compra, gastos, lucro nem margem;
  - no console, com o login da loja, `carros_custo`, `financial_entries` e `carro_desempenho` não devolvem valores;
  - cadastrar, editar, vender e receber troca funcionam trancado;
  - com a senha: os valores voltam. "Trancar" some com eles na hora;
  - o navegador não oferece salvar a senha do Financeiro;
  - uma segunda janela anônima continua trancada.

- [ ] **Step 6: Publicar o site** e repetir no endereço real: sem a senha nada aparece, e uma segunda janela continua trancada.

- [ ] **Step 7: Criar a senha de cada loja** pelo `/admin`, só com o site novo no ar e quando o João combinar com o dono. **Na mesma hora, recarregar o CRM em todos os aparelhos da loja:** uma aba com o site antigo continua mostrando os custos.

**Para voltar atrás, nesta ordem:**
1. `delete from public.financeiro_acesso` abre todas as lojas (com `where user_id = '<loja>'`, só uma). A equipe volta a ver os custos: avisar os donos.
2. Voltar o site antigo.
3. Rodar o SQL do fim da 141, com os blocos da 139, da 112, da 131 e a seção 4 da 142.
4. Pedir às lojas que recarreguem o CRM.

Nunca voltar o banco com o site novo no ar: as vendas deixariam de entrar no caixa.
