// Roda com: node --experimental-strip-types supabase/functions/_shared/descadastro.test.ts
// Nenhum teste aqui fala com o banco nem com a Meta.
import assert from 'node:assert/strict';
import { chaveTelefone } from './telefone.ts';
import { lerComando, chavesDescadastradas, filtrarDescadastrados, aplicarComando, estaDescadastrado } from './descadastro.ts';
// @ts-ignore — módulo JS da tela, importado só pra garantir que as duas chaves não divergem
import { normalizarTelefone } from '../../../src/lib/phone.js';

// ── lerComando ──────────────────────────────────────────────────────────────
for (const t of ['SAIR', 'sair', 'Sair.', ' sair! ', 'PARAR', 'parar', 'Parar!!', '*SAIR*', 'sair 🙏', 'SAÍR', '"Sair"']) {
  assert.equal(lerComando(t), 'sair', `"${t}" devia ser sair`);
}
for (const t of ['VOLTAR', 'voltar', 'Voltar.', 'VOLTAR!']) {
  assert.equal(lerComando(t), 'voltar', `"${t}" devia ser voltar`);
}
for (const t of [
  'quero sair de carro novo', 'sair 2', 'vou sair agora', 'pode parar de mandar?', 'parar o carro',
  'quero voltar amanhã', 'saír de casa', 'sairr', 'sai', '', '   ', '🙏', 'ok', 'saír e voltar',
]) {
  assert.equal(lerComando(t), null, `"${t}" não devia ser comando`);
}
assert.equal(lerComando(null), null);
assert.equal(lerComando(undefined), null);

// ── chaveTelefone: igual à chave da tela (phone.js) ─────────────────────────
const casos = [
  '5515988372081',    // como a Meta manda, com nono dígito
  '551588372081',     // como a Meta manda celular antigo, sem nono dígito
  '(15) 98837-2081',
  '15988372081',
  '+55 11 3456-7890', // fixo
  '005511988887777',
  '011988887777',
];
for (const t of casos) {
  const n = normalizarTelefone(t);
  assert.ok(n.ok, `caso de teste inválido: ${t}`);
  assert.equal(chaveTelefone(t), n.chave, `chave diverge da tela para ${t}`);
}
// Com e sem o nono dígito dão a MESMA chave
assert.equal(chaveTelefone('5515988372081'), chaveTelefone('551588372081'));
// Estrangeiro: todos os dígitos
assert.equal(chaveTelefone('+351 912 345 678'), '351912345678');
// Vazio / lixo
assert.equal(chaveTelefone(''), null);
assert.equal(chaveTelefone(null), null);
assert.equal(chaveTelefone('abc'), null);
assert.equal(chaveTelefone('1234567'), null, 'menos de 8 dígitos não é telefone');

// ── chavesDescadastradas: consulta em lotes e não engole erro ───────────────
function falso(respostas: Array<{ data?: unknown; error?: unknown }>) {
  const chamadas: Array<{ tabela: string; filtros: Array<[string, string, unknown]> }> = [];
  const cliente = {
    from(tabela: string) {
      const filtros: Array<[string, string, unknown]> = [];
      chamadas.push({ tabela, filtros });
      const q = {
        select() { return q; },
        eq(c: string, v: unknown) { filtros.push(['eq', c, v]); return q; },
        in(c: string, v: unknown) {
          filtros.push(['in', c, v]);
          const r = respostas.shift() ?? { data: [], error: null };
          return Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
        },
      };
      return q;
    },
  };
  return { cliente, chamadas };
}

{
  const { cliente, chamadas } = falso([{ data: [{ telefone_chave: '551588372081' }] }]);
  const r = await chavesDescadastradas(cliente as never, 'loja-1', ['5515988372081', '5511999990000', '5515988372081', '', null as never]);
  assert.deepEqual([...r], ['551588372081']);
  assert.equal(chamadas.length, 1);
  assert.deepEqual(chamadas[0].filtros[0], ['eq', 'user_id', 'loja-1'], 'sempre filtra pela loja');
  const lista = chamadas[0].filtros[1][2] as string[];
  assert.equal(lista.length, 2, 'manda cada chave uma vez só');
}
{
  // Sem telefone nenhum: não consulta
  const { cliente, chamadas } = falso([]);
  const r = await chavesDescadastradas(cliente as never, 'loja-1', []);
  assert.equal(r.size, 0);
  assert.equal(chamadas.length, 0);
}
{
  // 450 telefones = 3 consultas (lotes de 200)
  const tels = Array.from({ length: 450 }, (_, i) => `55119${String(10000000 + i)}`);
  const { cliente, chamadas } = falso([{ data: [] }, { data: [] }, { data: [] }]);
  await chavesDescadastradas(cliente as never, 'loja-1', tels);
  assert.equal(chamadas.length, 3);
}
{
  // Erro do banco VIRA exceção: lista vazia aqui mandaria oferta pra quem saiu
  const { cliente } = falso([{ error: { message: 'timeout' } }]);
  await assert.rejects(() => chavesDescadastradas(cliente as never, 'loja-1', ['5515988372081']), /descadastr/i);
}
{
  // Erro no SEGUNDO lote também derruba
  const tels = Array.from({ length: 250 }, (_, i) => `55119${String(10000000 + i)}`);
  const { cliente } = falso([{ data: [] }, { error: { message: 'boom' } }]);
  await assert.rejects(() => chavesDescadastradas(cliente as never, 'loja-1', tels));
}

