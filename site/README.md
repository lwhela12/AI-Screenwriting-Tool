# Pica website

GitHub Pages serves the checked-in `docs/` directory from `main`. The home page opens on a writing desk. On phones, swipe or use the arrows to explore it. The cards, typewriter, and manuscript open the click-through tour at the corresponding step. The existing beta guide is at `quick-start.html`. Keep links relative so previews also work under the repository path.

From the repository root, install the client dependencies with `npm --prefix client ci` and run `npm run site:dev`. The preview starts on port 4173. The site has no runtime dependency on the app, AI service, or remote fonts.

Edit the markup and styles in `docs/index.html` and `docs/site.css`. Edit interactions in `site/site.ts`, run `npm run site:build`, and include the generated `docs/site.js` with the change. Run `npm --prefix client test -- test/site.test.ts` to check the tour and privacy link.

Use only fictional projects for product captures. The four 2500 × 1550 workspace images show the Pica web editor at 2×. The last view shows pages 1 and 2 after the title page of the actual PDF export. The accompanying Fountain file includes the scene synopses. The Writers’ Room exchange is illustrative.

The coastal illustrations were made for this site. The optional sound loop, Tideline, combines synthesized chords with filtered surf noise. Font licenses are in `docs/fonts/`.

The invitation link opens a prefilled email to the public studio inbox. The site does not enroll visitors or change access to the hosted AI service.
