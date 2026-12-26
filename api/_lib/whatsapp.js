// api/_lib/whatsapp.js
// Envoi WhatsApp (Twilio) + gabarits de messages — partagé entre api/whatsapp.js et
// api/pharmacie.js (appel interne, sans repasser par HTTP). 2026-12, correctif sécurité.

async function sendWhatsApp(to, body) {
  const ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID;
  const AUTH_TOKEN  = process.env.TWILIO_AUTH_TOKEN;
  const FROM_NUMBER = process.env.TWILIO_WHATSAPP_FROM || 'whatsapp:+14155238886'; // sandbox par défaut
  if (!ACCOUNT_SID || !AUTH_TOKEN) throw new Error('Credentials Twilio manquants');

  const num = String(to || '').replace(/[^\d+]/g, '');
  if (!num) throw new Error('Numéro manquant');
  const toFormatted = 'whatsapp:' + (num.startsWith('+') ? num : '+' + num);
  const credentials = Buffer.from(`${ACCOUNT_SID}:${AUTH_TOKEN}`).toString('base64');
  const url = `https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`;

  const params = new URLSearchParams();
  params.append('From', FROM_NUMBER);
  params.append('To', toFormatted);
  params.append('Body', body);

  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: params.toString()
  });

  const data = await r.json();
  if (!r.ok) throw new Error(data.message || 'Twilio error ' + r.status);
  return data.sid;
}

// Message au patient (ordonnance prête, offre reçue, médicaments prêts)
function messagePatient(type, d) {
  d = d || {};
  const messages = {
    ordonnance_prete: [
      `🏥 *DOKITA — Votre ordonnance est prête*`,
      ``,
      `Bonjour${d.prenom ? ' ' + d.prenom : ''},`,
      ``,
      `Le Dr. ${d.medecin || ''} a validé votre consultation.`,
      `Votre ordonnance est disponible dans l'application Dokita.`,
      ``,
      `💊 Vous pouvez maintenant commander vos médicaments auprès de nos pharmacies partenaires.`,
      ``,
      `_Dokitrust — Plateforme médicale digitale_`
    ].join('\n'),

    offre_recue: [
      `💊 *DOKITA — Offre reçue pour vos médicaments*`,
      ``,
      `Bonjour${d.prenom ? ' ' + d.prenom : ''},`,
      ``,
      `*${d.pharmacie || 'Une pharmacie'}* a soumis une offre pour votre commande.`,
      ``,
      `👉 Ouvrez l'application Dokita → Ordonnances → Offres Dokita pour comparer et choisir.`,
      ``,
      `_Dokitrust — Plateforme médicale digitale_`
    ].join('\n'),

    medicaments_prets: [
      `✅ *DOKITA — Médicaments prêts au retrait*`,
      ``,
      `Bonjour${d.prenom ? ' ' + d.prenom : ''},`,
      ``,
      `Vos médicaments sont prêts chez *${d.pharmacie || 'la pharmacie'}*.`,
      ``,
      `🔐 Votre code de retrait : *${d.code_retrait || '------'}*`,
      `Présentez ce code au pharmacien.`,
      ``,
      `_Dokitrust — Plateforme médicale digitale_`
    ].join('\n')
  };
  return messages[type] || null;
}

module.exports = { sendWhatsApp, messagePatient };
