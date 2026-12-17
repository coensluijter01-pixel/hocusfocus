from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
(ROOT / 'tests' / 'shots').mkdir(exist_ok=True)
import asyncio, sys
from playwright.async_api import async_playwright
B='http://localhost:8787'; S=str(ROOT / 'tests' / 'shots') + '/v4_'
SCHEME = sys.argv[1] if len(sys.argv)>1 else 'light'
async def main():
    async with async_playwright() as p:
        br=await p.chromium.launch(); opts=dict(color_scheme=SCHEME)
        t=await br.new_context(bypass_csp=True, viewport={'width':1440,'height':900}, **opts); tp=await t.new_page()
        errs=[]; tp.on('pageerror', lambda e: errs.append('T '+str(e))); tp.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await tp.goto(B+'/docent.html')
        for name in ['3B','2D wiskunde']:
            await tp.wait_for_selector('#start:not([hidden])'); await tp.fill('#new-room-name',name); await tp.click('text=Maak lokaal'); await tp.wait_for_selector('.mode-row')
            if name=='3B':
                # lesstand in 3B maken
                await tp.click('#add-mode'); await tp.fill('#m-name','Kahoot-ronde'); await tp.locator('.link-row .t').first.fill('Kahoot'); await tp.locator('.link-row .u').first.fill('kahoot.it')
                await tp.click('#m-save'); await tp.wait_for_selector('.pick:has-text("Kahoot-ronde")'); await tp.click('#to-rooms')
        code=(await tp.text_content('#code')).strip()
        # importeren uit 3B
        await tp.click('#add-mode'); await tp.wait_for_selector('#m-import-section:not([hidden])', timeout=6000); await tp.screenshot(path=S+f'{SCHEME}_1_import.png')
        await tp.click('[data-import]'); await tp.click('#m-save'); await tp.wait_for_selector('.pick:has-text("Kahoot-ronde")')
        # lesstand met links + kopie terug
        await tp.click('#add-mode'); await tp.fill('#m-name','Werken in de methode'); await tp.locator('.link-row .t').first.fill('Getal & Ruimte'); await tp.locator('.link-row .u').first.fill('getal-en-ruimte.nl'); await tp.click('#m-save')
        await tp.wait_for_selector('.pick:has-text("Werken in de methode")'); await tp.click('[aria-label="Wijzig Werken in de methode"]')
        await tp.wait_for_selector('#m-copy-section:not([hidden])'); await tp.click('[data-copy]'); await tp.wait_for_selector('#m-copy .detail:has-text("Gekopieerd")'); await tp.click('#mode-dlg [data-close]')
        studs=[]
        for n in ['Sanne de Vries','Daan Bakker','Noor El Amrani','Milan Jansen']:
            c=await br.new_context(bypass_csp=True, viewport={'width':1180,'height':800}, **opts); sp=await c.new_page(); sp.on('pageerror', lambda e, n=n: errs.append(n+' '+str(e)))
            await sp.goto(B+'/?code='+code); await sp.fill('#name',n); await sp.click('#join-btn'); await sp.wait_for_selector('text=Je bent binnen'); studs.append(sp)
        await tp.click('.pick:has-text("Werken in de methode")'); await tp.wait_for_selector('[data-add-link]')
        # snel toevoegen
        await tp.fill('[data-add-link] input','www.desmos.com/calculator'); await tp.press('[data-add-link] input','Enter')
        await tp.wait_for_selector('.chip:has-text("desmos.com")', timeout=6000)
        await studs[0].wait_for_selector('a.site:has-text("desmos.com")', timeout=6000)
        # focus op desmos
        await tp.click('.chip:has-text("desmos.com") [data-focus-link]')
        for s in studs: await s.wait_for_selector('[data-focus-open]', timeout=6000)
        await studs[0].evaluate("document.querySelector('[data-focus-open]').addEventListener('click', e => e.preventDefault())"); await studs[0].click('[data-focus-open]')
        await studs[1].evaluate("document.querySelector('[data-focus-open]').addEventListener('click', e => e.preventDefault())"); await studs[1].click('[data-focus-open]')
        await asyncio.sleep(3); await studs[2].screenshot(path=S+f'{SCHEME}_2_leerling_focus.png')
        # weg-melding
        hide="""Object.defineProperty(document,'hidden',{get:()=>true,configurable:true}); document.hasFocus=()=>false; document.dispatchEvent(new Event('visibilitychange'))"""
        await studs[3].evaluate(hide)
        await tp.wait_for_selector('.toast:has-text("klikte weg")', timeout=12000); await asyncio.sleep(.3)
        await tp.screenshot(path=S+f'{SCHEME}_3_docent_focus_melding.png')
        print('focus-tekst:', await tp.text_content('.focus-now .subhead'))
        # bord
        await tp.click('#more'); await tp.click('#open-board'); await tp.wait_for_function("document.getElementById('board-url').textContent.includes('bord.html')")
        burl=(await tp.text_content('#board-url')).strip(); await tp.click('#board-dlg [data-close]')
        bc=await br.new_context(bypass_csp=True, viewport={'width':1280,'height':720}, **opts); bp=await bc.new_page(); await bp.goto(burl); await bp.wait_for_selector('.focus-title'); await asyncio.sleep(.6); await bp.screenshot(path=S+f'{SCHEME}_4_bord_focus.png')
        # link weghalen
        await tp.click('.chip:has-text("Getal") [data-remove-link]'); await studs[0].wait_for_function("!document.body.innerText.includes('getal-en-ruimte.nl')", timeout=6000)
        # focus via sheet stoppen
        await tp.click('#tool-focus'); await tp.screenshot(path=S+f'{SCHEME}_5_focus_sheet.png'); await tp.click('[data-q="stop"]'); await studs[2].wait_for_selector('[data-focus-open]', state='detached', timeout=6000)
        # 3B heeft kopie?
        await tp.click('#to-rooms'); await tp.click('.room-row:has-text("3B")'); await tp.wait_for_selector('.pick:has-text("Werken in de methode")', timeout=6000); print('kopie in 3B: ok')
        print('errors', errs); await br.close()
asyncio.run(main())
