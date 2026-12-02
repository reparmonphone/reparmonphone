import { prisma } from './prisma';
import { getResendClient } from './resend';
import { createSupabaseAdminClient } from './supabase-admin';
import { getActiveAvisReward, markAvisSent } from './avisReward';
import { buildAvisEmail } from './avisEmail';
import { avisClickUrl, avisOpenPixelUrl, loadUnsubscribed, unsubUrl, SITE_URL } from './marketing';
import { normalizeEmail } from './bannedClients';

// Lien direct "écrire un avis" de ta page Trustpilot — gratuit, fonctionne avec le plan gratuit (aucune
// invitation automatique Trustpilot nécessaire : c'est NOTRE e-mail qui envoie le client vers ce lien).
// Règles Trustpilot respectées : la demande part à TOUS les clients livrés (pas de tri entre satisfaits et
// mécontents) et rien n'est offert en échange d'un avis.
export const TRUSTPILOT_REVIEW_URL = 'https://fr.trustpilot.com/evaluate/reparmonphone.fr';

function trustpilotBlock(intro: string) {
  return `
        <div style="margin-top:20px;padding:16px;border:1px solid #e5e7eb;border-radius:8px;">
          <p style="margin:0 0 12px 0;">${intro}</p>
          <p style="margin:0;"><a href="${TRUSTPILOT_REVIEW_URL}" style="display:inline-block;background:#00b67a;color:#fff;padding:10px 20px;border-radius:8px;text-decoration:none;font-weight:600;">★ Donner mon avis sur Trustpilot</a></p>
        </div>`;
}

// Commandes exclues des demandes d'avis (case « Ne pas demander d'avis » cochée dans l'admin). Par prudence, on
// exclut aussi les AUTRES commandes du même client (même e-mail) : sinon une commande non cochée lui enverrait
// quand même la demande.
export async function getReviewExcludedEmails(): Promise<string[]> {
  const rows = await prisma.order.findMany({
    where: { noReviewRequest: true },
    select: { customerEmail: true },
    distinct: ['customerEmail'],
  });
  return rows.map((r) => r.customerEmail);
}

// Commandes à relancer : livrées depuis plus de 10 jours et jamais relancées. Pour les anciennes commandes
// passées en "Livrée" avant l'enregistrement de la date de livraison (deliveredAt vide), on se base sur la
// date de commande avec une marge de 14 jours.
export async function reviewReminderEligibleWhere() {
  const DAY = 24 * 60 * 60 * 1000;
  const excluded = await getReviewExcludedEmails();
  return {
    status: 'DELIVERED' as const,
    reviewReminderSentAt: null,
    noReviewRequest: false,
    customerEmail: { notIn: excluded },
    OR: [
      { deliveredAt: { lte: new Date(Date.now() - 10 * DAY) } },
      { deliveredAt: null, createdAt: { lte: new Date(Date.now() - 14 * DAY) } },
    ],
  };
}

// Relance de TOUS les clients dont la commande est au statut "Livrée" (remboursées, expédiées, annulées,
// en attente... exclues d'office), y compris ceux déjà relancés avant l'ajout de Trustpilot — sans attendre
// 10 jours. startedAt = moment où la relance groupée démarre : une commande relancée pendant cette session a
// reviewReminderSentAt >= startedAt et n'est donc pas reprise (sinon la boucle ne finirait jamais).
export async function reviewReminderAllDeliveredWhere(startedAt: Date) {
  const excluded = await getReviewExcludedEmails();
  return {
    status: 'DELIVERED' as const,
    noReviewRequest: false,
    customerEmail: { not: 'a-completer@reparmonphone.fr', notIn: excluded },
    OR: [{ reviewReminderSentAt: null }, { reviewReminderSentAt: { lt: startedAt } }],
  };
}

export async function countReviewReminderEligible() {
  return prisma.order.count({ where: await reviewReminderEligibleWhere() });
}

