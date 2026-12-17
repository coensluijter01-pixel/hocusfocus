from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
(ROOT / 'tests' / 'shots').mkdir(exist_ok=True)
import asyncio
from playwright.async_api import async_playwright
B='http://localhost:8787'; S=str(ROOT / 'tests' / 'shots') + '/ppt_'
async def main():
    async with async_playwright() as p:
        br=await p.chromium.launch(); c=await br.new_context(bypass_csp=True, viewport={'width':1280,'height':800}); tp=await c.new_page()
        errs=[]; tp.on('pageerror', lambda e: errs.append(str(e))); tp.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await tp.goto(B+'/docent.html'); await tp.fill('#new-room-name','3B'); await tp.click('text=Maak lokaal'); await tp.wait_for_selector('.mode-row')
        await c.grant_permissions(['clipboard-read','clipboard-write'])
        await tp.click('#more'); await tp.click('#copy-teacher'); link=await tp.evaluate('navigator.clipboard.readText()')
        # nieuwe context = PowerPoint (eigen opslag)
        pc=await br.new_context(bypass_csp=True, viewport={'width':720,'height':405}); pp=await pc.new_page(); pp.on('pageerror', lambda e: errs.append('P '+str(e)))
        await pp.goto(B+'/ppt/blok.html?view=edit'); await pp.wait_for_selector('#link-section:not([hidden])'); await pp.screenshot(path=S+'1_koppel.png')
        await pp.fill('#teacher-link', link); await pp.click('#link-btn'); await pp.wait_for_selector('#setup-form:not([hidden])')
        await pp.select_option('#action','timer'); await pp.fill('#minutes','5'); await pp.fill('#tlabel','Opdracht 3'); await pp.screenshot(path=S+'2_instellen.png', full_page=True)
        await pp.click('#setup-form button[type=submit]'); await pp.wait_for_function("document.getElementById('saved').textContent.startsWith('Bewaard')")
        print('saved:', await pp.text_content('#saved'))
        await pp.goto(B+'/ppt/blok.html?view=read'); await pp.wait_for_selector('#go:not([hidden])'); await asyncio.sleep(2); await pp.screenshot(path=S+'3_presenteren.png')
        await pp.click('#go'); await asyncio.sleep(2.5); await pp.screenshot(path=S+'4_gestart.png')
        await tp.wait_for_selector('[data-clock]', timeout=6000); print('timer op docentscherm:', await tp.text_content('[data-clock]'))
        # poll-blok
        await pp.goto(B+'/ppt/blok.html?view=edit'); await pp.wait_for_selector('#setup-form:not([hidden])')
        await pp.select_option('#action','poll'); await pp.select_option('#pkind','scale'); await pp.fill('#pq','Hoe goed snap je dit?')
        await pp.click('#setup-form button[type=submit]'); await pp.wait_for_function("document.getElementById('saved').textContent.startsWith('Bewaard')")
        await pp.goto(B+'/ppt/blok.html?view=read'); await pp.wait_for_selector('#go:not([hidden])'); await pp.click('#go'); await asyncio.sleep(2.5); await pp.screenshot(path=S+'5_check.png')
        print('errors', errs); await br.close()
asyncio.run(main())
