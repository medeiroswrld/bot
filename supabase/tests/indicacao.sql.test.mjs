// Testa a migration 130 (indicação) num Postgres de verdade, local, sem tocar
// a produção: PGlite roda o Postgres dentro do Node.
//
//   node supabase/tests/indicacao.sql.test.mjs
//
// O esqueleto mínimo do Supabase (auth.users, auth.uid(), papéis e as colunas
// de leads/company_settings que a 130 usa) é criado aqui. Cobre os casos
// obrigatórios do documento que vivem no banco (1, 3, 4, 5, 6, 9, 10) e as
// regras de status, apuração e revisão.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chaveTelefone } from '../functions/_shared/telefone.ts';

const migration = readFileSync(new URL('../migrations/130_indicacao.sql', import.meta.url), 'utf8');

const db = new PGlite();

await db.exec(`
  create schema auth;
  create table auth.users (id uuid primary key);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon; create role authenticated; create role service_role;
  grant usage on schema public, auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;

  create table public.leads (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null, name text, phone text, status text default 'novo',
    source text not null default 'manual',
    created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
    constraint leads_source_check check (source = any (array['manual','whatsapp','importacao']))
  );
  create table public.company_settings (user_id uuid primary key, company_name text, logo_url text);
`);

// Idempotente: roda duas vezes.
await db.exec(migration);
await db.exec(migration);
await db.exec(`
  grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
  revoke update on public.indicacao_participantes from authenticated;
  grant update (bloqueado) on public.indicacao_participantes to authenticated;
`);

const LOJA = '11111111-1111-4111-8111-111111111111';
const OUTRA = '22222222-2222-4222-8222-222222222222';

const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const um = async (sql, params = []) => (await q(sql, params))[0];
const comoDono = (uid) => db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false)`);

let ok = 0;
const caso = async (nome, fn) => {
  try { await fn(); ok++; console.log(`  ok  ${nome}`); }
  catch (e) { console.error(`FALHOU ${nome}\n`, e); process.exitCode = 1; }
};

await db.exec(`
  insert into auth.users values ('${LOJA}'), ('${OUTRA}');
  insert into public.company_settings values ('${LOJA}', 'DSC Teste', null), ('${OUTRA}', 'Outra', null);
