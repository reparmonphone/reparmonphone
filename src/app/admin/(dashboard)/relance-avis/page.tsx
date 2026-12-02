import Link from 'next/link';
import { requireAdminUser } from '@/lib/supabase-server';
import { getAvisData } from './actions';
import AvisManager from './AvisManager';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export default async function AdminRelanceAvisPage() {
  await requireAdminUser();
  const data = await getAvisData();
  return (
    <div className="max-w-5xl">
      <h1 className="text-2xl font-bold mb-1">⭐ Relance avis + carte à gratter</h1>
      <p className="text-gray-500 mb-6 text-sm">
        Demande un avis produit aux clients livrés qui n&apos;en ont pas encore laissé. En remerciement, chaque client qui publie un avis (<strong>quelle que soit la note</strong>) reçoit une carte à gratter de remise sur sa prochaine commande.
        Ne sont jamais contactés : les clients désinscrits, ceux qui ont décoché la réception des e-mails, les bannis, et ceux dont la case « Ne pas demander d&apos;avis » est cochée.
      </p>
      {'error' in data ? (
        <p className="text-red-600">Erreur : {data.error}</p>
      ) : (
        <AvisManager stats={data.stats} rows={data.rows} config={data.config} rewardOk={data.rewardOk} />
      )}
      <p className="text-xs text-gray-400 mt-6">
        Le code de la carte est géré dans <Link href="/admin/codes-promo" className="text-brand hover:underline">Codes promo</Link>. La demande automatique (10 jours après la livraison) reprend la même offre tant qu&apos;elle est activée.
      </p>
    </div>
  );
}
