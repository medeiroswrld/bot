# Financeiro trancado, com lançamento por WhatsApp e fechamento do mês

Data: 28/12/2026. Situação: aguardando aprovação.

Este documento cobre a **etapa 1**. Promissórias (etapa 2) e a integração de notas (etapa 3) terão desenho próprio.

## Para quê

A loja controla o dinheiro em caderno. O dono quer fechar o mês no CRM sem redigitar tudo, e os funcionários não podem ver o lucro da empresa.

Dá certo quando:

- duas pessoas autorizadas mandam compra, venda, gasto e despesa por WhatsApp, e o sistema organiza;
- o dono abre o mês e vê o que falta, confere e fecha;
- quem usa o CRM sem a senha do financeiro não consegue ver valor de compra, gastos, lucro ou margem pelo CRM nem consultando o banco com o login da loja.

## O que foi pedido

- Dois números enviam as informações do financeiro. O CRM organiza para facilitar o fechamento.
- Tudo dentro do CRM atual, sem sistema externo.
- O acesso à área do financeiro é limitado.
- Entram: compra, venda, custo e lucro por carro, despesas do mês e impostos, que chegam para pagar um mês depois.

## Fora desta etapa

- Login individual por funcionário.
- Promissórias: lançamento, entrada, parcelas e cobrança.
- Emissão ou importação automática de notas.
- Leitura de grupos de WhatsApp.
- Marcar carro como vendido por mensagem. A venda continua na tela de venda, que cuida de contrato, comprador e anúncio de origem.

## O que faria isto dar errado

- Esconder só na tela e deixar o dado acessível pelo banco.
- O bot adivinhar carro ou valor. Na dúvida, ele pergunta ou deixa para conferência.
- Mensagem do financeiro aparecer em Conversas, virar lead ou receber resposta do bot de vendas.
- A tranca impedir a equipe de cadastrar carro ou registrar venda.

## Simples para quem usa

Pedido do João em 28/12: quem usa vem do caderno e não pode se assustar com a tela.

- A senha do financeiro tem **6 números**, como a de um aplicativo de banco.
- Cada tela mostra uma coisa principal e um botão principal. O resto fica em "Ver detalhes".
- Palavras do dia a dia: "gastos", "falta resolver", "lucro do mês". Nada de "competência", "demonstrativo" ou "lançamento automático".
- Erro diz o que fazer, em uma frase.
- A equipe não vê avisos de bloqueio espalhados pelo CRM. O que ela não pode ver simplesmente não aparece.
- O fechamento abre só com o que falta resolver, o lucro do mês e o botão de fechar. As contas por carro e o Caixa ficam em "Ver detalhes".

## Como é hoje

- Cada loja tem um login só. As regras do banco liberam tudo que tem o `user_id` dela.
- `cars.purchase_price` vai para o navegador de todos, porque o estoque é lido com `select('*')`.
- O lucro também sai em `anuncio_desempenho` e `carro_desempenho`, e nas telas Financeiro, Anúncios, Desempenho e Custos do veículo.
- Já existem `financial_entries` (lançamentos) e `recurring_expenses` (despesas fixas).
- Os lançamentos automáticos de compra e venda são criados pelo navegador da equipe. Com a tabela trancada, isso pararia de funcionar.
- O webhook lê texto, foto e áudio. PDF é descartado já na leitura da mensagem (`parseInboundMessage`).
- O bucket `chat-media` é público para quem tem a URL. Comprovante não pode ir para lá.

## Caminhos considerados

**Onde fica**

1. **Área trancada dentro do CRM (escolhido pelo João).** Usa os carros e as vendas que já existem.
2. Área separada com login próprio. Descartada: o pedido é não ter sistema externo.
3. Sistema à parte com banco próprio. Descartado: carros e vendas seriam copiados e poderiam divergir.

**Como trancar (proposta)**

1. **Senha do financeiro, conferida no banco (recomendado).** O login da loja continua igual. A senha libera só aquele aparelho, por tempo limitado. Limite: não registra qual pessoa abriu, porque o login é compartilhado.
2. Login por funcionário, com cargos. Mostra quem fez o quê, mas exige rever as regras de todas as tabelas. Fica para quando houver necessidade de controlar mais que o financeiro.
3. Esconder o menu. Descartado: não protege o dado.

## 1. A tranca

