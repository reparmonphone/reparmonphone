'use client';

import { useEffect, useState } from 'react';

// Mention publique de transparence au-dessus des avis : les clients reçoivent une carte à gratter pour tout avis produit,
// quelle que soit la note. Chargée côté navigateur pour que la fiche produit reste servie depuis le cache.
export default function ReviewIncentiveNote() {
  const [offer, setOffer] = useState<{ label: string; since: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/avis/recompense')
      .then((r) => r.json())
      .then((d: { enabled?: boolean; label?: string; since?: string | null }) => {
        if (!cancelled && d.enabled) setOffer({ label: String(d.label ?? ''), since: d.since ?? null });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  if (!offer) return null;
  const since = offer.since ? new Date(offer.since).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : null;
  return (
    <p className="text-[11px] text-gray-500 bg-gray-50 border border-gray-100 rounded-lg px-3 py-2 mb-4">
      ℹ️ En toute transparence : {since ? `depuis le ${since}, ` : ''}les clients qui publient un avis sur un produit reçoivent une carte à gratter {offer.label.replace('-', '−')} sur leur prochaine commande,{' '}
      <strong>quelle que soit leur note</strong>. Nous ne trions, ne filtrons et ne modifions aucun avis.
    </p>
  );
}
