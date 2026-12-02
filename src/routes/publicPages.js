// Public web pages served by the API server itself, so the app has the links Google Play,
// the App Store and Razorpay ask for without a separate website:
//   /            About + pricing          /privacy          Privacy Policy
//   /terms       Terms of Service         /refund-policy    Refunds & cancellations
//   /shipping-policy  Delivery (digital)  /contact          Contact & grievance officer
//   /delete-account   Delete an account on the web (phone + SMS code)
//
// Business details come from the server settings (.env / hosting dashboard):
//   BUSINESS_NAME, SUPPORT_EMAIL, BUSINESS_ADDRESS, GRIEVANCE_OFFICER, SUPPORT_PHONE (optional), APP_NAME
// A missing value shows a highlighted "[add …]" note so it is easy to spot before going live.
//
// NOTE: these texts are a starting draft written from what the app actually does. Have them reviewed
// before launch; they are not legal advice.

const express = require('express');
const bcrypt = require('bcryptjs');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const User = require('../models/User');
const { sendSMS } = require('../utils/smsService');
const { deleteUserAndData } = require('../utils/accountDeletion');

const router = express.Router();

const UPDATED = '2 December 2026';
const CODE_TTL = 10 * 60 * 1000;
const CODE_COOLDOWN = 30 * 1000;
const MAX_TRIES = 5;

const isProduction = () => process.env.NODE_ENV === 'production';

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const info = () => ({
  app: process.env.APP_NAME || 'Lend2Talk',
  business: process.env.BUSINESS_NAME || '',
  email: process.env.SUPPORT_EMAIL || '',
  address: process.env.BUSINESS_ADDRESS || '',
  officer: process.env.GRIEVANCE_OFFICER || '',
  phone: process.env.SUPPORT_PHONE || '',
});

const missing = (name) => `<span class="todo">[add ${esc(name)} in the server settings]</span>`;
const val = (v, name) => (v ? esc(v) : missing(name));
const mail = (v) => (v ? `<a href="mailto:${esc(v)}">${esc(v)}</a>` : missing('SUPPORT_EMAIL'));

const PLANS = [
  { name: 'Basic', price: 99, limit: 30 },
  { name: 'Premium', price: 199, limit: 50 },
  { name: 'VIP', price: 299, limit: 70, extra: 'Voice notes with other VIP members' },
];

