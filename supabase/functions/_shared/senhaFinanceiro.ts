// Senha do financeiro criada pelo administrador. O banco (migração 140) recusa
// as fracas; aqui elas são puladas para o pedido não falhar por sorteio.

const FRACA = /^(\d)\1{5}$|^123456$|^654321$/;

const sortearNumero = () => crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;

// Sempre texto: a senha pode começar com zero.
export function gerarSenha(sortear: () => number = sortearNumero): string {
  let senha: string;
  do {
    senha = String(sortear()).padStart(6, '0');
  } while (FRACA.test(senha));
  return senha;
}
