# HocusFocus

Gratis hulpmiddel voor rust en focus in de digitale les, gemaakt voor gebruik in de eigen klas. Draait op het adres `hocusfocus.corrigo.school`, maar staat technisch los van Corrigo: eigen Supabase-organisatie, eigen Cloudflare-account (persoonlijk), geen gedeelde code of data.

## Werkafspraken
- Alle tekst in de app is Nederlands, in gewone taal, in de stijl van Apple's Human Interface Guidelines: systeemlettertype (Inter als terugval), systeemkleuren, gegroepeerde lijsten, sheets, licht en donker. Geen "AI-slop" zoals modieuze lettertypen, harde blokschaduwen of emoji's als iconen.
- Privacy (AVG) gaat voor: geen externe scripts of lettertypen, alleen voornamen van leerlingen, leerlingen worden na 12 uur gewist. Lokalen zonder account gaan na 120 dagen zonder gebruik weg, lokalen in een account na 400 dagen. Van docenten met een account bewaart Supabase Auth alleen naam en e-mailadres. "Verwijder account" wist alles.
- Openbare repository: zet er nooit geheimen, namen van leerlingen of collega's, scholen of e-mailadressen in. Ook niet in commits.
- Elke databasewijziging is een nieuwe migratie in `supabase/migrations/`, die veilig twee keer kan draaien (`if not exists`, `create or replace`).
- Tabellen hebben RLS aan zonder policies. Alles loopt via `kf_*`-functies (`security definer`, `search_path = ''`). Docentacties controleren het docenttoken (alleen de sha256-hash wordt opgeslagen) of, voor een ingelogde docent, `rooms.owner_id = auth.uid()` (`kf_check_teacher`).
- Leerlingnamen lopen door `kf_clean_name` (migratie 007): scheldwoorden (ook in leetspeak), "juf", "docent" en nepnamen worden geweigerd. Er blijft alleen de voornaam over, met de eerste letter van de achternaam erachter ("Anna de Vries" wordt "Anna V."). Dezelfde naam twee keer tegelijk in een les mag niet. Nieuwe woorden komen in een nieuwe migratie, in de lijsten `bad_prefix`, `bad_word` en `bad_full`. Controleer daarna dat echte namen als Kutlu, Lulu, Dick en Pistorius nog door komen.

## Mappen
- `site/`: statische site zonder build.
  - `index.html` en `student.js`: leerling.
  - `docent.html` en `docent.js`: docent.
  - `bord.html` en `bord.js`: bordpagina, alleen lezen via een bordsleutel.
  - `ppt/`: PowerPoint-invoegtoepassing (proef).
  - `extensie.html`: uitleg over de extensie.
  - `_headers`: CSP en de andere beveiligingsregels. Cloudflare voegt alle regels samen die op een pad passen. Zet dezelfde kop dus nooit in twee regels die op hetzelfde pad passen.
  - `404.html`: zonder dit bestand geeft Cloudflare op elk onbekend adres de leerlingpagina.
  - Cloudflare stuurt `/docent.html` door naar `/docent` (zonder `.html`). Code die het adres van de pagina gebruikt, moet met en zonder `.html` werken.
  - `vendor/`: Inter en de QR-bibliotheek, zelf gehost.
  - `config.js`: Supabase-adres en publishable key. Die mag openbaar zijn.
  - `auth.js`: inloggen met Microsoft (`azure`) of Google via Supabase Auth, met PKCE en zonder bibliotheek. `api.js` stuurt het toegangstoken mee als de docent is ingelogd.
  - `pakketten.js`: de pakketten bij "Altijd toegestaan" (Classroom, Microsoft 365, Magister, uitgevers en meer). Een adres geldt ook voor alles eronder. Zet er alleen domeinen in die je hebt gecontroleerd.