// source = 'auto' (cron automatique) ou 'manual' (bouton « Relancer » / relance groupée) : sert uniquement au suivi
// affiché dans la liste des commandes.
export async function sendReviewReminder(orderId: string, source: 'auto' | 'manual' = 'manual') {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: { include: { product: true } } },
  });
  if (!order) return { error: 'Commande introuvable.' };
  if (order.status !== 'DELIVERED') return { error: 'Cette commande n\u2019est pas (ou plus) au statut "Livrée".' };
  if (order.noReviewRequest) {
    return { error: 'Cette commande est marquée « Ne pas demander d\u2019avis ». Décoche l\u2019option pour pouvoir envoyer la demande.' };
  }
  const clientExcluded = await prisma.order.findFirst({
    where: { customerEmail: order.customerEmail, noReviewRequest: true },
    select: { id: true },
  });
  if (clientExcluded) {
    return { error: 'Une autre commande de ce client est marquée « Ne pas demander d\u2019avis » : demande non envoyée.' };
  }

  // Ne relance que pour les produits pas encore commentés par ce client (si connecté)
  const reviewedProductIds = order.userId
    ? new Set(
        (
          await prisma.productReview.findMany({
            where: { userId: order.userId, productId: { in: order.items.map((i) => i.productId) } },
            select: { productId: true },
          })
        ).map((r) => r.productId)
      )
    : new Set<string>();

  const itemsToReview = order.items.filter((i) => !reviewedProductIds.has(i.productId));

  // Renvoi gratuit : si le client a déjà reçu une demande d'avis pour une autre de ses commandes et qu'il ne reste
  // aucun produit à commenter, on n'envoie pas un deuxième mail « Trustpilot » identique — on le marque simplement traité.
  if (order.replacementOfId && itemsToReview.length === 0) {
    const alreadyAsked = await prisma.order.findFirst({
      where: { customerEmail: order.customerEmail, id: { not: order.id }, reviewReminderSentAt: { not: null } },
      select: { id: true },
    });
    if (alreadyAsked) {
      await prisma.order.update({ where: { id: order.id }, data: { reviewReminderSentAt: new Date() } });
      return { ok: true };
    }
  }

  const resend = getResendClient();
  if (!resend) {
    return { error: "Envoi d'email non configuré. Ajoute RESEND_API_KEY dans .env (voir README)." };
  }

  const invoiceLabel = `${order.createdAt.getFullYear()}-${String(order.invoiceNumber).padStart(5, '0')}`;
  const itemsList = itemsToReview.map((i) => `- ${i.product.title}`).join('\n');
  const orderUrl = `${process.env.NEXT_PUBLIC_SITE_URL ?? 'https://www.reparmonphone.fr'}/compte/commandes/${order.id}`;

  const hasProductsToReview = itemsToReview.length > 0;

  // Offre « carte à gratter pour tout avis produit » : si elle est activée (admin → Relance avis), la demande automatique
  // reprend le même e-mail que la relance générale (avec suivi ouvert/cliqué). Jamais pour un client désinscrit ou qui a
  // décoché la réception des e-mails : il reçoit alors la demande d'avis simple, sans offre.
  let rewardMail: { subject: string; html: string; text: string } | null = null;
  if (hasProductsToReview && order.userId) {
    try {
      const reward = await getActiveAvisReward();
      if (reward) {
        const unsub = await loadUnsubscribed();
        const { data } = await createSupabaseAdminClient().auth.admin.getUserById(order.userId);
        const optinOff = (data?.user?.user_metadata as Record<string, unknown> | undefined)?.marketing_optin === false;
        if (!unsub.has(normalizeEmail(order.customerEmail)) && !optinOff) {
          rewardMail = buildAvisEmail({
            firstName: order.customerName.split(' ')[0],
            siteUrl: SITE_URL,
            reviewUrl: avisClickUrl(order.customerEmail, order.id),
            products: itemsToReview.map((i) => i.product.title),
            rewardLabel: reward.label,
            unsubscribeUrl: unsubUrl(order.customerEmail),
            openPixelUrl: avisOpenPixelUrl(order.customerEmail),
            trustpilotUrl: TRUSTPILOT_REVIEW_URL,
          });
        }
      }
    } catch (e) {
      console.error('Offre avis ignorée pour la relance automatique', e);
      rewardMail = null;
    }
  }

  try {
    if (rewardMail) {
      const res = await resend.emails.send({
        from: process.env.RESEND_FROM_EMAIL ?? 'ReparMonPhone <contact@reparmonphone.fr>',
        to: order.customerEmail,
        subject: rewardMail.subject,
        html: rewardMail.html,
        text: rewardMail.text,
        headers: { 'List-Unsubscribe': `<${unsubUrl(order.customerEmail)}>` },
      });
      if (res.error) throw new Error(res.error.message ?? 'Erreur Resend');
      await markAvisSent(order.customerEmail, order.id, 'auto').catch(() => {});
    } else await resend.emails.send({
      from: process.env.RESEND_FROM_EMAIL ?? 'ReparMonPhone <contact@reparmonphone.fr>',
      to: order.customerEmail,
      subject: hasProductsToReview
        ? `${order.customerName}, ton avis compte pour nous !`
        : `${order.customerName}, un petit avis sur Trustpilot ?`,
      html: hasProductsToReview
        ? `
        <p>Bonjour ${order.customerName},</p>
        <p>Ta commande n° ${invoiceLabel} t'a bien été livrée. On espère que tout fonctionne parfaitement !</p>
        <p>Aurais-tu 2 minutes pour laisser un avis sur ${itemsToReview.length > 1 ? 'les produits suivants' : 'le produit suivant'} :</p>
        <p style="white-space: pre-line; background:#f9fafb; padding:12px; border-radius:8px;">${itemsList}</p>
        <p><a href="${orderUrl}" style="display:inline-block;background:#0E7FDB;color:#fff;padding:10px 20px;border-radius:8px;text-decoration:none;font-weight:600;">Laisser un avis sur le produit</a></p>
        ${trustpilotBlock("Tu peux aussi partager ton expérience globale avec ReparMonPhone sur Trustpilot : ça nous aide beaucoup à nous faire connaître et rassure les futurs clients.")}
        <p>Merci beaucoup pour ta confiance !<br/>L'équipe ReparMonPhone</p>
      `
        : `
        <p>Bonjour ${order.customerName},</p>
        <p>Merci d'avoir déjà commenté tes produits sur notre site, c'est très précieux !</p>
        ${trustpilotBlock("Si tu as 2 minutes, ton avis sur Trustpilot nous aide beaucoup à nous faire connaître et rassure les futurs clients.")}
        <p>Merci beaucoup pour ta confiance !<br/>L'équipe ReparMonPhone</p>
      `,
    });
  } catch (e) {
    console.error('Erreur envoi email de relance avis', e);
    return { error: "Erreur lors de l'envoi de l'email." };
  }

  const now = new Date();
  await prisma.order.update({
    where: { id: order.id },
    data:
      source === 'auto'
        ? { reviewReminderSentAt: now, reviewAutoSentAt: now }
        : { reviewReminderSentAt: now, reviewRelanceCount: { increment: 1 } },
  });
  return { ok: true };
}
