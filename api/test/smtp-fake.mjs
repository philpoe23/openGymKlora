// A plain-text SMTP server for tests: records each message, offers AUTH PLAIN/LOGIN, no STARTTLS.
import net from 'node:net';
export async function fakeSmtp({ reject } = {}) {
  const mails = [];
  const server = net.createServer(sock => {
    let buf = '', data = null, mail = { auth: null, from: null, to: [] };
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (data != null) {
          if (line === '.') { mails.push({ ...mail, data: data.join('\r\n') }); data = null; sock.write('250 queued\r\n'); }
          else data.push(line);
          continue;
        }
        const up = line.toUpperCase();
        if (up.startsWith('EHLO')) sock.write('250-fake\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n');
        else if (up.startsWith('AUTH PLAIN')) { mail.auth = Buffer.from(line.slice(11), 'base64').toString(); sock.write(reject === 'auth' ? '535 nope\r\n' : '235 ok\r\n'); }
        else if (up.startsWith('MAIL FROM')) { mail.from = line.slice(10); sock.write('250 ok\r\n'); }
        else if (up.startsWith('RCPT TO')) { mail.to.push(line.slice(8)); sock.write('250 ok\r\n'); }
        else if (up === 'DATA') { data = []; sock.write('354 go\r\n'); }
        else if (up === 'QUIT') { sock.end('221 bye\r\n'); }
        else sock.write('502 ?\r\n');
      }
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, mails, close: () => server.close() };
}
export const decodeBody = raw => {
  const parts = [...raw.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)(?:\r\n--|$)/g)];
  return parts.map(p => Buffer.from(p[1].replace(/\r\n/g, ''), 'base64').toString('utf8')).join('\n');
};
