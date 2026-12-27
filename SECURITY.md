# Security

## Reporting a vulnerability

Please don't open a public issue for a security problem. Report it privately through GitHub instead: on the repository's **Security** tab, choose **Report a vulnerability**.

Include what an attacker could do, the version you tested, and the steps to reproduce it. You'll get a reply as soon as possible, and credit in the release that fixes it if you'd like.

## Supported versions

Fixes go into the latest release. Please check that a problem still happens there before reporting it.

## How broadcastr is meant to be run

broadcastr is designed for a home network, where it is reached over plain HTTP. Don't forward its port (7700) to the internet. To reach it from outside your home, turn on **Settings → Remote access**, which answers over HTTPS on a port of its own, or use a VPN or a reverse proxy with HTTPS: see [docs/remote-access.md](docs/remote-access.md). [docs/administration.md](docs/administration.md#security) says what it protects and how.
