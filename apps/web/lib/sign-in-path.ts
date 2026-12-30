/** Where to go after signing in. Only pages of this Console are allowed. */
export function safeNextPath(value: string | null) {
  if (!value?.startsWith("/")) return "/"
  try {
    // Resolved the way a browser would, so "//host" and "/\host" are caught.
    const base = "https://console.invalid"
    const url = new URL(value, base)
    return url.origin === base ? url.pathname + url.search + url.hash : "/"
  } catch {
    return "/"
  }
}

/**
 * The sign-in page that leads back to `pathname`. The query has to come along:
 * the desktop and phone apps put their return address in it.
 */
export function signInPath(pathname: string, search = "") {
  const path = pathname + search
  return path === "/" ? "/sign-in" : `/sign-in?next=${encodeURIComponent(path)}`
}
