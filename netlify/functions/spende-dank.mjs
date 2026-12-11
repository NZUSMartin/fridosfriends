// Netlify Function: after the thank-you in the donation flow (GiveFlow) — optional Spendenbescheinigung and/or newsletter.
//   POST { email, lang, receipt, news, name, address, amount, way, website }
//     → ONE mail to the donor: thanks, the note that the Bescheinigung follows once the donation has arrived,
//       and the newsletter confirmation link if they ticked it (same double opt-in as the `newsletter` function);
//     → if a Bescheinigung was asked for: a mail to the Vorstand with everything needed to match the payment.
// The site never knows that money arrived — the donor mail thanks for the gift and confirms the REQUEST, not a receipt of funds.
// The donor mail contains no free text from the form (name and address go to the Vorstand only), so it cannot carry a stranger's message.
// Env: SMTP_* as for the other mail functions, optional MAIL_FROM, SPENDE_NOTIFY (default vorstand@fridosfriends.de).
//      MAIL_DRYRUN=1 → nothing is sent, the texts come back in the response (tests).
import { makeTransport, smtpConfigured, sendInBackground, newsletterLink, siteOrigin as origin } from '../lib/mail.mjs';

const NOTIFY_DEFAULT = 'vorstand@fridosfriends.de';
const RATE = { windowMs: 10 * 60 * 1000, max: 6 };  // per IP per function instance (best effort)
const hits = new Map();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const WAYS = { paypal: 'PayPal', ueberweisung: 'Überweisung', betterplace: 'betterplace.org' };

const json = (status, body) => ({ statusCode: status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });
const oneLine = (s, max) => String(s || '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max);
function limited(ip) {
  const now = Date.now(); const arr = (hits.get(ip) || []).filter((t) => now - t < RATE.windowMs);
  arr.push(now); hits.set(ip, arr); return arr.length > RATE.max;
}
const deEuro = (n) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 }).format(n) + ' €';
const enEuro = (n) => '€' + new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 }).format(n);

function donorCopy(lang, { amount, receipt, link }) {
  if (lang === 'en') {
    return {
      subject: 'Thank you for your donation',
      text: 'Hello,\n\n'
        + `thank you very much for your donation${amount ? ' of ' + enEuro(amount) : ''} to Frido’s Friends. With your support, girls in Adjumani can go to school.\n\n`
        + (receipt ? 'We have received your request for a donation receipt. We will send it to you as soon as your donation has arrived in our account.\n\n' : '')
        + (link ? `You also asked for our newsletter. Please confirm your sign-up with this link:\n\n${link}\n\nWe only add your address to our list once you have confirmed.\n\n` : '')
        + 'If you did not expect this message, you can simply ignore it.\n\n'
        + 'With warm regards\nThe board of Frido’s Friends e.V.\nwww.fridosfriends.de',
    };
  }
  return {
    subject: 'Vielen Dank für Ihre Spende',
    text: 'Guten Tag,\n\n'
      + `herzlichen Dank für Ihre Spende${amount ? ' von ' + deEuro(amount) : ''} an Frido’s Friends. Mit Ihrer Unterstützung können Mädchen in Adjumani zur Schule gehen.\n\n`
      + (receipt ? 'Ihre Anfrage für eine Spendenbescheinigung ist bei uns eingegangen. Wir senden sie Ihnen zu, sobald Ihre Spende auf unserem Konto eingegangen ist.\n\n' : '')
      + (link ? `Sie möchten außerdem unseren Newsletter erhalten. Bitte bestätigen Sie Ihre Anmeldung über diesen Link:\n\n${link}\n\nErst nach Ihrer Bestätigung nehmen wir Ihre Adresse in den Verteiler auf.\n\n` : '')
      + 'Wenn Sie diese Nachricht nicht erwartet haben, können Sie sie einfach ignorieren.\n\n'
      + 'Mit herzlichen Grüßen\nDer Vorstand von Frido’s Friends e.V.\nwww.fridosfriends.de',
  };
}

export const handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { ok: false, error: 'method' });
  let body;
  try { body = JSON.parse(event.body || '{}'); } catch { return json(400, { ok: false, error: 'json' }); }
  const env = process.env;
  const dry = env.MAIL_DRYRUN === '1';
  if (!smtpConfigured(env)) return json(503, { ok: false, error: 'notconfigured' });
  if (body.website) return json(200, { ok: true }); // honeypot: pretend success, send nothing

  const addr = String(body.email || '').trim();
  if (!EMAIL_RE.test(addr) || addr.length > 120) return json(400, { ok: false, error: 'email' });
  const receipt = body.receipt === true, news = body.news === true;
  if (!receipt && !news) return json(400, { ok: false, error: 'nothing' });
  const name = oneLine(body.name, 120), address = oneLine(String(body.address || '').replace(/\s*[\r\n]+\s*/g, ', '), 300);
  if (receipt && !name) return json(400, { ok: false, error: 'name' });
  const n = Math.round(Number(body.amount)); const amount = isFinite(n) && n >= 1 && n <= 100000 ? n : 0;
  const way = WAYS[body.way] ? body.way : '';
  const lang = body.lang === 'en' ? 'en' : 'de';
  const ip = (event.headers['x-nf-client-connection-ip'] || event.headers['client-ip'] || 'unknown');
  if (limited(ip)) return json(429, { ok: false, error: 'rate' });

  const notify = env.SPENDE_NOTIFY || NOTIFY_DEFAULT;
  const from = env.MAIL_FROM || `Frido’s Friends e.V. <${env.SMTP_USER || NOTIFY_DEFAULT}>`;
  const link = news ? newsletterLink(event, addr, lang, 'spende', env) : '';
  const when = new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'long', timeStyle: 'short' });

  const msgs = [{ from, to: addr, replyTo: notify, ...donorCopy(lang, { amount, receipt, link }) }];
  if (receipt) msgs.push({
    from, to: notify, replyTo: addr, subject: `Spendenbescheinigung angefragt (${name})`,
    text: 'Über die Website wurde eine Spendenbescheinigung angefragt.\n\n'
      + `Name:           ${name}\nE-Mail:         ${addr}\nPostanschrift:  ${address || '(nicht angegeben)'}\n`
      + `Betrag:         ${amount ? deEuro(amount) : '(nicht angegeben)'}\nSpendenweg:     ${way ? WAYS[way] : '(nicht angegeben)'}\n`
      + `Angefragt am:   ${when}\nSprache:        ${lang === 'en' ? 'Englisch' : 'Deutsch'}\nNewsletter:     ${news ? 'ebenfalls angefragt (Bestätigung per Link steht noch aus)' : 'nein'}\n\n`
      + 'Betrag und Spendenweg sind Angaben der Spenderin bzw. des Spenders — bitte vor dem Ausstellen mit dem Zahlungseingang abgleichen.',
  });

  try {
    for (const msg of msgs) {
      // the visitor should not wait for the mail server: hand the message to the background function;
      // if that hand-over is refused (or in dry-run), send it right here
      let handed = false;
      if (!dry) { try { handed = await sendInBackground(origin(event), msg, env); } catch { handed = false; } }
      if (!handed) await (await makeTransport(env)).sendMail(msg);
    }
    return json(200, { ok: true, dry, ...(dry ? { link, mails: msgs.map((m) => ({ to: m.to, subject: m.subject, text: m.text })) } : {}) });
  } catch (err) {
    console.error('spende-dank failed:', err && err.message);
    return json(502, { ok: false, error: 'send' });
  }
};
