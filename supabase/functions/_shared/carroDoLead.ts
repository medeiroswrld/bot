import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';

// deno-lint-ignore no-explicit-any
type SupabaseClient = ReturnType<typeof createClient<any>>;

// Anota no lead o carro que o cliente está vendo. Devolve o erro, se houver.
//
// Em dezembro, 1 de 572 leads tinha carro: o bot e o vendedor mandavam a foto e
// ninguém guardava de qual. Sem isso não dá pra saber que carro atrai comprador,
// nem dizer que o lead está qualificado. O banco guarda a lista toda em
// `lead_carros` (migration 139); aqui vai só o mais recente.
//
// Quem chama já conferiu que o carro é da loja.
export async function anotarCarroDoLead(
  supabase: SupabaseClient,
  userId: string,
  telefone: string,
  carId: string,
): Promise<string | null> {
  const { error } = await supabase
    .from('leads')
    .update({ car_id: carId, updated_at: new Date().toISOString() })
    .eq('user_id', userId)
    .eq('phone', telefone);
  return error?.message ?? null;
}
