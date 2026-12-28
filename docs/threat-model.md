# Threat Model

- Better Auth protects the admin UI, and the app still enforces authorization.
- Client devices only receive a `/32` and cannot route general traffic through
  the VPN.
- Client-to-client traffic is denied by default. Admin VPN profiles may opt in
  to same-user access so that user's other admin tunnels can reach that profile.
- A timed session opens one port on a device to one of a person's own tunnels,
  with a reason and an end time. The hub closes it on time by itself, along
  with anything still connected through it. Admin VPN profiles set to require
  sessions reach devices only this way.
- A connected app such as Claude acts as the person who allowed it, can only
  find devices and manage timed sessions, and is checked against that person's
  account on every request. See [Connected apps](connected-apps.md).
- Browser sessions run under a gateway login that belongs to one Console user
  and can open only the connections that user launched. Stored credentials and
  access are removed when the session ends.
- Hub firewall rules are replaced in one transaction. If new rules fail to
  load, the previous rules stay in force.
- On the hub, only the worker's service checks and the session gateway reach
  devices. The host firewall drops tunnel traffic from every other container.
- Raw VNC/RDP/SSH are not exposed publicly.
- Secrets, tunnel credentials, Terraform state, and private keys stay out of
  git.
