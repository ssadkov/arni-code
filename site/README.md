# code.arnion.ru

Coolify still builds this folder for `https://code.arnion.ru`.

Source of truth for the landing is `arni-backend/sites/`.
After changing tariffs, downloads, or copy there, rebuild and sync:

```bash
cd ../arni-backend/sites
npm run build
rm -rf ../arni-code/site/assets ../arni-code/site/contacts ../arni-code/site/team
cp -R dist/ru/* ../arni-code/site/
```

Keep `Dockerfile` and `default.conf` in this folder. They serve the static site and `/healthz`.

When Coolify is retargeted to `arni-backend` (`sites` → publish `dist/ru`), this mirror can be removed.
