# timemachineent.com

Time Machine Entertainment website, hosted on Netlify.

- `public/` is the website. Netlify publishes this folder.
- `public/songbook.html` holds the Live Band Karaoke song list (`var DATA = [...]`).
- `src/signup.template.html` is the Live Band Karaoke sign-up page. On each deploy, `scripts/build-signup.mjs` fills it with the songbook's song list and writes `public/signup.html` (live at /signup).
- `netlify/functions/lbk.mjs` is the sign-up's server piece: guest sign-ups, host logins (personal PINs) and the nightly line, stored in Netlify Blobs.
- `public/portal/` is the wedding client portal (live at /portal). Couples log in with last name + PIN to see their event, balance, Square pay link, documents, song requests and wedding worksheet. `public/portal/songs.json` is the song-request list: [artist, song, genre code, decade].
- `netlify/functions/portal.mjs` is the portal's server piece. It reads and writes the couple's Zoho CRM Deal (needs ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN, ZOHO_API_URL and PORTAL_SECRET set in Netlify).
- `src/trl.template.html` is the Total Request Live song-request page (live at /trl). On each deploy it's filled with the Time Machine song list from `public/portal/songs.json` and written to `public/trl.html`. Guests scan an event's QR code and request songs into a first-come, first-served queue; the band logs in with the karaoke host names and PINs; Shonna sets up events and checks which songs guests can request.
- `netlify/functions/trl.mjs` is the request page's server piece (events, request queues and the song on/off list, stored in Netlify Blobs).
