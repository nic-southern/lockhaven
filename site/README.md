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

## Pages

`index.html` is the home page and `aws/index.html` is the page about hosting on
AWS. The prices on the AWS page are AWS list prices for US East (N. Virginia)
from December 2026, worked out for the default sizes in
`infra/terraform-aws/variables.tf`. Check them again when a default changes.

## Screenshots

The pictures in `screens/` were taken on a test hub with made-up devices, sites
and people. Each one has a light and a dark version, and the page shows the one
that matches the visitor's setting. Take new ones the same way, so that no real device name, address or
customer site ends up on the page.

## Fonts

The page uses Bricolage Grotesque, Geist and Geist Mono, served from `fonts/`.
All three are under the SIL Open Font License, and each license file sits next
to its font.
