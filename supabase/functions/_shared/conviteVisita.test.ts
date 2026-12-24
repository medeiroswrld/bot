// node --experimental-strip-types supabase/functions/_shared/conviteVisita.test.ts
import assert from 'node:assert/strict';
import {
  nomeDoCarro, carroDaConversa, jaConvidou, clienteDesistiu, melhorNaoConvidar,
  avisoDeAbertura, decidirFollowup, notaDeConvite, REGRAS_DO_CONVITE,
  type CarroLoja, type MsgConversa,
} from './conviteVisita.ts';

let casos = 0;
function caso(nome: string, fn: () => void) {
  fn();
  casos++;
  console.log(`ok - ${nome}`);
}

const m = (role: string, content: string): MsgConversa => ({ role, content });
const c = (id: string, brand: string, model: string, price: number, extra: Partial<CarroLoja> = {}): CarroLoja =>
  ({ id, brand, model, price, year: 2020, status: 'available', vehicle_type: 'carro', ...extra });

// Estoque e conversas inventados.
const ESTOQUE: CarroLoja[] = [
  c('onix-ls', 'CHEVROLET', 'ONIX 1.0 LS', 54900),
  c('onix-vendido', 'CHEVROLET', 'ONIX 10MT JOYE', 49900, { status: 'sold' }),
  c('tcross', 'Volkswagem ', 'T-cross', 99900),
  c('gol', 'VOLKSWAGEN', 'GOL TREND', 39900),
  c('golf', 'VOLKSWAGEN', 'GOLF HIGHLINE', 89900),
  c('kombi', 'VOLKSWAGEN', 'KOMBI', 45000),
  c('cg', 'HONDA', 'CG 160 FAN', 17900, { vehicle_type: 'moto' }),
];
const FOTOS = new Map([['https://x/onix1.jpg', 'onix-ls'], ['https://x/vendido.jpg', 'onix-vendido']]);
const qual = (msgs: MsgConversa[]) => carroDaConversa(msgs, ESTOQUE, FOTOS)?.id ?? null;

caso('nome: do jeito que se fala, com artigo', () => {
  const nome = (brand: string, model: string, tipo = 'carro') => {
    const n = nomeDoCarro(c('x', brand, model, 1, { vehicle_type: tipo }));
    return `${n.artigo} ${n.nome}`;
  };
  assert.equal(nome('CHEVROLET', 'ONIX 10MT JOYE'), 'o Onix');
  assert.equal(nome('Volkswagem ', 'T-cross'), 'o T-Cross');
  assert.equal(nome('CHEVROLET ', 'S10 LS'), 'a S10');
  assert.equal(nome('VOLKSWAGEN', 'KOMBI'), 'a Kombi');
  assert.equal(nome('HONDA', 'CG 160 FAN', 'moto'), 'a CG 160');
  assert.equal(nome('HONDA', 'BIZ 125 ES', 'moto'), 'a Biz');
  assert.equal(nome('HONDA', 'HR-V EXL'), 'o HR-V');
  assert.equal(nome('HYUNDAI', 'HB20 1.0'), 'o HB20');
  assert.equal(nome('FIAT', 'GRAND SIENA 1.4'), 'o Grand Siena');
  assert.equal(nome('PEUGEOT', '208 ALLURE'), 'o Peugeot 208');
  assert.equal(nome('HONDA', 'HONDA CIVIC LXR'), 'o Civic');
});

