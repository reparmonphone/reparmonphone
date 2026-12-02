import crypto from 'crypto';
import { prisma } from '@/lib/prisma';
import { normalizeEmail } from '@/lib/bannedClients';
import type { RelancePromo } from '@/lib/relanceEmail';

// ─────────────────────────────────────────────────────────────────────────────
// E-mails commerciaux (relance des inscrits qui n'ont jamais commandé).
// Tout est stocké dans la table clé/valeur SiteSetting : aucune migration de base.
//  - marketing_unsub        : liste des adresses qui se sont désinscrites (jamais re-contactées)
//  - relance_inscrits_sent  : { adresse: date ISO } dernier envoi de la relance, pour ne jamais écrire deux fois de suite
// ─────────────────────────────────────────────────────────────────────────────

export const UNSUB_KEY = 'marketing_unsub';
export const RELANCE_SENT_KEY = 'relance_inscrits_sent';
export const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://www.reparmonphone.fr';

function secret(): string {
  const s = process.env.UNSUBSCRIBE_SECRET || process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!s) throw new Error('Aucune clé secrète disponible pour signer les liens de désinscription.');
  return s;
}

// Jeton signé (HMAC) lié à une adresse ET à un usage : un lien de désinscription ne peut pas servir à ouvrir un ticket, et inversement.
// 'avis…' : relance « donne ton avis » (voir /admin/relance-avis) — jetons distincts : un lien d'ouverture ne peut pas ouvrir la carte.
export type TokenPurpose = 'unsub' | 'ticket' | 'open' | 'promo' | 'avisticket' | 'avisopen' | 'avisclick';

export function unsubToken(email: string, purpose: TokenPurpose = 'unsub'): string {
  const norm = normalizeEmail(email);
  const msg = purpose === 'unsub' ? norm : `${purpose}:${norm}`;
  return crypto.createHmac('sha256', secret()).update(msg).digest('hex').slice(0, 32);
}

export function verifyUnsubToken(email: string, token: string, purpose: TokenPurpose = 'unsub'): boolean {
  try {
    const expected = Buffer.from(unsubToken(email, purpose));
    const given = Buffer.from(String(token ?? ''));
    return expected.length === given.length && crypto.timingSafeEqual(expected, given);
  } catch {
    return false;
  }
}

export function unsubUrl(email: string): string {
  return `${SITE_URL}/desinscription?e=${encodeURIComponent(email)}&t=${unsubToken(email)}`;
}

// Lien personnel du ticket à gratter (page /ticket)
export function ticketUrl(email: string): string {
  return `${SITE_URL}/ticket?e=${encodeURIComponent(email)}&t=${unsubToken(email, 'ticket')}`;
}

// Pixel invisible (1×1) placé dans l'e-mail : sert à savoir si l'e-mail a été ouvert
export function openPixelUrl(email: string): string {
  return `${SITE_URL}/api/email/open?e=${encodeURIComponent(email)}&t=${unsubToken(email, 'open')}`;
}

// ───────── Relance « donne ton avis » : carte à gratter offerte après un avis (quelle que soit la note) ─────────
// Lien personnel de la carte (page /avis/carte)
export function avisTicketUrl(email: string): string {
  return `${SITE_URL}/avis/carte?e=${encodeURIComponent(email)}&t=${unsubToken(email, 'avisticket')}`;
}
// Pixel d'ouverture propre à cette relance
export function avisOpenPixelUrl(email: string): string {
  return `${SITE_URL}/api/email/avis-open?e=${encodeURIComponent(email)}&t=${unsubToken(email, 'avisopen')}`;
}
// Bouton « Donner mon avis » : passe par une redirection qui enregistre le clic, puis mène à la commande du client
export function avisClickUrl(email: string, orderId: string): string {
  return `${SITE_URL}/api/email/avis-clic?e=${encodeURIComponent(email)}&o=${encodeURIComponent(orderId)}&t=${unsubToken(email, 'avisclick')}`;
}

// Numéro de ticket affiché (décoratif, propre à chaque adresse)
export function ticketNumber(email: string): string {
  return unsubToken(email, 'ticket').slice(0, 6).toUpperCase();
}

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const row = await prisma.siteSetting.findUnique({ where: { key } });
    return row?.value ? (JSON.parse(row.value) as T) : fallback;
  } catch {
    return fallback;
  }
}

async function writeJson(key: string, value: unknown) {
  const v = JSON.stringify(value);
  await prisma.siteSetting.upsert({ where: { key }, update: { value: v }, create: { key, value: v } });
}

export async function loadUnsubscribed(): Promise<Set<string>> {
  const list = await readJson<string[]>(UNSUB_KEY, []);
  return new Set((Array.isArray(list) ? list : []).map((e) => normalizeEmail(e)));
}

