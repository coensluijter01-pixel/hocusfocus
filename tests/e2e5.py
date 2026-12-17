from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
(ROOT / 'tests' / 'shots').mkdir(exist_ok=True)
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8787'; S=str(ROOT / 'tests' / 'shots') + '/v5_'
async def main():
    async with async_playwright() as p:
        br=await p.chromium.launch()
        t=await br.new_context(bypass_csp=True, viewport={'width':1440,'height':900}); tp=await t.new_page()
        errs=[]; tp.on('pageerror', lambda e: errs.append('T '+str(e))); tp.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await tp.goto(B+'/docent.html'); await tp.fill('#new-room-name','Test'); await tp.click('text=Maak lokaal'); await tp.wait_for_selector('.mode-row'); code=(await tp.text_content('#code')).strip()
        names=['Anna de Wit','Bram Smit','Cato Mol','Daan Bakker','Eva Kok','Finn Vos','Gijs Bos']
        studs=[]
        for n in names:
            c=await br.new_context(bypass_csp=True, ); sp=await c.new_page(); sp.on('pageerror', lambda e, n=n: errs.append(n+' '+str(e)))
            await sp.goto(B+'/?code='+code); await sp.fill('#name',n); await sp.click('#join-btn'); await sp.wait_for_selector('text=Je bent binnen'); studs.append(sp)
        # --- twee tabbladen: Anna opent tweede tab, eerste tab wordt hidden
        # race: eerste tabblad wordt verborgen op hetzelfde moment dat het tweede opent
        ctx=studs[0].context; tab2=await ctx.new_page(); await tab2.goto(B+'/')
        await studs[0].evaluate("""Object.defineProperty(document,'hidden',{get:()=>true,configurable:true}); document.hasFocus=()=>false; document.dispatchEvent(new Event('visibilitychange'))""")
        await asyncio.sleep(7)
        alerts=await tp.locator('.toast').all_text_contents(); anna=await tp.text_content('.desk:has-text("Anna") .state')
        print('twee tabs -> Anna:', anna, '| meldingen:', alerts)
        # --- verlaat les
        await studs[1].on('dialog', lambda d: asyncio.ensure_future(d.accept())) if False else None
        studs[1].on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await studs[1].click('#leave'); await tp.wait_for_selector('.toast:has-text("verliet de les")', timeout=6000); print('verlaat-melding:', await tp.text_content('.toast'))
        # --- bord: beurt, dan groepjes direct erna -> groepjes
        await tp.click('#more'); await tp.click('#open-board'); await tp.wait_for_function("document.getElementById('board-url').textContent.includes('bord.html')")
        burl=(await tp.text_content('#board-url')).strip(); await tp.click('#board-dlg [data-close]')
        bc=await br.new_context(bypass_csp=True, viewport={'width':1280,'height':720}); bp=await bc.new_page(); await bp.goto(burl); await bp.wait_for_selector('.view')
        await tp.click('#tool-timer'); await tp.click('[data-min="5"]'); await tp.click('#timer-form button[type=submit]'); await bp.wait_for_selector('.big-clock', timeout=6000); print('bord na timer: timer')
        await tp.click('#tool-pick'); await bp.wait_for_selector('.turn-name', timeout=6000); print('bord na beurt: beurt')
        await tp.click('#tool-groups'); await tp.click('[data-s="3"]'); await tp.click('#groups-form button[type=submit]')
        await bp.wait_for_selector('.bgroups', timeout=6000); print('bord na groepjes (binnen 45 s): groepjes'); await asyncio.sleep(.6); await bp.screenshot(path=S+'1_bord_groepjes.png')
        await tp.click('[data-groups="clear"]'); await bp.wait_for_selector('.turn-name, .big-clock', timeout=6000)
        shown = 'beurt' if await bp.locator('.turn-name').count() else 'timer'; print('na stoppen groepjes:', shown, '(beurt nog < 45 s, dus beurt verwacht)')
        await tp.click('[data-pick="clear"]'); await bp.wait_for_selector('.big-clock', timeout=6000); print('na beurt klaar: timer')
        # 2 groepjes en 6 groepjes ook bekijken
        await tp.click('#tool-groups'); await tp.click('[data-s="2"]'); await tp.click('#groups-form button[type=submit]'); await asyncio.sleep(2.4); await bp.screenshot(path=S+'2_bord_groepjes_klein.png')
        await tp.click('#tool-poll'); await tp.click('[data-t^="scale|"]'); await asyncio.sleep(1)
        await tp.click('#more'); await tp.click('#new-lesson'); await asyncio.sleep(2.5)
        print('na nieuwe les: live-kaarten', await tp.locator('#live .card').count(), '| leerlingen', await tp.locator('.desk').count())
        print('errors', errs); await br.close()
asyncio.run(main())
