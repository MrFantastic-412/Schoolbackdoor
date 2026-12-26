const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function base64UrlEncode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    if (i + 1 < bytes.length) out += BASE64_ALPHABET[((b1 & 15) << 2) | (b2 >> 6)];
    if (i + 2 < bytes.length) out += BASE64_ALPHABET[b2 & 63];
  }
  return out;
}

export interface DeviceKey {
  privateKey: CryptoKey;
  publicKey: string;
}

/**
 * Generates an ECDSA P-256 key pair. The private key is non-extractable, so
 * script code can use it for signatures but cannot export its raw bytes.
 * Only the public key (SPKI) leaves the browser.
 */
export async function generateDeviceKey(): Promise<DeviceKey> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new Error('This browser does not support secure device keys.');
  }
  const keyPair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify']
  );
  const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  return {
    privateKey: keyPair.privateKey,
    publicKey: base64UrlEncode(new Uint8Array(spki)),
  };
}

export async function signDeviceChallenge(privateKey: CryptoKey, challenge: string): Promise<string> {
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(challenge)
  );
  return base64UrlEncode(new Uint8Array(signature));
}

export function getDeviceLabel(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  let browser = 'Browser';
  if (/Edg\//.test(ua)) browser = 'Edge';
  else if (/OPR\//.test(ua)) browser = 'Opera';
  else if (/Firefox\//.test(ua)) browser = 'Firefox';
  else if (/Chrome\//.test(ua)) browser = 'Chrome';
  else if (/Safari\//.test(ua)) browser = 'Safari';

  let device = 'Device';
  if (/Android/.test(ua)) device = 'Android';
  else if (/iPhone|iPad|iPod/.test(ua)) device = 'iOS';
  else if (/Windows/.test(ua)) device = 'Windows';
  else if (/Mac OS X/.test(ua)) device = 'Mac';
  else if (/Linux/.test(ua)) device = 'Linux';

  return `${browser} on ${device}`;
}
