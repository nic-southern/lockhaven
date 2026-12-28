import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import path from "node:path"
import test from "node:test"

const root = path.join(import.meta.dirname, "..")

test("the signer loads in production without the Console's secrets", () => {
  const { stderr, status } = spawnSync(
    path.join(root, "node_modules/.bin/tsx"),
    ["src/ssh-signer.ts"],
    {
      cwd: root,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://signer@127.0.0.1:1/none",
        SSH_SIGNER_TOKEN: "token",
      },
    }
  )
  // Its own first check for the key is reached, so every import worked.
  assert.match(stderr, /SSH_CA_KMS_KEY_ID is required/)
  assert.equal(status, 1)
})
