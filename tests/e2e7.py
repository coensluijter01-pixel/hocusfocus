# Versie 7: docentaccount, nette namen, altijd toegestaan en focus met de extensie.
# Draait tegen server.mjs (met nagebootste Supabase Auth). Extensie: HF_CHANNEL=msedge op Windows.
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
(ROOT / 'tests' / 'shots').mkdir(exist_ok=True)
import asyncio, tempfile, os, json, shutil, subprocess
from playwright.async_api import async_playwright
B='http://localhost:8787'; EXT=str(ROOT / 'extensie'); S=str(ROOT / 'tests' / 'shots') + '/v7_'

def sql(q):
    cmd = ['psql','-h','/tmp','-p','5544','-U','postgres','-tAc',q] if shutil.which('psql') else ['node', str(ROOT / 'tests' / 'sql.mjs'), q]
    return subprocess.run(cmd,capture_output=True,text=True,encoding='utf-8').stdout.strip()

fails = []
def check(label, ok, extra=""):
    print(('OK   ' if ok else 'FOUT ') + label + (f'  [{extra}]' if extra else ''))
    if not ok: fails.append(label)

async def rooms_listed(pg, section):
    return [x.strip() for x in await pg.locator(f'#{section} .room-row .grow').all_text_contents()]

async def main():
    async with async_playwright() as p:
        br = await p.chromium.launch()
        errs = []
        def watch(pg, who):
            pg.on('pageerror', lambda e: errs.append(f'{who} {e}'))
            pg.on('console', lambda m: errs.append(f'{who} {m.text}') if m.type == 'error' and 'interest-cohort' not in m.text and 'status of 4' not in m.text else None)

        # ---------- 1. docentaccount ----------
        # de nagebootste docenten van server.mjs: schoon beginnen (hun lokalen gaan mee)
        sql("delete from auth.users where id in ('00000000-0000-4000-8000-00000000a2a2', '00000000-0000-4000-8000-00000000c0c0')")
        c1 = await br.new_context(viewport={'width': 1280, 'height': 860}); t1 = await c1.new_page(); watch(t1, 'docent1')
        answers = []
        t1.on('dialog', lambda d: asyncio.ensure_future(d.accept(answers.pop(0)) if d.type == 'prompt' and answers else d.accept()))
        await t1.goto(B + '/docent.html'); await t1.wait_for_selector('#start:not([hidden])')
        await t1.wait_for_selector('[data-login="azure"]')
        check('inlogknoppen Microsoft en Google', await t1.locator('[data-login]').count() == 2)
        await t1.fill('#new-room-name', 'Zonder account'); await t1.click('text=Maak lokaal'); await t1.wait_for_selector('.mode-row')
        await t1.click('#to-rooms'); await t1.wait_for_selector('#start:not([hidden])')
        await t1.click('[data-login="azure"]')
        await t1.wait_for_selector('#account .who')
        check('ingelogd, naam zichtbaar', 'Test Microsoft' in await t1.text_content('#account'))
        check('url weer schoon na inloggen', 'code=' not in t1.url, t1.url)
        check('lokaal staat onder "Alleen op deze computer"', await rooms_listed(t1, 'local-rooms') == ['Zonder account'])
        await t1.screenshot(path=S + '1_ingelogd.png')
        await t1.click('[data-claim]'); await t1.wait_for_selector('#local-section[hidden]', state='attached')
        check('na "Zet in account" bij Mijn lokalen', await rooms_listed(t1, 'rooms') == ['Zonder account'], str(await rooms_listed(t1, 'rooms')))
        await t1.fill('#new-room-name', 'Met account'); await t1.click('text=Maak lokaal'); await t1.wait_for_selector('.mode-row')
        await t1.click('#to-rooms'); await t1.wait_for_selector('#start:not([hidden])')
        check('nieuw lokaal meteen in account', sorted(await rooms_listed(t1, 'rooms')) == ['Met account', 'Zonder account'], str(await rooms_listed(t1, 'rooms')))

        # andere computer, zelfde account
        c2 = await br.new_context(viewport={'width': 1280, 'height': 860}); t2 = await c2.new_page(); watch(t2, 'docent2')
        t2.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await t2.goto(B + '/docent.html'); await t2.wait_for_selector('[data-login="azure"]'); await t2.click('[data-login="azure"]')
        await t2.wait_for_selector('#account .who')
        check('andere computer ziet beide lokalen', sorted(await rooms_listed(t2, 'rooms')) == ['Met account', 'Zonder account'], str(await rooms_listed(t2, 'rooms')))
        await t2.click('#rooms .room-row:has-text("Met account")'); await t2.wait_for_selector('.mode-row .pick')
        check('lokaal opent zonder docentlink', (await t2.input_value('#room-name')) == 'Met account')
        await c2.grant_permissions(['clipboard-read', 'clipboard-write'])
        await t2.click('#more'); await t2.click('#copy-teacher'); await asyncio.sleep(.5)
        link = await t2.evaluate('navigator.clipboard.readText()')
        check('nieuwe docentlink gemaakt', '#r=' in link and 't=' in link, link[:60])
        # uitloggen: lokalen uit het account weg, het lokaal met docentlink blijft op deze computer
        await t2.click('#to-rooms'); await t2.wait_for_selector('#sign-out'); await t2.click('#sign-out'); await t2.wait_for_selector('[data-login="azure"]')
        check('na uitloggen alleen lokaal met docentlink', await rooms_listed(t2, 'rooms') == ['Met account'])

        # ander account ziet niets
        c3 = await br.new_context(); t3 = await c3.new_page(); watch(t3, 'docent3')
        await t3.goto(B + '/docent.html'); await t3.wait_for_selector('[data-login="google"]'); await t3.click('[data-login="google"]')
        await t3.wait_for_selector('#account .who')
        check('Google-account ziet geen lokalen van een ander', await rooms_listed(t3, 'rooms') == [])

        # ---------- 2. namen ----------
        await t1.click('#rooms .room-row:has-text("Met account")'); await t1.wait_for_selector('.mode-row .pick')
        code = (await t1.text_content('#code')).strip()
        async def join(name, ctx=None):
            ctx = ctx or await br.new_context(); pg = await ctx.new_page(); watch(pg, name)
            await pg.goto(B + '/?code=' + code); await pg.fill('#name', name); await pg.click('#join-btn')
            await asyncio.sleep(1.2)
            return pg
        bad = await join('k4nk3r')
        check('scheldnaam geweigerd', 'eigen voornaam' in await bad.text_content('#join-error'), await bad.text_content('#join-error'))
        anna = await join('anna de vries'); await anna.wait_for_selector('#lesson:not([hidden])')
        check('naam netjes: Anna V.', (await anna.text_content('#me')).strip() == 'Anna V.')
        dup = await join('Anna V.')
        check('zelfde naam tegelijk geweigerd', 'achternaam' in await dup.text_content('#join-error'))
        await t1.wait_for_selector('.desk button.name:has-text("Anna V.")')
        answers.append('Anouk')
        await t1.click('.desk button.name:has-text("Anna V.")')
        await t1.wait_for_selector('.desk button.name:has-text("Anouk")', timeout=8000)
        for _ in range(20):                       # wait_for_function mag niet door de strenge CSP
            if (await anna.text_content('#me')).strip() == 'Anouk': break
            await asyncio.sleep(.5)
        check('docent hernoemt, leerling ziet het', (await anna.text_content('#me')).strip() == 'Anouk')

        # ---------- 3. altijd toegestaan ----------
        await t1.click('#tool-hosts'); await t1.wait_for_selector('#hosts-dlg[open]')
        await t1.click('label:has([data-pack="magister"]) .switch'); await asyncio.sleep(.8)
        await t1.click('label:has([data-pack="classroom"]) .switch'); await asyncio.sleep(.8)
        await t1.fill('#hosts-input', 'https://www.Voorbeeld.nl/pad'); await t1.press('#hosts-input', 'Enter'); await asyncio.sleep(.8)
        hosts = json.loads(sql(f"select to_json(extra_hosts) from rooms where code = '{code}'"))
        check('pakketten en eigen website opgeslagen', 'magister.net' in hosts and 'docs.google.com' in hosts and 'voorbeeld.nl' in hosts, ', '.join(hosts))
        check('eigen website in de lijst', await t1.locator('#hosts-list .cell:has-text("voorbeeld.nl")').count() == 1)
        await t1.screenshot(path=S + '2_altijd_toegestaan.png')
        await t1.click('label:has([data-pack="classroom"]) .switch'); await asyncio.sleep(.8)
        hosts = json.loads(sql(f"select to_json(extra_hosts) from rooms where code = '{code}'"))
        check('pakket uit, rest blijft', 'docs.google.com' not in hosts and 'magister.net' in hosts and 'voorbeeld.nl' in hosts, ', '.join(hosts))
        await t1.click('#hosts-dlg [data-close]')
        check('teller in zijbalk', (await t1.text_content('#tool-hosts-detail')).strip() == str(len(hosts)))

        # ---------- 4. focus met de extensie ----------
        await t1.click('#add-mode'); await t1.fill('#m-name', 'Methode'); await t1.locator('.link-row .t').first.fill('Org')
        await t1.locator('.link-row .u').first.fill('example.org'); await t1.click('#m-save')
        await t1.wait_for_selector('.pick:has-text("Methode")'); await t1.click('.pick:has-text("Methode")')
        ch = os.environ.get('HF_CHANNEL', 'chromium')
        sc = await p.chromium.launch_persistent_context(tempfile.mkdtemp(), channel=ch, headless=True,
            args=[f'--disable-extensions-except={EXT}', f'--load-extension={EXT}'], viewport={'width': 1180, 'height': 800})
        sp = sc.pages[0] if sc.pages else await sc.new_page(); watch(sp, 'sam')
        await sp.goto(B + '/?code=' + code); await sp.fill('#name', 'Sam'); await sp.click('#join-btn'); await sp.wait_for_selector('#lesson:not([hidden])')
        await t1.click('label:has(#lock-toggle) .switch'); await asyncio.sleep(4)
        # focus met "alleen deze website"
        await t1.click('#tool-focus'); await t1.wait_for_selector('#focus-dlg[open]')
        await t1.click('label:has(#focus-strict) .switch'); await t1.fill('#focus-url', 'example.com'); await t1.fill('#focus-title', 'Voorbeeld')
        await t1.click('#focus-form button[type=submit]')
        opened = None
        for _ in range(40):
            urls = [pg.url for pg in sc.pages]
            if any(u.startswith('https://example.com') for u in urls): opened = urls; break
            await asyncio.sleep(.5)
        check('extensie opent de focus-website vanzelf', bool(opened), str(opened))
        await t1.wait_for_selector('.focus-now:has-text("1 van")', timeout=10000)
        txt = await t1.text_content('.focus-now')
        check('docent ziet dat hij geopend is, en "alleen deze website"', '1 van' in txt and 'alleen deze website' in txt, ' '.join(txt.split()))
        async def visit(url):
            pg = await sc.new_page()
            try: await pg.goto(url, timeout=8000)
            except Exception: pass
            await asyncio.sleep(1.5)
            u = pg.url; await pg.close(); return u
        u = await visit('https://example.org/')
        check('website van de lesstand geblokkeerd tijdens strenge focus', 'blocked.html' in u, u)
        u = await visit('https://magister.net/')
        check('altijd toegestane website mag wel', 'blocked.html' not in u, u)
        await t1.click('[data-focus="stop"]'); await asyncio.sleep(4)
        u = await visit('https://example.org/')
        check('na focus mag de lesstand weer', 'blocked.html' not in u, u)
        await sc.close()

        check('geen fouten in de pagina\'s', not errs, '; '.join(errs)[:300])
        await br.close()
    print('\nKLAAR:', 'alles goed' if not fails else f'{len(fails)} fout(en): ' + ', '.join(fails))

asyncio.run(main())
