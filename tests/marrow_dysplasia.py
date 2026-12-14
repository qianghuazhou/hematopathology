"""Run with python tests/marrow_dysplasia.py bone_marrow_reporting_template_v18.html"""
from pathlib import Path
from playwright.sync_api import sync_playwright
import os,sys
with sync_playwright() as pw:
 b=pw.chromium.launch(executable_path=os.getenv('CHROMIUM') or None,args=['--no-sandbox','--disable-gpu'])
 t=b.new_page()
 errors=[]
 t.on('pageerror',lambda e:errors.append(str(e)))
 t.goto(Path(sys.argv[1]).resolve().as_uri())
 assert not errors,errors
 js=t.evaluate
 js("loadMdsLowGrade()")
 assert js("dysEntries.every(e=>!v(e.dataset.dys+'Extent')&&!v(e.dataset.dys+'Pct'))")
 js("clearAll();set('aspMkMorph','hypolobated megakaryocytes');generateReport()")
 assert '10% of lineage' not in js("v('reportOutput')")
 def enter(root,x):
  js("""([root,x])=>{const n=document.getElementById(root+'Pct');n.value=x;n.dispatchEvent(new Event('input',{bubbles:true}))}""",[root,x])
 def report():return js("()=>{generateReport();return v('reportOutput')}")
 roots=[s+l+'Dys' for s in ['asp','bx'] for l in ['Mk','Ery','Mye']]
 for i,root in enumerate(roots):
  enter(root,['0','9.9','10','29.9','30','100%'][i])
 r=report().lower()
 for n in ['0','9.9','10','29.9','30','100']:
  assert 'dysplasia in '+n+'% of cells' in r,r[-900:]
 for root in roots:
  for i,term in enumerate(['no dysplasia identified','<10% of cells','10% to <30%','>=30% of cells','extent uncertain','insufficient cells']):
   t.locator('[data-dys="'+root+'"] input[type=radio]').nth(i).evaluate('e=>e.click()')
   assert not t.input_value('#'+root+'Pct')
   assert term in report().lower(),term
  enter(root,'12.4')
  assert not t.input_value('#'+root+'Extent')
  assert '12.4%' in report()
  t.locator('[data-dys="'+root+'"] button').evaluate('e=>e.click()')
  assert '12.4%' not in report()
 for bad in ['-1','101','1a','%','12-20']:
  enter(roots[0],bad)
  report()
  assert not js('dysExportReady()')
 enter(roots[0],'23')
 assert not js('dysExportReady()')
 report()
 assert js('dysExportReady()')
 js('clearAll()')
 assert js("dysEntries.every(e=>!v(e.dataset.dys+'Extent')&&!v(e.dataset.dys+'Pct'))")
 assert not errors,errors
 print('passed')