- `extensie/`: Chrome/Edge-extensie (Manifest V3). Vergrendelt de browser als de docent dat aanzet. Vanaf 1.2.0 opent hij ook de focus-website bij de leerling. Bij focus met "alleen deze website" mag alleen die website, plus de websites bij "Altijd toegestaan". Voor productie moeten `http://localhost:8787` uit `manifest.json` en de `SITES` in `background.js` weg.
- `supabase/migrations/`: 001 tot en met 007.
- `tests/`: Playwright-tests in Python en een nep-PostgREST (`server.mjs`) tegen een lokale Postgres. `server.mjs` bootst ook Supabase Auth na: inloggen geeft meteen een vaste testdocent (`azure` en `google` zijn twee verschillende).
  - Linux: `./pg-up.sh`, dan `npm i && node server.mjs ../site`, dan `python3 e2e3.py` enzovoort.
  - Windows (zonder psql en zonder Docker): in `tests/` eerst `npm i`. Dan `node pg-up.mjs --fresh` (ingebouwde Postgres op poort 5544, draait alle migraties en 002 en later nog een keer). Dan `PGHOST=localhost PGPASSWORD=postgres node server.mjs ../site`. Dan de tests met `PGHOST=localhost PGPASSWORD=postgres HF_CHANNEL=msedge python -I e2e3.py`. De Chromium van Playwright mag op Windows geen extensies laden, daarom `HF_CHANNEL=msedge`.
  - `sql.mjs`: één SQL-opdracht op de testdatabase, voor tests als er geen psql is.
  - `e2e3`: klasgereedschap.
  - `e2e4`: focus, melding en kopiëren.
  - `e2e5`: twee tabbladen, verlaten, bordvolgorde en nieuwe les.
  - `e2e_ppt`: PowerPoint-blok.
  - `e2e_ext` en `e2e_ext2`: extensie.
  - `csp_check`: beveiligingsregels.
  - `e2e7`: inloggen, lokalen in je account, nette namen, altijd toegestaan, focus met de extensie.

## Live
- Site: https://hocusfocus.corrigo.school (Cloudflare Pages-project `hocusfocus`, ook op `hocusfocus.pages.dev`, gratis).
  - Elke push naar `main` rolt automatisch uit (map `site/`, geen build).
  - DNS: CNAME `hocusfocus` → `hocusfocus.pages.dev` in Vercel DNS (`corrigo.school` staat bij Vercel).
  - Het oude adres https://hocusfocus-klas.netlify.app stuurt alles door (301, met pad en query). Daar staat alleen nog een `_redirects`. De Netlify-site kan weg zodra er geen oude links meer in omloop zijn.
- Database: Supabase-project `ecgbocptsqldbskpsqrw` (Frankfurt, gratis plan, organisatie los van Corrigo).
  - De Supabase-koppeling van claude.ai heeft geen toegang tot deze organisatie. Migraties lopen via de Supabase CLI of de Management API (`POST /v1/projects/ecgbocptsqldbskpsqrw/database/query`) met het CLI-token.
- Code: https://github.com/coensluijter01-pixel/hocusfocus.
- Sinds 17 december staat **versie 6** live:
  - migraties 001 tot en met 006 (er zijn 45 `kf_`-functies: `select count(*) from pg_proc where proname like 'kf_%'`);
  - de site met de leerlinglink en het toestaan van tegengehouden websites.
- Extensie 1.1.0 (ontgrendelt na de les, neemt een nieuw lokaal over, meldt tegengehouden hosts) is klaar maar nog niet gepubliceerd. De database ondersteunt 1.0.0 en 1.1.0 allebei.

## Volgende stappen (fase 1, zie de routekaart in het claude.ai-project "HocusFocus")
1. GitHub Actions:
   - de tests draaien bij elke push;
   - een geplande actie die elke drie dagen `kf_ping` aanroept, zodat het gratis Supabase-project niet pauzeert.
2. Docenten laten inloggen met Microsoft en Google via Supabase Auth, met de docentlinks als overgang. Entree volgt in fase 2.
3. De extensie publiceren in Edge Add-ons en de Chrome Web Store (niet vermeld).
