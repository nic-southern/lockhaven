import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

import { WORKER_HEARTBEAT_KEY } from "@nms/shared"

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..")
const guardScript = join(repoRoot, "scripts/tunnel-guard.sh")

const PEERS = "keyA=\t10.80.30.1/32\nkeyB=\t10.80.30.2/32 192.168.5.0/24\n"

/** A pretend hub: files stand in for the kernel, Redis and the webhook. */
function hub() {
  const root = mkdtempSync(join(tmpdir(), "lockhaven-guard-"))
  const bin = join(root, "bin")
  mkdirSync(bin)
  mkdirSync(join(root, "net/wg0"), { recursive: true })
  const path = (name: string) => join(root, name)
  const stub = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, {
      mode: 0o755,
    })

  stub(
    "wg",
    `case "$1 $3" in
"show allowed-ips") [ -f ${root}/iface-down ] && exit 1; cat ${root}/peers ;;
"show latest-handshakes") while IFS=$'\\t' read -r k _; do printf '%s\\t%s\\n' "$k" "$(cat ${root}/handshake)"; done < ${root}/peers ;;
"set peer") printf '%s\\t%s\\n' "$4" "\${6//,/ }" >> ${root}/peers ;;
esac`
  )
  stub(
    "nft",
    `[ "$1" = -s ] && shift
case "$1" in
list) cat "${root}/$3-$4" 2>/dev/null ;;
-f) name="$(awk '{print $2"-"$3; exit}' "$2")"; cp "$2" "${root}/$name" ;;
esac`
  )
  stub("iptables", `echo "$@" >> ${root}/iptables-calls; exit 1`)
  stub(
    "docker",
    `case "$1" in
ps) echo redis-id ;;
exec) [ "$5" = hget ] && [ "$6" = "${WORKER_HEARTBEAT_KEY}" ] && cat ${root}/heartbeat ;;
esac`
  )
  stub(
    "curl",
    `[ -f ${root}/webhook-down ] && exit 22
cat > ${root}/curl-config
jq -r .content ${root}/run/alert.json >> ${root}/sent`
  )

  stub("systemctl", `[ -f ${root}/backups-on ]`)

  writeFileSync(
    path(".env.deploy"),
    "LOCKHAVEN_ALERT_WEBHOOK_URL=https://hooks.example.com/x\n"
  )
  writeFileSync(path("sent"), "")

  const api = {
    path,
    boot(index: number) {
      writeFileSync(path("net/wg0/ifindex"), `${index}\n`)
      writeFileSync(path("peers"), "")
      rmSync(path("inet-lockhaven_filter"), { force: true })
      rmSync(path("run"), { recursive: true, force: true })
    },
    workerApplies(peers = PEERS) {
      writeFileSync(path("peers"), peers)
      writeFileSync(
        path("inet-lockhaven_filter"),
        "table inet lockhaven_filter {\n}\n"
      )
      api.heartbeat(0)
      api.handshake(5)
    },
    heartbeat(ageSeconds: number) {
      writeFileSync(
        path("heartbeat"),
        JSON.stringify({
          lastCompletedAt: new Date(
            Date.now() - ageSeconds * 1000
          ).toISOString(),
        })
      )
    },
    handshake(ageSeconds: number) {
      writeFileSync(
        path("handshake"),
        String(Math.floor(Date.now() / 1000) - ageSeconds)
      )
    },
    run(env: Record<string, string> = {}) {
      const result = spawnSync("bash", [guardScript], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          LOCKHAVEN_ROOT: root,
          LOCKHAVEN_GUARD_STATE_DIR: path("state"),
          LOCKHAVEN_GUARD_RUN_DIR: path("run"),
          LOCKHAVEN_SYS_NET: path("net"),
          LOCKHAVEN_BACKUP_MARKER: path("last-backup"),
          LOCKHAVEN_GUARD_ALERT_AFTER: "0",
          ...env,
        },
      })
      assert.equal(result.status, 0, result.stderr)
      return result.stdout
    },
    peers: () => readFileSync(path("peers"), "utf8"),
    sent: () => readFileSync(path("sent"), "utf8").split("\n").filter(Boolean),
  }
  return api
}

