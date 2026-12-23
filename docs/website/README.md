# XJ Selector website

The homepage and privacy policy Google requires before it verifies XJ Music's YouTube app. Plain static files: upload the whole folder to the domain Outright Mental Inc owns and has verified in Google Search Console.

Before publishing:

- Replace every `[contact email]` (in `index.html` and `privacy.html`) with a real address someone reads.
- Serve both pages over HTTPS. The OAuth consent screen's "Application home page" is the folder's `index.html` URL and its "Application privacy policy link" is `privacy.html`; both must be on the same domain.
- When the app changes what it reads from a service or where it keeps it, update `privacy.html` and its effective date first.
