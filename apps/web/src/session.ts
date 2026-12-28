import type { QueryClient } from '@tanstack/react-query';

/** Revient à l'écran de connexion et oublie les données de l'utilisateur précédent. */
export function signOut(client: QueryClient) {
  // setQueryData prévient les composants affichés, ce que client.clear() ne fait pas.
  client.setQueryData(['status'], { installed: true, user: null });
  client.removeQueries({ predicate: (q) => q.queryKey[0] !== 'status' });
}
