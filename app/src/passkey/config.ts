/**
 * The passkey domain, called the RP ID. Android checks that this domain lists
 * this app in /.well-known/assetlinks.json, so it must stay the same for the
 * life of the passkey. It is not the host address: the phone still talks to the
 * laptop over Tailscale.
 */
export const RP_ID = 'aljayz.github.io';

export const RP_NAME = 'Latch';
