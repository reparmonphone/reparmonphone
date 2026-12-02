'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AVIS_SUBJECT_VARIANTS } from '@/lib/avisEmail';
import { previewAvisEmail, saveAvisRewardConfig, sendAvisBatch, sendAvisTest, sendAvisToOne, type AvisRow, type AvisStats, type AvisStatus } from './actions';
import type { AvisConfig } from '@/lib/avisReward';

const STATUS_BADGE: Record<AvisStatus, { label: string; cls: string }> = {
  eligible: { label: '⏳ À envoyer', cls: 'bg-green-100 text-green-700' },
  sent: { label: '✅ Déjà envoyé', cls: 'bg-blue-100 text-blue-700' },
  recent: { label: '🕒 Relancé il y a < 14 j', cls: 'bg-sky-100 text-sky-700' },
  reviewed: { label: '⭐ A déjà tout noté', cls: 'bg-emerald-100 text-emerald-700' },
  noReviewRequest: { label: '🚫 « Ne pas demander d’avis »', cls: 'bg-purple-100 text-purple-700' },
  noConsent: { label: 'E-mails décochés', cls: 'bg-amber-100 text-amber-700' },
  unsubscribed: { label: 'Désinscrit', cls: 'bg-gray-200 text-gray-600' },
  banned: { label: 'Banni', cls: 'bg-red-100 text-red-700' },
  noAccount: { label: 'Sans compte', cls: 'bg-orange-100 text-orange-700' },
};

function fmt(iso: string | null) {
  return iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : '—';
}

