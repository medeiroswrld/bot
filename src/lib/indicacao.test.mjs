// node src/lib/indicacao.test.mjs
import assert from 'node:assert/strict';
import { deflateRawSync, inflateRawSync, crc32 } from 'node:zlib';
import {
  normalizarArroba, ehArquivoDeSeguidores, extrairSeguidores, variantesTelefone,
  calcularAlertas, contarSituacaoFollow, gerarCsv, listaDeTexto,
} from './indicacao.js';
import { lerZip } from './zip.js';

let ok = 0;
const caso = async (nome, fn) => {
  try { await fn(); ok++; console.log(`  ok  ${nome}`); }
  catch (e) { console.error(`FALHOU ${nome}\n`, e); process.exitCode = 1; }
};

await caso('normalizarArroba igual à função do banco', () => {
  assert.equal(normalizarArroba('@Pedro.S'), 'pedro.s');
  assert.equal(normalizarArroba('https://www.instagram.com/pedro.s/'), 'pedro.s');
  assert.equal(normalizarArroba('instagram.com/_u/x?hl=pt'), 'x');
  assert.equal(normalizarArroba(' pedro s '), 'pedros');
  assert.equal(normalizarArroba('m.instagram.com/Loja_1#x'), 'loja_1');
  assert.equal(normalizarArroba(''), null);
  assert.equal(normalizarArroba('nome com ç'), null);
  assert.equal(normalizarArroba('a'.repeat(31)), null);
});

await caso('só followers_N.json, nunca following.json', () => {
  assert.ok(ehArquivoDeSeguidores('connections/followers_and_following/followers_1.json'));
  assert.ok(ehArquivoDeSeguidores('followers_12.json'));
  assert.ok(ehArquivoDeSeguidores('followers.json'));
  assert.ok(!ehArquivoDeSeguidores('connections/followers_and_following/following.json'));
  assert.ok(!ehArquivoDeSeguidores('followers_1.html'));
});

await caso('extrai seguidores: value, href, title; lista dentro de objeto', () => {
  const r = extrairSeguidores(JSON.stringify([
    { title: '', string_list_data: [{ href: 'https://www.instagram.com/ana.b', value: 'ana.b', timestamp: 1 }] },
    { title: '', string_list_data: [{ href: 'https://www.instagram.com/_u/Carlos_X', timestamp: 2 }] },
    { title: 'joao', string_list_data: [] },
    { title: '', string_list_data: [{ value: 'ANA.B' }] },
    { title: '', string_list_data: [{ href: '' }] },
  ]));
  assert.deepEqual(r.usuarios.sort(), ['ana.b', 'carlos_x', 'joao'].sort());
  assert.equal(r.descartados, 1);
  const obj = extrairSeguidores({ relationships_followers: [{ string_list_data: [{ value: 'z' }] }] });
  assert.deepEqual(obj.usuarios, ['z']);
  assert.throws(() => extrairSeguidores('nao é json'), /JSON/);
  assert.throws(() => extrairSeguidores({ a: 1 }), /lista/);
});

await caso('variantes do telefone com e sem nono dígito', () => {
  assert.deepEqual(new Set(variantesTelefone('5515999990001')), new Set(['5515999990001', '551599990001']));
  assert.deepEqual(new Set(variantesTelefone('(15) 9999-0001')), new Set(['1599990001', '551599990001', '5515999990001']));
  assert.deepEqual(variantesTelefone(''), []);
});

await caso('alertas: rajada, @ repetido e muitos inválidos', () => {
  const t0 = Date.parse('2026-12-12T10:00:00Z');
  const em = (min) => new Date(t0 + min * 60000).toISOString();
  const ind = [
    ...[0, 2, 4, 6, 9].map((m, k) => ({ id: `r${k}`, participante_id: 'p1', status: 'confirmada', confirmada_em: em(m), nome: `R${k}` })),
    { id: 'x1', participante_id: 'p2', status: 'confirmada', confirmada_em: em(0), instagram: '@Mesmo', nome: 'Ana' },
    { id: 'x2', participante_id: 'p3', status: 'pendente', instagram: 'mesmo', nome: 'Bia' },
    ...[1, 2, 3].map((k) => ({ id: `i${k}`, participante_id: 'p4', status: 'invalida', nome: `I${k}` })),
    { id: 'y1', participante_id: 'p5', status: 'invalida', nome: 'Y' },
  ];
  const a = calcularAlertas(ind, { p1: 'Marcos', p4: 'Zé' });
  const tipos = a.map((x) => `${x.tipo}:${x.participante_id ?? x.arroba}`).sort();
  assert.deepEqual(tipos, ['arroba_repetido:mesmo', 'muitos_invalidos:p4', 'rajada:p1'].sort());
  assert.match(a.find((x) => x.tipo === 'rajada').texto, /Marcos: 5 confirmações/);
  // 5 confirmações espalhadas em 30 min não é rajada
  const devagar = [0, 8, 16, 24, 32].map((m, k) => ({ id: `d${k}`, participante_id: 'p9', status: 'confirmada', confirmada_em: em(m) }));
  assert.equal(calcularAlertas(devagar).length, 0);
});

