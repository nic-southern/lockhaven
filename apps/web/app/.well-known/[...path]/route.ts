import { auth } from "@/auth"

export const dynamic = "force-dynamic"

/** Discovery documents that apps read before asking to connect. */
export function GET(request: Request) {
  return auth.handler(request)
}
