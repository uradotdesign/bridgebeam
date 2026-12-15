# Bridgebeam

English and German versions of [bridgebeam.design](https://bridgebeam.design/), built with Hugo 0.172.3 and Node.js 24.

```sh
npm ci
npm run dev
```

Open [localhost:1313](http://localhost:1313/). Edit pages and plans in `content/{en,de}/`, interface text in `i18n/`, FAQs, pricing, payment links and company details in `data/`, templates in `layouts/` and styles in `assets/main.css`.

Run `npx playwright install chromium` once, then `npm test` to build and check the site. `npm run build` writes the production site to `public/`. Fonts and images are local. Only production builds load analytics from `stats.ura.design`.

Pull requests run checks. On `main`, GitHub Actions publishes the tested build to GitHub Pages. Set the Pages source to **GitHub Actions** and keep the custom domain **bridgebeam.design**.