caso('carro: foto enviada identifica o carro certo', () => {
  assert.equal(qual([m('customer', 'manda foto'), m('bot', '[foto] https://x/onix1.jpg'), m('bot', 'O que achou?')]), 'onix-ls');
});
caso('carro: vendido não vira convite', () => {
  assert.equal(qual([m('bot', '[foto] https://x/vendido.jpg')]), null);
});
caso('carro: preço separa dois do mesmo modelo', () => {
  assert.equal(qual([m('bot', 'Tenho o Onix 2020 por R$ 54.900')]), 'onix-ls');
  assert.equal(qual([m('bot', 'Tenho o Onix 2020 por R$ 49.900')]), null);
});
caso('carro: preço que não bate com nenhum e modelo com vendido no meio = não sabe', () => {
  assert.equal(qual([m('bot', 'No Onix dá pra dar R$ 10.000 de entrada')]), null);
});
caso('carro: dois modelos na mesma mensagem = não sabe', () => {
  assert.equal(qual([m('bot', 'Tenho Gol por R$ 39.900 e Golf por R$ 89.900')]), null);
});
caso('carro: Gol não casa com Golf', () => {
  assert.equal(qual([m('bot', 'O Golf sai por R$ 89.900')]), 'golf');
});
caso('carro: T-Cross, T Cross e TCross são o mesmo', () => {
  for (const t of ['T-Cross', 'T Cross', 'tcross']) assert.equal(qual([m('bot', `O ${t} sai por R$ 99.900`)]), 'tcross');
});
caso('carro: o da troca do cliente não vira o carro de interesse', () => {
  // Sem preço nem foto, "Gol" aqui é o carro DELE. Na dúvida, não cita nenhum.
  assert.equal(qual([m('customer', 'tenho um gol pra dar na troca'), m('bot', 'Boa! O Gol é de que ano?')]), null);
  assert.equal(qual([m('bot', 'O Golf sai por R$ 89.900'), m('bot', 'E o Gol, é de que ano?')]), null);
});
caso('carro: vale o último que apareceu', () => {
  assert.equal(qual([m('bot', 'O Golf sai por R$ 89.900'), m('bot', '[foto] https://x/onix1.jpg')]), 'onix-ls');
});
caso('carro: citar o mesmo de novo sem preço não atrapalha', () => {
  assert.equal(qual([m('bot', 'O Golf sai por R$ 89.900'), m('customer', 'tem multimídia?'), m('bot', 'Tem sim, o Golf é completo')]), 'golf');
});
caso('carro: cliente escolhe um da lista', () => {
  const lista = m('bot', 'Tenho Gol por R$ 39.900 e Golf por R$ 89.900');
  assert.equal(qual([lista, m('customer', 'gostei do golf')]), 'golf');
  assert.equal(qual([lista, m('customer', 'legal')]), null);
});
caso('carro: assunto mudou pra outro modelo sem evidência = não sabe', () => {
  assert.equal(qual([m('bot', '[foto] https://x/onix1.jpg'), m('customer', 'e a kombi?'), m('bot', 'Vou confirmar da Kombi')]), null);
  assert.equal(qual([m('bot', 'O Golf sai por R$ 89.900'), m('bot', 'Tenho também Onix e Kombi')]), null);
});
caso('carro: o da troca é ignorado e o de interesse continua valendo', () => {
  assert.equal(qual([m('bot', 'O Golf sai por R$ 89.900'), m('customer', 'tenho um gol pra dar na troca'), m('bot', 'Boa! O Gol é de que ano?')]), 'golf');
  assert.equal(qual([m('customer', 'meu gol vale quanto?'), m('bot', 'Pelo Gol a tabela dá R$ 39.900')]), null);
});
caso('carro: o cliente falar um modelo não basta', () => {
  assert.equal(qual([m('customer', 'vi um golf de R$ 89.900 em outra loja')]), null);
});

caso('convite: reconhece os jeitos de convidar', () => {
  for (const t of [
    'Se quiser passar aqui na loja, fica à vontade',
    'Quer dar uma olhada nele pessoalmente?',
    'Se quiser passar pra ver de perto e dar uma volta, fica à vontade',
    'Quer vir hoje ou prefere amanhã?',
    'Quer dar uma passada aqui pra conhecer?',
    'Podemos agendar uma visita',
  ]) assert.equal(jaConvidou([m('bot', t)]), true, t);
});
caso('convite: conversa comum não conta, nem o que o cliente diz', () => {
  assert.equal(jaConvidou([m('bot', 'É pra você ou pra família?'), m('bot', 'Vou te passar o preço')]), false);
  assert.equal(jaConvidou([m('customer', 'posso passar aí?')]), false);
  assert.equal(jaConvidou([m('bot', '[foto] https://x/visita-pessoalmente.jpg')]), false);
});
caso('convite: o do vendedor também conta', () => {
  assert.equal(jaConvidou([m('agent', 'passa aqui na loja pra gente conversar')]), true);
});

