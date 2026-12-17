from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
(ROOT / 'tests' / 'shots').mkdir(exist_ok=True)
import asyncio, sys
from playwright.async_api import async_playwright
B='http://localhost:8787'; S=str(ROOT / 'tests' / 'shots') + '/v3_'
SCHEME = sys.argv[1] if len(sys.argv)>1 else 'light'
async def main():
    async with async_playwright() as p:
        br = await p.chromium.launch()
        opts = dict(color_scheme=SCHEME)
        t = await br.new_context(bypass_csp=True, viewport={'width':1440,'height':900}, **opts); tp = await t.new_page()
        errs=[]; tp.on('pageerror', lambda e: errs.append('T '+str(e)))
        tp.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await tp.goto(B+'/docent.html'); await tp.wait_for_selector('#start:not([hidden])')
        await tp.fill('#new-room-name','2D wiskunde'); await tp.click('text=Maak lokaal')
        await tp.wait_for_selector('.mode-row'); code=(await tp.text_content('#code')).strip()
        typed=['Sanne de Vries','Daan Bakker','Noor El Amrani','Milan Jansen','Lotte Visser','Yusuf Demir','Emma de Boer']
        # de server houdt alleen de voornaam en de eerste letter van de achternaam over
        names=['Sanne V.','Daan B.','Noor A.','Milan J.','Lotte V.','Yusuf D.','Emma B.']
        studs=[]
        for n in typed:
            c=await br.new_context(bypass_csp=True, viewport={'width':1180,'height':800}, **opts); sp=await c.new_page()
            sp.on('pageerror', lambda e, n=n: errs.append(n+' '+str(e)))
            await sp.goto(B+'/?code='+code); await sp.fill('#name',n); await sp.click('#join-btn'); await sp.wait_for_selector('text=Je bent binnen'); studs.append(sp)
        await tp.click('.pick:has-text("Zelfstandig werken")')
        # stoplicht + vragen
        for i,s in enumerate(['groen','groen','oranje','rood','groen','oranje','']):
            if s: await studs[i].click(f'[data-signal="{s}"]')
        await studs[3].click('#ask'); await asyncio.sleep(.2); await studs[1].click('#ask')
        # timer
        await tp.click('#tool-timer'); await tp.click('[data-min="10"]'); await tp.fill('#timer-label','Zelfstandig werken'); await tp.screenshot(path=S+f'{SCHEME}_1_timer_sheet.png')
        await tp.click('#timer-form button[type=submit]')
        # poll
        await tp.click('#tool-poll'); await tp.fill('#poll-q','Wat is 3 × 4?')
        ins = tp.locator('#poll-options input')
        for i,v in enumerate(['7','12','34','43']): await ins.nth(i).fill(v)
        await tp.screenshot(path=S+f'{SCHEME}_2_poll_sheet.png')
        await tp.click('#poll-form button[type=submit]')
        for s in studs: await s.wait_for_selector('.choice', timeout=6000)
        for i,a in enumerate(['12','12','34','12','7','12']): await studs[i].click(f'.choice[data-answer="{a}"]')
        await asyncio.sleep(2.5)
        await studs[0].screenshot(path=S+f'{SCHEME}_3_leerling.png')
        await tp.screenshot(path=S+f'{SCHEME}_4_docent.png', full_page=True)
        # board
        await tp.click('#more'); await tp.click('#open-board'); await tp.wait_for_function("document.getElementById('board-url').textContent.includes('bord.html')")
        await tp.screenshot(path=S+f'{SCHEME}_5_board_sheet.png')
        burl=(await tp.text_content('#board-url')).strip(); await tp.click('#board-dlg [data-close]')
        bc=await br.new_context(bypass_csp=True, viewport={'width':1280,'height':720}, **opts); bp=await bc.new_page(); bp.on('pageerror', lambda e: errs.append('B '+str(e)))
        await bp.goto(burl); await bp.wait_for_selector('.view'); await asyncio.sleep(1); await bp.screenshot(path=S+f'{SCHEME}_6_bord_check.png')
        await tp.click('[data-poll="show"]'); await asyncio.sleep(2.2); await bp.screenshot(path=S+f'{SCHEME}_7_bord_uitslag.png')
        await tp.click('[data-poll="clear"]'); await asyncio.sleep(2.2); await bp.screenshot(path=S+f'{SCHEME}_8_bord_timer.png')
        # pick
        await tp.click('#tool-pick'); await asyncio.sleep(2.2); await bp.screenshot(path=S+f'{SCHEME}_9_bord_beurt.png')
        picked=(await tp.text_content('.picked-name')).strip(); i=names.index(picked)
        await studs[i].wait_for_selector('.turn', timeout=6000); await studs[i].screenshot(path=S+f'{SCHEME}_10_leerling_beurt.png')
        await tp.click('[data-pick="clear"]')
        # groups
        await tp.click('#tool-groups'); await tp.click('[data-s="3"]'); await tp.screenshot(path=S+f'{SCHEME}_11_groups_sheet.png'); await tp.click('#groups-form button[type=submit]')
        await studs[0].wait_for_selector('text=Je zit samen met', timeout=6000)
        await tp.click('[data-timer="stop"]'); await asyncio.sleep(2.2)
        await bp.screenshot(path=S+f'{SCHEME}_12_bord_groepjes.png'); await tp.screenshot(path=S+f'{SCHEME}_13_docent_groepjes.png', full_page=True)
        await studs[0].screenshot(path=S+f'{SCHEME}_14_leerling_groep.png')
        # open vraag
        await tp.click('#tool-poll'); await tp.click('[data-t^="text|"]')
        await studs[2].wait_for_selector('#open-answer'); await studs[2].fill('#open-answer','De breuken in opdracht 7'); await studs[2].click('#open-form button')
        await studs[4].wait_for_selector('#open-answer'); await studs[4].fill('#open-answer','Niks, ging goed'); await studs[4].click('#open-form button')
        await asyncio.sleep(2); await tp.click('[data-poll="show"]'); await asyncio.sleep(2.2); await bp.screenshot(path=S+f'{SCHEME}_15_bord_open.png')
        # bord met vaste weergave
        bp2=await bc.new_page(); await bp2.goto(burl.replace('bord.html#','bord.html?toon=code#')); await bp2.wait_for_selector('.tiles'); await bp2.screenshot(path=S+f'{SCHEME}_16_bord_code.png')
        # mobiel leerling
        m=await br.new_context(bypass_csp=True, viewport={'width':390,'height':844}, **opts); mp=await m.new_page()
        await mp.goto(B+'/?code='+code); await mp.fill('#name','Mo'); await mp.click('#join-btn'); await mp.wait_for_selector('#open-answer'); await asyncio.sleep(.5); await mp.screenshot(path=S+f'{SCHEME}_17_mobiel.png')
        print('errors',errs); await br.close()
asyncio.run(main())
