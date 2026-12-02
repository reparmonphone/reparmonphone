import type { Metadata } from 'next';
import Link from 'next/link';
import { hasUsedPromo, personalCode, resolvePromo, verifyUnsubToken } from '@/lib/marketing';
import { getAvisConfig, hasAvisGrant, loadAvisScratched } from '@/lib/avisReward';
import { normalizeEmail } from '@/lib/bannedClients';
import ScratchCard from '@/app/ticket/ScratchCard';
import { recordAvisScratch } from './actions';

export const metadata: Metadata = {
  title: 'Ta carte à gratter',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

// Carte à gratter offerte pour un avis produit. Le lien (e-mail de remerciement / écran après l'avis) est signé et la
// carte n'existe que si le client a réellement publié un avis : un lien ne peut pas servir à « fabriquer » une carte.
export default async function AvisCartePage({ searchParams }: { searchParams: { e?: string; t?: string } }) {
  const email = (searchParams.e ?? '').trim();
  const token = searchParams.t ?? '';
  const valid = !!email && verifyUnsubToken(email, token, 'avisticket');

  let promo: { code: string; label: string; conditions: string[] } | null = null;
  let granted = false;
  let already = false;
  let used = false;
  if (valid) {
    granted = await hasAvisGrant(email);
    if (granted) {
      const cfg = await getAvisConfig();
      const r = await resolvePromo(cfg.code);
      if (!('error' in r) && r.promo) {
        promo = {
          ...r.promo,
          code: personalCode(r.promo.code, email),
          conditions: ['Code personnel : valable uniquement sur ton compte (connecte-toi avant de payer), une seule fois', ...r.promo.conditions.filter((c) => !/une seule fois par client/i.test(c))],
        };
        try {
          used = await hasUsedPromo(r.promo.code, { emails: [email] });
        } catch {
          used = false;
        }
      }
      const log = await loadAvisScratched();
      already = !!log[normalizeEmail(email)];
    }
  }

  return (
    <div className="min-h-[70vh] bg-[#0b1b33] px-4 py-12">
      <div className="max-w-md mx-auto text-center">
        {valid && granted && promo && used ? (
          <div className="bg-white rounded-xl p-8">
            <h1 className="text-xl font-bold mb-2">Ta carte a déjà été utilisée 🎟️</h1>
            <p className="text-gray-600 text-sm mb-5">Ton cadeau a déjà servi sur une commande. Il n’est valable qu’une seule fois.</p>
            <Link href="/boutique" className="text-brand font-medium hover:underline">
              Voir les pièces détachées
            </Link>
          </div>
        ) : valid && granted && promo ? (
          <>
            <p className="text-xs tracking-[0.2em] uppercase text-[#7fb5ff] font-bold mb-2">ReparMonPhone</p>
            <h1 className="text-3xl font-extrabold text-white mb-2">Merci pour ton avis ! 🎟️</h1>
            <p className="text-[#c9d8ef] mb-6">Voici ta carte à gratter. Gratte la zone argentée avec ton doigt ou ta souris pour découvrir ton cadeau.</p>
            <ScratchCard
              code={promo.code}
              label={promo.label}
              conditions={promo.conditions}
              email={email}
              token={token}
              alreadyScratched={already}
              record={recordAvisScratch}
              badge="Merci pour ton avis"
              usage="sur ta prochaine commande"
            />
          </>
        ) : (
          <div className="bg-white rounded-xl p-8">
            <h1 className="text-xl font-bold mb-2">Cette carte n’est pas disponible</h1>
            <p className="text-gray-600 text-sm mb-5">
              {valid && !granted
                ? 'La carte à gratter s’obtient en publiant un avis sur un produit que tu as reçu. Retrouve tes commandes dans « Mon compte ».'
                : valid
                  ? 'L’offre est terminée ou expirée.'
                  : 'Le lien est incomplet ou invalide : ouvre-le directement depuis l’e-mail que tu as reçu.'}
            </p>
            <Link href="/compte/commandes" className="text-brand font-medium hover:underline">
              Mes commandes
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
