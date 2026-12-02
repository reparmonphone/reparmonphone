import { NextResponse } from 'next/server';
import { getActiveAvisReward } from '@/lib/avisReward';

export const dynamic = 'force-dynamic';

// Dit au formulaire d'avis (côté navigateur) si une carte à gratter est offerte, pour l'annoncer AVANT de publier
// (transparence : le client sait qu'il reçoit un avantage, quelle que soit sa note).
export async function GET() {
  const r = await getActiveAvisReward();
  return NextResponse.json(r ? { enabled: true, label: r.label, since: r.since } : { enabled: false });
}
