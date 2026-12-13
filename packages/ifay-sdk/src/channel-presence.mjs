import {
  createHash,
  createPrivateKey,
  createPublicKey,
  hkdfSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';

const RFC4648_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
function base32EncodeNoPad(bytes) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += RFC4648_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += RFC4648_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function canonicalizeJcs(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return Object.is(value, -0) ? '0' : JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((i) => canonicalizeJcs(i === undefined ? null : i)).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJcs(value[k])}`).join(',')}}`;
  }
  throw new TypeError(`Unsupported JCS type: ${typeof value}`);
}

export const CHANNEL_FACET_PREFIX = 'chn_';
export const CHANNEL_FACET_DOMAIN = 'ifay.fayid.channel-facet.v1';
export const PRESENCE_DOMAIN = 'ifay.faying.channel-presence.v1';
export const CHECKOUT_MODES = Object.freeze({
  HIDE: 'HIDE',
  SEVER: 'SEVER',
});

const ED25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const CHANNEL_FACET_RE = /^chn_[a-z2-7]{16,64}$/;
const FORBIDDEN_ROOT_ID_RE = /\b(hid|ifay)_[a-z2-7]{16,}\b/i;

function containsForbiddenRootId(value) {
  if (typeof value === 'string') return FORBIDDEN_ROOT_ID_RE.test(value);
  if (Array.isArray(value)) return value.some(containsForbiddenRootId);
  if (value && typeof value === 'object') return Object.values(value).some(containsForbiddenRootId);
  return false;
}

export function parseChannelFacetId(input) {
  if (typeof input !== 'string' || !CHANNEL_FACET_RE.test(input.trim().toLowerCase())) {
    return { ok: false, error: 'MALFORMED_FAYID_STRING' };
  }
  return { ok: true, value: { kind: 'CHANNEL_FACET', value: input.trim().toLowerCase() } };
}

