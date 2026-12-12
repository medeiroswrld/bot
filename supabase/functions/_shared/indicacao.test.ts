// node --experimental-strip-types supabase/functions/_shared/indicacao.test.ts
import assert from 'node:assert/strict';
import {
  extrairCodigo, linkWhatsApp, linkIndicacao, textoConfirmacao, respostaConfirmacao, mensagemDeErro,
} from './indicacao.ts';

// Código dentro da mensagem pronta, sozinho, minúsculo, e casos que não valem.
assert.deepEqual(extrairCodigo('Quero confirmar minha indicação. Código: IND-7K2P9QXM'),
  { tipo: 'IND', codigo: 'IND-7K2P9QXM' });
assert.deepEqual(extrairCodigo('ind-7k2p9qxm'), { tipo: 'IND', codigo: 'IND-7K2P9QXM' });
assert.deepEqual(extrairCodigo('Quero participar da campanha. Código: PAR-ABCDEFGH'),
  { tipo: 'PAR', codigo: 'PAR-ABCDEFGH' });
assert.equal(extrairCodigo('IND-7K2P9QX'), null, '7 símbolos');
assert.equal(extrairCodigo('IND-7K2P9QXMA'), null, '9 símbolos');
assert.equal(extrairCodigo('IND-7K2P9Q0M'), null, 'zero não existe no alfabeto');
assert.equal(extrairCodigo('quero um carro'), null);
assert.equal(extrairCodigo(null), null);
assert.equal(extrairCodigo('XIND-7K2P9QXM'), null, 'precisa começar em fronteira de palavra');

// wa.me
assert.equal(
  linkWhatsApp('+55 (15) 3333-0000', textoConfirmacao('IND', 'IND-7K2P9QXM')),
  'https://wa.me/551533330000?text=Quero%20confirmar%20minha%20indica%C3%A7%C3%A3o.%20C%C3%B3digo%3A%20IND-7K2P9QXM',
);
assert.equal(linkWhatsApp('', 'x'), null);

// Link de indicação nunca sai vazio
assert.equal(linkIndicacao('https://amply.ia.br/', 'marcos-7k2p'), 'https://amply.ia.br/i/marcos-7k2p');
assert.throws(() => linkIndicacao('https://amply.ia.br', ''), /incompleto/);
assert.throws(() => linkIndicacao('', 'marcos-7k2p'), /incompleto/);
assert.throws(() => linkIndicacao('amply.ia.br', 'marcos-7k2p'), /incompleto/);

// Respostas: Instagram é convite, nunca condição
const ok = respostaConfirmacao('IND', {
  resultado: 'confirmada', nome: 'Pedro', campanha: 'Indique e ganhe', instagram: 'dsc.seminovos',
  link_proprio: 'https://amply.ia.br/i/pedro-ab23', link_posicao: 'https://amply.ia.br/posicao/x',
})!;
assert.match(ok, /confirmada/);
assert.match(ok, /pedro-ab23/);
assert.match(ok, /instagram\.com\/dsc\.seminovos/);
assert.doesNotMatch(ok, /siga para|para ganhar|para participar/i);
assert.match(respostaConfirmacao('IND', { resultado: 'telefone_diferente' })!, /outro número/);
assert.match(respostaConfirmacao('IND', { resultado: 'invalida' })!, /não pôde ser validada/);
assert.doesNotMatch(respostaConfirmacao('IND', { resultado: 'invalida' })!, /cliente|funcionário|autoindica/i,
  'motivo é pra loja, não pro cliente');
assert.equal(respostaConfirmacao('IND', { resultado: 'qualquer' }), null);
assert.match(respostaConfirmacao('PAR', { resultado: 'confirmado', link_proprio: 'L' })!, /link pessoal para indicar/);

assert.match(mensagemDeErro('encerrada'), /encerrada/);
assert.match(mensagemDeErro('nao_existe'), /problema/);

console.log('indicacao.test: ok');
