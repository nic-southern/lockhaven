# Project page

The static page for keyonloan.com. It is plain HTML and CSS with no build step
and no scripts.

## Preview

```bash
python3 -m http.server --directory site 8080
```

Then open `http://localhost:8080`.

## Hosting

Any static host can serve this folder. On Cloudflare Pages, connect the
repository, leave the build command empty and set the build output directory
to `site`. The `_headers` file sets the security headers there.
