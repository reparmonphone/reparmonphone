import { NextRequest, NextResponse } from 'next/server';
import { markAvisClicked, verifyUnsubToken, SITE_URL } from '@/lib/marketing';

export const dynamic = 'force-dynamic';

// Bouton « Donner mon avis » de l'e-mail : on enregistre le clic puis on envoie le client sur sa commande
// (là où se trouve le formulaire d'avis). Lien signé : on ne peut pas marquer l'adresse d'un autre, et la
// destination est toujours une page de commande du site (jamais une adresse libre : pas de redirection ouverte).
export async function GET(req: NextRequest) {
  const email = (req.nextUrl.searchParams.get('e') ?? '').trim();
  const token = req.nextUrl.searchParams.get('t') ?? '';
  const orderId = (req.nextUrl.searchParams.get('o') ?? '').trim();
  if (email && verifyUnsubToken(email, token, 'avisclick')) {
    try {
      await markAvisClicked(email);
    } catch {
      // le suivi ne doit jamais empêcher la redirection
    }
  }
  const safeId = /^[A-Za-z0-9_-]{1,64}$/.test(orderId) ? orderId : '';
  return NextResponse.redirect(`${SITE_URL}${safeId ? `/compte/commandes/${safeId}` : '/compte/commandes'}`, 302);
}