export default function AvisManager({ stats, rows: initialRows, config: initialConfig, rewardOk: initialOk }: { stats: AvisStats; rows: AvisRow[]; config: AvisConfig; rewardOk: boolean }) {
  const router = useRouter();
  const [config, setConfig] = useState(initialConfig);
  const [rewardOk, setRewardOk] = useState(initialOk);
  const [code, setCode] = useState(initialConfig.code);
  const [cfgMsg, setCfgMsg] = useState<string | null>(null);
  const [saving, startSave] = useTransition();
  const [variant, setVariant] = useState(0);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [mobile, setMobile] = useState(false);
  const [testTo, setTestTo] = useState('contact@reparmonphone.fr');
  const [testName, setTestName] = useState('Krys');
  const [testMsg, setTestMsg] = useState<string | null>(null);
  const [testing, startTest] = useTransition();
  const [rows, setRows] = useState(initialRows);
  const [filter, setFilter] = useState<'all' | 'todo' | 'sent' | 'other'>('all');
  const [rowBusy, setRowBusy] = useState<string | null>(null);
  const [rowMsg, setRowMsg] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [log, setLog] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    previewAvisEmail(variant).then((r) => {
      if (!cancelled && !('error' in r)) setPreview(r);
    });
    return () => {
      cancelled = true;
    };
  }, [variant, rewardOk]);

  function saveConfig(enabled: boolean) {
    setCfgMsg(null);
    startSave(async () => {
      const r = await saveAvisRewardConfig(enabled, code);
      if ('error' in r) {
        setCfgMsg(`❌ ${r.error}`);
        return;
      }
      setConfig(r.config);
      setCode(r.config.code);
      setRewardOk(r.config.enabled);
      setCfgMsg(enabled ? '✅ Récompense activée : la carte est offerte pour tout avis produit publié.' : '⏸️ Récompense désactivée : plus aucune carte n’est offerte.');
      router.refresh();
    });
  }

  function sendTest() {
    setTestMsg(null);
    startTest(async () => {
      const r = await sendAvisTest(testTo, testName, variant);
      setTestMsg('error' in r ? `❌ ${r.error}` : `✅ E-mail de test envoyé à ${testTo}`);
    });
  }

  async function sendOne(row: AvisRow) {
    const again = !!row.sentAt;
    if (!confirm(`${again ? 'Renvoyer' : 'Envoyer'} la demande d’avis à ${row.email} ?${again ? `\n\nElle l’a déjà reçue le ${fmt(row.sentAt)}.` : ''}`)) return;
    setRowBusy(row.email);
    setRowMsg(null);
    const r = await sendAvisToOne(row.email, variant);
    setRowBusy(null);
    if ('error' in r) {
      setRowMsg(`❌ ${row.email} : ${r.error}`);
      return;
    }
    setRows((all) => all.map((x) => (x.email === row.email ? { ...x, sentAt: r.sentAt, sentKind: 'campaign', status: 'sent' } : x)));
    setRowMsg(`✅ Envoyé à ${row.email}`);
  }

  async function sendAll() {
    if (stats.eligible === 0 || !rewardOk) return;
    if (!confirm(`Envoyer la demande d’avis à ${stats.eligible} client(s) ?\n\nChacun ne la reçoit qu’une seule fois. Pense à avoir d’abord envoyé un test et vérifié le rendu.`)) return;
    setRunning(true);
    setLog([]);
    const failed: string[] = [];
    let total = 0;
    for (let i = 0; i < 200; i++) {
      const r = await sendAvisBatch(failed, variant);
      if ('error' in r) {
        setLog((l) => [...l, `❌ ${r.error}`]);
        break;
      }
      total += r.sent;
      failed.push(...r.failed);
      setLog((l) => [...l, `✉️ ${total} envoyé(s)${failed.length ? `, ${failed.length} en échec` : ''} — reste ${r.remaining}${r.lastError ? ` (${r.lastError})` : ''}`]);
      if (r.remaining === 0 || r.sent === 0) break;
    }
    setLog((l) => [...l, `✅ Terminé : ${total} e-mail(s) envoyé(s).`]);
    setRunning(false);
    router.refresh();
  }

  const sentCount = rows.filter((r) => r.sentAt).length;
  const shown = rows.filter((r) => (filter === 'all' ? true : filter === 'todo' ? r.status === 'eligible' : filter === 'sent' ? !!r.sentAt : !['eligible', 'sent', 'recent'].includes(r.status)));
  const card = (label: string, value: number, tone = 'bg-white', hint?: string) => (
    <div className={`${tone} border border-gray-100 rounded-xl p-4`} title={hint}>
      <p className="text-2xl font-bold">{value}</p>
      <p className="text-xs text-gray-500">{label}</p>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {card('Clients avec une commande livrée', stats.customers)}
        {card('À contacter maintenant', stats.eligible, 'bg-green-50')}
        {card('Ont déjà tout noté', stats.reviewed)}
        {card('Relancés il y a < 14 jours', stats.recent, 'bg-sky-50', 'Déjà relancés par la demande automatique : on attend')}
        {card('Case « Ne pas demander d’avis »', stats.noReviewRequest, 'bg-purple-50')}
        {card('E-mails décochés', stats.noConsent, 'bg-amber-50', 'Ils ont décoché « Recevoir les offres » dans leur compte')}
        {card('Désinscrits', stats.unsubscribed)}
        {card('Bannis · sans compte', stats.banned + stats.noAccount, 'bg-orange-50', `${stats.banned} banni(s), ${stats.noAccount} client(s) sans compte (ils ne peuvent pas publier d’avis)`)}
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-6 space-y-3">
        <h2 className="font-semibold">1. Récompense : carte à gratter pour tout avis produit</h2>
        <p className="text-xs text-gray-500">
          Dès qu&apos;elle est activée, <strong>tout client qui publie un avis produit</strong> (1 à 5 étoiles, avec ou sans texte) reçoit une carte à gratter : −5 % sur sa prochaine commande, code personnel lié à son compte, utilisable une seule fois. Une carte par client. L&apos;offre est annoncée dans le formulaire d&apos;avis et sur les fiches produit (mention de transparence). Aucune carte n&apos;est offerte pour un avis Trustpilot ou Google.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm">Code :</label>
          <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} className="border border-gray-200 rounded-lg px-3 py-2 text-sm w-40 font-mono" />
          {!config.enabled ? (
            <button type="button" onClick={() => saveConfig(true)} disabled={saving} className="bg-brand text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-brand-dark disabled:opacity-60">
              {saving ? '…' : '▶️ Activer la récompense'}
            </button>
          ) : (
            <>
              <button type="button" onClick={() => saveConfig(true)} disabled={saving} className="border border-gray-300 px-4 py-2 rounded-lg text-sm font-medium hover:bg-gray-50 disabled:opacity-60">
                Enregistrer le code
              </button>
              <button type="button" onClick={() => saveConfig(false)} disabled={saving} className="border border-red-200 text-red-600 px-4 py-2 rounded-lg text-sm font-medium hover:bg-red-50 disabled:opacity-60">
                ⏸️ Désactiver
              </button>
            </>
          )}
          <span className={`text-xs px-2 py-1 rounded-full font-medium ${rewardOk ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}`}>{rewardOk ? '● Activée' : '○ Désactivée'}</span>
        </div>
        <p className="text-[11px] text-gray-400">Si le code n&apos;existe pas, il est créé automatiquement : −5 %, « une seule fois par client », réservé aux cartes personnelles.</p>
        {cfgMsg && <p className="text-sm">{cfgMsg}</p>}
        <div>
          <label className="block text-sm font-medium mb-1">Objet de l&apos;e-mail</label>
          <select value={variant} onChange={(e) => setVariant(Number(e.target.value))} className="border border-gray-200 rounded-lg px-3 py-2 text-sm w-full max-w-lg">
            {AVIS_SUBJECT_VARIANTS.map((v, i) => (
              <option key={i} value={i}>
                {v.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-6 space-y-3">
        <h2 className="font-semibold">2. Aperçu de l&apos;e-mail envoyé</h2>
        {preview ? (
          <>
            <p className="text-sm text-gray-600">
              <span className="text-gray-400">Objet :</span> <strong>{preview.subject}</strong>
            </p>
            <div className="flex gap-2 text-xs">
              <button type="button" onClick={() => setMobile(false)} className={`px-3 py-1 rounded-full border ${!mobile ? 'bg-gray-800 text-white border-gray-800' : 'border-gray-200 text-gray-600'}`}>
                🖥️ Ordinateur
              </button>
              <button type="button" onClick={() => setMobile(true)} className={`px-3 py-1 rounded-full border ${mobile ? 'bg-gray-800 text-white border-gray-800' : 'border-gray-200 text-gray-600'}`}>
                📱 Téléphone
              </button>
            </div>
            <iframe title="Aperçu de l'e-mail" srcDoc={preview.html} style={{ width: mobile ? 375 : '100%', maxWidth: '100%' }} className="h-[900px] border border-gray-200 rounded-lg bg-gray-100 mx-auto block" />
          </>
        ) : (
          <p className="text-sm text-gray-400">Chargement de l&apos;aperçu…</p>
        )}
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-6 space-y-3">
        <h2 className="font-semibold">3. Envoyer un test (rendu réel dans ta boîte mail)</h2>
        <p className="text-xs text-gray-500">Reçois l&apos;e-mail exactement comme les clients (objet précédé de « [TEST] »). Le test n&apos;est pas compté dans le suivi. Évite de cliquer sur « Ne plus recevoir nos e-mails » avec ton adresse : le lien est valide.</p>
        <div className="flex flex-wrap items-center gap-3">
          <input value={testName} onChange={(e) => setTestName(e.target.value)} placeholder="Prénom" className="border border-gray-200 rounded-lg px-3 py-2 text-sm w-32" />
          <input value={testTo} onChange={(e) => setTestTo(e.target.value)} className="border border-gray-200 rounded-lg px-3 py-2 text-sm w-72" />
          <button type="button" onClick={sendTest} disabled={testing} className="bg-gray-800 text-white px-4 py-2 rounded-lg text-sm font-semibold hover:bg-gray-700 disabled:opacity-60">
            {testing ? 'Envoi…' : 'Envoyer le test'}
          </button>
          {testMsg && <span className="text-sm">{testMsg}</span>}
        </div>
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-6 space-y-3">
        <h2 className="font-semibold">4. Envoyer à tous les clients sans avis</h2>
        <p className="text-sm text-gray-500">
          {stats.eligible} client(s) recevront la demande, par lots de 10, <strong>une seule fois chacun</strong>. Garde cette page ouverte jusqu&apos;à la fin.
        </p>
        {!rewardOk && <p className="text-xs text-amber-700">Active d&apos;abord la récompense (étape 1) : sans elle, la carte annoncée dans l&apos;e-mail n&apos;existerait pas.</p>}
        <button type="button" onClick={sendAll} disabled={running || stats.eligible === 0 || !rewardOk} className="bg-brand text-white px-6 py-2.5 rounded-lg font-semibold hover:bg-brand-dark transition disabled:opacity-50">
          {running ? 'Envoi en cours…' : `⭐ Envoyer à ${stats.eligible} client(s)`}
        </button>
        {log.length > 0 && (
          <ul className="text-xs text-gray-600 space-y-0.5 max-h-40 overflow-auto">
            {log.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="bg-white border border-gray-100 rounded-xl p-6 space-y-3">
        <h2 className="font-semibold">Suivi des envois</h2>
        {stats.sent > 0 ? (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {(
              [
                ['✉️ Envoyés', stats.sent, false],
                ['👁️ Ont ouvert', stats.opened, true],
                ['🖱️ Ont cliqué', stats.clicked, true],
                ['⭐ Ont laissé un avis', stats.reviewedAfter, true],
                ['🎟️ Ont gratté', stats.scratched, true],
              ] as const
            ).map(([label, n, pct]) => (
              <div key={label} className="bg-gray-50 border border-gray-100 rounded-xl p-3">
                <p className="text-xl font-bold">
                  {n}
                  {pct && <span className="text-xs font-medium text-gray-400 ml-1">({Math.round((n / Math.max(1, stats.sent)) * 100)} %)</span>}
                </p>
                <p className="text-xs text-gray-500">{label}</p>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-gray-400">Aucun envoi pour l&apos;instant.</p>
        )}
        <p className="text-[11px] text-gray-400">
          Ouverture = image invisible chargée par la messagerie : approximative (Gmail/Outlook peuvent bloquer les images, Apple Mail peut compter une ouverture automatique). Un client qui clique ou publie un avis est toujours compté comme ayant ouvert. « Avis » = avis publié après l&apos;envoi de la demande.
        </p>
        <div className="flex flex-wrap gap-2 text-xs">
          {(
            [
              ['all', `Tous (${rows.length})`],
              ['todo', `À envoyer (${rows.filter((r) => r.status === 'eligible').length})`],
              ['sent', `Déjà envoyé (${sentCount})`],
              ['other', `Non contactables (${rows.filter((r) => !['eligible', 'sent', 'recent'].includes(r.status)).length})`],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setFilter(k)} className={`px-3 py-1 rounded-full border ${filter === k ? 'bg-brand text-white border-brand' : 'border-gray-200 text-gray-600'}`}>
              {l}
            </button>
          ))}
        </div>
        {rowMsg && <p className="text-sm">{rowMsg}</p>}
        <div className="overflow-x-auto max-h-[520px] overflow-y-auto border border-gray-100 rounded-lg">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 text-left sticky top-0">
              <tr>
                <th className="px-3 py-2">Client</th>
                <th className="px-3 py-2">Produits à noter</th>
                <th className="px-3 py-2">État</th>
                <th className="px-3 py-2">Envoi</th>
                <th className="px-3 py-2">Suivi</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {shown.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-gray-400">
                    Aucun client dans cette liste.
                  </td>
                </tr>
              )}
              {shown.map((r) => {
                const b = STATUS_BADGE[r.status];
                const canSend = r.status === 'eligible' || r.status === 'sent' || r.status === 'recent';
                return (
                  <tr key={r.email}>
                    <td className="px-3 py-2">
                      <div className="font-medium text-gray-800">{r.name || '—'}</div>
                      <div className="text-xs text-gray-500">{r.email}</div>
                    </td>
                    <td className="px-3 py-2 text-xs text-gray-600 max-w-[220px]">{r.products.length ? r.products.slice(0, 2).join(', ') + (r.products.length > 2 ? ` +${r.products.length - 2}` : '') : '—'}</td>
                    <td className="px-3 py-2 whitespace-nowrap">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${b.cls}`}>{b.label}</span>
                    </td>
                    <td className="px-3 py-2 text-xs text-gray-500 whitespace-nowrap">
                      {fmt(r.sentAt)}
                      {r.sentKind === 'auto' && <span className="block text-gray-400">(relance auto)</span>}
                    </td>
                    <td className="px-3 py-2 text-xs whitespace-nowrap">
                      {r.sentAt ? (
                        <div className="flex gap-1.5">
                          <span className={`px-2 py-0.5 rounded-full ${r.openedAt ? 'bg-sky-100 text-sky-700 font-medium' : 'bg-gray-100 text-gray-400'}`} title={r.openedAt ? `Ouvert le ${fmt(r.openedAt)}${r.openCount > 1 ? ` (${r.openCount} fois)` : ''}` : 'Pas d’ouverture enregistrée'}>
                            👁️ {r.openedAt ? `Ouvert${r.openCount > 1 ? ` ×${r.openCount}` : ''}` : 'Pas ouvert'}
                          </span>
                          <span className={`px-2 py-0.5 rounded-full ${r.clickedAt || r.reviewedAt ? 'bg-violet-100 text-violet-700 font-medium' : 'bg-gray-100 text-gray-400'}`} title={r.clickedAt ? `Cliqué le ${fmt(r.clickedAt)}` : ''}>
                            🖱️ {r.clickedAt || r.reviewedAt ? 'Cliqué' : 'Pas cliqué'}
                          </span>
                          <span className={`px-2 py-0.5 rounded-full ${r.reviewedAt ? 'bg-green-100 text-green-700 font-medium' : 'bg-gray-100 text-gray-400'}`} title={r.reviewedAt ? `Avis publié le ${fmt(r.reviewedAt)}` : ''}>
                            ⭐ {r.reviewedAt ? 'Avis laissé' : 'Pas d’avis'}
                          </span>
                          {r.reviewedAt && (
                            <span className={`px-2 py-0.5 rounded-full ${r.scratchedAt ? 'bg-amber-100 text-amber-700 font-medium' : 'bg-gray-100 text-gray-400'}`} title={r.scratchedAt ? `Gratté le ${fmt(r.scratchedAt)}` : ''}>
                              🎟️ {r.scratchedAt ? 'Gratté' : 'Pas gratté'}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-gray-300">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {canSend && (
                        <button type="button" onClick={() => sendOne(r)} disabled={rowBusy === r.email || running || !rewardOk} className="text-brand text-xs font-medium hover:underline disabled:opacity-50">
                          {rowBusy === r.email ? '…' : r.sentAt ? 'Renvoyer' : 'Envoyer'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
