import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHANNEL_FACET_DOMAIN,
  CHANNEL_FACET_PREFIX,
  CHECKOUT_MODES,
  ChannelFacetVault,
  ChannelPresenceClient,
  PRESENCE_DOMAIN,
  PlatformPresenceDirectory,
  deriveChannelFacet,
  deriveEntityKeypair,
  parseChannelFacetId,
} from '../src/index.mjs';
import * as subpathPresence from '@ifay/sdk/presence';
import { formatPresenceDemoReport, runPresenceDemo } from '../src/presence-demo.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const DEMO_PATH = resolve(__dirname, '../src/presence-demo.mjs');

test('@ifay/sdk — Channel Presence E2E demo verifies registration-free online, promotion, unilateral SEVER, and multi-channel OR', async () => {
  const res = await runPresenceDemo();
  assert.equal(res.ok, true);
  assert.equal(res.jobChannelId.startsWith('chn_'), true);
  assert.equal(res.communityChannelId.startsWith('chn_'), true);
  assert.notEqual(res.jobChannelId, res.communityChannelId);
  assert.equal(parseChannelFacetId(res.jobChannelId).ok, true);
  assert.equal(res.severOutcome.remoteCheckoutAck, false);
  assert.equal(res.severOutcome.localKeyDestroyed, true);
  assert.deepEqual(res.reachabilityAfterSever, {
    hr_alice: false,
    recruiter_bob: true,
    interviewer_carol: true,
  });
});

test('@ifay/sdk — deriveChannelFacet matches authoritative @ifay/fayid byte-for-byte when sibling repo is present', async () => {
  const siblingPath = resolve(__dirname, '../../../../fayid/src/index.mjs');
  if (!existsSync(siblingPath)) return;

  const fayidMod = await import(siblingPath);
  const masterSeed = Buffer.alloc(32, 0x33);
  const epochNonce = Buffer.alloc(16, 0x7a);
  const ifay = deriveEntityKeypair(masterSeed, 'ifay', 'interop-01').value;

  const sdkFacet = deriveChannelFacet({
    masterSeed,
    ownerFayId: ifay.entityId,
    platformId: 'org_zhipin',
    epochNonce,
    issuedAtSec: 1_700_000_000,
  });
  const authFacet = fayidMod.deriveChannelFacet({
    masterSeed,
    ownerFayId: ifay.entityId,
    platformId: 'org_zhipin',
    epochNonce,
    issuedAtSec: 1_700_000_000,
  });

  assert.equal(sdkFacet.ok, true);
  assert.equal(authFacet.ok, true);
  assert.equal(sdkFacet.value.channelId, authFacet.value.channelId);
  assert.equal(sdkFacet.value.publicKeyHex, authFacet.value.publicKeyHex);
});

test('@ifay/sdk/presence — subpath export, 1-platform-1-facet vault isolation, root ID leakage rejection, and CLI output', async () => {
  assert.equal(subpathPresence.CHANNEL_FACET_PREFIX, CHANNEL_FACET_PREFIX);
  assert.equal(subpathPresence.CHANNEL_FACET_DOMAIN, CHANNEL_FACET_DOMAIN);
  assert.equal(subpathPresence.PRESENCE_DOMAIN, PRESENCE_DOMAIN);
  assert.deepEqual(subpathPresence.CHECKOUT_MODES, CHECKOUT_MODES);

  const seed = Buffer.alloc(32, 0x55);
  const hp = deriveEntityKeypair(seed, 'hid', 0).value;
  const ifay = deriveEntityKeypair(seed, 'ifay', 0).value;

  const vault = new ChannelFacetVault({ masterSeed: seed, ownerFayId: ifay.entityId });
  const first = vault.openPlatformFacet('org_alpha');
  assert.equal(first.ok, true);
  const dup = vault.openPlatformFacet('org_alpha');
  assert.equal(dup.ok, false);
  assert.equal(dup.error, 'CHANNEL_PLATFORM_ALREADY_ACTIVE');

  const dir = new PlatformPresenceDirectory({ platformId: 'org_beta', nowSec: () => 1_700_000_100 });
  const client = new ChannelPresenceClient({ facetVault: vault, nowSec: () => 1_700_000_100 });
  const leakAttempt = await client.goOnlineOnPlatform({
    platformId: 'org_beta',
    platformTarget: dir,
    profileCard: { note: `Leaky profile ${hp.entityId}` },
  });
  assert.equal(leakAttempt.ok, false);
  assert.equal(leakAttempt.error, 'ROOT_ID_LEAKAGE_FORBIDDEN');
  assert.equal(vault.getActiveFacet('org_beta'), null);

  const cliOut = execFileSync(process.execPath, [DEMO_PATH], { encoding: 'utf8' });
  assert.match(cliOut, /iFay Registration-Free Open Presence & Channel Facet \(chn_\) Demo/);
  assert.match(cliOut, /"rootIfayIdNeverExposed": true/);

  const jsonOnly = JSON.parse(
    execFileSync(process.execPath, [DEMO_PATH, '--json'], { encoding: 'utf8' }),
  );
  assert.equal(jsonOnly.ok, true);
  assert.match(formatPresenceDemoReport(jsonOnly), /Post-SEVER Multi-Channel OR Reachability Matrix/);
});
