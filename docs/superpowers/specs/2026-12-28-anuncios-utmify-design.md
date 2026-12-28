# Tela de Anúncios no estilo UTMify, para carros

**Por quê.** A tela atual responde "de onde veio o cliente", mas não "quanto custou e quanto voltou", que é o que o
lojista abre a tela para saber. O gasto passou a ser importado em 28/12/2026, então a conta já pode ser feita.

**Decidido com o João (28/12/2026)**

- Refazer a tela atual, sem criar outra.
- Período: Hoje, 7 dias, 30 dias, Tudo. Abre em 30 dias.
- Cartões: Gasto, Faturamento, Lucro, ROAS / Leads, Custo por lead, Visitas, Custo por qualificado.
- Faixa "N vendas sem cliente ligado" com o botão Resolver.
- Gasto e leads por dia. Funil: Impressões, Cliques, Leads, Visitas, Qualificados, Vendas.
- Abas Campanhas, Anúncios e Carros, com tabela ordenável por qualquer coluna: Nome, Gasto, CPM, CTR, CPC, Leads,
  Custo por lead, Visitas, Qualificados, Vendas, ROAS.
- "Conversões devolvidas para a Meta" vira uma linha.
- Fora: pausar anúncio e mudar orçamento (a chave só lê).
- Publicar só depois que ele vir a tela pronta.

**Caminhos considerados**

1. Somar no navegador a partir das tabelas: simples, mas o Supabase entrega no máximo 1000 linhas por pedido.
2. Mudar a view `anuncio_desempenho`: view não recebe período, e a outra sessão a recria na 141.
3. **Uma função no banco que recebe o período e devolve tudo pronto.** Escolhido.

**Regras da conta (decisões minhas, corrigíveis)**

- Cada coisa conta no dia em que aconteceu: gasto no dia do anúncio, lead no dia do clique, visita no dia em que foi
  marcada, venda na data da venda.
- Visita, qualificação e venda são do último anúncio em que a pessoa clicou antes delas.
- No total, uma pessoa conta uma vez, mesmo tendo clicado em dois anúncios. Na tabela, conta em cada anúncio.
- Custo e ROAS só dividem pelo resultado dos anúncios com gasto importado. Lead de publicação, ou de anúncio anterior à
  importação, aparece em Leads mas não barateia o custo.
- Falta de dado é "—", nunca zero. Lucro e ROAS ficam "—" quando não há venda ligada e existe venda por ligar.
- Lucro = venda − compra − gasto, só com as vendas que têm valor de compra. A tela diz quantas entraram.
- A data da venda é gravada à meia-noite UTC: lida no fuso do Brasil, cairia na véspera.
- Carros não segue o período: mostra a vida do carro no estoque, e a aba diz isso.

**Resolver.** Lista as vendas do período sem cliente ligado. Em cada uma: os prováveis compradores (função da 138), busca,
"Não era cliente cadastrado" e quanto a loja pagou. Quem não era cadastrado fica marcado no carro e sai da lista.

**Convivência com o financeiro trancado (140 e 141, outra sessão).** O custo é lido de `carro_desempenho.purchase_price`,
que existe com o mesmo nome antes e depois da 141. Gravar em `cars.purchase_price` também segue valendo. Quem publicar
por último junta as mudanças em `Anuncios.jsx` e esconde o campo de compra quando `custo_informado` for verdadeiro.
