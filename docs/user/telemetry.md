# Telemetry and diagnostics

Fork builds disable product usage analytics, T3 Connect diagnostic traces, and mobile crash and
startup uploads. Local diagnostics and resource history are available in the app. Your provider
CLI runs separately and has its own telemetry controls. If you connect through app.t3.codes or
use an upstream mobile app, that client can still send its own telemetry.

**Settings → General → Privacy & telemetry** shows a fork host as **Off**, locked by this fork of
T3 Code. No environment variable, managed policy or saved choice raises it. A connected host that
runs upstream T3 Code keeps its own level and is listed there. Fork clients give such a host no
analytics details about themselves.

**Agent feedback** in **Settings → Maintenance** keeps the reports agents write on your machine.
Fork builds never send them, also when you approve one; `t3 feedback list` shows what was saved.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project and thread titles, model names, and turn status to the T3 Connect relay for [mobile notifications and live activities](./mobile-notifications.md). This is not telemetry, and the telemetry level does not change it. Turn it off on the host if you don't want it.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run.

Open **Settings → Maintenance → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`T3CODE_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