**Para quem usa:** o menu Financeiro mostra um cadeado. A pessoa digita a senha e a área abre por 30 minutos, renovados com o uso. Há um botão "Trancar agora".

- Cinco erros seguidos bloqueiam novas tentativas por 15 minutos.
- A liberação vale para a sessão daquele aparelho (`session_id` do JWT). Abrir no celular do dono não abre no computador da loja.
- A primeira senha é criada pela Amply no `/admin` e entregue ao dono, que a troca informando a atual. Senha esquecida também se resolve no `/admin`. Recuperar pelo e-mail da loja não serve, porque o login é compartilhado.
- Loja sem senha definida continua funcionando como hoje, sem tranca. O lançamento por WhatsApp só pode ser ligado depois que houver senha.

**No banco:**

- `financeiro_acesso`: hash da senha, tentativas e bloqueio. Ninguém lê pelo navegador.
- `financeiro_sessoes`: sessão liberada e validade. Também fechada.
- `financeiro_liberado()`: verdadeiro se a loja não tem senha ou se a sessão atual está liberada. Segue o modelo de `mfa_ok()`, da migração 136.
- Uma regra restritiva com essa função, além da `exige_2fa`, em `financial_entries`, `recurring_expenses` e em todas as tabelas novas do financeiro.

## 2. Valor de compra fora do alcance da equipe

Uma tabela nova e trancada, `carros_custo`, guarda o valor de compra e as observações da compra. As observações entram porque são texto livre e podem conter o valor.

A equipe continua podendo **informar** o valor de compra no cadastro e na venda, mas não consegue mais **ver**:

- um gatilho em `cars` move o que for digitado para `carros_custo` e deixa a coluna original vazia;
- sem a senha, só preenche se ainda não houver valor. Alterar um valor existente exige a área aberta;
- salvar o carro com o campo vazio não apaga nada;
- os valores atuais são copiados e conferidos antes de a coluna ser esvaziada.

O que precisa acompanhar a mudança:

| Onde | Ajuste |
|---|---|
| `anuncio_desempenho`, `carro_desempenho` | Leem de `carros_custo`. Com a área trancada, lucro e margem aparecem como "—". |
| `vendas_prontas_para_nf` | Continua dizendo se há valor de compra, sem mostrar o valor. |
| `emitir-nf` | Lê de `carros_custo` com a chave do servidor. |
| `cria_veiculo_da_troca` | Continua gravando em `cars`; o gatilho move o valor. |
| Lançamentos automáticos de compra e venda | Passam do navegador para um gatilho no banco, com os mesmos `ref` de hoje. |
| Custos do veículo | Aparece só com a área aberta. |

**O que a equipe ainda consegue saber:** o preço de venda e o valor aceito na troca, que fazem parte da negociação. Além disso, se a loja calcula o imposto sobre a margem, a base que sai na nota revela essa margem a quem lê a nota. A opção "Como a base de cálculo é apurada" só muda com a área aberta (pedido do João em 28/12), para ninguém descobrir o custo trocando a opção e emitindo uma nota de teste.

## 3. Lançamento por WhatsApp

```
Pessoa: [foto da nota] peça do Onix ABC1D23, 800
Bot:    Peças, R$ 800,00, Onix ABC1D23, hoje. Certo?
        [Certo] [Corrigir] [Cancelar]
Pessoa: Certo
Bot:    Anotado.
```

**Quem pode:** a loja cadastra nome e telefone de quem pode mandar, em "Quem manda os gastos", dentro da área trancada. Começa com dois. Só esses números lançam.

**Para qual número:** funciona em qualquer número conectado da loja. A recomendação é um chip só do financeiro, fora dos celulares da equipe. No número de vendas, a mensagem não aparece no CRM, mas continua visível nos celulares que usam aquele WhatsApp. Essa escolha não muda a construção.

Se um número for marcado como "só financeiro", mensagens de telefones não autorizados nele são ignoradas, sem resposta.

**Desvio no webhook:** acontece depois de descobrir a loja e **antes** de criar conversa, lead, notificação ou chamar o bot de vendas. Vale também para as respostas enviadas pelo celular da loja a esses telefones. Se a consulta de autorizados falhar, o webhook devolve erro para a Meta reenviar: seguir em frente poderia expor a mensagem, e responder "ok" a perderia.

