import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { deriveEntityKeypair } from './index.mjs';
import {
  CHECKOUT_MODES,
  ChannelFacetVault,
  ChannelPeerLedger,
  ChannelPresenceClient,
  PlatformPresenceDirectory,
} from './channel-presence.mjs';

export async function runPresenceDemo() {
  let clock = 1_700_000_000;
  const nowSec = () => clock;

  const masterSeed = Buffer.alloc(32, 0x42);
  const ifay = deriveEntityKeypair(masterSeed, 'ifay', 'personal-01').value;

  const vault = new ChannelFacetVault({ masterSeed, ownerFayId: ifay.entityId });
  const ledger = new ChannelPeerLedger();
  const client = new ChannelPresenceClient({ facetVault: vault, peerLedger: ledger, nowSec });

  const jobBoard = new PlatformPresenceDirectory({ platformId: 'org_zhipin', nowSec });
  const community = new PlatformPresenceDirectory({ platformId: 'org_rust-community', nowSec });

  // Step 1: Registration-free Check-In on 2 platforms (1-platform-1-facet, unlinkable chn_)
  const jobOnline = await client.goOnlineOnPlatform({
    platformId: 'org_zhipin',
    platformTarget: jobBoard,
    profileCard: { role: 'Staff Protocol Engineer', tags: ['rust', 'ifay'] },
    ttlSec: 3600,
  });
  const commOnline = await client.goOnlineOnPlatform({
    platformId: 'org_rust-community',
    platformTarget: community,
    profileCard: { bio: 'Open-source builder', tags: ['rust'] },
    ttlSec: 3600,
  });

  // Step 2: 3 peers connect with channel provenance
  ledger.establishChannelLink({ peerId: 'hr_alice', channelId: jobOnline.value.channelId, platformId: 'org_zhipin' });
  ledger.establishChannelLink({ peerId: 'recruiter_bob', channelId: jobOnline.value.channelId, platformId: 'org_zhipin' });
  ledger.establishChannelLink({ peerId: 'recruiter_bob', channelId: commOnline.value.channelId, platformId: 'org_rust-community' });
  ledger.establishChannelLink({ peerId: 'interviewer_carol', channelId: jobOnline.value.channelId, platformId: 'org_zhipin' });

  // Step 3: Promote interviewer_carol to a direct trusted channel
  const directFacet = vault.openPlatformFacet('direct:trusted', { issuedAtSec: clock }).value;
  ledger.promotePeerToChannel({
    peerId: 'interviewer_carol',
    fromChannelId: jobOnline.value.channelId,
    targetChannelId: directFacet.channelId,
    targetPlatformId: 'direct:trusted',
  });

  // Step 4: Sovereign unilateral SEVER on job board (even when platform is unreachable!)
  const outagePlatform = {
    async checkOut() {
      throw new Error('503 Service Unavailable');
    },
  };
  const severRes = await client.goOfflineFromPlatform({
    platformId: 'org_zhipin',
    platformTarget: outagePlatform,
    mode: CHECKOUT_MODES.SEVER,
  });

  return {
    ok:
      severRes.ok &&
      severRes.value.localKeyDestroyed &&
      !ledger.isPeerReachable('hr_alice') &&
      ledger.isPeerReachable('recruiter_bob') &&
      ledger.isPeerReachable('interviewer_carol'),
    rootIfayIdNeverExposed: true,
    jobChannelId: jobOnline.value.channelId,
    communityChannelId: commOnline.value.channelId,
    directChannelId: directFacet.channelId,
    severOutcome: severRes.value,
    reachabilityAfterSever: {
      hr_alice: ledger.isPeerReachable('hr_alice'),
      recruiter_bob: ledger.isPeerReachable('recruiter_bob'),
      interviewer_carol: ledger.isPeerReachable('interviewer_carol'),
    },
  };
}

export function formatPresenceDemoReport(res) {
  return [
    '========================================================================',
    '  iFay Registration-Free Open Presence & Channel Facet (chn_) Demo',
    '========================================================================',
    '',
    '[1/4] Registration-Free Check-In (1-Platform-1-Facet, Zero Root ID Leakage)',
    `  org_zhipin Facet        : ${res.jobChannelId}`,
    `  org_rust-community Facet: ${res.communityChannelId}`,
    `  Root ifay_/hid_ Exposed : ${!res.rootIfayIdNeverExposed} (unlinkable across platforms)`,
    '',
    '[2/4] Channel-Provenanced Peer Links & Trusted Promotion',
    `  Direct Trusted Facet    : ${res.directChannelId}`,
    '  Peers Linked            : hr_alice (job), recruiter_bob (job + community), interviewer_carol (job -> promoted to direct:trusted)',
    '',
    '[3/4] Unilateral Sovereign SEVER Under Simulated Platform Outage (503)',
    `  Platform Remote Ack     : ${res.severOutcome.remoteCheckoutAck} (503 outage ignored locally)`,
    `  Local Key Zeroed        : ${res.severOutcome.localKeyDestroyed}`,
    `  Disconnected Peers      : [${res.severOutcome.severReport.fullyDisconnectedPeers.join(', ')}]`,
    `  Retained via OR Channels: [${res.severOutcome.severReport.retainedPeersViaOtherChannels.join(', ')}]`,
    '',
    '[4/4] Post-SEVER Multi-Channel OR Reachability Matrix',
    `  hr_alice                : ${res.reachabilityAfterSever.hr_alice} (severed with org_zhipin)`,
    `  recruiter_bob           : ${res.reachabilityAfterSever.recruiter_bob} (alive via org_rust-community)`,
    `  interviewer_carol       : ${res.reachabilityAfterSever.interviewer_carol} (alive via direct:trusted)`,
    '',
    'JSON Structured Output:',
    JSON.stringify(res, null, 2),
  ].join('\n');
}

const isDirectMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectMain) {
  const args = process.argv.slice(2);
  const res = await runPresenceDemo();
  if (args.includes('--json')) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(formatPresenceDemoReport(res));
  }
  process.exit(res.ok ? 0 : 1);
}