caso('nota pro bot: só depois do convite, e o cliente continua podendo topar', () => {
  assert.equal(notaDeConvite([m('bot', 'É pra você ou pra família?')]), null);
  const nota = notaDeConvite([m('bot', 'Se quiser passar aqui, fica à vontade')]) ?? '';
  assert.match(nota, /JA convidou/);
  assert.match(nota, /hoje/);
  assert.match(nota, /topar|topou/);
});

caso('desistiu: não recebe mais nada', () => {
  for (const t of ['já comprei outro', 'não tenho interesse', 'Desisti, obrigado', 'não quero mais', 'fechei com outra loja']) {
    assert.equal(clienteDesistiu([m('customer', t)]), true, t);
  }
  for (const t of ['tenho interesse', 'quero mais fotos', 'comprei meu carro aí em 2019', 'ok obrigado']) {
    assert.equal(clienteDesistiu([m('customer', t)]), false, t);
  }
});
caso('desistiu: só vale o que ele disse por último', () => {
  const msgs = [m('customer', 'não tenho interesse nesse'), m('customer', 'e o golf?'), m('customer', 'qual o km?'), m('customer', 'gostei')];
  assert.equal(clienteDesistiu(msgs), false);
});
caso('sem convite: mora longe, não consegue ir ou pediu um tempo', () => {
  for (const t of ['moro longe', 'sou de outra cidade', 'não consigo ir aí', 'vou ver e te aviso', 'vou falar com minha esposa']) {
    assert.equal(melhorNaoConvidar([m('customer', t)]), true, t);
  }
  assert.equal(melhorNaoConvidar([m('customer', 'qual o preço?')]), false);
});

const SEMANA = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, { open: true }]));
const fechado = (date: string) => ({ date, closed: true });
caso('abertura: loja aberta hoje não precisa de aviso', () => {
  assert.deepEqual(avisoDeAbertura(SEMANA, [], [], '2026-12-22'), { pode: true, aviso: '' });
  assert.deepEqual(avisoDeAbertura(null, [], [], '2026-12-20'), { pode: true, aviso: '' });
});
caso('abertura: feriado prolongado diz quando volta', () => {
  const exc = ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27'].map(fechado);
  assert.equal(avisoDeAbertura(SEMANA, exc, [], '2026-12-24').aviso, 'Hoje a loja está fechada, mas a gente volta segunda, dia 28/12.');
  assert.equal(avisoDeAbertura(SEMANA, exc, [], '2026-12-23').aviso, 'Só lembrando que amanhã a loja não abre, a gente volta segunda, dia 28/12.');
  assert.equal(avisoDeAbertura(SEMANA, exc, [], '2026-12-27').aviso, 'Hoje a loja está fechada, mas a gente volta amanhã.');
});
caso('abertura: domingo normal volta amanhã; domingo de evento abre', () => {
  assert.equal(avisoDeAbertura(SEMANA, [], [], '2026-12-20').aviso, 'Hoje a loja está fechada, mas a gente volta amanhã.');
  assert.deepEqual(avisoDeAbertura(SEMANA, [], [{ data_inicio: '2026-12-18', data_fim: '2026-12-20' }], '2026-12-20'), { pode: true, aviso: '' });
});
caso('abertura: sem dia aberto à vista, não convida', () => {
  assert.equal(avisoDeAbertura({}, [], [], '2026-12-20').pode, false);
});

