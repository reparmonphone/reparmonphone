'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@/lib/prisma';
import { requireAdminUser } from '@/lib/supabase-server';
import { createSupabaseAdminClient } from '@/lib/supabase-admin';
import { getResendClient } from '@/lib/resend';
import { loadBanEntries, matchBan, normalizeEmail } from '@/lib/bannedClients';
import { loadUnsubscribed, loadAvisOpenLog, loadAvisClickLog, avisClickUrl, avisOpenPixelUrl, unsubUrl, SITE_URL } from '@/lib/marketing';
import { buildAvisEmail } from '@/lib/avisEmail';
import { getReviewExcludedEmails, TRUSTPILOT_REVIEW_URL } from '@/lib/reviewReminder';
import { getAvisConfig, getActiveAvisReward, saveAvisConfig, loadAvisGrants, loadAvisSent, loadAvisScratched, markAvisSent, type AvisConfig } from '@/lib/avisReward';

const FROM = process.env.RESEND_FROM_EMAIL ?? 'ReparMonPhone <contact@reparmonphone.fr>';
const BATCH = 10; // petits lots : reste sous la limite de durée Vercel et le débit d'envoi de Resend
const RECENT_DAYS = 14; // client déjà relancé par la demande d'avis automatique depuis moins de 14 jours : on attend
const PLACEHOLDER_EMAIL = 'a-completer@reparmonphone.fr';

export type AvisStatus = 'eligible' | 'sent' | 'recent' | 'reviewed' | 'noReviewRequest' | 'noConsent' | 'unsubscribed' | 'banned' | 'noAccount';

export type AvisRow = {
  email: string;
  name: string;
  products: string[]; // produits livrés pas encore notés
  lastDeliveredAt: string | null;
  status: AvisStatus;
  sentAt: string | null; // demande d'avis envoyée (ISO)
  sentKind: 'campaign' | 'auto' | null;
  openedAt: string | null; // ouverture (pixel, ou déduite d'un clic / d'un avis)
  openCount: number;
  clickedAt: string | null;
  reviewedAt: string | null; // 1er avis publié APRÈS l'envoi
  scratchedAt: string | null;
};

export type AvisStats = {
  customers: number; // clients distincts ayant une commande livrée
  eligible: number;
  recent: number;
  reviewed: number; // ont déjà noté tous leurs produits
  noReviewRequest: number;
  noConsent: number;
  unsubscribed: number;
  banned: number;
  noAccount: number; // commandes sans compte : ne peuvent pas publier d'avis
  sent: number;
  opened: number;
  clicked: number;
  reviewedAfter: number; // avis publiés après l'envoi
  scratched: number;
};

type Candidate = { email: string; firstName: string; orderId: string; products: string[]; userId: string | null };

async function loadAllUsers() {
  const admin = createSupabaseAdminClient();
  const users: { id: string; email?: string; banned_until?: string | null; user_metadata?: Record<string, unknown> }[] = [];
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(error.message);
    users.push(...data.users);
    if (data.users.length < 1000) break;
  }
  return users;
}

type OrderRow = {
  id: string;
  userId: string | null;
  customerEmail: string;
  customerName: string;
  noReviewRequest: boolean;
  reviewReminderSentAt: Date | null;
  deliveredAt: Date | null;
  createdAt: Date;
  items: { productId: string; product: { title: string } }[];
};

