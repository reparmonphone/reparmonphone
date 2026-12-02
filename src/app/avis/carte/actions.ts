'use server';

import { markAvisScratched, hasAvisGrant } from '@/lib/avisReward';
import { verifyUnsubToken } from '@/lib/marketing';

// Enregistre que le client a gratté sa carte « avis ». Lien signé (jeton propre à la carte) et carte réellement gagnée.
export async function recordAvisScratch(email: string, token: string): Promise<{ ok: boolean }> {
  if (!email || !verifyUnsubToken(email, token, 'avisticket')) return { ok: false };
  try {
    if (!(await hasAvisGrant(email))) return { ok: false };
    await markAvisScratched(email);
  } catch {
    return { ok: false };
  }
  return { ok: true };
}
