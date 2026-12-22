// Roda com: node src/lib/contrato.test.mjs
// Cobre o escape dos dados no contrato (XSS) e garante que um contrato normal
// continua saindo igual.
import assert from 'node:assert/strict';
import { escaparHtml, urlHttps } from './escaparHtml.js';
import { montarContrato, dadosDoContrato, MODELO_PADRAO } from './contrato.js';
import { montarFichas } from './fichaFeirao.js';

let ok = 0;
const caso = async (nome, fn) => {
  try { await fn(); ok++; console.log(`  ok  ${nome}`); }
  catch (e) { console.error(`FALHOU ${nome}\n`, e); process.exitCode = 1; }
};

const ATAQUE = '<img src=x onerror=alert(1)>';

await caso('escaparHtml troca os cinco caracteres e aguenta nulo', () => {
  assert.equal(escaparHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(escaparHtml(ATAQUE), '&lt;img src=x onerror=alert(1)&gt;');
  assert.equal(escaparHtml(null), '');
  assert.equal(escaparHtml(undefined), '');
  assert.equal(escaparHtml(2024), '2024');
  assert.equal(escaparHtml('João & Maria'), 'João &amp; Maria');
});

await caso('urlHttps só aceita https', () => {
  assert.equal(urlHttps('https://x.supabase.co/storage/v1/object/public/logos/a.png?v=1'),
    'https://x.supabase.co/storage/v1/object/public/logos/a.png?v=1');
  for (const ruim of [
    'http://x.com/a.png', 'javascript:alert(1)', 'data:image/svg+xml,<svg onload=alert(1)>',
    '/logo.png', 'x" onerror="alert(1)', '', null, undefined, '   ', 'ftp://x/a.png',
  ]) {
    assert.equal(urlHttps(ruim), '', `devia recusar ${JSON.stringify(ruim)}`);
  }
});

const loja = {
  company_name: 'DSC Seminovos', cnpj: '12345678000199', address: 'Rua A, 10, Sorocaba, SP',
  phone_number: '(15) 3333-0000', logo_url: 'https://x.supabase.co/storage/v1/object/public/logos/dsc.png?v=7',
};
const carro = { brand: 'Fiat', model: 'Argo', version: 'Drive 1.0', year: 2022, color: 'Prata',
  plate: 'ABC1D23', chassi: '9BD123', mileage: 41500, price: 70000 };
const vendaNormal = { buyer_name: 'Maria da Silva', buyer_cpf: '52998224725', buyer_rg: '12.345.678-9',
  buyer_address: 'Rua B, 20', buyer_phone: '(15) 99999-0000', salePrice: 68000,
  payment_terms: 'À vista', saleDate: '2026-12-01' };

await caso('nome do comprador com HTML aparece como texto, no corpo e na assinatura', () => {
  const dados = dadosDoContrato({ loja, carro, venda: { ...vendaNormal, buyer_name: ATAQUE } });
  for (const modelo of [MODELO_PADRAO, '<p>{{comprador_nome}}</p>{{assinaturas}}', 'Comprador: {{comprador_nome}}\n\n{{assinaturas}}']) {
    const html = montarContrato(modelo, dados);
    assert.equal(html.includes('<img src=x'), false, 'a tag passou crua');
    assert.equal(/onerror=alert\(1\)>/.test(html), false, 'o atributo passou cru');
    assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'o texto literal devia estar lá');
  }
});

await caso('todos os campos de dados são escapados, não só o nome', () => {
  const venda = {
    buyer_name: '<b>a</b>', buyer_rg: '<script>alert(1)</script>', buyer_address: '"><svg onload=alert(1)>',
    buyer_phone: "'><img src=x>", buyer_email: '<i>e</i>', payment_terms: '<iframe src=//x>',
    sellerName: '<u>v</u>', trade_in_plate: '<p>t</p>', trade_in_model: '<a href=x>m</a>', salePrice: 1,
  };
  const carroRuim = { brand: '<b>F</b>', model: '<img src=x onerror=alert(2)>', version: '<s>v</s>',
    color: '<em>c</em>', plate: '<p>', chassi: '<q>', year: '<y>' };
  const lojaRuim = { company_name: '<h1>Loja</h1>', address: '<address onclick=alert(3)>', phone_number: '<tel>' };
  const dados = dadosDoContrato({ loja: lojaRuim, carro: carroRuim, venda });
  const modelo = Object.keys(dados).map((k) => `<p>{{${k}}}</p>`).join('') + '{{assinaturas}}{{logo}}';
  const html = montarContrato(modelo, dados);
  // Tudo que sobrar de tag tem que ser do MODELO ou dos blocos de layout.
  const tags = [...html.matchAll(/<\/?([a-z0-9]+)/gi)].map((m) => m[1].toLowerCase());
  assert.deepEqual([...new Set(tags)].sort(), ['div', 'p', 'small']);
  assert.equal(/on\w+=alert\(\d\)>/.test(html), false);
});

