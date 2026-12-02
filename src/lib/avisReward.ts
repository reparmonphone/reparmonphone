import { prisma } from './prisma';
import { getResendClient } from './resend';
import { normalizeEmail } from './bannedClients';
import { addTicketOnly, resolvePromo, avisTicketUrl, unsubUrl, SITE_URL, type TrackInfo } from './marketing';
import { buildAvisThanksEmail } from './avisEmail';

// ─────────────────────────────────────────────────────────────────────────────
// Récompense « avis » : une carte à gratter (par défaut −5 %) offerte à chaque client qui publie un avis produit
// sur le site, QUELLE QUE SOIT LA NOTE. Tout est stocké dans SiteSetting (aucune migration) :
//   avis_reward            configuration { enabled, code, since }
//   avis_grant:<e-mail>    carte gagnée (une seule par client, créée au 1er avis)
//   avis_sent:<e-mail>     demande d'avis envoyée { at, orderId, kind }
//   avis_scratch:<e-mail>  carte grattée (ISO)
// Une ligne par adresse : des écritures simultanées ne s'écrasent pas.
// ─────────────────────────────────────────────────────────────────────────────

const CONFIG_KEY = 'avis_reward';
const GRANT_PREFIX = 'avis_grant:';
const SENT_PREFIX = 'avis_sent:';
const SCRATCH_PREFIX = 'avis_scratch:';
export const DEFAULT_AVIS_CODE = 'AVIS5';

export type AvisConfig = { enabled: boolean; code: string; since: string | null };
export type AvisGrant = { at: string; productId: string; rating: number };
export type AvisSent = { at: string; orderId: string | null; kind: 'campaign' | 'auto' };

export async function getAvisConfig(): Promise<AvisConfig> {
  try {
    const row = await prisma.siteSetting.findUnique({ where: { key: CONFIG_KEY } });
    const v = row?.value ? (JSON.parse(row.value) as Partial<AvisConfig>) : {};
    return { enabled: v.enabled === true, code: (v.code || DEFAULT_AVIS_CODE).trim().toUpperCase(), since: v.since ?? null };
  } catch {
    return { enabled: false, code: DEFAULT_AVIS_CODE, since: null };
  }
}

async function writeConfig(c: AvisConfig) {
  const v = JSON.stringify(c);
  await prisma.siteSetting.upsert({ where: { key: CONFIG_KEY }, update: { value: v }, create: { key: CONFIG_KEY, value: v } });
}

// Crée le code (−5 %, une seule fois par client) s'il n'existe pas encore, et le réserve aux cartes personnelles :
// le code « de base » ne fonctionne jamais seul, seulement sous sa forme CODE-XXXXXX liée au compte du client.
async function ensurePromo(code: string): Promise<{ ok: true } | { error: string }> {
  const existing = await prisma.promoCode.findUnique({ where: { code } });
  if (!existing) {
    await prisma.promoCode.create({ data: { code, type: 'PERCENT', value: 5, active: true, oncePerCustomer: true } });
  } else if (!existing.active) {
    return { error: `Le code « ${code} » existe mais il est désactivé : réactive-le dans « Codes promo » ou choisis un autre code.` };
  }
  await addTicketOnly(code);
  return { ok: true };
}

export async function saveAvisConfig(enabled: boolean, codeInput: string): Promise<{ ok: true; config: AvisConfig } | { error: string }> {
  const code = codeInput.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!code || code.length < 3) return { error: 'Code invalide (lettres et chiffres, 3 caractères minimum).' };
  const prev = await getAvisConfig();
  const p = await ensurePromo(code);
  if ('error' in p) return p;
  const config: AvisConfig = { enabled, code, since: enabled ? (prev.enabled && prev.since ? prev.since : new Date().toISOString()) : prev.since };
  await writeConfig(config);
  return { ok: true, config };
}

