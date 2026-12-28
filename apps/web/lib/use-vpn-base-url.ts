"use client"

import * as React from "react"

import { getClientVpnBaseUrl } from "@/lib/product-name"

const subscribe = () => () => {}
const onServer = () => "https://<vpn-hostname>"

/** The Hub address on pages that also render on the server, which lacks it. */
export function useVpnBaseUrl() {
  return React.useSyncExternalStore(
    subscribe,
    () => getClientVpnBaseUrl(),
    onServer
  )
}
