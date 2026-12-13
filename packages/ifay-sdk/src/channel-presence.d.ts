import type { Result } from './index.js';

export type CheckoutMode = 'HIDE' | 'SEVER';

export declare const CHANNEL_FACET_PREFIX: 'chn_';
export declare const CHANNEL_FACET_DOMAIN: 'ifay.fayid.channel-facet.v1';
export declare const PRESENCE_DOMAIN: 'ifay.faying.channel-presence.v1';
export declare const CHECKOUT_MODES: Readonly<{
  HIDE: 'HIDE';
  SEVER: 'SEVER';
}>;

export interface ParsedChannelFacetId {
  kind: 'CHANNEL_FACET';
  value: string;
}

export interface ChannelFacetPublicDescriptor {
  readonly channelId: string;
  readonly channelPublicKeyHex: string;
  readonly platformId: string;
  readonly issuedAtSec: number;
  readonly expiresAtSec: number;
}

export interface DerivedChannelFacet {
  channelId: string;
  platformId: string;
  epochNonceHex: string;
  publicKeyRaw: Buffer;
  publicKeyHex: string;
  issuedAtSec: number;
  expiresAtSec: number;
  readonly destroyed: boolean;
  signPayload(payloadBytes: Uint8Array): Buffer;
  destroy(): Result<{ channelId: string; platformId: string; destroyed: true }>;
  toPublicDescriptor(): ChannelFacetPublicDescriptor;
}

export interface DeriveChannelFacetOptions {
  masterSeed: Uint8Array;
  ownerFayId: string;
  platformId: string;
  epochNonce?: Uint8Array | string;
  issuedAtSec?: number;
  ttlSec?: number;
}

export declare function parseChannelFacetId(input: string): Result<ParsedChannelFacetId>;
export declare function deriveChannelFacet(
  options: DeriveChannelFacetOptions,
): Result<DerivedChannelFacet>;

export interface OpenPlatformFacetOptions {
  epochNonce?: Uint8Array | string;
  issuedAtSec?: number;
  ttlSec?: number;
}

export declare class ChannelFacetVault {
  ownerFayId: string;
  constructor(options: { masterSeed: Uint8Array; ownerFayId: string });
  openPlatformFacet(
    platformId: string,
    options?: OpenPlatformFacetOptions,
  ): Result<DerivedChannelFacet>;
  getActiveFacet(platformId: string): DerivedChannelFacet | null;
  burnPlatformFacet(platformId: string): Result<{ channelId: string; platformId: string }>;
}

export interface ChannelPeerLink {
  peerId: string;
  channelId: string;
  platformId: string;
  sessionMandateId: string;
  status: 'ACTIVE' | 'SEVERED';
}

export interface ChannelSeverReport {
  channelId: string;
  fullyDisconnectedPeers: string[];
  retainedPeersViaOtherChannels: string[];
}

export declare class ChannelPeerLedger {
  constructor();
  establishChannelLink(options: {
    peerId: string;
    channelId: string;
    platformId: string;
    sessionMandateId?: string;
  }): Result<ChannelPeerLink>;
  isPeerReachable(peerId: string): boolean;
  canAcceptOnChannel(peerId: string, channelId: string): boolean;
  promotePeerToChannel(options: {
    peerId: string;
    fromChannelId: string;
    targetChannelId: string;
    targetPlatformId?: string;
  }): Result<ChannelPeerLink>;
  severChannel(channelId: string): Result<ChannelSeverReport>;
}

export interface PresenceCheckInEnvelope {
  version: '1.0';
  domain: typeof PRESENCE_DOMAIN | string;
  action: 'CHECK_IN';
  platformId: string;
  channelId: string;
  channelPublicKeyHex: string;
  profileCard: Record<string, unknown>;
  contactEndpoint: string | null;
  ttlSec: number;
  issuedAtSec: number;
  signatureHex: string;
}

export interface PresenceCheckOutEnvelope {
  version: '1.0';
  domain: typeof PRESENCE_DOMAIN | string;
  action: 'CHECK_OUT';
  platformId: string;
  channelId: string;
  mode: CheckoutMode;
  issuedAtSec: number;
  signatureHex: string;
}

export interface PresenceListing {
  version: '1.0';
  domain: string;
  action: 'CHECK_IN';
  platformId: string;
  channelId: string;
  channelPublicKeyHex: string;
  profileCard: Record<string, unknown>;
  contactEndpoint: string | null;
  ttlSec: number;
  issuedAtSec: number;
  expiresAtSec: number;
}

export interface PresencePlatformTarget {
  checkIn(
    envelope: PresenceCheckInEnvelope,
    nowSec?: number,
  ):
    | Promise<Result<{ channelId: string; expiresAtSec: number; status: 'ONLINE' }>>
    | Result<{ channelId: string; expiresAtSec: number; status: 'ONLINE' }>;
  checkOut?(
    envelope: PresenceCheckOutEnvelope,
    nowSec?: number,
  ):
    | Promise<Result<{ channelId: string; mode: CheckoutMode; status: 'OFFLINE' }>>
    | Result<{ channelId: string; mode: CheckoutMode; status: 'OFFLINE' }>;
}

export declare class PlatformPresenceDirectory implements PresencePlatformTarget {
  platformId: string;
  constructor(options: { platformId: string; nowSec?: () => number });
  checkIn(
    envelope: PresenceCheckInEnvelope,
    nowSec?: number,
  ): Result<{ channelId: string; expiresAtSec: number; status: 'ONLINE' }>;
  checkOut(
    envelope: PresenceCheckOutEnvelope,
  ): Result<{ channelId: string; mode: CheckoutMode; status: 'OFFLINE' }>;
  discover(options?: { query?: string; nowSec?: number }): PresenceListing[];
}

export interface GoOfflineOutcome {
  platformId: string;
  channelId: string;
  mode: CheckoutMode;
  remoteCheckoutAck: boolean;
  localKeyDestroyed: boolean;
  severReport: ChannelSeverReport | null;
}

export declare class ChannelPresenceClient {
  facetVault: ChannelFacetVault;
  peerLedger: ChannelPeerLedger;
  constructor(options: {
    facetVault: ChannelFacetVault;
    peerLedger?: ChannelPeerLedger;
    nowSec?: () => number;
  });
  goOnlineOnPlatform(options: {
    platformId: string;
    platformTarget: PresencePlatformTarget;
    profileCard?: Record<string, unknown>;
    contactEndpoint?: string | null;
    ttlSec?: number;
    nowSec?: number;
  }): Promise<Result<{ platformId: string; channelId: string; expiresAtSec: number }>>;
  goOfflineFromPlatform(options: {
    platformId: string;
    platformTarget?: Partial<PresencePlatformTarget> | null;
    mode?: CheckoutMode;
    nowSec?: number;
  }): Promise<Result<GoOfflineOutcome>>;
}
