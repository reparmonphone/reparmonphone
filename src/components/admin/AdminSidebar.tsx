import Link from 'next/link';
import { prisma } from '@/lib/prisma';
import LogoutButton from './LogoutButton';

type NavItem = { href: string; label: string; exact?: boolean; external?: boolean; badgeKey?: 'orders' | 'appointments' | 'messages' | 'claims' | 'mailInRepairs' | 'stockAlerts' | 'supplierPriceDrops' };

// Lien direct vers la propriété GA4 du site (compte reparmonphone@gmail.com). Ouvre le rapport
// "Temps réel" de Google Analytics dans un nouvel onglet — c'est là que remontent les visites et
// les évènements e-commerce (add_to_cart, begin_checkout, purchase) envoyés via GTM-58XQM4FG.
const GA4_REALTIME_URL = 'https://analytics.google.com/analytics/web/#/p485388651/realtime/overview';

const NAV: NavItem[] = [
  { href: '/admin', label: '📊 Tableau de bord', exact: true },
  { href: '/admin/produits', label: '📦 Produits & stock' },
  { href: '/admin/alertes-stock', label: '🔔 Alertes stock', badgeKey: 'stockAlerts' },
  { href: '/admin/fournisseur', label: '📊 Comparaison fournisseur', badgeKey: 'supplierPriceDrops' },
  { href: '/admin/guides', label: '🔧 Guides de réparation' },
  { href: '/admin/gammes', label: '🗂️ Marques, gammes & modèles' },
  { href: '/admin/menu', label: '📋 Menu du header' },
  { href: '/admin/collections', label: '⭐ Collections' },
  { href: '/admin/maintenance', label: '🚧 Mode maintenance' },
  { href: '/admin/themes', label: '🎃 Thèmes saisonniers' },
  { href: '/admin/vacances', label: '🏖️ Mode vacances' },
  { href: '/admin/popup', label: '📣 Pop-up d’ouverture' },
  { href: '/admin/commandes', label: '🛒 Commandes', badgeKey: 'orders' },
  { href: '/admin/propositions', label: '🧾 Propositions clients' },
  { href: '/admin/litiges', label: '⚠️ Litiges & réclamations', badgeKey: 'claims' },
  { href: '/admin/livraison', label: '🚚 Frais de port' },
  { href: '/admin/paiements', label: '💳 Moyens de paiement' },
  { href: '/admin/codes-promo', label: '🏷️ Codes promo' },
  { href: '/admin/statistiques', label: '📈 Statistiques' },
  { href: '/admin/carte-commandes', label: '🗺️ Carte des commandes' },
  { href: GA4_REALTIME_URL, label: '📊 Google Analytics', external: true },
  { href: '/admin/benefice', label: '💰 Bénéfice' },
  { href: '/admin/etudes', label: '🧪 Études' },
  { href: '/admin/seo', label: '🔍 SEO & Référencement' },
  { href: '/admin/mots-cles', label: '🧠 Mots-clés & SEO' },
  { href: '/admin/rdv', label: '📅 Rendez-vous', badgeKey: 'appointments' },
  { href: '/admin/reparation-a-distance', label: '📮 Réparation par correspondance', badgeKey: 'mailInRepairs' },
  { href: '/admin/utilisateurs', label: '👥 Utilisateurs' },
  { href: '/admin/relance-inscrits', label: '📣 Relance inscrits' },
  { href: '/admin/relance-avis', label: '⭐ Relance avis' },
  { href: '/admin/bannis', label: '🚫 Clients bannis' },
  { href: '/admin/messages', label: '✉️ Messages de contact', badgeKey: 'messages' },
  { href: '/admin/pages', label: '📄 Pages de contenu' },
  { href: '/admin/avis', label: '💬 Avis clients' },
  { href: '/admin/partenaires', label: '🤝 Partenaires & liens' },
  { href: '/admin/zones', label: '📍 Zones & tarifs déplacement' },
];

