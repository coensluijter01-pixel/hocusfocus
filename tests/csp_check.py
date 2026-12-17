import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8787'
async def main():
    async with async_playwright() as p:
        br=await p.chromium.launch(); c=await br.new_context(); pg=await c.new_page()
        msgs=[]; pg.on('console', lambda m: msgs.append(m.text) if m.type in ('error','warning') else None); pg.on('pageerror', lambda e: msgs.append('PE '+str(e)))
        for path in ['/', '/docent.html', '/extensie.html', '/ppt/hulp.html']:
            await pg.goto(B+path); await asyncio.sleep(1)
        # bord met QR
        await pg.goto(B+'/docent.html'); await pg.fill('#new-room-name','CSP'); await pg.click('text=Maak lokaal'); await pg.wait_for_selector('.mode-row')
        await pg.click('#show-code'); await asyncio.sleep(.5); print('QR getekend:', await pg.locator('#big-qr svg').count()); await pg.click('#bigcode-close')
        await pg.click('#more'); await pg.click('#open-board'); await pg.locator('#board-url', has_text='bord.html').wait_for()
        burl=(await pg.text_content('#board-url')).strip(); await pg.goto(burl); await pg.wait_for_selector('.tiles'); await asyncio.sleep(.5)
        print('QR op bord:', await pg.locator('#qr svg').count())
        fam = await pg.evaluate("document.fonts.check('600 16px Inter')"); print('Inter geladen:', fam)
        print('console-fouten:', [m for m in msgs if 'jsdelivr' not in m and 'appsforoffice' not in m] or 'geen')
        await br.close()
asyncio.run(main())
