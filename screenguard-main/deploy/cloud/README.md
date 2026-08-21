# ScreenGuard cloud relay

This isolated Docker Compose service provides the public API, License database,
signaling and RTMP/HTTP-FLV relay. Screen capture remains on the Windows host.

Ports used by the pilot deployment:

- TCP 13000: API and admin page
- TCP 11935: authenticated RTMP ingest
- TCP 18000: authenticated HTTP-FLV playback

Copy `.env.example` to `.env`, replace all secrets, then run
`docker compose up -d --build`. Persist `data/` in backups.
