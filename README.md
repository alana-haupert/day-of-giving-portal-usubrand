# A Day of Giving: Partner Portal (USU-branded)

USU-branded version of the Partner Portal, live at https://alana-haupert.github.io/day-of-giving-portal-usubrand/

It runs the same app as [day-of-giving-portal](https://github.com/alana-haupert/day-of-giving-portal) and uses the same Firebase project (`usu-day-of-giving-portal`), so both sites share sign-ins, checklists and progress.
Security rules live in that repo's `firestore.rules`; deploy them from there.

- `styles.css`: the portal's base styles (same as the original site)
- `usu.css`: the USU branding layer (header, home page, footer)
- `app.js`: the portal app; the home page and hero use the USU layout
