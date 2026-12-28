// node --experimental-strip-types supabase/functions/_shared/senhaFinanceiro.test.ts
import assert from 'node:assert/strict';
import { gerarSenha } from './senhaFinanceiro.ts';

const fila = [111111, 123456, 654321, 48213];
assert.equal(gerarSenha(() => fila.shift()!), '048213');
for (let i = 0; i < 200; i++) assert.match(gerarSenha(), /^[0-9]{6}$/);
console.log('ok - gera 6 números, com zero à esquerda, e pula senha fraca');
