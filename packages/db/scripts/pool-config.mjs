/**
 * Connection settings for the scripts in this directory. A plain DATABASE_URL
 * needs no build; reading a managed password uses the built package, which
 * the worker image always has.
 */
export async function scriptPoolConfig() {
  if (!process.env.DATABASE_PASSWORD_SECRET_ARN) {
    return { connectionString: process.env.DATABASE_URL }
  }
  const { databasePoolConfig } = await import("../dist/db/src/connection.js")
  return databasePoolConfig()
}