async function compute(): Promise<{ stats: AvisStats; rows: AvisRow[]; eligible: Candidate[] }> {
  const [users, orders, reviews, bans, unsub, sentLog, grants, scratched, openLog, clickLog, excludedEmails] = await Promise.all([
    loadAllUsers(),
    prisma.order.findMany({
      where: { status: 'DELIVERED', customerEmail: { not: PLACEHOLDER_EMAIL } },
      select: {
        id: true,
        userId: true,
        customerEmail: true,
        customerName: true,
        noReviewRequest: true,
        reviewReminderSentAt: true,
        deliveredAt: true,
        createdAt: true,
        items: { select: { productId: true, product: { select: { title: true } } } },
      },
    }) as Promise<OrderRow[]>,
    prisma.productReview.findMany({ where: { userId: { not: null } }, select: { userId: true, productId: true, createdAt: true } }) as Promise<{ userId: string | null; productId: string; createdAt: Date }[]>,
    loadBanEntries({ fresh: true }),
    loadUnsubscribed(),
    loadAvisSent(),
    loadAvisGrants(),
    loadAvisScratched(),
    loadAvisOpenLog(),
    loadAvisClickLog(),
    getReviewExcludedEmails(),
  ]);

  const usersById = new Map(users.map((u) => [u.id, u]));
  const usersByEmail = new Map(users.filter((u) => u.email).map((u) => [normalizeEmail(u.email as string), u]));
  const excluded = new Set(excludedEmails.map((e) => normalizeEmail(e)));

  // Regroupe les commandes livrées par client : son compte si on le retrouve (id de la commande, sinon e-mail), sinon l'e-mail seul
  type Group = { key: string; userId: string | null; account: (typeof users)[number] | null; orders: OrderRow[] };
  const groups = new Map<string, Group>();
  for (const o of orders) {
    const account = (o.userId ? usersById.get(o.userId) : undefined) ?? usersByEmail.get(normalizeEmail(o.customerEmail)) ?? null;
    const key = account ? `u:${account.id}` : `e:${normalizeEmail(o.customerEmail)}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, userId: account?.id ?? null, account, orders: [] };
      groups.set(key, g);
    }
    g.orders.push(o);
  }

  const reviewsByUser = new Map<string, { productId: string; createdAt: Date }[]>();
  for (const r of reviews) {
    if (!r.userId) continue;
    const l = reviewsByUser.get(r.userId) ?? [];
    l.push({ productId: r.productId, createdAt: r.createdAt });
    reviewsByUser.set(r.userId, l);
  }

  const stats: AvisStats = { customers: 0, eligible: 0, recent: 0, reviewed: 0, noReviewRequest: 0, noConsent: 0, unsubscribed: 0, banned: 0, noAccount: 0, sent: 0, opened: 0, clicked: 0, reviewedAfter: 0, scratched: 0 };
  const rows: AvisRow[] = [];
  const eligible: Candidate[] = [];
  const recentSince = Date.now() - RECENT_DAYS * 24 * 3600 * 1000;

  for (const g of groups.values()) {
    stats.customers++;
    const meta = (g.account?.user_metadata ?? {}) as Record<string, unknown>;
    const latest = [...g.orders].sort((a, b) => (b.deliveredAt ?? b.createdAt).getTime() - (a.deliveredAt ?? a.createdAt).getTime());
    const email = (g.account?.email ?? latest[0].customerEmail).trim();
    const norm = normalizeEmail(email);
    const myReviews = g.userId ? (reviewsByUser.get(g.userId) ?? []) : [];
    const reviewedIds = new Set(myReviews.map((r) => r.productId));

    // Produits livrés et pas encore notés (sans doublon), et commande la plus récente qui en contient
    const titles = new Map<string, string>();
    let ctaOrder: string | null = null;
    for (const o of latest) {
      for (const it of o.items) {
        if (reviewedIds.has(it.productId)) continue;
        if (!titles.has(it.productId)) titles.set(it.productId, it.product.title);
        if (!ctaOrder) ctaOrder = o.id;
      }
    }

    const sent = sentLog[norm] ?? null;
    const click = clickLog[norm];
    const reviewedAt = sent ? (myReviews.map((r) => r.createdAt.toISOString()).filter((d) => d > sent.at).sort()[0] ?? null) : null;
    const row: AvisRow = {
      email,
      name: [meta.first_name, meta.last_name].filter((x) => typeof x === 'string' && x).join(' ') || latest[0].customerName,
      products: [...titles.values()],
      lastDeliveredAt: (latest[0].deliveredAt ?? latest[0].createdAt).toISOString(),
      status: 'eligible',
      sentAt: sent?.at ?? null,
      sentKind: sent?.kind ?? null,
      openedAt: null,
      openCount: openLog[norm]?.count ?? 0,
      clickedAt: click?.first ?? null,
      reviewedAt,
      scratchedAt: scratched[norm] ?? null,
    };
    // Ouvert = pixel chargé, OU (images bloquées) il a cliqué / publié un avis : forcément ouvert
    row.openedAt = [openLog[norm]?.first, row.clickedAt, row.reviewedAt].filter((x): x is string => !!x).sort()[0] ?? null;
    if (row.sentAt) {
      stats.sent++;
      if (row.openedAt) stats.opened++;
      if (row.clickedAt || row.reviewedAt) stats.clicked++;
      if (row.reviewedAt) stats.reviewedAfter++;
      if (row.scratchedAt) stats.scratched++;
    }
    rows.push(row);

    // ── Exclusions (dans cet ordre) ──
    if (!g.account || !g.userId) {
      row.status = 'noAccount';
      stats.noAccount++;
      continue;
    }
    const bannedUntil = g.account.banned_until;
    if ((bannedUntil && new Date(bannedUntil).getTime() > Date.now()) || matchBan(bans, { userId: g.userId, email, phone: typeof meta.phone === 'string' ? meta.phone : null })) {
      row.status = 'banned';
      stats.banned++;
      continue;
    }
    if (unsub.has(norm)) {
      row.status = 'unsubscribed';
      stats.unsubscribed++;
      continue;
    }
    // Case « recevoir les offres » décochée par le client (false) : jamais contacté. Si le client n'a jamais été
    // interrogé (valeur absente), il peut recevoir la demande : il garde le lien de désinscription.
    if (meta.marketing_optin === false) {
      row.status = 'noConsent';
      stats.noConsent++;
      continue;
    }
    // « Ne pas envoyer de demandes d'avis » coché sur une commande de ce client (ou sur son e-mail)
    if (g.orders.some((o) => o.noReviewRequest) || excluded.has(norm) || g.orders.some((o) => excluded.has(normalizeEmail(o.customerEmail)))) {
      row.status = 'noReviewRequest';
      stats.noReviewRequest++;
      continue;
    }
    if (titles.size === 0) {
      row.status = 'reviewed';
      stats.reviewed++;
      continue;
    }
    if (sent) {
      row.status = 'sent';
      continue;
    }
    if (g.orders.some((o) => o.reviewReminderSentAt && o.reviewReminderSentAt.getTime() > recentSince)) {
      row.status = 'recent';
      stats.recent++;
      continue;
    }
    stats.eligible++;
    eligible.push({
      email,
      firstName: typeof meta.first_name === 'string' && meta.first_name ? meta.first_name : (latest[0].customerName ?? '').split(' ')[0] ?? '',
      orderId: ctaOrder ?? latest[0].id,
      products: [...titles.values()],
      userId: g.userId,
    });
  }
  return { stats, rows, eligible };
}

export async function getAvisData(): Promise<{ stats: AvisStats; rows: AvisRow[]; config: AvisConfig; rewardOk: boolean } | { error: string }> {
  await requireAdminUser();
  try {
    const [{ stats, rows }, config, reward] = await Promise.all([compute(), getAvisConfig(), getActiveAvisReward()]);
    const rank = (r: AvisRow) => (r.status === 'eligible' ? 0 : r.status === 'sent' ? 1 : r.status === 'recent' ? 2 : 3);
    rows.sort((a, b) => rank(a) - rank(b) || (b.sentAt ?? '').localeCompare(a.sentAt ?? '') || (b.lastDeliveredAt ?? '').localeCompare(a.lastDeliveredAt ?? ''));
    return { stats, rows, config, rewardOk: !!reward };
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erreur de chargement.' };
  }
}

export async function saveAvisRewardConfig(enabled: boolean, code: string): Promise<{ ok: true; config: AvisConfig } | { error: string }> {
  await requireAdminUser();
  const r = await saveAvisConfig(enabled, code);
  if ('ok' in r) revalidatePath('/admin/relance-avis');
  return r;
}

function buildFor(c: { firstName: string; email: string; products: string[]; reviewUrl: string }, label: string, variant: number, tracking: boolean) {
  return buildAvisEmail({
    firstName: c.firstName,
    siteUrl: SITE_URL,
    reviewUrl: c.reviewUrl,
    products: c.products,
    rewardLabel: label,
    unsubscribeUrl: tracking ? unsubUrl(c.email) : `${SITE_URL}/desinscription`,
    openPixelUrl: tracking ? avisOpenPixelUrl(c.email) : undefined,
    trustpilotUrl: TRUSTPILOT_REVIEW_URL,
    subjectVariant: variant,
  });
}

export async function previewAvisEmail(variant = 0): Promise<{ subject: string; html: string } | { error: string }> {
  await requireAdminUser();
  const label = (await getActiveAvisReward())?.label ?? '-5 %';
  const mail = buildFor({ firstName: 'Marie', email: 'marie@exemple.fr', products: ['Écran iPhone 13 (OLED)', 'Batterie Samsung Galaxy S21'], reviewUrl: `${SITE_URL}/compte/commandes` }, label, variant, false);
  return { subject: mail.subject, html: mail.html };
}

async function sendMail(c: Candidate, label: string, variant: number, to?: string) {
  const resend = getResendClient();
  if (!resend) throw new Error("Envoi d'e-mail non configuré (RESEND_API_KEY manquante).");
  const url = unsubUrl(c.email);
  const mail = buildFor({ firstName: c.firstName, email: c.email, products: c.products, reviewUrl: avisClickUrl(c.email, c.orderId) }, label, variant, true);
  const res = await resend.emails.send({
    from: FROM,
    to: to ?? c.email,
    subject: to ? `[TEST] ${mail.subject}` : mail.subject,
    html: mail.html,
    text: mail.text,
    headers: { 'List-Unsubscribe': `<${url}>` },
  });
  if (res.error) throw new Error(res.error.message ?? 'Erreur Resend');
}

// Après un envoi réel : on note la demande, et on marque les commandes livrées du client comme « déjà relancées »
// pour que la relance automatique (10 jours après la livraison) ne lui renvoie pas la même demande derrière.
async function afterSend(c: Candidate) {
  await markAvisSent(c.email, c.orderId, 'campaign');
  try {
    await prisma.order.updateMany({
      where: {
        status: 'DELIVERED',
        reviewReminderSentAt: null,
        OR: [...(c.userId ? [{ userId: c.userId }] : []), { customerEmail: { equals: c.email, mode: 'insensitive' as const } }],
      },
      data: { reviewReminderSentAt: new Date() },
    });
  } catch {
    // sans importance : le suivi d'envoi (avis_sent) fait foi
  }
}

export async function sendAvisTest(to: string, firstName = 'Marie', variant = 0): Promise<{ ok: true } | { error: string }> {
  await requireAdminUser();
  const email = to.trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: 'Adresse e-mail invalide.' };
  const reward = await getActiveAvisReward();
  const label = reward?.label ?? '-5 %';
  try {
    await sendMail({ email, firstName: firstName.trim().slice(0, 40), orderId: '', products: ['Écran iPhone 13 (OLED)', 'Batterie Samsung Galaxy S21'], userId: null }, label, variant, email);
    return { ok: true };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erreur lors de l'envoi." };
  }
}

export async function sendAvisToOne(email: string, variant = 0): Promise<{ ok: true; sentAt: string } | { error: string }> {
  await requireAdminUser();
  const reward = await getActiveAvisReward();
  if (!reward) return { error: 'La récompense n’est pas activée : active-la d’abord (étape 1).' };
  let data: Awaited<ReturnType<typeof compute>>;
  try {
    data = await compute();
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erreur de chargement.' };
  }
  const row = data.rows.find((x) => normalizeEmail(x.email) === normalizeEmail(email));
  if (!row) return { error: 'Client introuvable.' };
  const refusals: Partial<Record<AvisStatus, string>> = {
    banned: 'Ce client ne peut pas être contacté.',
    unsubscribed: 'Ce client s’est désinscrit des e-mails.',
    noConsent: 'Ce client a décoché la réception des e-mails.',
    noReviewRequest: 'La case « Ne pas demander d’avis » est cochée pour ce client.',
    noAccount: 'Ce client n’a pas de compte : il ne peut pas publier d’avis.',
    reviewed: 'Ce client a déjà noté tous ses produits.',
  };
  if (refusals[row.status]) return { error: refusals[row.status] as string };
  // Envoi à la main : on peut renvoyer à un client déjà relancé (statut sent / recent) ; on retrouve ses produits
  const cand = data.eligible.find((c) => normalizeEmail(c.email) === normalizeEmail(email)) ?? (await rebuildCandidate(row));
  if (!cand) return { error: 'Aucun produit à noter pour ce client.' };
  try {
    await sendMail(cand, reward.label, variant);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erreur lors de l'envoi." };
  }
  await afterSend(cand);
  return { ok: true, sentAt: new Date().toISOString() };
}

// Pour un renvoi manuel à un client qui n'est plus « à envoyer » (déjà relancé) : on reconstitue ses infos depuis sa ligne
async function rebuildCandidate(row: AvisRow): Promise<Candidate | null> {
  if (row.products.length === 0) return null;
  const order = await prisma.order.findFirst({
    where: { status: 'DELIVERED', customerEmail: { equals: row.email, mode: 'insensitive' } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, userId: true },
  });
  return { email: row.email, firstName: row.name.split(' ')[0] ?? '', orderId: order?.id ?? '', products: row.products, userId: order?.userId ?? null };
}

// Envoie un lot de 10 demandes. Le bouton côté admin rappelle cette action en boucle jusqu'à ce qu'il n'en reste plus.
export async function sendAvisBatch(skipEmails: string[] = [], variant = 0): Promise<{ sent: number; failed: string[]; remaining: number; lastError?: string } | { error: string }> {
  await requireAdminUser();
  const reward = await getActiveAvisReward();
  if (!reward) return { error: 'La récompense n’est pas activée : active-la d’abord (étape 1).' };
  let eligible: Candidate[];
  try {
    eligible = (await compute()).eligible;
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'Erreur de chargement.' };
  }
  const skip = new Set(skipEmails.map(normalizeEmail));
  const todo = eligible.filter((c) => !skip.has(normalizeEmail(c.email)));
  const batch = todo.slice(0, BATCH);
  const failed: string[] = [];
  let sent = 0;
  let lastError: string | undefined;
  for (const c of batch) {
    try {
      await sendMail(c, reward.label, variant);
      await afterSend(c);
      sent++;
    } catch (e) {
      failed.push(c.email);
      lastError = e instanceof Error ? e.message : 'Erreur inconnue';
    }
    await new Promise((res) => setTimeout(res, 600)); // Resend : ~2 envois/seconde
  }
  return { sent, failed, remaining: Math.max(0, todo.length - batch.length), lastError };
}
