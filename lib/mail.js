const nodemailer = require('nodemailer');
let transport;
function configured() { return !!process.env.SMTP_HOST; }
function get() {
  if (!transport) transport = nodemailer.createTransport({
    host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587),
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
  return transport;
}
async function send({ to, subject, html, text, headers }) {
  if (!configured()) { console.log(`[mail disabled] would send "${subject}" to ${to}`); return false; }
  await get().sendMail({ from: process.env.MAIL_FROM, to, subject, html, text, headers });
  return true;
}
module.exports = { send, configured };