export function deriveChannelFacet({
  masterSeed,
  ownerFayId,
  platformId,
  epochNonce = randomBytes(16),
  issuedAtSec = Math.floor(Date.now() / 1000),
  ttlSec = 86_400,
}) {
  const seedBuf = Buffer.isBuffer(masterSeed) ? masterSeed : Buffer.from(masterSeed ?? []);
  if (seedBuf.length < 32) return { ok: false, error: 'INSUFFICIENT_ENTROPY' };

  const normOwner = typeof ownerFayId === 'string' ? ownerFayId.trim().toLowerCase() : '';
  if (!/^(ifay|cofay)_[a-z2-7]+$/.test(normOwner)) {
    return { ok: false, error: 'CHANNEL_FACET_OWNER_NOT_ALLOWED' };
  }

  const normPlatform = String(platformId ?? '').trim().toLowerCase();
  if (!normPlatform) return { ok: false, error: 'CHANNEL_SCOPE_REQUIRED' };

  const nonceBuf = typeof epochNonce === 'string' ? Buffer.from(epochNonce, 'hex') : Buffer.from(epochNonce);
  if (nonceBuf.length < 16) return { ok: false, error: 'INSUFFICIENT_ENTROPY' };
  const epochNonceHex = nonceBuf.toString('hex');

  const salt = Buffer.from(`channel:${normPlatform}:${epochNonceHex}`, 'utf8');
  const info = Buffer.from(`${CHANNEL_FACET_DOMAIN}|${normOwner}`, 'utf8');
  const derivedSeed = Buffer.from(hkdfSync('sha256', seedBuf, salt, info, 32));

  let privKey = createPrivateKey({
    key: Buffer.concat([ED25519_PKCS8_PREFIX, derivedSeed]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privKey).export({ format: 'der', type: 'spki' });
  const publicKeyRaw = Buffer.from(spki.subarray(spki.length - 32));
  const publicKeyHex = publicKeyRaw.toString('hex');
  const channelId = `${CHANNEL_FACET_PREFIX}${base32EncodeNoPad(
    createHash('sha256').update(publicKeyRaw).digest(),
  )}`;

  let destroyed = false;
  return {
    ok: true,
    value: {
      channelId,
      platformId: normPlatform,
      epochNonceHex,
      publicKeyRaw,
      publicKeyHex,
      issuedAtSec,
      expiresAtSec: issuedAtSec + ttlSec,
      get destroyed() {
        return destroyed;
      },
      signPayload(payloadBytes) {
        if (destroyed || !privKey) {
          const e = new Error(`Channel facet ${channelId} has been destroyed`);
          e.code = 'CHANNEL_FACET_DESTROYED';
          throw e;
        }
        return sign(null, Buffer.from(payloadBytes), privKey);
      },
      destroy() {
        if (!destroyed) {
          derivedSeed.fill(0);
          privKey = null;
          destroyed = true;
        }
        return { ok: true, value: { channelId, platformId: normPlatform, destroyed: true } };
      },
      toPublicDescriptor() {
        return Object.freeze({
          channelId,
          channelPublicKeyHex: publicKeyHex,
          platformId: normPlatform,
          issuedAtSec,
          expiresAtSec: issuedAtSec + ttlSec,
        });
      },
    },
  };
}

export class ChannelFacetVault {
  constructor({ masterSeed, ownerFayId }) {
    this._masterSeed = Buffer.from(masterSeed);
    this.ownerFayId = ownerFayId;
    this._activeByPlatform = new Map();
  }

  openPlatformFacet(platformId, options = {}) {
    const norm = String(platformId ?? '').trim().toLowerCase();
    const existing = this._activeByPlatform.get(norm);
    if (existing && !existing.destroyed) {
      return { ok: false, error: 'CHANNEL_PLATFORM_ALREADY_ACTIVE' };
    }
    const res = deriveChannelFacet({
      masterSeed: this._masterSeed,
      ownerFayId: this.ownerFayId,
      platformId: norm,
      ...options,
    });
    if (res.ok) this._activeByPlatform.set(norm, res.value);
    return res;
  }

  getActiveFacet(platformId) {
    const f = this._activeByPlatform.get(String(platformId ?? '').trim().toLowerCase()) ?? null;
    return f && !f.destroyed ? f : null;
  }

  burnPlatformFacet(platformId) {
    const norm = String(platformId ?? '').trim().toLowerCase();
    const existing = this._activeByPlatform.get(norm);
    if (!existing) return { ok: false, error: 'CHANNEL_PLATFORM_NOT_FOUND' };
    existing.destroy();
    this._activeByPlatform.delete(norm);
    return { ok: true, value: { channelId: existing.channelId, platformId: norm } };
  }
}

export class ChannelPeerLedger {
  constructor() {
    this._peers = new Map();
    this._severed = new Set();
  }

  establishChannelLink({ peerId, channelId, platformId, sessionMandateId = `mandate_${randomBytes(6).toString('hex')}` }) {
    const normChn = channelId.trim().toLowerCase();
    if (this._severed.has(normChn)) return { ok: false, error: 'CHANNEL_ALREADY_SEVERED' };
    let links = this._peers.get(peerId);
    if (!links) {
      links = new Map();
      this._peers.set(peerId, links);
    }
    const link = { peerId, channelId: normChn, platformId: platformId.toLowerCase(), sessionMandateId, status: 'ACTIVE' };
    links.set(normChn, link);
    return { ok: true, value: { ...link } };
  }

  isPeerReachable(peerId) {
    const links = this._peers.get(peerId);
    if (!links) return false;
    for (const l of links.values()) {
      if (l.status === 'ACTIVE' && !this._severed.has(l.channelId)) return true;
    }
    return false;
  }

  canAcceptOnChannel(peerId, channelId) {
    const normChn = channelId.trim().toLowerCase();
    if (this._severed.has(normChn)) return false;
    const link = this._peers.get(peerId)?.get(normChn);
    return Boolean(link && link.status === 'ACTIVE');
  }

  promotePeerToChannel({ peerId, fromChannelId, targetChannelId, targetPlatformId = 'direct:trusted' }) {
    if (!this.canAcceptOnChannel(peerId, fromChannelId)) return { ok: false, error: 'PROMOTE_SOURCE_INACTIVE' };
    return this.establishChannelLink({ peerId, channelId: targetChannelId, platformId: targetPlatformId });
  }

  severChannel(channelId) {
    const normChn = channelId.trim().toLowerCase();
    this._severed.add(normChn);
    const fullyDisconnectedPeers = [];
    const retainedPeersViaOtherChannels = [];
    for (const [peerId, links] of this._peers.entries()) {
      const link = links.get(normChn);
      if (!link || link.status !== 'ACTIVE') continue;
      link.status = 'SEVERED';
      if (this.isPeerReachable(peerId)) retainedPeersViaOtherChannels.push(peerId);
      else fullyDisconnectedPeers.push(peerId);
    }
    return { ok: true, value: { channelId: normChn, fullyDisconnectedPeers, retainedPeersViaOtherChannels } };
  }
}

export class PlatformPresenceDirectory {
  constructor({ platformId, nowSec = () => Math.floor(Date.now() / 1000) }) {
    this.platformId = platformId.trim().toLowerCase();
    this._nowSec = nowSec;
    this._listings = new Map();
  }

  _verifySig(core, signatureHex) {
    const pubRaw = Buffer.from(core.channelPublicKeyHex, 'hex');
    const expected = `chn_${base32EncodeNoPad(createHash('sha256').update(pubRaw).digest())}`;
    if (expected !== core.channelId) return false;
    const pubKey = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, pubRaw]), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(canonicalizeJcs(core), 'utf8'), pubKey, Buffer.from(signatureHex, 'hex'));
  }

  checkIn(envelope, nowSec = this._nowSec()) {
    const { signatureHex, ...core } = envelope;
    if (containsForbiddenRootId(core)) return { ok: false, error: 'ROOT_ID_LEAKAGE_FORBIDDEN' };
    if (!this._verifySig(core, signatureHex)) return { ok: false, error: 'SIGNATURE_INVALID' };
    const expiresAtSec = nowSec + core.ttlSec;
    this._listings.set(core.channelId, { ...core, expiresAtSec });
    return { ok: true, value: { channelId: core.channelId, expiresAtSec, status: 'ONLINE' } };
  }

  checkOut(envelope) {
    const { signatureHex, ...core } = envelope;
    const existing = this._listings.get(core.channelId);
    if (!existing) return { ok: false, error: 'LISTING_NOT_FOUND' };
    const verifyObj = { ...core, channelPublicKeyHex: existing.channelPublicKeyHex };
    const pubRaw = Buffer.from(existing.channelPublicKeyHex, 'hex');
    const pubKey = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, pubRaw]), format: 'der', type: 'spki' });
    if (!verify(null, Buffer.from(canonicalizeJcs(core), 'utf8'), pubKey, Buffer.from(signatureHex, 'hex'))) {
      return { ok: false, error: 'SIGNATURE_INVALID' };
    }
    this._listings.delete(core.channelId);
    return { ok: true, value: { channelId: verifyObj.channelId, mode: core.mode, status: 'OFFLINE' } };
  }

  discover({ query = '', nowSec = this._nowSec() } = {}) {
    const q = query.trim().toLowerCase();
    const out = [];
    for (const [id, item] of this._listings.entries()) {
      if (item.expiresAtSec <= nowSec) {
        this._listings.delete(id);
        continue;
      }
      if (!q || JSON.stringify(item.profileCard).toLowerCase().includes(q)) out.push({ ...item });
    }
    return out;
  }
}