// ── filtrarDescadastrados ───────────────────────────────────────────────────
{
  const itens = [{ tel: '5515988372081' }, { tel: '5511999990000' }, { tel: '' }];
  const { manter, retirados } = filtrarDescadastrados(itens, (i) => i.tel, new Set(['551588372081']));
  assert.deepEqual(manter.map((i) => i.tel), ['5511999990000', '']);
  assert.deepEqual(retirados.map((i) => i.tel), ['5515988372081']);
}

// ── aplicarComando ──────────────────────────────────────────────────────────
function escrita(r: { upsertErr?: unknown; delData?: unknown; delErr?: unknown; lanca?: boolean }) {
  const log: unknown[] = [];
  const cliente = {
    from(t: string) {
      if (r.lanca) throw new Error('rede caiu');
      return {
        upsert(linha: Record<string, unknown>, o: unknown) { log.push(['upsert', t, linha, o]); return Promise.resolve({ error: r.upsertErr ?? null }); },
        delete() {
          const f: unknown[] = [];
          const q = {
            eq(c: string, v: string) { f.push([c, v]); return q; },
            select() { log.push(['delete', t, f]); return Promise.resolve({ data: r.delData ?? [], error: r.delErr ?? null }); },
          };
          return q;
        },
      };
    },
  };
  return { cliente, log };
}
{
  const { cliente, log } = escrita({});
  assert.equal(await aplicarComando(cliente as never, 'loja-1', '5515988372081', 'sair'), 'saiu');
  const [, tabela, linha, o] = log[0] as [string, string, Record<string, unknown>, Record<string, unknown>];
  assert.equal(tabela, 'contatos_descadastrados');
  assert.deepEqual(linha, { user_id: 'loja-1', telefone_chave: '551588372081', origem: 'whatsapp' });
  assert.equal(o.onConflict, 'user_id,telefone_chave');
  assert.equal(o.ignoreDuplicates, true, 'SAIR repetido não pode virar erro');
}
assert.equal(await aplicarComando(escrita({ upsertErr: { message: 'x' } }).cliente as never, 'l', '5515988372081', 'sair'), 'erro');
assert.equal(await aplicarComando(escrita({ lanca: true }).cliente as never, 'l', '5515988372081', 'sair'), 'erro', 'não lança');
assert.equal(await aplicarComando(escrita({}).cliente as never, 'l', 'abc', 'sair'), 'erro', 'sem telefone não grava');
{
  const { cliente, log } = escrita({ delData: [{ id: 'x' }] });
  assert.equal(await aplicarComando(cliente as never, 'loja-1', '551588372081', 'voltar'), 'voltou');
  assert.deepEqual((log[0] as unknown[])[2], [['user_id', 'loja-1'], ['telefone_chave', '551588372081']]);
}
assert.equal(await aplicarComando(escrita({ delData: [] }).cliente as never, 'l', '5515988372081', 'voltar'), 'nao_estava');
assert.equal(await aplicarComando(escrita({ delErr: { message: 'x' } }).cliente as never, 'l', '5515988372081', 'voltar'), 'erro');

// ── estaDescadastrado ───────────────────────────────────────────────────────
assert.equal(await estaDescadastrado(falso([{ data: [{ telefone_chave: '551588372081' }] }]).cliente as never, 'l', '5515988372081'), true);
assert.equal(await estaDescadastrado(falso([{ data: [] }]).cliente as never, 'l', '5515988372081'), false);
await assert.rejects(() => estaDescadastrado(falso([{ error: { message: 'x' } }]).cliente as never, 'l', '5515988372081'));

console.log('descadastro.test.ts: ok');