const LOJA = 'Oi! Se preferir ver de perto, me diz o dia que eu separo um horário.';
const PADRAO = 'Ficou alguma dúvida?';
const base = {
  carros: ESTOQUE, fotos: FOTOS, textoDaLoja: LOJA, padrao: PADRAO, temVisita: false,
  textoFalaDeEvento: false, abertura: { pode: true, aviso: '' },
};
const comOnix = [m('customer', 'manda foto'), m('bot', '[foto] https://x/onix1.jpg')];

caso('follow-up: convida citando o carro, sem pedir dia', () => {
  const r = decidirFollowup({ ...base, mensagens: comOnix });
  assert.equal(r.tipo, 'convite');
  assert.match(r.texto, /do Onix/);
  assert.match(r.texto, /ver de perto/);
  assert.doesNotMatch(r.texto, /qual dia|horário|agend|hoje ou/i);
  assert.doesNotMatch(r.texto, /[–—]/);
});
caso('follow-up: moto leva artigo certo e não promete volta', () => {
  const r = decidirFollowup({ ...base, mensagens: [m('bot', 'A CG 160 sai por R$ 17.900')] });
  assert.match(r.texto, /da CG 160/);
  assert.doesNotMatch(r.texto, /dar uma volta/);
});
caso('follow-up: já convidado recebe só a dúvida', () => {
  const r = decidirFollowup({ ...base, mensagens: [...comOnix, m('bot', 'Se quiser passar aqui, fica à vontade')] });
  assert.equal(r.tipo, 'duvida');
  assert.match(r.texto, /Onix/);
  assert.equal(jaConvidou([m('bot', r.texto)]), false);
});
caso('follow-up: visita marcada ou desistência = nada', () => {
  assert.equal(decidirFollowup({ ...base, mensagens: comOnix, temVisita: true }).enviar, false);
  assert.equal(decidirFollowup({ ...base, mensagens: [...comOnix, m('customer', 'já comprei outro')] }).enviar, false);
});
caso('follow-up: carro desconhecido usa o texto da loja', () => {
  const r = decidirFollowup({ ...base, mensagens: [m('bot', 'O que você procura?')] });
  assert.equal(r.texto, LOJA);
});
caso('follow-up: carro desconhecido e já convidado não repete o convite do texto da loja', () => {
  const r = decidirFollowup({ ...base, mensagens: [m('bot', 'Passa aqui na loja!')] });
  assert.equal(r.texto, PADRAO);
  const semConvite = decidirFollowup({ ...base, textoDaLoja: 'E aí, deu certo?', mensagens: [m('bot', 'Passa aqui na loja!')] });
  assert.equal(semConvite.texto, 'E aí, deu certo?');
});
caso('follow-up: texto da loja sobre evento em andamento continua valendo', () => {
  const r = decidirFollowup({ ...base, textoDaLoja: 'Tem feirão até domingo!', textoFalaDeEvento: true, mensagens: comOnix });
  assert.equal(r.texto, 'Tem feirão até domingo!');
});
caso('follow-up: loja fechada avisa quando volta', () => {
  const aviso = 'Hoje a loja está fechada, mas a gente volta segunda, dia 28/12.';
  assert.ok(decidirFollowup({ ...base, abertura: { pode: true, aviso }, mensagens: comOnix }).texto.includes(aviso));
  assert.equal(decidirFollowup({ ...base, abertura: { pode: false, aviso: '' }, mensagens: comOnix }).tipo, 'duvida');
});

caso('regras do bot: convite sem data, um por carro, sem travar no perfil', () => {
  assert.match(REGRAS_DO_CONVITE, /SEM dia/);
  assert.match(REGRAS_DO_CONVITE, /UM convite por carro/);
  assert.match(REGRAS_DO_CONVITE, /não trava/i);
  // O exemplo do prompt precisa ser reconhecido como convite, senão o follow-up repete.
  const exemplo = REGRAS_DO_CONVITE.match(/CERTO: "([^"]+)"/)?.[1] ?? '';
  assert.equal(jaConvidou([m('bot', exemplo)]), true);
});

console.log(`\n${casos} casos passaram`);