test("a reboot without a working worker restores peers and firewall", () => {
  const h = hub()
  h.boot(3)
  h.workerApplies()
  h.run()
  assert.deepEqual(h.sent(), [])

  h.boot(4)
  h.heartbeat(3600)
  h.run()
  assert.equal(h.peers(), PEERS)
  assert.ok(existsSync(h.path("inet-lockhaven_filter")))
  // Docker's forwarding rules belong to the host setup.
  assert.ok(!existsSync(h.path("iptables-calls")))
  assert.match(h.sent()[0]!, /not updated the tunnel for 60 minutes/)
})

test("saved firewall rules leave timed sessions out", () => {
  const h = hub()
  h.boot(3)
  h.workerApplies()
  writeFileSync(
    h.path("inet-lockhaven_filter"),
    `table inet lockhaven_filter {
\tset sessions {
\t\ttype ipv4_addr . ipv4_addr . inet_service
\t\tflags timeout
\t\telements = { 10.80.100.11 . 10.80.30.1 . 22 timeout 30m,
\t\t\t     10.80.100.11 . 10.80.30.2 . 22 timeout 30m }
\t}

\tchain input {
\t\ttcp dport { 80, 443 } accept
\t}
}
`
  )
  h.run()
  assert.equal(
    readFileSync(h.path("state/inet-lockhaven_filter.nft"), "utf8"),
    `table inet lockhaven_filter {
\tset sessions {
\t\ttype ipv4_addr . ipv4_addr . inet_service
\t\tflags timeout
\t}

\tchain input {
\t\ttcp dport { 80, 443 } accept
\t}
}
`
  )
})

test("removed peers stay removed while the tunnel is up", () => {
  const h = hub()
  h.boot(3)
  h.workerApplies()
  h.run()
  writeFileSync(h.path("peers"), "")
  h.run()
  assert.equal(h.peers(), "")
})

test("alerts once, then reports recovery", () => {
  const h = hub()
  h.boot(3)
  h.workerApplies()
  h.heartbeat(900)
  h.run()
  h.run()
  assert.equal(h.sent().length, 1)
  assert.match(h.sent()[0]!, /15 minutes/)

  h.heartbeat(5)
  h.run()
  h.run()
  assert.equal(h.sent().length, 2)
  assert.match(h.sent()[1]!, /working again, 2 devices/)
})

test("short problems stay quiet and failed sends are retried", () => {
  const h = hub()
  h.boot(3)
  h.workerApplies()
  h.handshake(3600)
  h.run({ LOCKHAVEN_GUARD_ALERT_AFTER: "180" })
  assert.deepEqual(h.sent(), [])

  writeFileSync(h.path("webhook-down"), "")
  h.run()
  assert.deepEqual(h.sent(), [])
  rmSync(h.path("webhook-down"))
  h.run()
  assert.match(h.sent()[0]!, /none of the 2 devices/)
})

test("a missing tunnel interface is reported", () => {
  const h = hub()
  h.boot(3)
  h.workerApplies()
  writeFileSync(h.path("iface-down"), "")
  h.run()
  assert.match(h.sent()[0]!, /interface is down/)
})

test("a backup that stops running is reported, unless backups are off", () => {
  const h = hub()
  h.boot(3)
  h.workerApplies()
  writeFileSync(h.path("last-backup"), "")
  const old = Date.now() / 1000 - 40 * 3600
  utimesSync(h.path("last-backup"), old, old)
  h.run()
  assert.deepEqual(h.sent(), [])

  writeFileSync(h.path("backups-on"), "")
  h.run()
  assert.match(h.sent()[0]!, /no backup has finished for 40 hours/)
})