`);

// ─── chave do telefone: SQL igual ao JS ─────────────────────────────────────
await caso('chave_telefone_br bate com _shared/telefone.ts', async () => {
  const amostras = [
    '5515999990001', '551599990001', '15999990001', '(15) 99999-0001', '015999990001',
    '005515999990001', '+55 11 3333-4444', '1133334444', '12345', '', null,
    '351912345678', '14155552671', '0015999990001', '55 21 9 8888-7777', '5500999990001',
  ];
  for (const a of amostras) {
    const r = await um('select public.chave_telefone_br($1) as k', [a]);
    assert.equal(r.k, chaveTelefone(a), `divergiu em ${JSON.stringify(a)}`);
  }
});

// ─── Campanha ───────────────────────────────────────────────────────────────
await caso('ativar sem regulamento/autorização é recusado', async () => {
  await assert.rejects(
    db.query(`insert into public.indicacao_campanhas (user_id, nome, status) values ($1, 'X', 'ativa')`, [LOJA]),
    /Para ativar/,
  );
});

const camp = await um(`
  insert into public.indicacao_campanhas
    (user_id, nome, status, inicio, fim, premio_texto, regulamento_url, numero_autorizacao,
     whatsapp_numero, instagram, cidades, telefones_funcionarios)
  values ($1, 'Indique e ganhe', 'ativa', now() - interval '1 day', now() + interval '1 day',
          'Uma viagem', 'https://x/regulamento', 'SECAP 01/2026', '+55 (15) 3333-0000',
          '@DSC.Seminovos', '["Sorocaba", "Votorantim"]', '["15 98888-0000"]')
  returning *`, [LOJA]);

await caso('campanha normaliza whatsapp, @ e gera slug', async () => {
  assert.equal(camp.whatsapp_numero, '551533330000');
  assert.equal(camp.instagram, 'dsc.seminovos');
  assert.match(camp.slug, /^[a-z2-9]{8}$/);
});

// Lead antigo (antes do início) e o cliente que recebe o disparo.
await q(`insert into public.leads (user_id, name, phone, created_at) values
  ($1, 'Antigo', '5515977770000', now() - interval '10 days')`, [LOJA]);

const garantir = (tel, nome) => um(
  `select * from public.indicacao_participante_garantir($1, $2, $3)`, [camp.id, tel, nome]);

const marcos = await garantir('5515911110000', 'Márcos Silva');
const ana = await garantir('5515922220000', 'Ana');

await caso('caso 1: dois clientes recebem links diferentes', async () => {
  assert.notEqual(marcos.codigo, ana.codigo);
  assert.match(marcos.codigo, /^marcos-[a-z2-9]{4}$/);
  assert.equal(marcos.token_privado.length, 64);
});

await caso('caso 2: retomada (mesmo telefone, com ou sem nono dígito) devolve o mesmo código', async () => {
  const de_novo = await garantir('551511110000', 'Marcos');
  assert.equal(de_novo.codigo, marcos.codigo);
  const n = await um(`select count(*)::int n from public.indicacao_participantes where campanha_id = $1`, [camp.id]);
  assert.equal(n.n, 2);
});

const cadastrar = (codigo, nome, tel, cidade = 'Sorocaba', insta = null, trocar = true, consent = true) => um(
  `select public.indicacao_cadastrar($1, $2, $3, $4, $5, $6, $7) as r`,
  [codigo, nome, tel, cidade, insta, trocar, consent]).then((x) => x.r);
const confirmar = (codigo, tel, loja = LOJA) => um(
  `select public.indicacao_confirmar($1, $2, $3) as r`, [loja, codigo, tel]).then((x) => x.r);

await caso('clique: 1 por visitante por dia', async () => {
  const h = 'a'.repeat(40);
  const a = await um(`select public.indicacao_registrar_clique($1, $2) as r`, [marcos.codigo, h]);
  const b = await um(`select public.indicacao_registrar_clique($1, $2) as r`, [marcos.codigo, h]);
  const c = await um(`select public.indicacao_registrar_clique($1, $2) as r`, [marcos.codigo, 'b'.repeat(40)]);
  assert.deepEqual([a.r, b.r, c.r], [true, false, true]);
});

await caso('cadastro exige consentimento e devolve código IND-', async () => {
  const sem = await cadastrar(marcos.codigo, 'Pedro', '15 93333-0001', 'Sorocaba', null, true, false);
  assert.equal(sem.erro, 'sem_consentimento');
  const r = await cadastrar(marcos.codigo, 'Pedro Souza', '15 93333-0001', 'Sorocaba', '@Pedro.S');
  assert.equal(r.ok, true);
  assert.match(r.codigo_confirmacao, /^IND-[A-Z2-9]{8}$/);
  assert.equal(r.whatsapp_numero, '551533330000');
  assert.equal(JSON.stringify(r).includes('93333'), false, 'não pode devolver telefone');
  const repetido = await cadastrar(marcos.codigo, 'Pedro Souza', '15 93333-0001');
  assert.equal(repetido.codigo_confirmacao, r.codigo_confirmacao);
});

await caso('confirmação válida + lead nascido na campanha vira origem indicação', async () => {
  const r = await cadastrar(marcos.codigo, 'Pedro Souza', '15 93333-0001');
  // o webhook cria o lead na hora, antes de confirmar
  await q(`insert into public.leads (user_id, name, phone) values ($1, 'Pedro', '551533330001')`, [LOJA]);
  const c = await confirmar(r.codigo_confirmacao, '551533330001');
  assert.equal(c.resultado, 'confirmada');
  assert.equal(c.convidante, 'Márcos');
  assert.match(c.link_proprio, /\/i\/pedro-/);
  const lead = await um(`select source, quer_trocar_carro from public.leads where phone = '551533330001'`);
  assert.deepEqual(lead, { source: 'indicacao', quer_trocar_carro: true });
});

await caso('caso 5: repetido não pontua 2x; inexistente e outro telefone não pontuam', async () => {
  const r = await cadastrar(marcos.codigo, 'Pedro Souza', '15 93333-0001');
  // já confirmado: cadastro novo do mesmo telefone é recusado
  assert.equal(r.erro, 'ja_indicado');
  const cod = (await um(`select codigo_confirmacao c from public.indicacoes where telefone_chave = '551533330001'`)).c;
  assert.equal((await confirmar(cod, '551533330001')).resultado, 'ja_confirmada');
  assert.equal((await confirmar('IND-ZZZZZZZZ', '551533330001')).resultado, 'codigo_inexistente');
  // código de outra loja
  assert.equal((await confirmar(cod, '551533330001', OUTRA)).resultado, 'codigo_inexistente');

  const r2 = await cadastrar(marcos.codigo, 'Joana', '15 94444-0001');
  assert.equal((await confirmar(r2.codigo_confirmacao, '5515955550000')).resultado, 'telefone_diferente');
  const st = await um(`select status from public.indicacoes where codigo_confirmacao = $1`, [r2.codigo_confirmacao]);
  assert.equal(st.status, 'pendente', 'telefone diferente não muda o status');
  const conta = await um(`select count(*)::int n from public.indicacoes where status = 'confirmada'`);
  assert.equal(conta.n, 1);
});

await caso('casos 3 e 4: mesmo amigo com/sem nono dígito em dois links conta 1 vez, pro primeiro que confirmar', async () => {
  const a = await cadastrar(marcos.codigo, 'Lia', '15 96666-0001');
  const b = await cadastrar(ana.codigo, 'Lia', '551566660001');
  assert.equal((await confirmar(b.codigo_confirmacao, '5515966660001')).resultado, 'confirmada');
  const ca = await confirmar(a.codigo_confirmacao, '551566660001');
  assert.equal(ca.resultado, 'invalida');
  assert.match(ca.motivo, /outro link/);
});

await caso('caso 6: autoindicação, contato antigo, funcionário, participante e cidade ficam inválidos com motivo', async () => {
  const auto = await cadastrar(marcos.codigo, 'Marcos', '15 91111-0000');
  assert.match((await confirmar(auto.codigo_confirmacao, '5515911110000')).motivo, /Autoindicação/);

  const antigo = await cadastrar(marcos.codigo, 'Antigo', '15 97777-0000');
  assert.match((await confirmar(antigo.codigo_confirmacao, '5515977770000')).motivo, /já era cliente/);

  const func = await cadastrar(marcos.codigo, 'Vendedor', '15 98888-0000');
  assert.match((await confirmar(func.codigo_confirmacao, '5515988880000')).motivo, /funcionário/);

  const part = await cadastrar(marcos.codigo, 'Ana', '15 92222-0000');
  assert.match((await confirmar(part.codigo_confirmacao, '5515922220000')).motivo, /participante/);

  const fora = await cadastrar(marcos.codigo, 'Zé', '15 95555-0101', 'Campinas');
  assert.match((await confirmar(fora.codigo_confirmacao, '5515955550101')).motivo, /Cidade fora/);

  const acento = await cadastrar(marcos.codigo, 'Rui', '15 95555-0202', '  votorantim ');
  assert.equal((await confirmar(acento.codigo_confirmacao, '5515955550202')).resultado, 'confirmada');
});

await caso('ranking: total de confirmadas, empate por quem chegou primeiro', async () => {
  // Ana tem 1 (Lia). Marcos tem 2 (Pedro, Rui). Dá 1 a mais pra Ana e empata
  // em 2 — mas Ana chegou depois, então Marcos continua em 1º.
  const x = await cadastrar(ana.codigo, 'Bia', '15 95555-0303');
  await confirmar(x.codigo_confirmacao, '5515955550303');
  const r = await q(`select nome, confirmadas, posicao from public.indicacao_ranking
                      where campanha_id = $1 and origem = 'disparo' order by posicao`, [camp.id]);
  assert.deepEqual(r.map((l) => [l.nome, l.confirmadas]), [['Márcos Silva', 2], ['Ana', 2]]);
});

await caso('página de posição: sem telefone, outros só com primeiro nome + inicial', async () => {
  const r = (await um(`select public.indicacao_posicao($1) as r`, [marcos.token_privado])).r;
  assert.equal(r.ok, true);
  assert.equal(r.posicao, 1);
  assert.equal(r.confirmadas, 2);
  assert.equal(r.falta_para_subir, 0);
  assert.equal(r.ranking[0].nome, 'Márcos S.');
  assert.equal(r.campanha.premio, 'Uma viagem');
  const txt = JSON.stringify(r);
  assert.equal(/9111|5515/.test(txt), false, 'não pode ter telefone');
  const ana_r = (await um(`select public.indicacao_posicao($1) as r`, [ana.token_privado])).r;
  assert.equal(ana_r.falta_para_subir, 1);
});

await caso('link geral: participa só depois de confirmar pelo WhatsApp do próprio número', async () => {
  const ini = (await um(`select public.indicacao_participar_iniciar($1, 'Carla Dias', '15 97000-1111', true) as r`, [camp.slug])).r;
  assert.match(ini.codigo_confirmacao, /^PAR-/);
  const p = await um(`select codigo from public.indicacao_participantes where telefone_chave = '551570001111'`);
  const antes = (await um(`select public.indicacao_convite($1) as r`, [p.codigo])).r;
  assert.equal(antes.ok, false, 'link não funciona antes de confirmar');
  const outro = (await um(`select public.indicacao_participar_confirmar($1, $2, '5515900000000') as r`, [LOJA, ini.codigo_confirmacao])).r;
  assert.equal(outro.resultado, 'telefone_diferente');
  const c = (await um(`select public.indicacao_participar_confirmar($1, $2, '551570001111') as r`, [LOJA, ini.codigo_confirmacao])).r;
  assert.equal(c.resultado, 'confirmado');
  const depois = (await um(`select public.indicacao_convite($1) as r`, [p.codigo])).r;
  assert.equal(depois.ok, true);
  assert.equal(depois.convidante, 'Carla');
});

await caso('caso 10: importar seguidores não muda o ranking', async () => {
  const antes = await q(`select participante_id, posicao, confirmadas from public.indicacao_ranking where campanha_id = $1 order by posicao`, [camp.id]);
  await comoDono(LOJA);
  // campanha já começou → sem lista base
  const r = (await um(`select public.indicacao_importar_seguidores($1, $2, 2) as r`,
    [camp.id, ['https://www.instagram.com/_u/pedro.s/', '@alguem', 'pedro.s']])).r;
  assert.equal(r.total, 2);
  assert.equal(r.eh_base, false);
  const pedro = await um(`select situacao_follow from public.indicacoes where telefone_chave = '551533330001'`);
  assert.equal(pedro.situacao_follow, 'seguiu');
  const semArroba = await um(`select situacao_follow from public.indicacoes where telefone_chave = '551566660001' and status = 'confirmada'`);
  assert.equal(semArroba.situacao_follow, 'sem_arroba');
  // segunda importação sem o pedro → saiu
  await um(`select public.indicacao_importar_seguidores($1, $2) as r`, [camp.id, ['@alguem']]);
  assert.equal((await um(`select situacao_follow s from public.indicacoes where telefone_chave = '551533330001'`)).s, 'saiu');
  await assert.rejects(db.query(`select public.indicacao_importar_seguidores($1, $2)`, [camp.id, ['', '  ']]), /mantida/);
  const depois = await q(`select participante_id, posicao, confirmadas from public.indicacao_ranking where campanha_id = $1 order by posicao`, [camp.id]);
  assert.deepEqual(depois, antes);
});

await caso('revisão: invalidar e restaurar exigem motivo e ficam registrados', async () => {
  await comoDono(LOJA);
  const id = (await um(`select id from public.indicacoes where telefone_chave = '551533330001'`)).id;
  await assert.rejects(db.query(`select public.indicacao_revisar($1, 'invalidar', '')`, [id]), /motivo/);
  await um(`select public.indicacao_revisar($1, 'invalidar', 'Cadastro suspeito')`, [id]);
  const r = (await um(`select public.indicacao_revisar($1, 'restaurar', 'Conferi com o cliente') as r`, [id])).r;
  assert.equal(r.status, 'confirmada');
  const n = await um(`select count(*)::int n from public.indicacao_revisoes where indicacao_id = $1`, [id]);
  assert.equal(n.n, 2);
  await comoDono(OUTRA);
  await assert.rejects(db.query(`select public.indicacao_revisar($1, 'invalidar', 'tentativa')`, [id]), /não encontrada/);
});

await caso('caso 9: uma loja não vê dados de outra (RLS)', async () => {
  await comoDono(OUTRA);
  await db.exec('set role authenticated');
  try {
    for (const t of ['indicacao_campanhas', 'indicacao_participantes', 'indicacoes', 'indicacao_cliques', 'indicacao_ranking']) {
      const n = await um(`select count(*)::int n from public.${t}`);
      assert.equal(n.n, 0, `${t} vazou`);
    }
    await assert.rejects(db.query(`update public.indicacao_participantes set nome = 'x'`), /permission denied/);
  } finally {
    await db.exec('reset role');
  }
  await comoDono(LOJA);
  await db.exec('set role authenticated');
  try {
    const n = await um(`select count(*)::int n from public.indicacoes`);
    assert.ok(n.n > 0);
  } finally {
    await db.exec('reset role');
  }
});

await caso('anônimo não executa as funções de pontuação', async () => {
  await db.exec('set role anon');
  try {
    await assert.rejects(db.query(`select public.indicacao_confirmar($1, 'IND-X', '1')`, [LOJA]), /permission denied/);
    await assert.rejects(db.query(`select * from public.indicacoes`), /permission denied/);
  } finally {
    await db.exec('reset role');
  }
});

await caso('fase 5: depois do fim não aceita cadastro nem confirmação; apuração congela', async () => {
  const pend = await cadastrar(marcos.codigo, 'Tardio', '15 95555-0909');
  await q(`update public.indicacao_campanhas set inicio = now() - interval '3 days', fim = now() - interval '1 second' where id = $1`, [camp.id]);
  assert.equal((await cadastrar(marcos.codigo, 'Outro', '15 95555-0808')).erro, 'encerrada');
  assert.equal((await confirmar(pend.codigo_confirmacao, '5515955550909')).resultado, 'encerrada');

  await comoDono(LOJA);
  await assert.rejects(db.query(`update public.indicacao_campanhas set status = 'apurada' where id = $1`, [camp.id]), /Gere a apuração/);
  const ap = (await um(`select public.indicacao_apurar($1) as r`, [camp.id])).r;
  assert.ok(ap.colocados >= 2);
  const top = await q(`select posicao, nome, total from public.indicacao_apuracao where campanha_id = $1 order by posicao`, [camp.id]);
  assert.equal(top[0].nome, 'Márcos Silva');
  assert.equal((await um(`select status from public.indicacao_campanhas where id = $1`, [camp.id])).status, 'encerrada');

  await q(`update public.indicacao_campanhas set status = 'apurada' where id = $1`, [camp.id]);
  await assert.rejects(db.query(`update public.indicacao_campanhas set status = 'ativa' where id = $1`, [camp.id]), /apurada não muda/);
  await assert.rejects(db.query(`select public.indicacao_apurar($1)`, [camp.id]), /já está apurada/);
  await assert.rejects(db.query(`select public.indicacao_importar_seguidores($1, $2)`, [camp.id, ['@x']]), /apurada/);
  const id = (await um(`select id from public.indicacoes where status = 'confirmada' limit 1`)).id;
  await assert.rejects(db.query(`select public.indicacao_revisar($1, 'invalidar', 'tarde demais')`, [id]), /apurada/);
});

await caso('apuração antes do fim é recusada', async () => {
  await comoDono(LOJA);
  const c2 = await um(`insert into public.indicacao_campanhas (user_id, nome, status, fim)
                       values ($1, 'Teste', 'teste', now() + interval '1 day') returning id`, [LOJA]);
  await assert.rejects(db.query(`select public.indicacao_apurar($1)`, [c2.id]), /depois do fim/);
});

console.log(`\n${ok} casos ok${process.exitCode ? ' — COM FALHAS' : ''}`);