export async function addUnsubscribed(email: string) {
  const set = await loadUnsubscribed();
  set.add(normalizeEmail(email));
  await writeJson(UNSUB_KEY, [...set]);
  // Retire aussi l'adresse de la newsletter : une désinscription vaut pour tous les e-mails commerciaux
  try {
    await prisma.newsletterSubscriber.deleteMany({ where: { email: { equals: email.trim(), mode: 'insensitive' } } });
  } catch {
    // sans importance : la liste de désinscription fait foi
  }
}

export async function loadSentLog(): Promise<Record<string, string>> {
  const log = await readJson<Record<string, string>>(RELANCE_SENT_KEY, {});
  return log && typeof log === 'object' && !Array.isArray(log) ? log : {};
}

export async function saveSentLog(log: Record<string, string>) {
  await writeJson(RELANCE_SENT_KEY, log);
}

// ───────── Ticket à gratter ─────────
// Le code promo révélé par le ticket est celui choisi dans « Relance inscrits » au dernier envoi.
export const TICKET_CODE_KEY = 'relance_ticket_code';
export const SCRATCH_KEY = 'ticket_scratched'; // { adresse: date ISO du premier grattage }

export async function setTicketCode(code: string) {
  await writeJson(TICKET_CODE_KEY, code);
  // Le code choisi devient un « code ticket » : il ne fonctionne plus seul, seulement sous sa forme personnelle CODE-XXXXXX
  await addTicketOnly(code);
}

// ───────── Codes personnels (un par inscrit, liés à son compte, à usage unique) ─────────
// Le ticket ne révèle PAS le code promo « de base » mais un code personnel : BASE-XXXXXX, où XXXXXX est calculé
// (HMAC secret) à partir de l'adresse e-mail du compte. Conséquences :
//  - le code d'une personne ne marche que sur SON compte connecté (le transmettre à un tiers ne sert à rien) ;
//  - le code « de base » (ex. BIENVENUE5) devient inutilisable seul : même s'il fuite, il ne donne rien ;
//  - aucun stockage nécessaire : le code se recalcule à partir de l'adresse e-mail.
export const TICKET_ONLY_KEY = 'ticket_only_codes';

export async function loadTicketOnly(): Promise<Set<string>> {
  const list = await readJson<string[]>(TICKET_ONLY_KEY, []);
  return new Set((Array.isArray(list) ? list : []).map((c) => String(c).trim().toUpperCase()));
}
export async function addTicketOnly(code: string) {
  const set = await loadTicketOnly();
  const c = code.trim().toUpperCase();
  if (!c || set.has(c)) return;
  set.add(c);
  await writeJson(TICKET_ONLY_KEY, [...set]);
}

