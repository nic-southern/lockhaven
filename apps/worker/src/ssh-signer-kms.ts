import { createHash, createPublicKey } from "node:crypto"

import {
  GetPublicKeyCommand,
  KMSClient,
  SignCommand,
} from "@aws-sdk/client-kms"

import {
  describeSshAuthorityKey,
  type SshAuthorityHash,
  type SshCertificateAuthority,
} from "@nms/remote-access"

const signingAlgorithms = {
  sha256: "ECDSA_SHA_256",
  sha384: "ECDSA_SHA_384",
} as const satisfies Record<SshAuthorityHash, string>

/**
 * Authority whose private key never leaves AWS KMS. The key must be an
 * asymmetric ECC_NIST_P384 (or older ECC_NIST_P256) key with SIGN_VERIFY usage.
 */
export async function kmsSshCertificateAuthority(
  keyId: string
): Promise<SshCertificateAuthority> {
  const client = new KMSClient({
    region: keyId.startsWith("arn:") ? keyId.split(":")[3] : undefined,
    requestHandler: { connectionTimeout: 2_000, requestTimeout: 4_000 },
  })
  const { PublicKey } = await client.send(
    new GetPublicKeyCommand({ KeyId: keyId })
  )
  if (!PublicKey) throw new Error("The signing key has no public key")
  const { publicKey, hash } = describeSshAuthorityKey(
    createPublicKey({
      key: Buffer.from(PublicKey),
      format: "der",
      type: "spki",
    })
  )

  return {
    publicKey,
    async sign(data) {
      // A digest, because KMS limits how much it will hash itself.
      const { Signature } = await client.send(
        new SignCommand({
          KeyId: keyId,
          Message: createHash(hash).update(data).digest(),
          MessageType: "DIGEST",
          SigningAlgorithm: signingAlgorithms[hash],
        })
      )
      if (!Signature) throw new Error("The signing key returned no signature")
      return Buffer.from(Signature)
    },
  }
}
