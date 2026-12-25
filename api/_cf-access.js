import { createPublicKey, verify } from 'node:crypto';

const DEFAULT_TEAM_DOMAIN = 'billowing-limit-310f.cloudflareaccess.com';
const DEFAULT_ACCESS_AUD = 'c81e39f1a545ace14f2e7012e5e54b6f35bc8be7a0a7e9c893a26035e6bc5351';
const DEFAULT_OWNER_EMAIL = 'mishraroshanraj@gmail.com';

let jwksCache = null;

function base64UrlToBuffer(input) {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4;
  return Buffer.from(pad ? normalized + '='.repeat(4 - pad) : normalized, 'base64');
}

async function fetchJwks(teamDomain) {
  const now = Date.now();
  if (jwksCache && now - jwksCache.fetchedAt < 60 * 60 * 1000) {
    return jwksCache.keys;
  }
  const resp = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!resp.ok) return [];
  const data = await resp.json();
  const keys = Array.isArray(data?.keys) ? data.keys : [];
  jwksCache = { keys, fetchedAt: now };
  return keys;
}

export async function verifyOwnerCfJwt(req) {
  const raw = req.headers?.['cf-access-jwt-assertion'];
  const token = Array.isArray(raw) ? raw[0] : raw;
  if (!token) return false;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(base64UrlToBuffer(headerB64).toString('utf8'));
    const payload = JSON.parse(base64UrlToBuffer(payloadB64).toString('utf8'));
    if (header.alg !== 'RS256' || !header.kid) return false;

    const teamDomain = process.env.CF_ACCESS_TEAM_DOMAIN || DEFAULT_TEAM_DOMAIN;
    const expectedAuds = (process.env.CF_ACCESS_AUD || DEFAULT_ACCESS_AUD)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const expectedEmail = (process.env.CF_ACCESS_OWNER_EMAIL || DEFAULT_OWNER_EMAIL).toLowerCase();

    const keys = await fetchJwks(teamDomain);
    const jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) return false;

    const publicKey = createPublicKey({ key: jwk, format: 'jwk' });
    const ok = verify(
      'RSA-SHA256',
      Buffer.from(`${headerB64}.${payloadB64}`),
      publicKey,
      base64UrlToBuffer(sigB64),
    );
    if (!ok) return false;

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) return false;
    if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 60) return false;

    const audList = Array.isArray(payload.aud) ? payload.aud : payload.aud ? [payload.aud] : [];
    if (!audList.some((aud) => expectedAuds.includes(aud))) return false;
    if (payload.iss !== `https://${teamDomain}`) return false;
    if ((payload.email || '').toLowerCase() !== expectedEmail) return false;
    return true;
  } catch {
    return false;
  }
}