function promoSuffix(email: string): string {
  return unsubToken(email, 'promo').slice(0, 6).toUpperCase();
}
export function personalCode(base: string, email: string): string {
  return `${base.trim().toUpperCase()}-${promoSuffix(email)}`;
}
// « BIENVENUE5-1A2B3C » → { base: 'BIENVENUE5', suffix: '1A2B3C' } (null si le format ne correspond pas)
export function parsePersonalCode(code: string): { base: string; suffix: string } | null {
  const m = /^(.+)-([0-9A-F]{6})$/.exec(code.trim().toUpperCase());
  return m ? { base: m[1], suffix: m[2] } : null;
}
export function verifyPersonalCode(suffix: string, email: string): boolean {
  try {
    const a = Buffer.from(promoSuffix(email));
    const b = Buffer.from(String(suffix ?? '').toUpperCase());
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

// Clé de comparaison d'un numéro de téléphone (9 derniers chiffres : 06 12 34 56 78, +33 6 12 34 56 78 → même clé)
export function phoneKey(phone: unknown): string | null {
  const d = String(phone ?? '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : null;
}

// Ce client a-t-il déjà utilisé ce code promo sur une commande payée ? Reconnu par compte, e-mail, téléphone ou
// adresse IP de la commande (donc aussi s'il s'est réinscrit avec une autre adresse).
const USED_STATUSES = ['PAID', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'REFUNDED'] as const;
export async function hasUsedPromo(
  base: string,
  who: { userId?: string | null; emails?: (string | null | undefined)[]; phone?: unknown; ip?: string | null }
): Promise<boolean> {
  const orders = (await prisma.order.findMany({
    where: { promoCode: base, status: { in: [...USED_STATUSES] } },
    select: { userId: true, customerEmail: true, customerPhone: true, ipAddress: true },
  })) as { userId: string | null; customerEmail: string; customerPhone: string | null; ipAddress: string | null }[];
  const emails = new Set((who.emails ?? []).filter((e): e is string => !!e).map((e) => normalizeEmail(e)));
  const pk = phoneKey(who.phone);
  return orders.some(
    (o) =>
      (!!who.userId && o.userId === who.userId) ||
      emails.has(normalizeEmail(o.customerEmail)) ||
      (!!pk && phoneKey(o.customerPhone) === pk) ||
      (!!who.ip && !!o.ipAddress && o.ipAddress === who.ip)
  );
}
export async function getTicketCode(): Promise<string | null> {
  const v = await readJson<string | null>(TICKET_CODE_KEY, null);
  return typeof v === 'string' && v ? v : null;
}
export async function loadScratchLog(): Promise<Record<string, string>> {
  const log = await readJson<Record<string, string>>(SCRATCH_KEY, {});
  return log && typeof log === 'object' && !Array.isArray(log) ? log : {};
}
export async function markScratched(email: string) {
  const log = await loadScratchLog();
  const k = normalizeEmail(email);
  if (!log[k]) {
    log[k] = new Date().toISOString();
    await writeJson(SCRATCH_KEY, log);
  }
}

// ───────── Suivi d'ouverture et de clic ─────────
// Une ligne SiteSetting PAR adresse (et non un gros JSON commun) : deux ouvertures simultanées ne s'écrasent pas.
const OPEN_PREFIX = 'relance_open:';
const CLICK_PREFIX = 'relance_click:';
export type TrackInfo = { first: string; last: string; count: number };

async function bump(prefix: string, email: string) {
  const key = prefix + normalizeEmail(email);
  const now = new Date().toISOString();
  let cur: TrackInfo | null = null;
  try {
    const row = await prisma.siteSetting.findUnique({ where: { key } });
    cur = row?.value ? (JSON.parse(row.value) as TrackInfo) : null;
  } catch {
    cur = null;
  }
  const next: TrackInfo = { first: cur?.first ?? now, last: now, count: (cur?.count ?? 0) + 1 };
  const v = JSON.stringify(next);
  await prisma.siteSetting.upsert({ where: { key }, update: { value: v }, create: { key, value: v } });
}

async function loadTrack(prefix: string): Promise<Record<string, TrackInfo>> {
  const out: Record<string, TrackInfo> = {};
  try {
    const rows = await prisma.siteSetting.findMany({ where: { key: { startsWith: prefix } }, select: { key: true, value: true } });
    for (const r of rows as { key: string; value: string }[]) {
      try {
        const info = JSON.parse(r.value) as TrackInfo;
        if (info && info.first) out[r.key.slice(prefix.length)] = info;
      } catch {
        // ligne illisible : ignorée
      }
    }
  } catch {
    // table indisponible : pas de suivi, rien ne casse
  }
  return out;
}

// Suivi propre à la relance avis (lignes séparées de celles de « Relance inscrits »)
const AVIS_OPEN_PREFIX = 'avis_open:';
const AVIS_CLICK_PREFIX = 'avis_click:';
export const markAvisOpened = (email: string) => bump(AVIS_OPEN_PREFIX, email);
export const markAvisClicked = (email: string) => bump(AVIS_CLICK_PREFIX, email);
export const loadAvisOpenLog = () => loadTrack(AVIS_OPEN_PREFIX);
export const loadAvisClickLog = () => loadTrack(AVIS_CLICK_PREFIX);

export const markOpened = (email: string) => bump(OPEN_PREFIX, email);
export const markClicked = (email: string) => bump(CLICK_PREFIX, email);
export const loadOpenLog = () => loadTrack(OPEN_PREFIX);
export const loadClickLog = () => loadTrack(CLICK_PREFIX);

// Lit un code promo et le met en forme pour l'e-mail / la page du ticket.
export async function resolvePromo(code: string | null): Promise<{ promo: RelancePromo | null } | { error: string }> {
  const c = (code ?? '').trim().toUpperCase();
  if (!c) return { promo: null };
  const p = await prisma.promoCode.findUnique({ where: { code: c } });
  if (!p) return { error: `Le code « ${c} » n’existe pas. Crée-le d’abord dans « Codes promo ».` };
  if (!p.active) return { error: `Le code « ${c} » est désactivé.` };
  if (p.expiresAt && p.expiresAt.getTime() < Date.now()) return { error: `Le code « ${c} » est expiré.` };
  if (p.maxUses != null && p.usedCount >= p.maxUses) return { error: `Le code « ${c} » a atteint son nombre maximum d’utilisations.` };
  const value = Number(p.value);
  const label = p.type === 'PERCENT' ? `-${value.toString().replace('.', ',')} %` : `-${value.toFixed(2).replace('.', ',').replace(',00', '')} €`;
  const conditions: string[] = [];
  if (p.oncePerCustomer) conditions.push('Utilisable une seule fois par client');
  if (p.minOrderAmount != null) conditions.push(`Dès ${Number(p.minOrderAmount).toFixed(2).replace('.', ',').replace(',00', '')} € d’achat`);
  if (p.nonCumulable) conditions.push('Hors produits déjà en promotion');
  if (p.expiresAt) conditions.push(`Valable jusqu’au ${p.expiresAt.toLocaleDateString('fr-FR')}`);
  return { promo: { code: p.code, label, conditions } };
}
