# Sign-out in every App

When a user signs out in one App, on rauthy's account page, or when an admin ends their sessions, rauthy sends a logout
token to each client of that session, and funcd's edge ends the session there too (funcd
[ADR-0377](https://github.com/pyvvo/funcd/blob/main/docs/adr/0377-the-edge-ends-a-session-the-provider-signs-out.md)).
The next page load of every App goes through rauthy again.

## What it needs

- funcd v0.58.0 or later, and this add-on's rauthy image, which lets a client that funcd registers name the edge's
  `/.auth/backchannel-logout` path; upstream rauthy refuses that address on every dynamically registered client.
- On containerd, `server.network.egress: true`: rauthy reaches the edge on the workers' bridge only then. Without it,
  and under `funcdctl dev`, funcd registers no logout address, and a session lasts until its ID token expires, 30
  minutes by default.

funcd sends the address with each client it registers, and sends it again after a start when its port changes. To
check it, read the client in rauthy's admin UI: its back-channel logout URI is
`http://<bridge address>:<port>/.auth/backchannel-logout`.

## Keep sign-outs across a restart

The edge keeps the sessions it signed out in memory for 24 hours. To keep them across a restart of funcd, apply
[the revocations Function and its KV store](../examples/revocations.yaml) in the OIDCProvider's namespace, and name the
Function in the OIDCProvider:

```yaml
spec:
  revocationsFunction: rauthy-revocations
```

The edge then sends the Function each sign-out, and reads them back after a start before it serves a session of the
provider; while the Function fails, those sessions get 503. The Function keeps each record in the KV store until it
expires, under `sid:<session>` or `sub:<user>`. The records outlive a restart only where funcd keeps KV data on disk,
with `kvstore.engine: badger` in its config: the default engine keeps it in memory.