export class ChannelPresenceClient {
  constructor({ facetVault, peerLedger = new ChannelPeerLedger(), nowSec = () => Math.floor(Date.now() / 1000) }) {
    this.facetVault = facetVault;
    this.peerLedger = peerLedger;
    this._nowSec = nowSec;
  }

  async goOnlineOnPlatform({ platformId, platformTarget, profileCard = {}, contactEndpoint = null, ttlSec = 86_400, nowSec = this._nowSec() }) {
    const norm = platformId.trim().toLowerCase();
    let facet = this.facetVault.getActiveFacet(norm);
    if (!facet) {
      const opened = this.facetVault.openPlatformFacet(norm, { issuedAtSec: nowSec, ttlSec });
      if (!opened.ok) return opened;
      facet = opened.value;
    }
    const core = {
      version: '1.0',
      domain: PRESENCE_DOMAIN,
      action: 'CHECK_IN',
      platformId: norm,
      channelId: facet.channelId,
      channelPublicKeyHex: facet.publicKeyHex,
      profileCard,
      contactEndpoint,
      ttlSec,
      issuedAtSec: nowSec,
    };
    const signatureHex = Buffer.from(facet.signPayload(Buffer.from(canonicalizeJcs(core), 'utf8'))).toString('hex');
    const res = await platformTarget.checkIn({ ...core, signatureHex }, nowSec);
    if (!res?.ok) {
      this.facetVault.burnPlatformFacet(norm);
      return res;
    }
    return { ok: true, value: { platformId: norm, channelId: facet.channelId, expiresAtSec: res.value.expiresAtSec } };
  }

  async goOfflineFromPlatform({ platformId, platformTarget = null, mode = CHECKOUT_MODES.HIDE, nowSec = this._nowSec() }) {
    const norm = platformId.trim().toLowerCase();
    const facet = this.facetVault.getActiveFacet(norm);
    if (!facet) return { ok: false, error: 'PLATFORM_NOT_ONLINE' };
    const channelId = facet.channelId;
    let remoteCheckoutAck = false;
    if (platformTarget?.checkOut) {
      const core = { version: '1.0', domain: PRESENCE_DOMAIN, action: 'CHECK_OUT', platformId: norm, channelId, mode, issuedAtSec: nowSec };
      const signatureHex = Buffer.from(facet.signPayload(Buffer.from(canonicalizeJcs(core), 'utf8'))).toString('hex');
      try {
        const res = await platformTarget.checkOut({ ...core, signatureHex }, nowSec);
        remoteCheckoutAck = Boolean(res?.ok);
      } catch {
        remoteCheckoutAck = false;
      }
    }
    if (mode === CHECKOUT_MODES.HIDE) {
      return { ok: true, value: { platformId: norm, channelId, mode, remoteCheckoutAck, localKeyDestroyed: false, severReport: null } };
    }
    const burned = this.facetVault.burnPlatformFacet(norm);
    const sever = this.peerLedger.severChannel(channelId);
    return {
      ok: true,
      value: {
        platformId: norm,
        channelId,
        mode,
        remoteCheckoutAck,
        localKeyDestroyed: Boolean(burned.ok),
        severReport: sever.value,
      },
    };
  }
}
