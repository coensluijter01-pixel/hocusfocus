from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
(ROOT / 'tests' / 'shots').mkdir(exist_ok=True)
import asyncio, tempfile, os  # HF_CHANNEL=msedge als Chromium niet mag starten (Windows)
from playwright.async_api import async_playwright
B='http://localhost:8787'; EXT=str(ROOT / 'extensie'); S=str(ROOT / 'tests' / 'shots') + '/ext_'
async def main():
    async with async_playwright() as p:
        br=await p.chromium.launch(); t=await br.new_context(viewport={'width':1440,'height':900}); tp=await t.new_page()
        errs=[]; tp.on('pageerror', lambda e: errs.append('T '+str(e))); tp.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        await tp.goto(B+'/docent.html'); await tp.fill('#new-room-name','Vergrendel'); await tp.click('text=Maak lokaal'); await tp.wait_for_selector('.mode-row'); code=(await tp.text_content('#code')).strip()
        await tp.click('#add-mode'); await tp.fill('#m-name','Methode'); await tp.locator('.link-row .t').first.fill('Voorbeeld'); await tp.locator('.link-row .u').first.fill('example.com'); await tp.click('#m-save')
        await tp.wait_for_selector('.pick:has-text("Methode")'); await tp.click('.pick:has-text("Methode")')
        # leerling met extensie
        ud=tempfile.mkdtemp()
        sc=await p.chromium.launch_persistent_context(ud, channel=os.environ.get('HF_CHANNEL', 'chromium'), headless=True, args=[f'--disable-extensions-except={EXT}', f'--load-extension={EXT}'], viewport={'width':1180,'height':800})
        sw = sc.service_workers[0] if sc.service_workers else await sc.wait_for_event('serviceworker', timeout=10000)
        print('extensie geladen:', sw.url.split('/')[2][:8]+'…')
        sp=sc.pages[0] if sc.pages else await sc.new_page(); sp.on('pageerror', lambda e: errs.append('S '+str(e)))
        await sp.goto(B+'/?code='+code); await sp.fill('#name','Sanne'); await sp.click('#join-btn'); await sp.wait_for_selector('.mode-title')
        print('extensie herkend door pagina:', await sp.evaluate("document.documentElement.dataset.hocusfocusExtension"))
        # leerling zonder extensie
        nc=await br.new_context(); np=await nc.new_page(); await np.goto(B+'/?code='+code); await np.fill('#name','Daan'); await np.click('#join-btn'); await np.wait_for_selector('.mode-title')
        # vergrendel
        await tp.click('label:has(#lock-toggle) .switch'); await asyncio.sleep(3)
        await sp.wait_for_selector('#locked:not([hidden])', timeout=6000); print('leerling ziet: Vergrendeld')
        await np.wait_for_selector('.need-ext', timeout=6000); await np.screenshot(path=S+'1_zonder_extensie.png'); print('leerling zonder extensie ziet installatie-kaart')
        # omzeilpoging via de console: valse 'niet vergrendeld' sturen
        await sp.evaluate("""window.postMessage({source:'hocusfocus-page', type:'state', session: JSON.parse(localStorage.getItem('hocusfocus.student')), lock:{on:false, frozen:false, allowed:[]}}, location.origin)""")
        await asyncio.sleep(1.5)
        tx=await sc.new_page()
        try: await tx.goto('https://www.youtube.com/', timeout=8000)
        except Exception: pass
        await asyncio.sleep(1); print('na omzeilpoging, youtube ->', 'geblokkeerd' if 'blocked' in tx.url else 'OPEN (fout)')
        # probeer naar andere site en nieuw tabblad
        t2=await sc.new_page()
        try: await t2.goto('https://www.youtube.com/', timeout=8000)
        except Exception as e: pass
        await asyncio.sleep(1.5); print('youtube ->', t2.url.split('?')[0][-14:] if t2.url.startswith('chrome-extension') else t2.url)
        await t2.screenshot(path=S+'2_geblokkeerd.png')
        t3=await sc.new_page()
        try: await t3.goto('https://example.com/', timeout=8000)
        except Exception as e: print('example fout', str(e)[:80])
        await asyncio.sleep(1); print('example.com (toegestaan) ->', t3.url)
        # chrome://extensions
        t4=await sc.new_page()
        try: await t4.goto('chrome://extensions/', timeout=5000)
        except Exception: pass
        await asyncio.sleep(1.5); print('chrome://extensions ->', 'geblokkeerd' if 'blocked.html' in t4.url or t4.is_closed() else t4.url)
        # docent ziet schild + geblokkeerd
        await sw.evaluate("ping()"); await asyncio.sleep(2.5)
        await tp.screenshot(path=S+'3_docent.png')
        print('docent kaart Sanne:', (await tp.inner_html('.desk:has-text("Sanne") .marks')).count('mark-shield'), 'schild,', await tp.text_content('.desk:has-text("Sanne") .count.blocked') if await tp.locator('.desk:has-text("Sanne") .count.blocked').count() else 'geen tel')
        print('docent kaart Daan oranje schild:', await tp.locator('.desk:has-text("Daan") .mark-shield.off').count())
        print('voettekst:', await tp.text_content('#lock-footer'))
        # bevriezen -> ook example.com dicht
        await tp.click('label:has(#freeze-toggle) .switch'); await asyncio.sleep(3)
        t5=await sc.new_page()
        try: await t5.goto('https://example.com/', timeout=8000)
        except Exception: pass
        await asyncio.sleep(1); print('bevroren, example.com ->', 'geblokkeerd' if 'blocked' in t5.url else t5.url)
        await tp.click('label:has(#freeze-toggle) .switch')
        # ontgrendel
        await tp.click('label:has(#lock-toggle) .switch'); await asyncio.sleep(3)
        t6=await sc.new_page()
        try: await t6.goto('https://www.youtube.com/', timeout=8000)
        except Exception: pass
        await asyncio.sleep(1); print('ontgrendeld, youtube ->', 'geblokkeerd' if 'blocked' in t6.url else 'open')
        # op slot
        await tp.click('label:has(#joinlock-toggle) .switch'); await asyncio.sleep(1)
        xc=await br.new_context(); xp=await xc.new_page(); await xp.goto(B+'/?code='+code); await xp.fill('#name','Indringer'); await xp.click('#join-btn'); await asyncio.sleep(1)
        print('op slot:', await xp.text_content('#join-error'))
        print('errors', errs); await sc.close(); await br.close()
asyncio.run(main())
