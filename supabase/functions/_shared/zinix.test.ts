// Roda com: node --experimental-strip-types supabase/functions/_shared/zinix.test.ts
// Nenhum teste aqui chama a Zinix: toda simulação lá é real e paga.
import assert from 'node:assert/strict';
import {
  telefoneParaZinix, problemasDoPedido, montarPedido, chaveIdempotencia, pedidoSemCpf,
  propostas, melhorPorPrazo, explicarErroZinix,
} from './zinix.ts';

const ficha = {
  nome_completo: 'João Vitor Medeiros dos Santos', cpf: '52998224725', sexo: 'male' as const,
  data_nascimento: '2003-04-15', email: 'a@b.com', telefone: '5515988372081', uf: 'SP',
  cidade: 'Itapetininga', tem_cnh: true, valor_veiculo: 46900, valor_entrada: 10000, prazos: [60, 36, 48],
};
const veiculo = {
  type: 'car' as const, brand_code: '23', brand_name: 'CHEVROLET', model_code: 'ONIX', model_name: 'Onix',
  version_code: '004381-4', version_name: '1.0 LS', manufacture_year: 2014, model_year: 2014, zero_km: false,
};

// Telefone: tira o 55
assert.equal(telefoneParaZinix('5515988372081'), '15988372081');
assert.equal(telefoneParaZinix('(15) 98837-2081'), '15988372081');

// Pedido completo não tem problema; incompleto lista o que falta
assert.deepEqual(problemasDoPedido(ficha, veiculo), []);
assert.ok(problemasDoPedido({ ...ficha, sexo: undefined as never }, veiculo).includes('sexo'));
assert.ok(problemasDoPedido(ficha, null).includes('versão do carro no catálogo da Zinix'));
assert.ok(problemasDoPedido({ ...ficha, valor_entrada: 50000 }, veiculo).includes('entrada menor que o valor do carro'));
assert.ok(problemasDoPedido(ficha, { ...veiculo, model_year: 2013 }).includes('anos do carro (modelo ≥ fabricação)'));

// Pedido: centavos, prazos ordenados, telefone sem 55, sem campo extra
const pedido = montarPedido('8b7c9d12-3456-4789-8abc-def012345678', ficha, { ...veiculo, extra: 'x' } as never);
assert.equal(pedido.terms.asset_value_cents, 4690000);
assert.equal(pedido.terms.down_payment_cents, 1000000);
assert.deepEqual(pedido.terms.installments, [36, 48, 60]);
assert.equal(pedido.applicant.phone, '15988372081');
assert.deepEqual(Object.keys(pedido.vehicle).sort(), ['brand_code', 'brand_name', 'manufacture_year', 'model_code', 'model_name', 'model_year', 'type', 'version_code', 'version_name', 'zero_km']);
assert.deepEqual(Object.keys(pedido.applicant).sort(), ['birth_date', 'city', 'document', 'email', 'gender', 'has_driver_license', 'name', 'phone', 'state']);
assert.equal(pedidoSemCpf(pedido).applicant.document, '***');
assert.equal(pedido.applicant.document, '52998224725', 'pedidoSemCpf não pode alterar o original');

// Idempotência: mesmo pedido = mesma chave; entrada diferente = outra chave; formato aceito
const k1 = await chaveIdempotencia('f1', pedido);
const k2 = await chaveIdempotencia('f1', pedido);
const k3 = await chaveIdempotencia('f1', { ...pedido, terms: { ...pedido.terms, down_payment_cents: 0 } });
assert.equal(k1, k2);
assert.notEqual(k1, k3);
assert.match(k1, /^[A-Za-z0-9._:-]{8,128}$/);

// Resultado: só bancos completed, todas as ofertas, melhor por prazo
const results = [
  { bank: 'bv', status: 'completed', conditions: [
    { installments: 48, installment_value_cents: 120000, monthly_rate: 1.99, financial_details: { cet_annually: 30.1 } },
    { installments: 60, installment_value_cents: 105000, monthly_rate: 2.1 },
  ] },
  { bank: 'pan', status: 'completed', conditions: [
    { installments: 48, installment_value_cents: 115000, monthly_rate: 1.89, monthly_rate_estimated: true },
    { installments: 48, installment_value_cents: 118000, monthly_rate: 1.95, down_payment_cents: 1500000 },
  ] },
  { bank: 'itau', status: 'rejected', conditions: [] },
  { bank: 'c6', status: 'completed', conditions: [{ installments: 36, installment_value_cents: null }] },
];
const todas = propostas(results);
assert.equal(todas.length, 4, 'duas ofertas de 48x do mesmo banco ficam as duas');
const melhores = melhorPorPrazo(todas);
assert.deepEqual(melhores.map((p) => [p.parcelas, p.banco, p.valor_parcela]), [[48, 'pan', 1150], [60, 'bv', 1050]]);
assert.equal(todas.find((p) => p.banco === 'bv' && p.parcelas === 48)?.cet_anual, 30.1);
assert.equal(melhores[0].taxa_estimada, true);

// Erros traduzidos pro vendedor
assert.match(explicarErroZinix(402), /consultas/);
assert.match(explicarErroZinix(422, 'legal_entity_not_configured'), /bancos ativos/);
assert.match(explicarErroZinix(503), /fora do ar/);

console.log('ok — todos os testes da Zinix passaram');
