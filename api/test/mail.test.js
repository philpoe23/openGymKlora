/* mail.js: SMTP with no dependency — config from env, a message that is safe to put on the wire,
   and the conversation against a server that accepts or refuses. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mailConfig, buildMessage, sendMail, MailError } from '../mail.js';
import { fakeSmtp, decodeBody } from './smtp-fake.mjs';

test('config: off without a host or sender; port 465 means implicit TLS', () => {
  assert.equal(mailConfig({}), null);
  assert.equal(mailConfig({ SMTP_HOST: 'smtp.example.com' }), null);
  const c = mailConfig({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'me@example.com', SMTP_PASS: 'x' });
  assert.deepEqual([c.port, c.secure, c.requireTls, c.from], [587, false, true, 'me@example.com']);
  assert.equal(mailConfig({ SMTP_HOST: 'h', SMTP_FROM: 'a@b.c', SMTP_PORT: '465' }).secure, true);
});

test('a message: no header injection, non-ASCII encoded, both parts', () => {
  const m = buildMessage({ from: 'Klöra <a@b.c>', to: 'x@y.z', subject: 'Hi\r\nBcc: evil@x', text: 'hello', html: '<p>hello</p>' });
  assert.ok(!/\r\nBcc:/i.test(m), 'no injected header');
  assert.match(m, /From: =\?UTF-8\?B\?/);
  assert.match(m, /multipart\/alternative/);
  assert.equal(decodeBody(m), 'hello\n<p>hello</p>');
});

test('sends through an SMTP server with AUTH PLAIN', async t => {
  const s = await fakeSmtp(); t.after(s.close);
  await sendMail({ host: '127.0.0.1', port: s.port, from: 'Klora <k@example.com>', user: 'k', pass: 'pw', secure: false, requireTls: false, timeoutMs: 5000 },
    { to: 'sam@example.com', subject: 'Test', text: 'line one\n.dot line' });
  assert.equal(s.mails.length, 1);
  assert.equal(s.mails[0].auth, '\0k\0pw');
  assert.deepEqual(s.mails[0].to, ['<sam@example.com>']);
  assert.equal(decodeBody(s.mails[0].data), 'line one\n.dot line');
});

test('refuses to send in the clear when STARTTLS is required, and reports a refused login', async t => {
  const s = await fakeSmtp({ reject: 'auth' }); t.after(s.close);
  const cfg = { host: '127.0.0.1', port: s.port, from: 'k@example.com', user: 'k', pass: 'pw', secure: false, timeoutMs: 5000 };
  await assert.rejects(sendMail({ ...cfg, requireTls: true }, { to: 'a@b.c', subject: 's', text: 't' }), e => e instanceof MailError && e.code === 'no-tls');
  await assert.rejects(sendMail({ ...cfg, requireTls: false }, { to: 'a@b.c', subject: 's', text: 't' }), e => e instanceof MailError && e.code === 'rejected');
  assert.equal(s.mails.length, 0);
});
