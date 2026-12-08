/* Outgoing e-mail over SMTP, with no dependency: node:net and node:tls. Used for one thing, the
 * "Forgot your password?" link. Any provider with SMTP works (Gmail with an app password,
 * Microsoft 365, Resend, Brevo, Mailgun, Postmark...).
 *
 *   SMTP_HOST, SMTP_PORT (587), SMTP_USER, SMTP_PASS, SMTP_FROM ("Klora <hello@example.com>")
 *   SMTP_SECURE=1 for implicit TLS (the default on port 465). Otherwise STARTTLS is used whenever
 *   the server offers it, and required unless SMTP_STARTTLS=0 (a relay on the same machine).
 */
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import os from 'node:os';

const on = v => /^(1|true|yes|on)$/i.test(v || '');

export function mailConfig(env = process.env) {
  const host = (env.SMTP_HOST || '').trim();
  const from = (env.SMTP_FROM || env.SMTP_USER || '').trim();
  if (!host || !from) return null;
  const port = +(env.SMTP_PORT || 0) || (on(env.SMTP_SECURE) ? 465 : 587);
  return {
    host, port, from,
    user: env.SMTP_USER || '', pass: env.SMTP_PASS || '',
    secure: env.SMTP_SECURE != null && env.SMTP_SECURE !== '' ? on(env.SMTP_SECURE) : port === 465,
    requireTls: env.SMTP_STARTTLS == null || env.SMTP_STARTTLS === '' ? true : on(env.SMTP_STARTTLS),
    timeoutMs: +(env.SMTP_TIMEOUT_MS || 0) || 20000
  };
}

/** The address part of `Name <addr>` or a bare address. */
export const addressOf = s => { const m = /<([^>]+)>/.exec(s); return (m ? m[1] : s).trim(); };
// A header value: no line breaks (header injection), non-ASCII as an RFC 2047 encoded word.
const headerText = s => {
  const v = String(s).replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(v) ? v : '=?UTF-8?B?' + Buffer.from(v, 'utf8').toString('base64') + '?=';
};
const fromHeader = from => {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(from);
  return m && m[1] ? `${headerText(m[1])} <${m[2].trim()}>` : addressOf(from);
};
const b64lines = s => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');

/** The RFC 5322 message: plain text, and HTML when given, as multipart/alternative. */
export function buildMessage({ from, to, subject, text, html, date = new Date() }) {
  const domain = addressOf(from).split('@')[1] || 'localhost';
  const head = [
    `From: ${fromHeader(from)}`, `To: ${addressOf(to)}`, `Subject: ${headerText(subject)}`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`, `Message-ID: <${crypto.randomUUID()}@${domain}>`, 'MIME-Version: 1.0'
  ];
  if (!html) return [...head, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64lines(text)].join('\r\n');
  const b = 'b_' + crypto.randomBytes(12).toString('hex');
  return [...head, `Content-Type: multipart/alternative; boundary="${b}"`, '',
    `--${b}`, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64lines(text),
    `--${b}`, 'Content-Type: text/html; charset=utf-8', 'Content-Transfer-Encoding: base64', '', b64lines(html),
    `--${b}--`, ''].join('\r\n');
}

export class MailError extends Error {
  constructor(msg, code) { super(msg); this.code = code; }
}

/** Sends one message. Resolves when the server has accepted it; rejects with MailError. */
export function sendMail(cfg, { to, subject, text, html }) {
  return new Promise((resolve, reject) => {
    let sock, buf = '', waiter = null, done = false;
    const finish = err => {
      if (done) return; done = true;
      clearTimeout(timer);
      try { err ? sock?.destroy() : sock?.end(); } catch { /* gone */ }
      err ? reject(err instanceof MailError ? err : new MailError(err.message || String(err), 'network')) : resolve();
    };
    const timer = setTimeout(() => finish(new MailError('the mail server did not answer in time', 'timeout')), cfg.timeoutMs || 20000);
    // One reply: lines "250-..." continue, "250 ..." ends it.
    const onData = d => {
      buf += d.toString('utf8');
      for (;;) {
        const lines = [];
        let rest = buf, code = 0, end = false, m;
        while ((m = /^(\d{3})([ -])(.*?)\r?\n/.exec(rest))) {
          lines.push(m[3]); code = +m[1]; rest = rest.slice(m[0].length);
          if (m[2] === ' ') { end = true; break; }
        }
        if (!end) return;
        buf = rest;
        const w = waiter; waiter = null;
        w?.({ code, lines });
      }
    };
    const reply = () => new Promise(r => { waiter = r; });
    const attach = s => { sock = s; s.on('data', onData); s.on('error', finish); s.on('close', () => finish(new MailError('the mail server closed the connection', 'closed'))); };
    const cmd = async (line, ok) => {
      sock.write(line + '\r\n');
      const r = await reply();
      if (!ok.includes(r.code)) throw new MailError(`SMTP ${r.code} ${r.lines.join(' ')}`.slice(0, 300), r.code >= 500 ? 'rejected' : 'failed');
      return r;
    };
    const name = (os.hostname() || 'localhost').replace(/[^a-zA-Z0-9.-]/g, '') || 'localhost';
    const tlsOpts = { host: cfg.host, servername: net.isIP(cfg.host) ? undefined : cfg.host };

    (async () => {
      const first = reply();
      attach(cfg.secure ? tls.connect({ ...tlsOpts, port: cfg.port }) : net.connect({ host: cfg.host, port: cfg.port }));
      const greet = await first;
      if (greet.code !== 220) throw new MailError('SMTP greeting ' + greet.code, 'failed');
      let ehlo = await cmd('EHLO ' + name, [250]);
      if (!cfg.secure) {
        if (ehlo.lines.some(l => /^STARTTLS\b/i.test(l))) {
          await cmd('STARTTLS', [220]);
          const plain = sock;
          plain.removeListener('data', onData);
          plain.removeAllListeners('close'); plain.removeAllListeners('error');
          await new Promise((res, rej) => {
            const t = tls.connect({ ...tlsOpts, socket: plain }, res);
            t.once('error', rej);
            attach(t);
          });
          ehlo = await cmd('EHLO ' + name, [250]);
        } else if (cfg.requireTls) throw new MailError('the mail server does not offer STARTTLS', 'no-tls');
      }
      if (cfg.user) {
        const auth = ehlo.lines.find(l => /^AUTH\b/i.test(l)) || '';
        if (/\bPLAIN\b/i.test(auth) || !/\bLOGIN\b/i.test(auth)) {
          await cmd('AUTH PLAIN ' + Buffer.from(`\0${cfg.user}\0${cfg.pass}`).toString('base64'), [235]);
        } else {
          await cmd('AUTH LOGIN', [334]);
          await cmd(Buffer.from(cfg.user).toString('base64'), [334]);
          await cmd(Buffer.from(cfg.pass).toString('base64'), [235]);
        }
      }
      await cmd(`MAIL FROM:<${addressOf(cfg.from)}>`, [250]);
      await cmd(`RCPT TO:<${addressOf(to).replace(/[<>\r\n]/g, '')}>`, [250, 251]);
      await cmd('DATA', [354]);
      // Dot-stuffing: a line that starts with "." gets another.
      const body = buildMessage({ from: cfg.from, to, subject, text, html }).replace(/^\./gm, '..');
      await cmd(body + '\r\n.', [250]);
      try { sock.write('QUIT\r\n'); } catch { /* fine */ }
      finish();
    })().catch(finish);
  });
}
