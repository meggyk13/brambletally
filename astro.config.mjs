import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Static output. The app is a single client-rendered page (src/pages/index.astro)
// that talks to the Cloudflare Worker in worker/. No adapter, no SSR.
export default defineConfig({
  site: 'https://brambletally.com',
  // Terms, Acceptable Use, and Privacy were merged into one page.
  redirects: {
    '/legal/terms': '/legal#terms',
    '/legal/acceptable-use': '/legal#acceptable-use',
    '/legal/privacy': '/legal#privacy',
  },
  integrations: [
    sitemap({
      // /app is the logged-in client app (already <meta name="robots" content="noindex">
      // in src/pages/app.astro) — keep it out of the sitemap too.
      filter: (page) => !page.includes('/app'),
    }),
  ],
});