await caso('logo: só https; atributo escapado; inválida some sem deixar buraco', () => {
  const com = montarContrato('{{logo}}<p>x</p>', dadosDoContrato({ loja, carro, venda: vendaNormal }));
  assert.ok(com.startsWith('<div class="logo"><img src="https://x.supabase.co/storage/v1/object/public/logos/dsc.png?v=7" alt=""></div>'));

  const comE = montarContrato('{{logo}}', { loja_logo: 'https://x.co/a.png?a=1&b=2' });
  assert.ok(comE.includes('src="https://x.co/a.png?a=1&amp;b=2"'));

  for (const ruim of ['javascript:alert(1)', 'x" onerror="alert(1)', 'http://x.co/a.png', 'data:text/html,<script>alert(1)</script>']) {
    assert.equal(montarContrato('<p>{{logo}}</p><p>x</p>', { loja_logo: ruim }), '<p>x</p>', `passou: ${ruim}`);
  }
  // Aspas dentro de uma URL https não fecham o atributo.
  const aspas = montarContrato('{{logo}}', { loja_logo: 'https://x.co/a.png?"onerror="alert(1)' });
  assert.equal(aspas.includes('"onerror='), false);
  assert.equal((aspas.match(/<img /g) ?? []).length, 1);
});

await caso('contrato normal sai igual a antes (logo, assinaturas, dados)', () => {
  const dados = dadosDoContrato({ loja, carro, venda: vendaNormal });
  const html = montarContrato(`{{logo}}\n${MODELO_PADRAO}\n<p>{{assinaturas}}</p>`, dados);
  assert.ok(html.includes('<strong>COMPRADOR:</strong> Maria da Silva, portador do CPF nº 529.982.247-25'));
  assert.ok(html.includes('<strong>VENDEDOR:</strong> DSC Seminovos, inscrita no CNPJ sob nº 12.345.678/0001-99'));
  assert.ok(html.includes('<li><strong>Veículo:</strong> Fiat Argo Drive 1.0</li>'));
  assert.ok(html.includes('<strong>R$ 68.000,00</strong> (sessenta e oito mil reais)'));
  assert.ok(html.includes('pago da seguinte forma: À vista.'));
  assert.ok(html.includes('<p>Maria da Silva<br><small>Comprador</small></p>'));
  assert.ok(html.includes('<div class="assinaturas"><div class="assinatura"><div class="linha"></div><p>ASS. VENDEDOR</p><p><small>DSC Seminovos</small></p></div>'));
  assert.ok(html.includes('<p>ASS. COMPRADOR</p><p><small>Maria da Silva</small></p>'));
  assert.ok(html.includes('Sorocaba, 01/12/2026.'));
  assert.equal(html.includes('&amp;'), false, 'nada aqui devia ter sido escapado');
});

await caso('marcador sem dado continua virando ________ e o HTML do modelo fica intacto', () => {
  const html = montarContrato('<p style="color:red"><strong>{{comprador_rg}}</strong> {{nao_existe}}</p>', {});
  assert.equal(html, '<p style="color:red"><strong>________</strong> ________</p>');
});

await caso('nome com & e aspas simples continua legível no navegador', () => {
  const html = montarContrato('<p>{{comprador_nome}}</p>', { comprador_nome: "D'Ávila & Filhos" });
  assert.equal(html, '<p>D&#39;Ávila &amp; Filhos</p>');
});

await caso('ficha do feirão: dados do carro e da loja saem escapados', async () => {
  const html = await montarFichas(
    [{ brand: ATAQUE, model: '<script>alert(1)</script>', version: '"><svg onload=alert(1)>',
       color: ATAQUE, fuel: ATAQUE, transmission: ATAQUE, price: 50000, year: 2020 }],
    { nome: ATAQUE, logo: 'x" onerror="alert(1)', condicoes: ATAQUE, evento: ATAQUE, site: ATAQUE, telefone: ATAQUE },
  );
  assert.equal(/<img src=x/i.test(html), false);
  assert.equal(/<script>/i.test(html), false);
  assert.equal(/<svg/i.test(html), false);
  assert.equal(html.includes('" onerror="'), false);
});

console.log(`\n${ok} casos ok${process.exitCode ? ' — COM FALHAS' : ''}`);
