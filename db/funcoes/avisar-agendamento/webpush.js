// Web Push sem dependências: VAPID (RFC 8292) + criptografia aes128gcm
// (RFC 8291), só com WebCrypto. Roda igual no Deno (função do Supabase) e no
// Node (onde é testado), sem pacote npm que dependa de módulo do Node.

const te = new TextEncoder();

export const b64u = {
  de(s) {
    const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    return Uint8Array.from(b, (c) => c.charCodeAt(0));
  },
  para(bytes) {
    let s = '';
    for (const x of new Uint8Array(bytes)) s += String.fromCharCode(x);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
};

const juntar = (...partes) => {
  const total = partes.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let i = 0;
  for (const p of partes) { out.set(p, i); i += p.length; }
  return out;
};

async function hkdf(salt, ikm, info, bytes) {
  const chave = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info }, chave, bytes * 8));
}

/** Cifra o conteúdo para uma inscrição (RFC 8291, um registro só). */
export async function cifrar(texto, p256dh, auth) {
  const uaPub = b64u.de(p256dh);
  const segredo = b64u.de(auth);
  const efemera = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', efemera.publicKey));
  const ua = await crypto.subtle.importKey('raw', uaPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: ua }, efemera.privateKey, 256));

  const ikm = await hkdf(segredo, ecdh, juntar(te.encode('WebPush: info\0'), uaPub, asPub), 32);
  const sal = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(sal, ikm, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(sal, ikm, te.encode('Content-Encoding: nonce\0'), 12);

  const chave = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const claro = juntar(te.encode(texto), new Uint8Array([2]));   // 2 = último registro
  const cifrado = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, chave, claro));

  const rs = new Uint8Array([0, 0, 16, 0]);                      // 4096
  return juntar(sal, rs, new Uint8Array([asPub.length]), asPub, cifrado);
}

/** Cabeçalho VAPID: um JWT ES256 com o endereço do serviço de push. */
export async function vapid(endpoint, chavePrivadaJwk, assunto) {
  const jwk = typeof chavePrivadaJwk === 'string' ? JSON.parse(chavePrivadaJwk) : chavePrivadaJwk;
  const chave = await crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['sign'], ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const pub = juntar(new Uint8Array([4]), b64u.de(jwk.x), b64u.de(jwk.y));
  const cab = b64u.para(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const corpo = b64u.para(te.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: assunto,
  })));
  const assinatura = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, chave,
    te.encode(`${cab}.${corpo}`));
  return `vapid t=${cab}.${corpo}.${b64u.para(assinatura)}, k=${b64u.para(pub)}`;
}

/**
 * Envia uma notificação. Devolve o status HTTP do serviço de push: 201 é
 * entregue; 404 e 410 querem dizer que a inscrição morreu e deve ser apagada.
 */
export async function enviar(inscricao, conteudo, { chavePrivadaJwk, assunto, ttl = 86400 }) {
  const corpo = await cifrar(typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo),
    inscricao.p256dh, inscricao.auth);
  const r = await fetch(inscricao.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapid(inscricao.endpoint, chavePrivadaJwk, assunto),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(ttl),
      Urgency: 'high',
    },
    body: corpo,
  });
  return { status: r.status, texto: r.ok ? '' : (await r.text()).slice(0, 300) };
}