Conversas antigas desses telefones no CRM não são apagadas. O dono decide se quer removê-las.

**O que ele lê:** texto, áudio, foto e PDF. O arquivo vai para um bucket privado e só abre com a área destrancada.

**O que ele entende:**

| Tipo | Exemplo | Resultado |
|---|---|---|
| Gasto de carro | "peça do Onix ABC1D23 800" | Despesa ligada ao carro |
| Despesa da loja | "luz 640" | Despesa sem carro |
| Compra | "comprei o HB20 XYZ9A88 por 48 mil" | Valor de compra do carro e saída no Caixa. Se ele ainda não está no estoque, espera pela placa. |
| Venda | "vendi o Onix por 62 mil" | Confere com a venda do CRM. Se não existe ou o valor difere, vai para conferência. |
| Imposto | "guia de dezembro 2.000, vence dia 20" | Imposto de dezembro, vencendo em janeiro |

**Regras:**

- Procura o carro primeiro pela placa, depois pelo modelo. Se houver mais de um, pergunta qual.
- Faltou valor, carro ou mês do imposto: pergunta uma vez. Sem resposta, vai para "Para conferir".
- Só entra na conta o que foi confirmado, no WhatsApp ou na tela.
- A mesma mensagem reenviada pela Meta não gera dois lançamentos. Mesmo valor, carro e dia de um lançamento existente gera um aviso de possível repetição.
- O bot nunca informa lucro, total ou valor já lançado. Se perguntarem, responde que a consulta é na área do financeiro.
- Valores e conteúdo dessas mensagens não vão para os logs.

## 4. Fechamento do mês

Pedidos do João em 28/12, depois do desenho aprovado:

- As lojas fecham no Excel. Aqui tem que ser mais fácil: a pessoa resolve o que falta e fecha, sem digitar nem somar o que o sistema já sabe.
- As contas de todo mês entram sozinhas.
- O gasto com anúncios entra na conta, dividido por carro.

A tela abre só com isto. O resto fica em "Ver detalhes":

```
‹  Dezembro  ›                              [Lançar gasto]

Falta resolver (2)
  Energia elétrica · mês passado R$ 640,00   [Confirmar] [Mudar]
  Onix 2020 vendido sem valor de compra      [Informar]

Lucro de dezembro
R$ 9.500,00

[Fechar dezembro]                            Ver detalhes
```

**Contas de todo mês:**

- *Mesmo valor* (aluguel, internet): entra sozinha, já confirmada.
- *Muda de valor* (água, luz, telefone): aparece em "Falta resolver" com o valor do mês passado. Só entra na conta depois de confirmada.
- Imposto é uma conta que muda de valor e vence no mês seguinte.
- Tirar a conta de um mês não a traz de volta naquele mês.

**Anúncios:**

- O total que a Meta cobrou no mês entra no lucro **daquele mês**, sozinho. Esse dinheiro não volta, mesmo que o carro ainda não tenha sido vendido. Assim o total bate com a cobrança da Meta, e um mês fechado não muda depois.
- Cada carro mostra a parte dele: o gasto de cada anúncio é dividido entre os clientes que ele trouxe no mês, e a parte de cada cliente entre os carros que ele viu. É **estimativa**, e a tela diz isso.
- O que não dá para ligar a um carro aparece como "sem carro definido". A soma sempre bate com o total.
- Em 28/12, só 87 dos 438 cliques eram de clientes com carro anotado. No começo, a maior parte vai aparecer como "sem carro definido".
- Se a loja também lançou "Marketing" à mão, o sistema pergunta se é o mesmo gasto, para não contar duas vezes.

**Valor de compra:** em 28/12, só 1 dos 147 carros tinha esse valor. Sem ele não há lucro. Por isso existe uma lista rápida para preencher todos de uma vez, com os vendidos no mês primeiro.

### Detalhes da conta

Exemplo com valores inventados:

```
DEZEMBRO                                   [Trancar agora]

Falta resolver
  2 lançamentos para conferir
  1 carro vendido sem valor de compra (fora do lucro)

Vendas (3 carros)              180.000
Compra desses carros          -150.000
Gastos com esses carros         -8.000
Despesas da loja                -9.000
Anúncios do mês                 -1.500
Imposto do mês (previsto)       -2.000
Lucro                            9.500

Dinheiro parado em estoque     410.000

[Ver por carro]  [Imprimir]  [Fechar dezembro]
```