// Récompense actuellement proposée (null si désactivée ou si le code n'est plus valable)
export async function getActiveAvisReward(): Promise<{ code: string; label: string; since: string | null } | null> {
  const c = await getAvisConfig();
  if (!c.enabled) return null;
  const r = await resolvePromo(c.code);
  if ('error' in r || !r.promo) return null;
  return { code: r.promo.code, label: r.promo.label, since: c.since };
}

async function loadPrefix<T>(prefix: string): Promise<Record<string, T>> {
  const out: Record<string, T> = {};
  try {
    const rows = await prisma.siteSetting.findMany({ where: { key: { startsWith: prefix } }, select: { key: true, value: true } });
    for (const r of rows as { key: string; value: string }[]) {
      try {
        out[r.key.slice(prefix.length)] = JSON.parse(r.value) as T;
      } catch {
        // ligne illisible : ignorée
      }
    }
  } catch {
    // table indisponible : rien ne casse
  }
  return out;
}

export const loadAvisGrants = () => loadPrefix<AvisGrant>(GRANT_PREFIX);
export const loadAvisSent = () => loadPrefix<AvisSent>(SENT_PREFIX);
export const loadAvisScratched = () => loadPrefix<string>(SCRATCH_PREFIX);
export type { TrackInfo };

export async function hasAvisGrant(email: string): Promise<boolean> {
  const row = await prisma.siteSetting.findUnique({ where: { key: GRANT_PREFIX + normalizeEmail(email) } });
  return !!row;
}

export async function markAvisSent(email: string, orderId: string | null, kind: 'campaign' | 'auto') {
  const key = SENT_PREFIX + normalizeEmail(email);
  const v = JSON.stringify({ at: new Date().toISOString(), orderId, kind } satisfies AvisSent);
  // La relance automatique ne réécrit jamais la date d'une demande déjà envoyée (campagne ou relance précédente)
  await prisma.siteSetting.upsert({ where: { key }, update: kind === 'auto' ? {} : { value: v }, create: { key, value: v } });
}

export async function markAvisScratched(email: string) {
  const key = SCRATCH_PREFIX + normalizeEmail(email);
  const exists = await prisma.siteSetting.findUnique({ where: { key } });
  if (exists) return;
  const v = JSON.stringify(new Date().toISOString());
  await prisma.siteSetting.upsert({ where: { key }, update: {}, create: { key, value: v } });
}

// Appelée quand un avis produit vient d'être publié. Crée la carte du client (une seule, au tout premier avis) et
// lui envoie l'e-mail de remerciement. Renvoie le lien de la carte si elle vient d'être gagnée, sinon null.
export async function grantAvisReward(user: { email: string; firstName?: string | null }, productId: string, rating: number): Promise<{ url: string; label: string } | null> {
  const reward = await getActiveAvisReward();
  if (!reward || !user.email) return null;
  const key = GRANT_PREFIX + normalizeEmail(user.email);
  try {
    // create (et non upsert) : si la carte existe déjà, la clé unique fait échouer l'écriture → pas de seconde carte,
    // même avec deux avis publiés en même temps
    await prisma.siteSetting.create({ data: { key, value: JSON.stringify({ at: new Date().toISOString(), productId, rating } satisfies AvisGrant) } });
  } catch {
    return null;
  }
  const url = avisTicketUrl(user.email);
  try {
    const resend = getResendClient();
    if (resend) {
      const mail = buildAvisThanksEmail({ firstName: user.firstName, siteUrl: SITE_URL, cardUrl: url, rewardLabel: reward.label, unsubscribeUrl: unsubUrl(user.email) });
      await resend.emails.send({
        from: process.env.RESEND_FROM_EMAIL ?? 'ReparMonPhone <contact@reparmonphone.fr>',
        to: user.email,
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        headers: { 'List-Unsubscribe': `<${unsubUrl(user.email)}>` },
      });
    }
  } catch (e) {
    console.error('Erreur envoi e-mail carte avis', e);
  }
  return { url, label: reward.label };
}
