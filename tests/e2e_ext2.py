from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
(ROOT / 'tests' / 'shots').mkdir(exist_ok=True)
import asyncio, tempfile, subprocess, os  # HF_CHANNEL=msedge als Chromium niet mag starten (Windows)
from playwright.async_api import async_playwright
B='http://localhost:8787'; EXT=str(ROOT / 'extensie'); S=str(ROOT / 'tests' / 'shots') + '/ext2_'
import shutil
def sql(q):
    # psql als dat er is (Linux), anders sql.mjs (bijvoorbeeld Windows met pg-up.mjs)
    cmd = ['psql','-h','/tmp','-p','5544','-U','postgres','-tAc',q] if shutil.which('psql') else ['node', str(ROOT / 'tests' / 'sql.mjs'), q]
    return subprocess.run(cmd,capture_output=True,text=True,encoding='utf-8').stdout.strip()
async def visit(ctx, url):
    t=await ctx.new_page()
    try: await t.goto(url, timeout=6000)
    except Exception: pass
    await asyncio.sleep(1.2); u=t.url; await t.close()
    return 'GEBLOKKEERD' if 'blocked.html' in u else 'open'
async def make_room(tp, name, link_host):
    await tp.click('#to-rooms'); await tp.fill('#new-room-name',name); await tp.click('text=Maak lokaal'); await tp.wait_for_selector('.mode-row')
    await tp.click('#add-mode'); await tp.fill('#m-name','Methode'); await tp.locator('.link-row .t').first.fill('Methode'); await tp.locator('.link-row .u').first.fill(link_host); await tp.click('#m-save')
    await tp.wait_for_selector('.pick:has-text("Methode")'); await tp.click('.pick:has-text("Methode")')
    return (await tp.text_content('#code')).strip()
async def main():
    async with async_playwright() as p:
        br=await p.chromium.launch(); t=await br.new_context(bypass_csp=True, viewport={'width':1440,'height':900}); tp=await t.new_page()
        errs=[]; tp.on('pageerror', lambda e: errs.append('T '+str(e))); tp.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await tp.goto(B+'/docent.html'); await tp.fill('#new-room-name','Start'); await tp.click('text=Maak lokaal'); await tp.wait_for_selector('.mode-row')
        codeA=await make_room(tp,'Lokaal A','example.com')
        await tp.click('label:has(#lock-toggle) .switch')
        sc=await p.chromium.launch_persistent_context(tempfile.mkdtemp(), channel=os.environ.get('HF_CHANNEL', 'chromium'), headless=True, args=[f'--disable-extensions-except={EXT}', f'--load-extension={EXT}'])
        sw=sc.service_workers[0] if sc.service_workers else await sc.wait_for_event('serviceworker', timeout=10000)
        sp=sc.pages[0]; sp.on('pageerror', lambda e: errs.append('S '+str(e)))
        await sp.goto(B+'/?code='+codeA); await sp.fill('#name','Sanne'); await sp.click('#join-btn'); await sp.wait_for_selector('#locked:not([hidden])', timeout=8000)
        print('1. lokaal A vergrendeld, youtube:', await visit(sc,'https://www.youtube.com/'))
        # 4. geblokkeerde inlogsite -> docent ziet hem -> toestaan
        print('4. inlog.uitgever.nl voor toestaan:', await visit(sc,'https://inlog.uitgever.nl/login'))
        await sw.evaluate('ping()'); await tp.wait_for_selector('.host-row:has-text("inlog.uitgever.nl")', timeout=8000)
        await tp.screenshot(path=S+'1_tegengehouden.png')
        await tp.click('[data-host-allow="inlog.uitgever.nl"]'); await asyncio.sleep(1); await sw.evaluate('ping()'); await asyncio.sleep(1)
        print('   na Toestaan:', await visit(sc,'https://inlog.uitgever.nl/login'), '| youtube nog:', await visit(sc,'https://www.youtube.com/'))
        # 3. nieuw lokaal (B, niet vergrendeld) -> extensie neemt over
        codeB=await make_room(tp,'Lokaal B','desmos.com')
        await sp.goto(B+'/?code='+codeB); await sp.fill('#name','Sanne'); await sp.click('#join-btn'); await sp.wait_for_selector('.mode-title', timeout=8000); await asyncio.sleep(2.5)
        print('3. in lokaal B (niet vergrendeld), youtube:', await visit(sc,'https://www.youtube.com/'))
        await asyncio.sleep(1.5); print('   docent B ziet schildje:', await tp.locator('.desk:has-text("Sanne") .mark-shield:not(.off)').count())
        await tp.click('label:has(#lock-toggle) .switch'); await asyncio.sleep(3)
        print('   B vergrendeld, youtube:', await visit(sc,'https://www.youtube.com/'), '| example.com (van A):', await visit(sc,'https://example.com/'))
        # 2a. laptop dicht: server ziet leerling 11 min niet -> ontgrendeld
        # laptop dicht in de les, thuis weer open: de pagina draait niet, de laatste ping is oud
        for pg in sc.pages:
            if 'localhost:8787' in pg.url: await pg.goto('about:blank')
        await sw.evaluate("(async()=>{ await load(); mem.lastPing = 0; await save(); })()")
        sql("update students set last_seen = now() - interval '11 minutes' where name='Sanne'")
        await sw.evaluate('ping()'); await asyncio.sleep(1)
        print('2a. 11 min niet actief, youtube:', await visit(sc,'https://www.youtube.com/'))
        # 2b. geen verbinding met server: na 15 min vanzelf open
        sp = sc.pages[0]; await sp.goto(B+'/?code='+codeB); await sp.wait_for_selector('#locked:not([hidden])', timeout=8000); await sw.evaluate('ping()'); await asyncio.sleep(1)
        print('2b. weer actief, youtube:', await visit(sc,'https://www.youtube.com/'))
        # laptop thuis zonder verbinding: server onbereikbaar, pagina draait niet, 16 minuten verstreken
        await sw.evaluate("(async()=>{ await load(); mem.lastPing = 0; SITES['http://localhost:8787'].api='http://localhost:1'; await save(); })()")
        for pg in list(sc.pages):
            if 'localhost:8787' in pg.url: await pg.close()
        await sw.evaluate("(async()=>{ await load(); mem.freshAt = Date.now() - 16*60*1000; await save(); await applyRules(); })()")
        await asyncio.sleep(1)
        print('    HocusFocus-tabbladen geopend door extensie:', sum('localhost:8787' in pg.url for pg in sc.pages))
        print('    16 min geen verbinding, youtube:', await visit(sc,'https://www.youtube.com/'))
        # 1b. docentenscherm 10 min dicht -> ontgrendeld
        sql("update rooms set teacher_seen_at = now() - interval '11 minutes'")
        print('    teacher_seen oud -> lock on:', sql("select (kf_lock_json(r)->>'on') from rooms r where name='Lokaal B'"))
        # deelknop
        await t.grant_permissions(['clipboard-read','clipboard-write']); await tp.click('#share-student'); await asyncio.sleep(.3)
        print('5. leerlinglink:', await tp.evaluate('navigator.clipboard.readText()'), '|', await tp.text_content('.toast'))
        await tp.click('#show-code'); await asyncio.sleep(.4); await tp.screenshot(path=S+'2_bord_link.png'); await tp.click('#bigcode-close')
        print('errors', errs); await sc.close(); await br.close()
asyncio.run(main())