const page = (title, body, { narrow = false } = {}) => {
  const i = info();
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(i.app)}</title>
<meta name="robots" content="index,follow">
<style>
:root{--bg:#F3F6FF;--card:#fff;--text:#0F1B4C;--sub:#5D6B91;--accent:#2563EB;--purple:#7C3AED;--line:rgba(37,99,235,.12);--red:#E11D48}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{background:linear-gradient(120deg,var(--accent),var(--purple));color:#fff}
.bar{max-width:${narrow ? 560 : 860}px;margin:0 auto;padding:18px 20px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.brand{font:700 22px/1 Georgia,serif;color:#fff;text-decoration:none}
nav a{color:#fff;opacity:.9;text-decoration:none;font-size:14px;margin-left:14px}nav a:hover{opacity:1;text-decoration:underline}
main{max-width:${narrow ? 560 : 860}px;margin:0 auto;padding:28px 20px 60px}
.card{background:var(--card);border-radius:20px;padding:26px 24px;box-shadow:0 8px 24px rgba(29,43,107,.07)}
h1{font:700 30px/1.2 Georgia,serif;margin:0 0 6px}h2{font-size:19px;margin:28px 0 8px}h3{font-size:16px;margin:18px 0 4px}
p,li{color:#2B3763}ul{padding-left:20px}.muted{color:var(--sub);font-size:14px}
a{color:var(--accent)}.todo{background:#FFF4D6;color:#8A5300;padding:1px 6px;border-radius:6px;font-size:.9em}
table{width:100%;border-collapse:collapse;margin:10px 0}td,th{text-align:left;padding:10px 8px;border-bottom:1px solid var(--line)}
.plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:14px;margin:14px 0}
.plan{border:1.5px solid var(--line);border-radius:16px;padding:16px}.plan b{font-size:26px}
label{display:block;font-weight:600;margin:14px 0 6px}
input[type=text],input[type=tel]{width:100%;padding:12px 14px;border:1.5px solid #C9D3EA;border-radius:12px;font-size:16px}
.row{display:flex;gap:10px}.row .cc{max-width:96px}
button{margin-top:18px;width:100%;padding:14px;border:0;border-radius:14px;background:var(--accent);color:#fff;font-weight:700;font-size:16px;cursor:pointer}
button.danger{background:var(--red)}
.note{background:#EEF3FF;border-radius:12px;padding:12px 14px;font-size:14px;color:#2B3763;margin-top:14px}
.err{background:#FDECEF;color:#9F1239;border-radius:12px;padding:12px 14px;margin-top:14px}
.ok{background:#E7F8F1;color:#065F46;border-radius:12px;padding:12px 14px;margin-top:14px}
footer{max-width:860px;margin:0 auto;padding:0 20px 40px;color:var(--sub);font-size:13px}
footer a{color:var(--sub);margin-right:12px}
</style></head><body>
<header><div class="bar"><a class="brand" href="/">${esc(i.app)}</a>
<nav><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/refund-policy">Refunds</a><a href="/contact">Contact</a></nav></div></header>
<main>${body}</main>
<footer><a href="/privacy">Privacy Policy</a><a href="/terms">Terms of Service</a><a href="/refund-policy">Refund Policy</a><a href="/shipping-policy">Delivery</a><a href="/contact">Contact</a><a href="/delete-account">Delete account</a>
<p>© ${new Date().getFullYear()} ${i.business ? esc(i.business) : esc(i.app)}</p></footer>
</body></html>`;
};

// Own security policy for these pages (no scripts at all; forms post back to this server only)
const CSP = "default-src 'self'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'";
const send = (res, html, status = 200) =>
  res.status(status).type('html').set({ 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP }).send(html);

/* ── About + pricing ─────────────────────────────────────────────────────── */
const aboutPage = () => {
  const i = info();
  return page('About', `<div class="card">
<h1>${esc(i.app)}</h1>
<p>${esc(i.app)} is a mobile app for meeting people to talk to: discover people near you or with the same interests, send connection requests, chat with text, photos, files and voice notes, and make audio and video calls with people you've connected with. The app also lists mental-health professionals and community events.</p>
<p>${esc(i.app)} is operated by ${val(i.business, 'BUSINESS_NAME')}.</p>
<h2>Plans and pricing</h2>
<p>Using ${esc(i.app)} is free, with up to 25 connections. Paid plans are one-time payments that last 30 days and do not renew automatically.</p>
<div class="plans">${PLANS.map((p) => `<div class="plan"><div class="muted">${p.name}</div><b>₹${p.price}</b> <span class="muted">/ 30 days</span>
<ul><li>${p.limit} connections</li><li>Member badge in Discover</li><li>Shown first to other members</li><li>All community events</li>${p.extra ? `<li>${p.extra}</li>` : ''}</ul></div>`).join('')}</div>
<p class="muted">Prices are in Indian rupees and include any applicable taxes unless stated otherwise at checkout. Payments are processed by Razorpay.</p>
<h2>Contact</h2><p>Email ${mail(i.email)}${i.phone ? ` · Phone ${esc(i.phone)}` : ''}</p>
</div>`);
};
router.get(['/', '/about'], (req, res) => send(res, aboutPage()));

/* ── Privacy Policy ──────────────────────────────────────────────────────── */
router.get('/privacy', (req, res) => {
  const i = info();
  send(res, page('Privacy Policy', `<div class="card">
<h1>Privacy Policy</h1><p class="muted">Last updated: ${UPDATED}</p>
<p>This policy explains what information ${esc(i.app)} ("we", "us") collects when you use the ${esc(i.app)} app and website, how we use it, and the choices you have. ${esc(i.app)} is operated by ${val(i.business, 'BUSINESS_NAME')}, ${val(i.address, 'BUSINESS_ADDRESS')}.</p>

<h2>Information you give us</h2>
<ul>
<li><b>Account details:</b> mobile number and country code, or your Google or Facebook sign-in (we receive your name, email address and account ID from them), and a password if you set one (stored only as a secure hash).</li>
<li><b>Profile:</b> name, email address, age, gender, what you're looking for, interests, bio and photos.</li>
<li><b>Location:</b> your approximate location from your phone's GPS if you allow it, or the city you enter yourself. We use it to show people near you.</li>
<li><b>Messages and media:</b> the messages, photos, files and voice notes you send, so they can be delivered to the other person and kept in your chat history.</li>
<li><b>Payments:</b> when you buy a plan, Razorpay processes the payment. We receive the order and payment IDs, the plan, the amount and the date. We never receive your card, UPI or bank details.</li>
<li><b>Reports and blocks</b> you make about other users.</li>
</ul>

<h2>Information collected automatically</h2>
<ul>
<li><b>Activity:</b> whether you are online and when you were last active, your connections and requests, and notifications sent to you.</li>
<li><b>Calls:</b> a call log (who called whom, when, how long, and whether it was missed). Audio and video travel directly between the two phones, or through a relay server when a direct connection isn't possible. We do not record calls.</li>
<li><b>Device:</b> a push-notification token so we can notify you about messages, calls and requests.</li>
</ul>

<h2>How we use your information</h2>
<ul>
<li>To create and run your account, show your profile to other users, and suggest people to connect with.</li>
<li>To deliver messages, calls and notifications.</li>
<li>To process plan purchases and apply plan benefits.</li>
<li>To keep the service safe: preventing fraud and abuse, and reviewing reports.</li>
<li>To send one-time verification codes by SMS.</li>
</ul>
<p>We do not sell your personal information and we do not show third-party ads.</p>

<h2>Who can see your information</h2>
<ul>
<li><b>Other users</b> can see your public profile (name, age, gender, photos, bio, interests, city) and whether you're online. Only the person you're chatting with sees your messages.</li>
<li><b>Service providers</b> that run parts of the service for us: database and server hosting, photo and file storage (Cloudinary), payments (Razorpay), SMS delivery (Twilio), push notifications (Expo and Google Firebase / Apple Push Notification service), and sign-in (Google, Facebook). They may only use the data to provide their service to us.</li>
<li><b>Authorities,</b> when required by law or to protect someone's safety.</li>
</ul>

<h2>How long we keep it</h2>
<p>We keep your information while your account exists. When you delete your account we delete your profile, photos, chats (including the other person's copy of those conversations), connection requests, notifications, call history and the reports you made. We keep payment records for as long as the law requires (for example for tax and accounting). Reports other users made about you may be kept for safety reasons.</p>

<h2>Your choices and rights</h2>
<ul>
<li><b>See and correct:</b> view and edit your profile in the app (Profile → Edit Profile).</li>
<li><b>Location:</b> you can turn off location access in your phone's settings and enter a city instead.</li>
<li><b>Notifications:</b> turn them off in your phone's settings.</li>
<li><b>Delete your account:</b> in the app (Profile → Delete account) or on the web at <a href="/delete-account">/delete-account</a>.</li>
<li><b>Questions or complaints:</b> contact us or our Grievance Officer (below).</li>
</ul>

<h2>Security</h2>
<p>Connections to our servers are encrypted (HTTPS), passwords are stored as one-way hashes, and access to data is limited. No system is perfectly secure, so please use a strong password and keep your phone locked.</p>

<h2>Children</h2>
<p>${esc(i.app)} is only for people aged 18 and over. We do not knowingly collect information from anyone under 18. If you believe a child is using the app, contact us and we will remove the account.</p>

<h2>Changes</h2>
<p>We will update this page when our practices change and show the new date at the top. For significant changes we will also tell you in the app.</p>

<h2>Contact and Grievance Officer</h2>
<p>Email: ${mail(i.email)}<br>Grievance Officer: ${val(i.officer, 'GRIEVANCE_OFFICER')}<br>Address: ${val(i.address, 'BUSINESS_ADDRESS')}</p>
</div>`));
});

/* ── Terms of Service ────────────────────────────────────────────────────── */
router.get('/terms', (req, res) => {
  const i = info();
  send(res, page('Terms of Service', `<div class="card">
<h1>Terms of Service</h1><p class="muted">Last updated: ${UPDATED}</p>
<p>These terms are an agreement between you and ${val(i.business, 'BUSINESS_NAME')} ("we", "us") for your use of ${esc(i.app)}. By creating an account or using the app you agree to them and to our <a href="/privacy">Privacy Policy</a>.</p>

<h2>1. Who can use ${esc(i.app)}</h2>
<p>You must be at least 18 years old and able to make a binding agreement. One person, one account. You're responsible for keeping your login safe and for what happens on your account.</p>

<h2>2. Be respectful</h2>
<p>You must not use ${esc(i.app)} to:</p>
<ul>
<li>harass, threaten, bully, stalk or intimidate anyone, or encourage self-harm;</li>
<li>post hateful, violent, sexually explicit or illegal content, or anything involving minors in a sexual way;</li>
<li>pretend to be someone else, or create fake or misleading profiles;</li>
<li>send spam, scams, advertising or requests for money;</li>
<li>share other people's private information without permission;</li>
<li>break the law, or try to break, overload, copy or misuse the app or its systems.</li>
</ul>
<p>You can block and report anyone. We review reports and may remove content, limit features, or suspend or delete accounts that break these terms.</p>

<h2>3. Your content</h2>
<p>You own what you post. You give us permission to store, process and show it as needed to run the service (for example, showing your profile to other users and delivering your messages). You confirm you have the right to share it.</p>

<h2>4. Plans and payments</h2>
<ul>
<li>Paid plans (Basic ₹99, Premium ₹199, VIP ₹299) are one-time payments that give the listed benefits for 30 days from purchase. They do not renew automatically.</li>
<li>Buying a plan while another is active starts a new 30-day period from the purchase date and replaces the current plan.</li>
<li>When a plan ends, your account returns to the free plan. Existing connections and chats stay; limits apply to new connection requests.</li>
<li>Payments are processed by Razorpay. Refunds are covered by our <a href="/refund-policy">Refund Policy</a>.</li>
</ul>

<h2>5. Not a medical or emergency service</h2>
<p>${esc(i.app)} helps you talk to people. It is not therapy, medical advice or an emergency service. The doctors and helplines listed in the app are for information; we don't employ them and aren't responsible for their services. If you or someone else is in danger, call <b>112</b>. For mental-health support in India you can call Tele-MANAS on <b>14416</b> (free, 24×7).</p>

<h2>6. Other people</h2>
<p>We don't run background checks on users and can't guarantee how anyone will behave. Take care when sharing personal details or meeting anyone in person.</p>

<h2>7. Ending your account</h2>
<p>You can delete your account at any time in the app or at <a href="/delete-account">/delete-account</a>. We may suspend or end accounts that break these terms or the law. Paid time remaining on a plan is not refunded when an account is deleted or suspended for breaking these terms, except where the law requires.</p>

<h2>8. The service</h2>
<p>We work to keep ${esc(i.app)} available and safe, but it is provided "as is" and may sometimes be unavailable or change. To the extent the law allows, we are not liable for indirect losses, or for what other users say or do; our total liability to you is limited to the amount you paid us in the 3 months before the claim.</p>

<h2>9. Changes and law</h2>
<p>We may update these terms and will show the new date at the top; for important changes we'll tell you in the app. These terms are governed by the laws of India.</p>

<h2>10. Contact</h2>
<p>Email ${mail(i.email)} · Grievance Officer: ${val(i.officer, 'GRIEVANCE_OFFICER')} · ${val(i.address, 'BUSINESS_ADDRESS')}</p>
</div>`));
});

/* ── Refund & cancellation policy ───────────────────────────────────────── */
router.get(['/refund-policy', '/refunds', '/cancellation-policy'], (req, res) => {
  const i = info();
  send(res, page('Refund Policy', `<div class="card">
<h1>Refund &amp; Cancellation Policy</h1><p class="muted">Last updated: ${UPDATED}</p>
<p>${esc(i.app)} plans are one-time payments for 30 days of benefits. There is no subscription to cancel: plans end on their own and are never charged again automatically.</p>
<h2>When we refund</h2>
<ul>
<li>You were charged more than once for the same purchase.</li>
<li>You were charged but the plan was not activated on your account, and we can't activate it.</li>
<li>A fault on our side stopped the plan's benefits from working and we couldn't fix it.</li>
</ul>
<p>Because plan benefits start immediately, we don't otherwise refund a plan once it has been activated, except where the law requires.</p>
<h2>How to ask</h2>
<p>Email ${mail(i.email)} within 7 days of the payment with the phone number on your account and the Payment ID (shown after payment in the app, and in Razorpay's receipt). We reply within 3 working days.</p>
<p>Approved refunds go back to the original payment method through Razorpay. The money usually reaches you within 5–7 working days, depending on your bank.</p>
</div>`));
});

router.get(['/shipping-policy', '/delivery'], (req, res) => {
  const i = info();
  send(res, page('Delivery', `<div class="card">
<h1>Delivery Policy</h1><p class="muted">Last updated: ${UPDATED}</p>
<p>${esc(i.app)} sells digital plans only. Nothing is shipped. A plan is delivered instantly to your account in the app as soon as the payment is confirmed, usually within a few seconds.</p>
<p>If your plan doesn't show up within 30 minutes of paying, open Profile → your plan in the app (it retries automatically), or email ${mail(i.email)} with your Payment ID.</p>
</div>`));
});

router.get('/contact', (req, res) => {
  const i = info();
  send(res, page('Contact', `<div class="card">
<h1>Contact us</h1>
<p><b>Email:</b> ${mail(i.email)}${i.phone ? `<br><b>Phone:</b> ${esc(i.phone)}` : ''}<br><b>Business:</b> ${val(i.business, 'BUSINESS_NAME')}<br><b>Address:</b> ${val(i.address, 'BUSINESS_ADDRESS')}</p>
<h2>Grievance Officer</h2>
<p>${val(i.officer, 'GRIEVANCE_OFFICER')}<br>Email: ${mail(i.email)}<br>We acknowledge complaints within 24 hours and aim to resolve them within 15 days.</p>
<h2>Safety</h2>
<p>To report a user, open their chat → menu → Report User. If someone is in immediate danger, call <b>112</b>.</p>
</div>`));
});

/* ── Delete account on the web ──────────────────────────────────────────── */
const limiter = (max, message) =>
  rateLimit({
    windowMs: 10 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
      const p = String((req.body && req.body.phone) || '').replace(/\D/g, '');
      return p ? `del:${p.slice(-15)}` : `del-ip:${ipKeyGenerator(req.ip)}`;
    },
    handler: (req, res) => send(res, deletePage({ error: message }), 429),
  });

const cleanPhone = (v) => String(v || '').replace(/\D/g, '').slice(-15);
const cleanCc = (v) => {
  const d = String(v || '+91').replace(/[^\d]/g, '').slice(0, 4);
  return d ? `+${d}` : '+91';
};

const deletePage = ({ step = 'phone', phone = '', cc = '+91', error = '', notice = '', done = false } = {}) => {
  const i = info();
  if (done) {
    return page('Account deleted', `<div class="card"><h1>Your account has been deleted</h1>
<div class="ok">Your ${esc(i.app)} account and its data have been permanently deleted.</div>
<p>You can uninstall the app. If you sign up again later, you'll start with a new, empty account.</p></div>`, { narrow: true });
  }
  const what = `<p>Deleting your account permanently removes:</p>
<ul><li>your profile, photos and settings</li><li>all your chats, including the other person's copy of those conversations, and any photos, files and voice notes in them</li><li>your connections, requests, notifications and call history</li></ul>
<p class="muted">Payment records are kept as the law requires. Time left on a paid plan is not refunded. This can't be undone.</p>`;
  const errBox = error ? `<div class="err">${esc(error)}</div>` : '';
  const noteBox = notice ? `<div class="note">${notice}</div>` : '';
  if (step === 'code') {
    return page('Delete account', `<div class="card"><h1>Enter your code</h1>
<p>We sent a 6-digit code by SMS to <b>${esc(cc)} ${esc(phone)}</b> if an account uses that number. It expires in 10 minutes.</p>
${noteBox}${errBox}
<form method="post" action="/delete-account/confirm">
<input type="hidden" name="phone" value="${esc(phone)}"><input type="hidden" name="countryCode" value="${esc(cc)}">
<label for="code">6-digit code</label><input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}" required>
<label><input type="checkbox" name="understand" value="yes" required> I understand my account and data will be permanently deleted</label>
<button class="danger" type="submit">Delete my account permanently</button></form>
<p class="muted" style="margin-top:14px"><a href="/delete-account">Use a different number</a></p></div>`, { narrow: true });
  }
  return page('Delete account', `<div class="card"><h1>Delete your ${esc(i.app)} account</h1>
${what}${errBox}
<form method="post" action="/delete-account/request">
<label for="phone">Mobile number on your account</label>
<div class="row"><input class="cc" name="countryCode" type="tel" value="${esc(cc)}" aria-label="Country code"><input id="phone" name="phone" type="tel" inputmode="numeric" autocomplete="tel-national" value="${esc(phone)}" required></div>
<button type="submit">Send verification code</button></form>
<div class="note">Easier in the app: <b>Profile → Delete account</b>. If you signed up with Google or Facebook and have no phone number on your account, delete it from the app, or email ${mail(i.email)} from the email address on your account.</div>
</div>`, { narrow: true });
};

router.get('/delete-account', (req, res) => send(res, deletePage()));

router.post('/delete-account/request', limiter(5, 'Too many code requests. Please try again in 10 minutes.'), async (req, res) => {
  const phone = cleanPhone(req.body && req.body.phone);
  const cc = cleanCc(req.body && req.body.countryCode);
  if (phone.length < 6) return send(res, deletePage({ phone, cc, error: 'Enter the mobile number on your account.' }), 400);
  let notice = '';
  try {
    const user = await User.findOne({ phone, countryCode: cc });
    // Same answer whether or not the number has an account, so the page can't be used to look people up
    if (user && !(user.otpLastSentAt && Date.now() - new Date(user.otpLastSentAt).getTime() < CODE_COOLDOWN)) {
      const code = Math.floor(100000 + Math.random() * 900000).toString();
      user.otp = await bcrypt.hash(code, 10);
      user.otpExpiry = Date.now() + CODE_TTL;
      user.otpAttempts = 0;
      user.otpLastSentAt = Date.now();
      await user.save();
      const app = info().app;
      await sendSMS({
        to: `${cc}${phone}`,
        message: `${code} is your ${app} account deletion code. It expires in 10 minutes. If you didn't ask to delete your account, ignore this message.`,
      }).catch((e) => console.error('[account deletion] SMS error:', e?.message));
      if (!isProduction()) notice = `Development mode: your code is <b>${code}</b>`;
    }
  } catch (e) {
    console.error('[account deletion] request error:', e);
    return send(res, deletePage({ phone, cc, error: 'Something went wrong. Please try again.' }), 500);
  }
  return send(res, deletePage({ step: 'code', phone, cc, notice }));
});

router.post('/delete-account/confirm', limiter(10, 'Too many attempts. Please try again in 10 minutes.'), async (req, res) => {
  const phone = cleanPhone(req.body && req.body.phone);
  const cc = cleanCc(req.body && req.body.countryCode);
  const code = String((req.body && req.body.code) || '').replace(/\D/g, '');
  const again = (error, status = 400) => send(res, deletePage({ step: 'code', phone, cc, error }), status);
  if (!req.body || req.body.understand !== 'yes') return again('Please tick the box to confirm.');
  if (code.length !== 6) return again('Enter the 6-digit code from the SMS.');
  try {
    const user = await User.findOne({ phone, countryCode: cc }).select('+otp +otpExpiry +otpAttempts');
    if (!user || !user.otp || !user.otpExpiry) return again("That code isn't right or has expired. Request a new one.");
    if (new Date(user.otpExpiry).getTime() < Date.now()) return again('This code has expired. Request a new one.');
    if ((user.otpAttempts || 0) >= MAX_TRIES) return again('Too many incorrect attempts. Request a new code.', 403);
    const ok = await bcrypt.compare(code, user.otp);
    if (!ok) {
      user.otpAttempts = (user.otpAttempts || 0) + 1;
      await user.save();
      return again("That code isn't right. Please try again.");
    }
    const result = await deleteUserAndData(user._id, { io: req.app.get('io') });
    console.log(`[account deletion] user ${user._id} deleted from the web`, result.counts);
    return send(res, deletePage({ done: true }));
  } catch (e) {
    console.error('[account deletion] confirm error:', e);
    return again('Something went wrong. Please try again.', 500);
  }
});

module.exports = router;
