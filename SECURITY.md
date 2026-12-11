# Security policy

Frostflake is a prototype. Its cryptography is documented in [docs/crypto.md](docs/crypto.md) and has not had an external audit.

## Reporting a vulnerability

Please report vulnerabilities privately, not in a public issue:

- GitHub private vulnerability reporting for this repository ("Security" tab, "Report a vulnerability"), or
- email: SECURITY-CONTACT-TODO

Include the version or commit, the steps to reproduce, and what an attacker gains. Use synthetic data only; never send real notes, recovery words, keys, or tokens.

## Challenge

Anyone is welcome to try to break Frostflake's sync and pairing cryptography: read a note without the vault's keys, impersonate a device, keep access after removal, or recover a key from what a sync server stores. Valid findings are credited in the fix's notes unless you ask otherwise.

## Scope

In scope: the sync envelope and server protocol, pairing and recovery kits, key epochs and wrapping, mesh membership and the device-to-device transport, and the self-hosted sync server. Out of scope: attacks that need an already unlocked device or the user's recovery words, and denial of service against a self-hosted server you do not own.
