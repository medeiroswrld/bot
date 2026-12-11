// Chave de comparação de telefone no servidor.
//
// É a MESMA `chave` de `src/lib/phone.js` (o teste `descadastro.test.ts`
// compara as duas): `55 + DDD + últimos 8 dígitos`. Ignora o nono dígito de
// propósito — a Meta manda o celular antigo como 5515XXXXXXXX e a planilha da
// loja tem 55159XXXXXXXX. É a mesma pessoa.
//
// Diferença pra tela: número que não é brasileiro válido não é descartado,
// vira "todos os dígitos". O cliente estrangeiro que manda SAIR precisa sair
// também; descartar o número faria o descadastro dele não valer nunca.

const DDDS = new Set([
  11, 12, 13, 14, 15, 16, 17, 18, 19,
  21, 22, 24, 27, 28,
  31, 32, 33, 34, 35, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48, 49,
  51, 53, 54, 55,
  61, 62, 63, 64, 65, 66, 67, 68, 69,
  71, 73, 74, 75, 77, 79,
  81, 82, 83, 84, 85, 86, 87, 88, 89,
  91, 92, 93, 94, 95, 96, 97, 98, 99,
]);

/** Chave do telefone, ou null quando não parece telefone (menos de 8 dígitos). */
export function chaveTelefone(bruto: unknown): string | null {
  const original = String(bruto ?? '').replace(/\D/g, '');
  if (original.length < 8) return null;

  let d = original;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  else if (d.startsWith('0')) d = d.replace(/^0+/, '');

  if (d.length >= 10 && d.length <= 11 && DDDS.has(Number(d.slice(0, 2)))) {
    const ddd = d.slice(0, 2);
    const numero = d.slice(2);
    return `55${ddd}${numero.slice(-8)}`;
  }

  // Fora do padrão brasileiro: todos os dígitos (sem o 00 de discagem)
  const semPrefixo = original.replace(/^00/, '');
  return semPrefixo.length >= 8 && semPrefixo.length <= 15 ? semPrefixo : null;
}
