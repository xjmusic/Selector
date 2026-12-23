# XJ Selector website

The homepage and privacy policy Google requires before it verifies XJ Music's YouTube app, written to be served at the addresses the app and `PRIVACY.md` already use:

| File | Serve at |
|---|---|
| `index.html` (with `site.css` and `xj-symbol.png` beside it) | https://xjmusic.com/selector/ |
| `privacy.html` | https://xjmusic.com/privacy (its content is the `#selector` section; merge it into that page if xjmusic.com/privacy covers more than Selector) |

Before publishing:

- Replace every `[contact email]` (in `index.html` and `privacy.html`) with a real address someone reads.
- `privacy.html` links its stylesheet and logo relatively: put copies beside it, or point them at `/selector/`.
- In the Google Auth Platform's Branding page, the application home page is `https://xjmusic.com/selector/` and the privacy policy link is `https://xjmusic.com/privacy#selector`. Verify xjmusic.com in Google Search Console.
- When the app changes what it reads from a service, what it sends, or where it keeps it, update `privacy.html` (and `PRIVACY.md`) and the effective date first.
