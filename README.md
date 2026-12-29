# Even Caster

Even Realities G2 generative AGY HUD, RTMP/Frigate video caster, voice copilot bridge, and EvenHub companion app (`evenhub/`) for [Pocket Cloud](https://github.com/tekjanson/pocket-cloud-public).

Runs both **standalone** (via vendored `vendor/pocket-cloud-sdk`) and **cluster-hosted** via Pocket Cloud (`./scripts/clusterctl apps deploy even-caster`).

## Quick Start

```bash
npm test
npm start   # listens on http://0.0.0.0:4100/even-caster/
```

## Configuration

All upstream URLs and camera presets are configured via environment variables (`CLUSTER_AGENT_URL`, `WHISPER_URL`, `HOME_HUB_URL`, `SOUND_CASTER_URL`, `MEDIA_CASTER_URL`, `PAPER_CASTER_URL`, `DRONE_CASTER_URL`, `FRIGATE_URL`, `MQTT_HOST`, `MQTT_PORT`) or `~/.cluster/site-config.json`.

## Security

Even Caster listens on `0.0.0.0:4100` for trusted LAN / Tailscale cluster access behind Pocket Cloud's `apps-proxy.js`. Do **not** expose port `4100` directly to the public internet — route external access through Pocket Cloud's fail-closed `remote-gateway`.

## License

MIT — see [LICENSE](LICENSE).
