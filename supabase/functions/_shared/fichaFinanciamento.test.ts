// Roda com: node --experimental-strip-types supabase/functions/_shared/fichaFinanciamento.test.ts
import assert from 'node:assert/strict';
import {
  cpfValido, mascararCpf, parseDataNascimento, idadeEm, normalizarEmail, normalizarUf,
  normalizarPrazos, sexoPeloNome, camposFaltando, perguntaDeAutorizacaoFeita, TEXTO_AUTORIZACAO,
} from './fichaFinanciamento.ts';

// CPF
assert.equal(cpfValido('529.982.247-25'), true);
assert.equal(cpfValido('52998224725'), true);
assert.equal(cpfValido('529.982.247-24'), false, 'DV errado');
assert.equal(cpfValido('111.111.111-11'), false, 'repetido');
assert.equal(cpfValido('1234'), false);
assert.equal(mascararCpf('52998224725'), '***.982.247-**');

// Data
assert.equal(parseDataNascimento('12/03/1990'), '1990-03-12');
assert.equal(parseDataNascimento('12-03-1990'), '1990-03-12');
assert.equal(parseDataNascimento('12031990'), '1990-03-12');
assert.equal(parseDataNascimento('1990-03-12'), '1990-03-12');
assert.equal(parseDataNascimento('12/03/90'), '1990-03-12');
assert.equal(parseDataNascimento('31/02/1990'), null, 'data que não existe');
assert.equal(parseDataNascimento('ontem'), null);
assert.equal(idadeEm('1990-03-12', new Date(2026, 2, 11)), 35);
assert.equal(idadeEm('1990-03-12', new Date(2026, 2, 12)), 36);

// E-mail, UF, prazos
assert.equal(normalizarEmail(' Joao@Gmail.com '), 'joao@gmail.com');
assert.equal(normalizarEmail('joao@gmail'), null);
assert.equal(normalizarUf('sp'), 'SP');
assert.equal(normalizarUf('São Paulo'), null);
assert.deepEqual(normalizarPrazos([60, '48', 36, 36, 99, 0]), [36, 48, 60]);
assert.deepEqual(normalizarPrazos(48), [48]);

// Sexo
const casos: Array<[string, 'male' | 'female' | null]> = [
  ['João Silva', 'male'], ['Ana Souza', 'female'], ['Maria José', 'female'], ['José Maria', 'male'],
  ['Gabriel', 'male'], ['Isabel', 'female'], ['Raquel', 'female'], ['Lucas', 'male'],
  ['Thaís', 'female'], ['Beatriz', 'female'], ['Luiz', 'male'], ['Viviane', 'female'],
  ['Anderson', 'male'], ['Wellington', 'male'], ['Darci', null], ['Juraci', null], ['Alex', null],
  ['Jean', null], ['Ariel', null], ['Andrea', null], ['Valdeci', null], ['Luca', 'male'],
  ['Socorro', 'female'], ['Adriele', 'female'], ['Igor', 'male'], ['Leonor', 'female'],
  ['Xpto', 'male'], ['Zyx', null],
];
for (const [nome, esperado] of casos) assert.equal(sexoPeloNome(nome), esperado, nome);

// Completude
assert.deepEqual(camposFaltando({}), ['nome_completo', 'cpf', 'data_nascimento', 'email', 'cidade_uf', 'tem_cnh', 'valor_entrada', 'prazos']);
assert.ok(camposFaltando({ nome_completo: 'João' }).includes('nome_completo'), 'só primeiro nome não basta');
assert.deepEqual(camposFaltando({
  nome_completo: 'João Silva', cpf: '52998224725', data_nascimento: '1990-03-12', email: 'a@b.com',
  cidade: 'Sorocaba', uf: 'SP', tem_cnh: false, valor_entrada: 0, prazos: [48],
}), [], 'entrada zero e sem CNH são respostas válidas');

// Autorização
assert.equal(perguntaDeAutorizacaoFeita(TEXTO_AUTORIZACAO), true);
assert.equal(perguntaDeAutorizacaoFeita('Quer que eu te mande as fotos?'), false);

console.log('ok — todos os testes da ficha passaram');
