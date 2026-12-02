// E-mails de la relance « donne ton avis » : demande d'avis (avec la carte à gratter −5 % en teaser) et e-mail de
// remerciement qui contient la carte une fois l'avis déposé. Module PUR (aucun accès base de données) : il sert
// aussi bien à l'envoi qu'à l'aperçu dans l'admin.
//
// Règles de loyauté respectées dans le texte : la carte est offerte pour TOUT avis produit publié sur le site,
// quelle que soit la note (on ne trie pas les avis) ; rien n'est offert pour un avis Trustpilot / Google.

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export const AVIS_SUBJECT_VARIANTS = [
  { label: '🎟️ Prénom, donne ton avis et gratte ta carte −5 %', build: (n: string) => `🎟️ ${n ? n + ', donne' : 'Donne'} ton avis et gratte ta carte −5 %` },
  { label: '⭐ Ton avis nous aide… et te fait gagner −5 %', build: (n: string) => `⭐ ${n ? n + ', ton' : 'Ton'} avis nous aide… et te fait gagner −5 %` },
] as const;

const GOLD = '#f5c542';
const NAVY = '#0b1b33';

function header(siteUrl: string): string {
  return `
    <tr><td align="center" style="padding:4px 16px 10px 16px;">
      <a href="${siteUrl}" style="text-decoration:none;">
        <img src="${siteUrl}/email/logo-anim.gif" width="280" alt="ReparMonPhone · Pièces détachées &amp; accessoires" style="display:block;margin:0 auto;width:100%;max-width:280px;height:auto;border:0;border-radius:20px;font-size:22px;font-weight:800;color:#7fb5ff;text-align:center;">
      </a>
      <p style="margin:10px 0 0 0;font-size:12px;color:#6f86a8;">Atelier de réparation · Sainte-Maxime</p>
    </td></tr>`;
}

function footer(siteUrl: string, unsubscribeUrl: string, why: string): string {
  return `
    <tr><td style="padding:10px 20px 8px 20px;">
      <p style="margin:0 0 8px 0;font-size:11px;line-height:1.6;color:#6f86a8;text-align:center;">
        ReparMonPhone — Les Saquèdes, 83120 Sainte-Maxime — <a href="tel:+33783497262" style="color:#8fa6c8;">07 83 49 72 62</a> — <a href="${siteUrl}" style="color:#8fa6c8;">reparmonphone.fr</a>
      </p>
      <p style="margin:0;font-size:11px;line-height:1.6;color:#6f86a8;text-align:center;">
        ${why}
        <a href="${unsubscribeUrl}" style="color:#8fa6c8;text-decoration:underline;">Ne plus recevoir nos e-mails</a> en un clic.
      </p>
    </td></tr>`;
}