function Badge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span className="ml-auto bg-red-500 text-white text-[11px] font-bold rounded-full min-w-[20px] h-5 px-1.5 flex items-center justify-center shrink-0">
      {count > 99 ? '99+' : count}
    </span>
  );
}

export default async function AdminSidebar() {
  // Le badge "Commandes" doit signaler les commandes NOUVELLES à traiter — c'est-à-dire payées
  // (PAID) mais pas encore mises en préparation. Le statut PENDING correspond à un panier abandonné
  // (paiement non terminé, relancé automatiquement par email) et pas à une vraie commande reçue :
  // avec "PENDING" ici, le badge ne s'allumait quasiment jamais pour une commande réellement payée,
  // ce qui donnait l'impression qu'aucune notification n'apparaissait pour les nouvelles commandes.
  const [newOrders, requestedAppointments, unhandledMessages, openClaims, newMailInRepairs, pendingStockAlerts, pendingSupplierPriceDrops] =
    await Promise.all([
      prisma.order.count({ where: { status: 'PAID' } }),
      prisma.appointment.count({ where: { status: 'REQUESTED' } }),
      prisma.contactMessage.count({ where: { handled: false } }),
      prisma.claim.count({ where: { status: 'OPEN' } }),
      prisma.mailInRepair.count({ where: { status: 'REQUESTED' } }),
      prisma.stockNotification.count({ where: { notifiedAt: null } }),
      prisma.supplierCheckItem.count({ where: { type: 'PRIX_BAISSE', reviewed: false } }),
    ]);

  const badgeCounts: Record<string, number> = {
    orders: newOrders,
    appointments: requestedAppointments,
    messages: unhandledMessages,
    claims: openClaims,
    mailInRepairs: newMailInRepairs,
    stockAlerts: pendingStockAlerts,
    supplierPriceDrops: pendingSupplierPriceDrops,
  };

  return (
    // Sur mobile/tablette (< lg), la sidebar est un tiroir hors écran par défaut, ouvert via la
    // case à cocher #admin-nav-toggle (voir layout.tsx — bouton ☰ + overlay), sans JS : juste du CSS
    // (peer-checked). Sur desktop (≥ lg), elle redevient statique et toujours visible comme avant.
    <aside className="w-72 max-w-[85vw] shrink-0 bg-gray-900 text-gray-200 min-h-screen flex flex-col fixed inset-y-0 left-0 z-40 -translate-x-full peer-checked:translate-x-0 transition-transform duration-200 lg:translate-x-0 lg:static lg:w-64 overflow-y-auto">
      <div className="p-5 border-b border-gray-800 flex items-center justify-between">
        <div>
          <Link href="/" className="font-bold text-white">
            📲 ReparMonPhone
          </Link>
          <p className="text-xs text-gray-400 mt-0.5">Administration</p>
        </div>
        <label
          htmlFor="admin-nav-toggle"
          className="lg:hidden text-gray-400 hover:text-white text-xl leading-none cursor-pointer px-1"
          aria-label="Fermer le menu"
        >
          ✕
        </label>
      </div>

      <nav className="flex-1 p-3 space-y-1">
        {NAV.map((item) =>
          item.external ? (
            <a
              key={item.href}
              href={item.href}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm hover:bg-gray-800 transition"
            >
              <span>{item.label}</span>
              <span className="ml-auto text-gray-500 text-xs shrink-0">↗</span>
            </a>
          ) : (
            <Link
              key={item.href}
              href={item.href}
              className="flex items-center gap-2 px-3 py-2 rounded-lg text-sm hover:bg-gray-800 transition"
            >
              <span>{item.label}</span>
              {item.badgeKey && <Badge count={badgeCounts[item.badgeKey]} />}
            </Link>
          )
        )}
      </nav>

      <div className="p-3 border-t border-gray-800">
        <LogoutButton />
      </div>
    </aside>
  );
}
