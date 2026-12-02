const axios = require('axios');

/**
 * Server-side verification of social OAuth tokens.
 *
 * The client must send the OAuth *access token* it received from Google/Facebook.
 * We then ask Google/Facebook directly for the authoritative identity, instead of
 * trusting a client-supplied email / id (which allowed trivial account takeover).
 */

// Client IDs the mobile/web app uses. A token whose audience is none of these is rejected,
// which prevents replaying an access token minted for a different app ("confused deputy").
const GOOGLE_CLIENT_IDS = (
  process.env.GOOGLE_CLIENT_IDS ||
  [
    '821068314030-q0odr5q6gn40hbemo6mit1lbf9537fd0.apps.googleusercontent.com', // iOS
    '821068314030-bieao69h6g6663k3gehc56t3bvnml6q6.apps.googleusercontent.com', // Android
    '821068314030-mp0kbki574on2rttmti49gl7sqc4e4u3.apps.googleusercontent.com', // Web
  ].join(',')
)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

/**
 * Verify a Google OAuth access token and return the authoritative profile.
 * @throws if the token is invalid or its audience is not one of our client IDs.
 */
async function verifyGoogleAccessToken(accessToken) {
  if (!accessToken) throw new Error('Missing Google access token');

  // 1) Validate the token and its audience.
  const { data: info } = await axios.get('https://oauth2.googleapis.com/tokeninfo', {
    params: { access_token: accessToken },
    timeout: 10000,
  });
  const audience = info.aud || info.azp;
  if (!audience || !GOOGLE_CLIENT_IDS.includes(audience)) {
    throw new Error('Google token audience mismatch');
  }

  // 2) Fetch the authoritative profile.
  const { data: profile } = await axios.get('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
    timeout: 10000,
  });
  if (!profile.email || !profile.sub) {
    throw new Error('Google profile incomplete');
  }

  return {
    id: profile.sub,
    email: String(profile.email).toLowerCase(),
    name: profile.name,
    picture: profile.picture,
    emailVerified: profile.email_verified === true || profile.email_verified === 'true',
  };
}

/**
 * Verify a Facebook OAuth access token and return the authoritative profile.
 * @throws if the token is invalid (or, when app creds are configured, was issued to a different app).
 */
async function verifyFacebookAccessToken(accessToken) {
  if (!accessToken) throw new Error('Missing Facebook access token');

  // Optional but recommended: confirm the token was issued to OUR app.
  if (process.env.FACEBOOK_APP_ID && process.env.FACEBOOK_APP_SECRET) {
    const appToken = `${process.env.FACEBOOK_APP_ID}|${process.env.FACEBOOK_APP_SECRET}`;
    const { data: dbg } = await axios.get('https://graph.facebook.com/debug_token', {
      params: { input_token: accessToken, access_token: appToken },
      timeout: 10000,
    });
    const d = dbg && dbg.data;
    if (!d || !d.is_valid || String(d.app_id) !== String(process.env.FACEBOOK_APP_ID)) {
      throw new Error('Facebook token app mismatch');
    }
  }

  const { data } = await axios.get('https://graph.facebook.com/me', {
    params: { fields: 'id,name,email,picture.type(large)', access_token: accessToken },
    timeout: 10000,
  });
  if (!data || !data.id) {
    throw new Error('Facebook token invalid');
  }

  return {
    id: data.id,
    email: data.email ? String(data.email).toLowerCase() : null,
    name: data.name || null,
    picture: (data.picture && data.picture.data && data.picture.data.url) || null,
  };
}

module.exports = { verifyGoogleAccessToken, verifyFacebookAccessToken };
