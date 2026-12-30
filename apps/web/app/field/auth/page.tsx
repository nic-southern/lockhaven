import { headers } from "next/headers"
import { redirect } from "next/navigation"

import { auth } from "@/auth"
import { isAllowedFieldRedirectUri } from "@/lib/field-auth"
import { signInPath } from "@/lib/sign-in-path"

import { ApproveSignIn } from "./approve-sign-in"

export default async function FieldAuthPage({
  searchParams,
}: {
  searchParams: Promise<{
    redirect_uri?: string
    state?: string
  }>
}) {
  const params = await searchParams
  const redirectUri = params.redirect_uri?.trim() ?? ""
  const state = params.state?.trim() || null

  if (!redirectUri || !isAllowedFieldRedirectUri(redirectUri)) {
    return (
      <main className="mx-auto flex min-h-svh max-w-md flex-col justify-center gap-3 px-6 py-12">
        <h1 className="text-2xl font-semibold tracking-tight">
          Cannot continue
        </h1>
        <p className="text-sm text-muted-foreground">
          Go back to the app and start the sign-in again from there.
        </p>
      </main>
    )
  }

  const requestHeaders = await headers()
  const session = await auth.api.getSession({
    headers: requestHeaders,
  })

  const returnPath = `/field/auth?redirect_uri=${encodeURIComponent(redirectUri)}${
    state ? `&state=${encodeURIComponent(state)}` : ""
  }`

  if (!session?.user?.id) {
    redirect(signInPath(returnPath))
  }

  return (
    <ApproveSignIn
      email={session.user.email}
      redirectUri={redirectUri}
      state={state}
    />
  )
}
