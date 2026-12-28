# Project page

The static page for keyonloan.com. It is plain HTML and CSS with no build step
and no scripts. The files that get served are in `public/`.

## Preview

```bash
python3 -m http.server --directory site/public 8080
```

Then open `http://localhost:8080`.

## Hosting

Cloudflare serves the page as a Worker that holds only static files.
`wrangler.jsonc` names the Worker and points it at `public/`. In the Cloudflare
dashboard, connect the repository to a Worker named `keyonloan`, leave the
build command empty and set the path to `site`. The default deploy command,
`npx wrangler deploy`, then publishes the folder on every push to `main`.

`public/_headers` sets the security headers and `public/404.html` is shown for
addresses that do not exist.

Any other static host can serve `public/` as it is.