**Como a conta é feita:**

- O lucro conta os carros **vendidos no mês**: venda e receitas extras, menos a compra e todos os gastos daquele carro, mesmo de meses anteriores.
- Compra e gastos de carro ainda não vendido não reduzem o lucro. Aparecem como dinheiro parado em estoque.
- Despesa e imposto contam no **mês a que se referem**. A data do lançamento continua sendo a do vencimento ou pagamento, e é ela que vale no Caixa. Assim, o imposto de dezembro pago em janeiro reduz o lucro de dezembro.
- Antes de a guia chegar, o dono pode lançar um valor previsto, marcado como previsto. A guia real o substitui.
- Carro sem valor de compra fica fora do lucro e aparece como pendência. Tratar como zero mostraria um lucro falso.
- Entrada, parcela e financiamento de um carro são partes do preço de venda. Contam no Caixa, não somam de novo no lucro.
- A visão atual de entradas e saídas por mês continua, como "Caixa". Ela responde outra pergunta: quanto dinheiro entrou e saiu.

**Fechar:**

- Dá para fechar com pendências, depois de um aviso que lista quais são.
- Fechar guarda uma cópia dos números e impede novos lançamentos naquele mês.
- O que chegar atrasado entra no mês aberto, e o bot avisa. A data original fica guardada. Isso inclui a guia de imposto que vier diferente do previsto: a diferença entra no mês aberto, a menos que o dono reabra o anterior.
- Se algo mudar depois, como uma venda desfeita, a tela mostra a diferença. O dono pode reabrir o mês, e a reabertura fica registrada.

## 5. Dados

- **`financial_entries` ganha:** mês de referência, situação (`para_conferir`, `confirmado`, `descartado`), marca de previsto, marca de "não é repetido" e ligação com a mensagem. Os lançamentos atuais entram como confirmados, com o mês da própria data.
- **Tabelas novas:** `financeiro_acesso`, `financeiro_sessoes`, `financeiro_autorizados`, `financeiro_mensagens`, `financeiro_fechamentos`, `carros_custo`.
- **Bucket novo e privado:** `financeiro-comprovantes`.

## 6. Ordem de entrega

1. Tranca e valor de compra protegido. Já resolve o acesso dos funcionários.
2. Fechamento do mês, com lançamento manual.
3. Lançamento por WhatsApp.

Cada parte funciona sem a seguinte. Banco e tela da parte 1 precisam ser publicados juntos: uma aba antiga aberta mostrará o valor de compra vazio até recarregar.

## 7. Como conferir

- **Banco (PGlite, como em `supabase/tests`):** com a área trancada, nenhuma tabela ou view devolve custo ou lucro. Aberta, devolve. Vale só para a sessão que digitou a senha, expira e bloqueia após cinco erros.
- **Equipe sem senha:** cadastrar carro, editar, vender e receber troca continuam funcionando, e o custo é gravado.
- **Webhook:** mensagem de autorizado não cria conversa, lead nem notificação. Mensagem de cliente segue igual.
- **Conta do fechamento:** gasto de mês anterior, imposto do mês seguinte, carro sem custo, mês fechado e venda desfeita.
- **Leitura das mensagens:** conjunto de exemplos reais das duas pessoas, com o resultado esperado.
- **Antes de publicar:** total e quantidade de valores de compra iguais antes e depois da cópia.

## Decisões minhas, para o João conferir

- Senha do financeiro em vez de login por funcionário.
- 30 minutos de liberação, cinco tentativas e 15 minutos de bloqueio.
- Primeira senha e recuperação pelo `/admin`.
- A equipe pode informar o valor de compra, mas não ver nem alterar.
- As duas pessoas autorizadas só lançam por WhatsApp. Quem tem a senha vê os resultados.
- Venda por mensagem não marca o carro como vendido.
- Lançamento atrasado entra no mês aberto, sem mexer no mês fechado.
- O gasto com anúncios conta no mês em que foi gasto, e não quando o carro é vendido.
- Conta de valor fixo entra sozinha; conta que muda de valor espera a confirmação.

## Fica com quem for construir

- Nomes de colunas e funções, divisão das migrações e organização dos arquivos.
- Modelo de IA para ler as mensagens, entre os provedores já usados no projeto.
- Visual das telas, seguindo o padrão do CRM.