function wrap(subject: string, preheader: string, body: string, pixel?: string): string {
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light only">
<title>${esc(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${NAVY};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${NAVY};font-size:1px;line-height:1px;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${NAVY}" style="background:${NAVY};">
<tr><td align="center" style="padding:20px 10px;">
  <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;font-family:Arial,Helvetica,sans-serif;">
${body}
  </table>
</td></tr>
</table>
${pixel ? `<img src="${pixel}" width="1" height="1" alt="" style="display:block;border:0;width:1px;height:1px;">` : ''}
</body>
</html>`;
}

const step = (n: string, t: string, d: string) => `
        <td width="33%" valign="top" align="center" style="padding:0 6px;">
          <p style="margin:0 0 6px 0;font-size:22px;line-height:1;">${n}</p>
          <p style="margin:0 0 2px 0;font-size:14px;font-weight:700;color:#ffffff;">${t}</p>
          <p style="margin:0;font-size:12px;line-height:1.4;color:#9db4d6;">${d}</p>
        </td>`;

// ───────────── 1) Demande d'avis ─────────────
export function buildAvisEmail(opts: {
  firstName?: string | null;
  siteUrl: string;
  reviewUrl: string; // bouton « Donner mon avis » (redirection qui enregistre le clic)
  products: string[]; // produits à noter
  rewardLabel: string; // ex. « −5 % »
  unsubscribeUrl: string;
  openPixelUrl?: string;
  trustpilotUrl?: string; // bloc facultatif « avis global », sans contrepartie
  subjectVariant?: number;
}): { subject: string; html: string; text: string } {
  const { siteUrl, reviewUrl, rewardLabel, unsubscribeUrl, openPixelUrl, trustpilotUrl } = opts;
  const name = (opts.firstName ?? '').trim();
  const variant = AVIS_SUBJECT_VARIANTS[Math.min(Math.max(opts.subjectVariant ?? 0, 0), AVIS_SUBJECT_VARIANTS.length - 1)];
  const subject = variant.build(name).replace('−5 %', `${rewardLabel.replace('-', '−')}`);
  const preheader = `Laisse un avis sur ta commande (2 minutes) et gratte ta carte ${rewardLabel.replace('-', '−')} pour ta prochaine commande.`;
  const hello = name ? `Bonjour ${esc(name)} 👋` : 'Bonjour 👋';
  const pct = rewardLabel.replace('-', '−').replace(/ /g, '\u00a0'); // espace insécable : « −5 % » ne se coupe pas en fin de ligne
  const products = opts.products.slice(0, 6);
  const more = opts.products.length - products.length;
  const list = products.length
    ? `<tr><td style="padding:2px 24px 14px 24px;">
        <p style="margin:0 0 6px 0;font-size:13px;color:#9db4d6;text-align:center;">${products.length > 1 || more > 0 ? 'Les produits que tu peux noter' : 'Le produit que tu peux noter'} :</p>
        <p style="margin:0;font-size:14px;line-height:1.6;color:#ffffff;text-align:center;font-weight:600;">${products.map((p) => '• ' + esc(p)).join('<br>')}${more > 0 ? `<br><span style="color:#9db4d6;font-weight:400;">… et ${more} autre${more > 1 ? 's' : ''}</span>` : ''}</p>
      </td></tr>`
    : '';

  const body = `
${header(siteUrl)}
    <tr><td align="center" style="padding:6px 20px 4px 20px;">
      <p style="margin:0 0 8px 0;font-size:16px;color:#c9d8ef;">${hello}</p>
      <h1 style="margin:0 0 10px 0;font-size:30px;line-height:1.15;color:#ffffff;font-weight:800;">Ton avis compte pour nous<br><span style="color:${GOLD};">et il est récompensé 🎟️</span></h1>
      <p style="margin:0 0 18px 0;font-size:16px;line-height:1.55;color:#c9d8ef;">
        Ta commande t’a été livrée, on espère que tout fonctionne parfaitement.<br>
        Laisse un avis sur ton produit (2&nbsp;minutes) : <strong style="color:#ffffff;">on t’offre une carte à gratter ${pct}</strong> sur ta prochaine commande.
      </p>
    </td></tr>
${list}
    <!-- LA CARTE (teaser, verrouillée jusqu'à l'avis) -->
    <tr><td align="center" style="padding:4px 10px 6px 10px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${GOLD}" style="background:${GOLD};background-image:linear-gradient(135deg,#ffe08a 0%,#f5c542 45%,#e0a91f 100%);border-radius:18px;border:3px solid #fff3c4;">
        <tr><td style="padding:14px 18px 4px 18px;font-size:12px;font-weight:800;letter-spacing:.14em;color:#6b4a00;text-transform:uppercase;">🎟️ Carte à gratter · merci pour ton avis</td></tr>
        <tr><td align="center" style="padding:8px 18px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#c9ced6" style="background:#c9ced6;background-image:linear-gradient(135deg,#eceef2 0%,#a9b0bc 40%,#e4e7ec 70%,#939baa 100%);border-radius:12px;">
            <tr><td align="center" style="padding:22px 10px;">
              <p style="margin:0;font-size:26px;font-weight:900;color:#4a5160;letter-spacing:.04em;">🔒 ${pct} À GRATTER</p>
              <p style="margin:6px 0 0 0;font-size:12px;font-weight:700;color:#4a5160;">Se débloque dès que ton avis est publié</p>
            </td></tr>
          </table>
        </td></tr>
        <tr><td align="center" style="padding:4px 18px 14px 18px;">
          <p style="margin:0;font-size:12px;color:#6b4a00;font-weight:600;">Sur ta prochaine commande · pièces détachées pour smartphones &amp; tablettes</p>
        </td></tr>
      </table>
    </td></tr>

    <tr><td align="center" style="padding:20px 20px 6px 20px;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td align="center" bgcolor="#ffd54a" style="background:#ffd54a;border-radius:999px;">
          <a href="${reviewUrl}" style="display:inline-block;padding:16px 38px;font-size:18px;font-weight:800;color:#3a2a00;text-decoration:none;font-family:Arial,Helvetica,sans-serif;">⭐ Donner mon avis</a>
        </td>
      </tr></table>
      <p style="margin:12px 0 0 0;font-size:13px;color:#8fa6c8;">Connecte-toi à ton compte, note le produit, c’est tout.</p>
    </td></tr>

    <tr><td style="padding:20px 14px 8px 14px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#12284a" style="background:#12284a;border-radius:14px;">
        <tr><td style="padding:18px 8px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            ${step('⭐', 'Tu notes', 'Ton avis, ta note, en toute liberté')}
            ${step('🪙', 'Tu grattes', 'Ta carte arrive aussitôt par e-mail')}
            ${step('🛒', `Tu économises ${pct}`, 'Sur ta prochaine commande')}
          </tr></table>
        </td></tr>
      </table>
    </td></tr>
${
  trustpilotUrl
    ? `
    <tr><td style="padding:10px 14px 4px 14px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="background:#ffffff;border-radius:14px;">
        <tr><td align="center" style="padding:16px 18px;">
          <p style="margin:0 0 8px 0;font-size:13px;line-height:1.5;color:#4b5563;">Tu veux aussi partager ton expérience globale avec ReparMonPhone ? Tu peux le faire sur Trustpilot, <strong>sans aucune contrepartie</strong> : c’est ton avis, libre et indépendant.</p>
          <a href="${trustpilotUrl}" style="font-size:14px;font-weight:700;color:#00a06a;text-decoration:underline;">★ Écrire un avis sur Trustpilot →</a>
        </td></tr>
      </table>
    </td></tr>`
    : ''
}
    <tr><td style="padding:18px 20px 6px 20px;">
      <p style="margin:0;font-size:11px;line-height:1.6;color:#6f86a8;text-align:center;">
        <strong style="color:#8fa6c8;">En toute transparence :</strong> la carte à gratter est offerte pour tout avis produit publié sur notre site, <strong>quelle que soit la note</strong> — nous ne trions, ne filtrons et ne modifions aucun avis. Une carte par client, valable une fois sur ta prochaine commande, avec ton compte connecté. Aucun avantage n’est offert pour un avis laissé sur Trustpilot ou Google.
      </p>
    </td></tr>
${footer(siteUrl, unsubscribeUrl, 'Tu reçois cet e-mail parce que tu as commandé sur reparmonphone.fr.')}
`;

  const html = wrap(subject, preheader, body, openPixelUrl);

  const text = [
    name ? `Bonjour ${name},` : 'Bonjour,',
    '',
    `Ta commande t’a été livrée. Laisse un avis sur ton produit (2 minutes) : on t’offre une carte à gratter ${pct} sur ta prochaine commande.`,
    ...(products.length ? ['', ...products.map((p) => `- ${p}`), ...(more > 0 ? [`… et ${more} autre(s)`] : [])] : []),
    '',
    `Donner mon avis : ${reviewUrl}`,
    '',
    'La carte est offerte pour tout avis produit publié sur notre site, quelle que soit la note (nous ne trions ni ne modifions les avis). Une carte par client, valable une fois sur ta prochaine commande, avec ton compte connecté. Aucun avantage pour un avis Trustpilot ou Google.',
    ...(trustpilotUrl ? ['', `Avis global sur Trustpilot (sans contrepartie) : ${trustpilotUrl}`] : []),
    '',
    `Ne plus recevoir nos e-mails : ${unsubscribeUrl}`,
  ].join('\n');

  return { subject, html, text };
}

// ───────────── 2) Remerciement + carte à gratter ─────────────
export function buildAvisThanksEmail(opts: {
  firstName?: string | null;
  siteUrl: string;
  cardUrl: string;
  rewardLabel: string;
  unsubscribeUrl: string;
}): { subject: string; html: string; text: string } {
  const { siteUrl, cardUrl, unsubscribeUrl } = opts;
  const name = (opts.firstName ?? '').trim();
  const pct = opts.rewardLabel.replace('-', '−').replace(/ /g, '\u00a0');
  const subject = `🎟️ ${name ? name + ', merci' : 'Merci'} pour ton avis ! Voici ta carte à gratter`;
  const preheader = `Ta carte ${pct} est prête : gratte-la pour découvrir ton code.`;
  const body = `
${header(siteUrl)}
    <tr><td align="center" style="padding:6px 20px 4px 20px;">
      <p style="margin:0 0 8px 0;font-size:16px;color:#c9d8ef;">${name ? `Merci ${esc(name)} 🙏` : 'Merci 🙏'}</p>
      <h1 style="margin:0 0 10px 0;font-size:30px;line-height:1.15;color:#ffffff;font-weight:800;">Ta carte à gratter<br><span style="color:${GOLD};">est prête 🎟️</span></h1>
      <p style="margin:0 0 18px 0;font-size:16px;line-height:1.55;color:#c9d8ef;">
        Ton avis a bien été publié, il aide les futurs clients.<br>
        Gratte ta carte pour découvrir ton code <strong style="color:#ffffff;">${pct}</strong> sur ta prochaine commande.
      </p>
    </td></tr>
    <tr><td align="center" style="padding:6px 10px 6px 10px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="${GOLD}" style="background:${GOLD};background-image:linear-gradient(135deg,#ffe08a 0%,#f5c542 45%,#e0a91f 100%);border-radius:18px;border:3px solid #fff3c4;">
        <tr><td style="padding:14px 18px 6px 18px;font-size:12px;font-weight:800;letter-spacing:.14em;color:#6b4a00;text-transform:uppercase;">🎟️ Carte à gratter · merci pour ton avis</td></tr>
        <tr><td align="center" style="padding:6px 18px 14px 18px;">
          <a href="${cardUrl}" style="text-decoration:none;display:block;">
            <img src="${siteUrl}/email/ticket-gratte.gif" width="520" alt="🪙 GRATTE ICI" style="display:block;width:100%;max-width:520px;height:auto;border:0;border-radius:12px;background:#c9ced6;font-size:24px;font-weight:900;color:#4a5160;text-align:center;line-height:90px;">
          </a>
        </td></tr>
      </table>
    </td></tr>
    <tr><td align="center" style="padding:20px 20px 6px 20px;">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td align="center" bgcolor="#ffd54a" style="background:#ffd54a;border-radius:999px;">
          <a href="${cardUrl}" style="display:inline-block;padding:16px 38px;font-size:18px;font-weight:800;color:#3a2a00;text-decoration:none;font-family:Arial,Helvetica,sans-serif;">🪙 Gratter ma carte</a>
        </td>
      </tr></table>
    </td></tr>
    <tr><td style="padding:18px 20px 6px 20px;">
      <p style="margin:0;font-size:11px;line-height:1.6;color:#6f86a8;text-align:center;">
        Carte offerte pour ton avis produit, quelle que soit ta note. Une carte par client, valable une seule fois sur ta prochaine commande, avec ton compte connecté.
      </p>
    </td></tr>
${footer(siteUrl, unsubscribeUrl, 'Tu reçois cet e-mail parce que tu as laissé un avis sur reparmonphone.fr.')}
`;
  const text = [
    name ? `Merci ${name},` : 'Merci,',
    '',
    `Ton avis a bien été publié. Gratte ta carte pour découvrir ton code ${pct} sur ta prochaine commande :`,
    cardUrl,
    '',
    'Carte offerte pour ton avis produit, quelle que soit ta note. Une carte par client, valable une seule fois, avec ton compte connecté.',
    '',
    `Ne plus recevoir nos e-mails : ${unsubscribeUrl}`,
  ].join('\n');
  return { subject, html: wrap(subject, preheader, body), text };
}
