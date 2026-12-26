# HCG Identity: what The Legislator needs

Status (2026-12-26): **proposed, not activated.** `LEGISLATOR_AUTH_MODE=oidc` still stops startup,
and the `HCG_IDENTITY_*` settings are empty.

HCG's identity contract has been read and a full proposal prepared for the HCG Identity owner. The
contract is internal and this repository is public, so the proposal is not kept here. This page
lists only The Legislator's own requirements. It contains no issuer, client ID or endpoint, and
nothing here should be read as one.

## Why it is blocked

The production issuer is being replaced and its new value is not published. The Legislator must
also be registered as a product and as a client by the owner, which is planned for after that change.

## Requirements

1. **Sign-in.** Authorization code with PKCE (S256) in the system browser. Public clients without a
   secret, one per platform and environment, with exact callbacks.
2. **API.** The Legislator API verifies every access token against one pinned issuer: signature by
   key ID, issuer, audience, expiry and the calling client. Any mismatch is refused. The issuer is
   never taken from a token, a request or a discovery document.
3. **Permissions.** HCG's central authorization service decides. Token claims do not grant
   permissions. No answer means no.
4. **Organisations.** One Legislator organisation is linked to one HCG organisation.
5. **Sessions.** Sign-out ends the session on this device and says so. Sensitive actions (legal
   review, gate changes, runners, secrets, evidence deletion, rule approval) use a live check, so that
   removed access takes effect at once.
6. **Storage.** Keychain, DPAPI or Keystore. Never a plain file.
7. **Runners** keep their own revocable tokens and never receive a person's token.

## Before activation

- The owner issues the product ID, clients and permission keys, and publishes the issuer.
- An adapter is implemented behind the existing `oidc` mode and tested with synthetic accounts:
  wrong issuer, audience, client, key, expiry and signature are all refused.
- Sign-in, refresh, sign-out and removed access are tested on real devices for each platform.
- The production build and server contain no working development sign-in.
