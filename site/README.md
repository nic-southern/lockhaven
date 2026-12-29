# Project page

The static page for keyonloan.com. It is plain HTML and CSS with no build step
and no scripts of its own.

## Preview

```bash
python3 -m http.server --directory site 8080
```

Then open `http://localhost:8080`. To preview with the security headers
applied, run `npx wrangler dev` in this folder.

## Hosting

Cloudflare serves the page as a Worker that holds only static files.
`wrangler.jsonc` names the Worker `keyonloan` and serves this folder, and
`.assetsignore` lists the files that are not published. In the Cloudflare
dashboard, connect the repository to a Worker named `keyonloan`, leave the
build command empty and set the path to `site`. The default deploy command,
`npx wrangler deploy`, then publishes the folder on every push to `main`.

`_headers` sets the security headers and `404.html` is shown for addresses
that do not exist.

Cloudflare Web Analytics is switched on for the site, so Cloudflare adds its
analytics script to each page as it serves it. The content security policy in
`_headers` allows that one script and the report it sends back. If Web
Analytics is switched off, remove `script-src` and `connect-src` from the
policy again.

## Fonts

The page uses Bricolage Grotesque, Geist and Geist Mono, served from `fonts/`.
All three are under the SIL Open Font License, and each license file sits next
to its font.
