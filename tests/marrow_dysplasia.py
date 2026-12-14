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
 t.locator("[data-template=MdsLowGrade]").click()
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
 js('clearAll()')
 for root,n in zip(roots,[20,10,9.9,30,0,10]):enter(root,str(n))
 initial=report()
 assert js("dysFramework.value")=='who'
 assert '2 of 3' in t.inner_text('#aspDysSummary')
 t.select_option('#dysFramework','cam')
 assert '1 of 3' in t.inner_text('#aspDysSummary')
 assert '2 of 3' in t.inner_text('#bxDysSummary')
 assert report()==initial
 t.select_option('#dysFramework','icc')
 assert 'micromegakaryocytes' in t.inner_text('#dysCaveat')
 assert '2 of 3' in t.inner_text('#aspDysSummary')
 assert report()==initial
 t.select_option('#dysFramework','cam')
 for n in [0,9.9,10,29.99,30,100]:
  enter('aspMkDys',str(n))
  assert ('Meets numerical' in t.inner_text('[data-dys=aspMkDys] .dysReadout'))==(n>=30)
 def pick(root,i):t.locator('[data-dys="'+root+'"] input[type=radio]').nth(i).evaluate('e=>e.click()')
 pick('aspMkDys',2)
 assert '1 of 3' in t.inner_text('#aspDysSummary')
 pick('aspMkDys',4)
 pick('aspMyeDys',5)
 assert '1 of 1' in t.inner_text('#aspDysSummary')
 t.locator('[data-pill-single=aspQuality][value="are hemodilute"]').evaluate('e=>e.click()')
 assert 'No assessable' in t.inner_text('#aspDysSummary')
 assert '2 of 3' in t.inner_text('#bxDysSummary')
 js('clearAll()')
 assert js("dysFramework.value")=='who'
 assert 'No assessable' in t.inner_text('#bxDysSummary')
 for width in [375,1440]:
  t.set_viewport_size(dict(width=width,height=850))
  assert js("document.getElementById('dysPanel').scrollWidth<=document.getElementById('dysPanel').clientWidth")
 assert not errors,errors
 js("clearAll();set('pbdx','Anemia.');set('dx2','Additional finding.');set('aspMkDysPct','21');set('customComment','Existing comment.');generateReport()")
 buttons=t.locator('.presetBtns button')
 assert buttons.count()==27
 def snapshot():
  return js("""Array.from(document.querySelectorAll('input,select,textarea')).filter(x=>!['dx1','draftLine','reportOutput'].includes(x.id)).map(x=>[x.id,x.value,x.checked])""")
 before=snapshot()
 for i in range(buttons.count()):
  js("set('dx1','')")
  old=readout=js("v('reportOutput')")
  buttons.nth(i).click()
  line=js("v('draftLine')")
  assert line and not js("v('dx1')") and js("v('reportOutput')")==old
  assert snapshot()==before
  t.locator('#presetReview button').first.click()
  assert js("v('dx1')")==line and snapshot()==before and js("!caseNotice.hidden")
  assert line in report() and snapshot()==before
 t.locator('[data-template=Aml]').click()
 prev=js("v('dx1')")
 t.once('dialog',lambda d:d.dismiss())
 js('applyDraft()')
 assert js("v('dx1')")==prev
 js("closeDraft();set('reportOutput','Manual edit');previewDiagnosis('Aml')")
 t.once('dialog',lambda d:d.accept())
 js('applyDraft()')
 t.once('dialog',lambda d:d.dismiss())
 js('generateReport()')
 assert js("v('reportOutput')")=='Manual edit' and js('!caseNotice.hidden')
 js("clearAll();set('pcCategory','clonal');set('pcPercent','12');applyPlasmaCategory()")
 assert '12%' in js("v('dx1')") and not js("v('dx2')")
 js("clearAll();set('pcCategory','myeloma');set('pcLevel','ge60');updatePlasmaLevel();applyPlasmaCategory()")
 assert '>=60%' in js("v('dx1')")
 js("clearAll();set('aspQuality','yielded no spicules (dry tap)');set('addendum','Revised diagnosis.')")
 r=report()
 assert 'Spicules: Present' not in r and 'Diagnosis remains unchanged' not in r
 assert not errors,errors
 js("clearAll();set('dx1','Existing diagnosis');set('aspMkDysPct','17');set('customComment','Existing comment.');set('pbdx','Anemia.')")
 baseline=report()
 for key in ['initial','myeloid','induction','consolidation','less','transplant','surveillance','relapse']:
  t.select_option('#assessment',key)
  assert not t.is_checked('#assessmentInclude')
  assert report()==baseline
  fields=t.locator('#assessmentFields input')
  assert fields.count()>=2
  fields.first.fill('History for '+key)
  t.check('#assessmentInclude')
  assert not js('reportIsCurrent()')
  result=report()
  assert 'CLINICAL HISTORY' in result and 'History for '+key in result
  assert 'Existing diagnosis' in result and 'Existing comment.' in result
  assert 'no residual' not in result.lower() and 'remission' not in result.lower()
  if key=='transplant':t.fill('#context_chimerism','Transplant only')
 t.select_option('#assessment','initial')
 assert not js('reportIsCurrent()')
 t.check('#assessmentInclude')
 assert 'Transplant only' not in report()
 t.select_option('#assessment','transplant')
 assert t.input_value('#context_chimerism')=='Transplant only'
 assert report()==baseline
 for width in [375,1440]:
  t.set_viewport_size(dict(width=width,height=850))
  assert js("document.getElementById('assessmentPanel').scrollWidth<=document.getElementById('assessmentPanel').clientWidth")
 js('clearAll()')
 assert not t.input_value('#assessment')
 assert js("Object.values(contextNodes).every(x=>!x.querySelector('input').value)")
 assert not errors,errors
 print('Passed eight context pathways and prior regression suite')