await caso('contagem por situação do Instagram', () => {
  const c = contarSituacaoFollow([{ situacao_follow: 'seguiu' }, { situacao_follow: 'seguiu' }, { situacao_follow: null }]);
  assert.equal(c.seguiu, 2);
  assert.equal(c.sem_conferencia, 1);
});

await caso('CSV com BOM, ; e aspas', () => {
  const s = gerarCsv([{ a: 'x;y', b: 'diz "oi"' }, { a: 1, b: null }],
    [{ chave: 'a', titulo: 'Coluna A' }, { chave: 'b', titulo: 'B', fmt: (v) => v ?? '-' }]);
  assert.equal(s, '﻿Coluna A;B\r\n"x;y";"diz ""oi"""\r\n1;-');
});

await caso('lista de texto', () => {
  assert.deepEqual(listaDeTexto('Sorocaba\nVotorantim, Sorocaba;  '), ['Sorocaba', 'Votorantim']);
});

// ─── ZIP ────────────────────────────────────────────────────────────────────
function montarZip(arquivos) {
  const locais = [];
  const centrais = [];
  let off = 0;
  for (const { nome, conteudo, guardado } of arquivos) {
    const nomeB = Buffer.from(nome, 'utf8');
    const dados = Buffer.from(conteudo, 'utf8');
    const comp = guardado ? dados : deflateRawSync(dados);
    const crc = crc32(dados);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(guardado ? 0 : 8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(dados.length, 22);
    lh.writeUInt16LE(nomeB.length, 26);
    locais.push(lh, nomeB, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(guardado ? 0 : 8, 10); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(dados.length, 24);
    ch.writeUInt16LE(nomeB.length, 28); ch.writeUInt32LE(off, 42);
    centrais.push(ch, nomeB);
    off += 30 + nomeB.length + comp.length;
  }
  const central = Buffer.concat(centrais);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(arquivos.length, 8); fim.writeUInt16LE(arquivos.length, 10);
  fim.writeUInt32LE(central.length, 12); fim.writeUInt32LE(off, 16);
  return Buffer.concat([...locais, central, fim]);
}

await caso('lê o ZIP da Central de Contas e pega só os followers', async () => {
  const zip = montarZip([
    { nome: 'connections/followers_and_following/', conteudo: '' , guardado: true },
    { nome: 'connections/followers_and_following/followers_1.json', conteudo: JSON.stringify([{ string_list_data: [{ value: 'ana' }] }]) },
    { nome: 'connections/followers_and_following/followers_2.json', conteudo: JSON.stringify([{ string_list_data: [{ value: 'bia' }] }]), guardado: true },
    { nome: 'connections/followers_and_following/following.json', conteudo: JSON.stringify({ relationships_following: [{ string_list_data: [{ value: 'nao' }] }] }) },
  ]);
  const inflar = async (d) => new Uint8Array(inflateRawSync(d));
  const arquivos = await lerZip(new Uint8Array(zip), inflar, ehArquivoDeSeguidores);
  assert.deepEqual(arquivos.map((a) => a.nome.split('/').pop()), ['followers_1.json', 'followers_2.json']);
  const todos = arquivos.flatMap((a) => extrairSeguidores(new TextDecoder().decode(a.dados)).usuarios);
  assert.deepEqual(todos, ['ana', 'bia']);
  await assert.rejects(lerZip(new Uint8Array([1, 2, 3]), inflar), /ZIP válido/);
});

console.log(`\n${ok} casos ok${process.exitCode ? ' — COM FALHAS' : ''}`);
