import "dotenv/config"

import { drizzle } from "drizzle-orm/node-postgres"
import { Pool } from "pg"

import { databasePoolConfig } from "./connection"

export const pool = new Pool({
  ...databasePoolConfig(),
  max: Number(process.env.PGPOOL_SIZE ?? 10),
})

export const db = drizzle(pool)
