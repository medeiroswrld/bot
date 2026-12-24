// node --experimental-strip-types supabase/functions/_shared/retomada.test.ts
import assert from 'node:assert/strict';
import {
  emRetomada, falasDoVendedor, minutosParado, primeiroNome, notaDeRetomada,
  ehDespedida, type MsgHist,
} from './retomada.ts';

let casos = 0;
function caso(nome: string, fn: () => void) {
  fn();
  casos++;
  console.log(`ok - ${nome}`);
}

const m = (role: string, content: string, created_at?: string): MsgHist => ({ role, content, created_at });

// Formato das conversas reais da DSC (22–24/12), com textos inventados.
const VENDEDOR_PEDIU_CPF: MsgHist[] = [
  m('bot', 'Temos a CG 160 Fan 2025, 44 mil km, R$ 19.900.'),
  m('customer', 'quero financiar'),
  m('agent', 'Seu nome está limpo?', '2026-12-22T23:20:00Z'),
  m('customer', 'tenho uma conta atrasada'),
  m('agent', 'manda o cpf de alguém da família que eu simulo', '2026-12-22T23:35:00Z'),
  m('customer', 'blz vou falar com meu pai'),
];

caso('retomada: última fala da loja foi do vendedor', () => {
  assert.equal(emRetomada(VENDEDOR_PEDIU_CPF), true);
});

caso('não é retomada depois que o bot já respondeu', () => {
  assert.equal(emRetomada([...VENDEDOR_PEDIU_CPF, m('bot', 'Combinado!'), m('customer', 'ela mandou')]), false);
});

caso('conversa só com o bot, ou vazia: não é retomada', () => {
  assert.equal(emRetomada([m('customer', 'oi'), m('bot', 'Oi!'), m('customer', 'tem onix?')]), false);
  assert.equal(emRetomada([]), false);
  assert.equal(emRetomada([m('customer', 'oi')]), false);
});

caso('falas do vendedor: sem URL, cortadas, só as mais recentes', () => {
  const msgs = [
    m('agent', '[imagem] https://x.supabase.co/storage/v1/object/public/chat-media/a/b/123.jpg'),
    ...Array.from({ length: 9 }, (_, i) => m('agent', `fala ${i + 1}`)),
    m('agent', 'x'.repeat(300)),
    m('agent', 'https://so-um-link.com/abc'),
  ];
  const f = falasDoVendedor(msgs);
  assert.equal(f.length, 8);
  assert.equal(f[0], 'fala 3');
  assert.equal(f[7].length, 200);
  assert.ok(f[7].endsWith('…'));
  assert.equal(falasDoVendedor([m('agent', '[imagem] https://x/y.jpg')])[0], '[imagem]');
});

caso('minutos parado: desde a última fala do vendedor', () => {
  assert.equal(minutosParado(VENDEDOR_PEDIU_CPF, new Date('2026-12-22T23:55:00Z')), 20);
  assert.equal(minutosParado([m('agent', 'oi')]), null, 'sem data');
  assert.equal(minutosParado([m('customer', 'oi', '2026-12-22T23:00:00Z')]), null, 'sem vendedor');
});

caso('primeiro nome do atendente', () => {
  assert.equal(primeiroNome('Carlos Pereira'), 'Carlos');
  assert.equal(primeiroNome('  Marcos '), 'Marcos');
  assert.equal(primeiroNome(''), null);
  assert.equal(primeiroNome(null), null);
});

caso('nota de retomada: diz quem atendia, há quanto tempo, e cita as falas dele', () => {
  const n = notaDeRetomada({
    atendente: 'Carlos Pereira', minutos: 20,
    falas: falasDoVendedor(VENDEDOR_PEDIU_CPF), retomando: true,
  }) ?? '';
  assert.match(n, /RETOMADA/);
  assert.match(n, /estava com o vendedor Carlos, que parou de responder há 20 min/);
  assert.match(n, /- "manda o cpf de alguém da família que eu simulo"/);
  assert.match(n, /NÃO cumprimente de novo, NÃO se apresente/);
  assert.match(n, /NÃO diga que não pode receber: agradeça e diga que já passa pro Carlos/);
  assert.match(n, /chame chamar_atendente/);
  assert.match(n, /não convide pro grupo/);
});

caso('nota de retomada sem nome e com horas paradas', () => {
  const n = notaDeRetomada({ atendente: null, minutos: 135, falas: ['bom dia'], retomando: true }) ?? '';
  assert.match(n, /estava com um vendedor da loja, que parou de responder há mais de 2 horas/);
  assert.match(n, /já passa pro vendedor/);
  assert.match(notaDeRetomada({ atendente: null, minutos: 61, falas: ['a'], retomando: true }) ?? '', /mais de 1 hora/);
  assert.match(notaDeRetomada({ atendente: null, minutos: null, falas: ['a'], retomando: true }) ?? '', /há um tempo/);
});

caso('fora da retomada: só avisa quais falas foram do vendedor', () => {
  const n = notaDeRetomada({ atendente: 'Marcos', minutos: 5, falas: ['consigo um valor melhor no repasse'], retomando: false }) ?? '';
  assert.match(n, /escritas por o vendedor Marcos, não por você/);
  assert.doesNotMatch(n, /RETOMADA/);
});

caso('sem falas do vendedor: nenhuma nota', () => {
  assert.equal(notaDeRetomada({ atendente: 'Marcos', minutos: 5, falas: [], retomando: true }), null);
});

caso('só concordar ("blz", "ok", "tá bom") NÃO encerra: o bot puxa o assunto', () => {
  for (const t of ['Blz', 'ok', 'Tá bom', 'beleza', 'certo', 'show', 'perfeito', 'kkkk', 'Opa blz', 'entendi']) {
    assert.equal(ehDespedida(t), false, t);
  }
});

caso('despedida: tchau, já comprei, desisti — a devolução fica em silêncio', () => {
  for (const t of [
    'Até 🙏🏻', 'até amanhã', 'Até mais tarde', 'obrigada', 'Obrigado Deus abençoe', 'valeu!!', '🙏',
    'ok obrigado', 'blz, valeu', 'tchau', 'muito obrigado mesmo', 'ja fiz aqui negócio',
    'nao precisa nao', 'Já comprei, obrigado', 'comprei outro', 'desisti', 'não tenho mais interesse',
  ]) {
    assert.equal(ehDespedida(t), true, t);
  }
});

caso('não é despedida: pergunta, pedido ou mensagem longa com assunto', () => {
  for (const t of [
    'até que horas vocês abrem?',
    'obrigado, tem onix?',
    'valeu, amanhã passo aí pra ver o carro',
    'blz vou falar com meu pai e te aviso',
    'você ainda vai na loja hoje ou só amanhã',
    'comprei a moto há 2 anos e quero trocar por um carro',
    'esse aí é mais pra quem curte carro rebaixado',
    'Os dados que mandei são do meu cunhado, ele que vai financiar.',
    'infelizmente comprei outro semana passada, mas meu irmão ainda procura um carro até uns 30 mil',
    'não precisa não, amanhã eu passo aí pra ver',
    '11 90000-0000',
    '123.456.789-00',
    '',
    null,
  ]) {
    assert.equal(ehDespedida(t), false, String(t));
  }
});

console.log(`\n${casos} casos passaram`);
