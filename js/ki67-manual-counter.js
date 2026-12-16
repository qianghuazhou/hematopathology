/* Manual cell-based Ki-67 counter; independent of threshold estimator. */
(() => {
'use strict';
const $=id=>document.getElementById(id), canvas=$('mcCanvas'), view=$('mcViewport'),ctx=canvas.getContext('2d');
let markers=[],history=[],future=[],mode='positive',scale=1,ox=0,oy=0,drag=null,selection=null;
const clone=()=>markers.map(m=>({...m}));
function snapshot(){history.push(clone());if(history.length>100)history.shift();future=[];}
function counts(){const p=markers.filter(m=>m.type==='positive').length,n=markers.filter(m=>m.type==='negative').length;
$('mcPos').textContent=p;$('mcNeg').textContent=n;$('mcPercent').textContent=p+n?(100*p/(p+n)).toFixed(1)+'%':'—';
$('mcStatus').textContent='Mode: '+mode+' | '+markers.length+' markers | '+markers.filter(m=>m.selected).length+' selected';}
function resize(){const r=view.getBoundingClientRect(),d=window.devicePixelRatio||1;canvas.width=Math.round(r.width*d);canvas.height=Math.round(r.height*d);draw();}
function fit(){if(!originalCanvas.width)return;const w=canvas.clientWidth,h=canvas.clientHeight;scale=Math.min(w/originalCanvas.width,h/originalCanvas.height);ox=(w-originalCanvas.width*scale)/2;oy=(h-originalCanvas.height*scale)/2;draw();}
function draw(){const d=window.devicePixelRatio||1,w=canvas.clientWidth,h=canvas.clientHeight;ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,w,h);ctx.fillStyle='#eee';ctx.fillRect(0,0,w,h);
if(originalCanvas.width){ctx.drawImage(originalCanvas,ox,oy,originalCanvas.width*scale,originalCanvas.height*scale);}
for(const m of markers){const x=ox+m.x*scale,y=oy+m.y*scale;ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.fillStyle=m.type==='positive'?'#16a34a':'#dc2626';ctx.fill();ctx.strokeStyle=m.selected?'#facc15':'white';ctx.lineWidth=m.selected?3:1.5;ctx.stroke();}
if(selection){ctx.strokeStyle='#facc15';ctx.lineWidth=2;ctx.setLineDash([5,4]);ctx.strokeRect(selection.x,selection.y,selection.w,selection.h);ctx.setLineDash([]);}}
function point(e){const r=canvas.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};}
function imagePoint(p){return{x:(p.x-ox)/scale,y:(p.y-oy)/scale};}
function nearest(p){let idx=-1,best=14*14;markers.forEach((m,i)=>{const dx=ox+m.x*scale-p.x,dy=oy+m.y*scale-p.y,dist=dx*dx+dy*dy;if(dist<best){best=dist;idx=i;}});return idx;}
function setMode(m){mode=m;counts();}
canvas.addEventListener('pointerdown',e=>{if(!originalCanvas.width)return;e.preventDefault();canvas.setPointerCapture(e.pointerId);const p=point(e);
if(mode==='pan'||mode==='select'){drag={...p,oldX:ox,oldY:oy};if(mode==='select')selection={x:p.x,y:p.y,w:0,h:0};}
else if(mode==='erase'){const i=nearest(p);if(i>=0){snapshot();markers.splice(i,1);counts();draw();}}
else{const q=imagePoint(p);if(q.x>=0&&q.y>=0&&q.x<=originalCanvas.width&&q.y<=originalCanvas.height){snapshot();markers.push({...q,type:mode,selected:false});counts();draw();}}});
canvas.addEventListener('pointermove',e=>{if(!drag)return;const p=point(e);if(mode==='pan'){ox=drag.oldX+p.x-drag.x;oy=drag.oldY+p.y-drag.y;}else if(mode==='select'){selection={x:drag.x,y:drag.y,w:p.x-drag.x,h:p.y-drag.y};}draw();});
canvas.addEventListener('pointerup',()=>{if(selection){const a=selection,left=Math.min(a.x,a.x+a.w),right=Math.max(a.x,a.x+a.w),top=Math.min(a.y,a.y+a.h),bottom=Math.max(a.y,a.y+a.h);markers.forEach(m=>{const x=ox+m.x*scale,y=oy+m.y*scale;m.selected=x>=left&&x<=right&&y>=top&&y<=bottom;});selection=null;}drag=null;counts();draw();});
canvas.addEventListener('wheel',e=>{if(!originalCanvas.width)return;e.preventDefault();const p=point(e),old=scale;scale=Math.max(.05,Math.min(12,scale*(e.deltaY<0?1.12:1/1.12)));ox=p.x-(p.x-ox)*scale/old;oy=p.y-(p.y-oy)*scale/old;draw();},{passive:false});
function undo(){if(!history.length)return;future.push(clone());markers=history.pop();counts();draw();}
function redo(){if(!future.length)return;history.push(clone());markers=future.pop();counts();draw();}
function del(){if(!markers.some(m=>m.selected))return;snapshot();markers=markers.filter(m=>!m.selected);counts();draw();}
[['mcPositive','positive'],['mcNegative','negative'],['mcErase','erase'],['mcPan','pan'],['mcSelect','select']].forEach(([id,m])=>$(id).onclick=()=>setMode(m));
$('mcUndo').onclick=undo;$('mcRedo').onclick=redo;$('mcDelete').onclick=del;$('mcFit').onclick=fit;
$('mcCsv').onclick=()=>{const p=markers.filter(m=>m.type==='positive').length,n=markers.length-p;const rows=[['type','x','y'],...markers.map(m=>[m.type,m.x.toFixed(1),m.y.toFixed(1)])];rows.push(['summary_positive',p,''],['summary_negative',n,''],['ki67_percent',n+p?(100*p/(p+n)).toFixed(1):'','']);const blob=new Blob([rows.map(r=>r.join(',')).join('\\n')],{type:'text/csv'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='ki67_manual_cells.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
document.addEventListener('keydown',e=>{if(['INPUT','TEXTAREA','SELECT'].includes(document.activeElement.tagName))return;const key=e.key.toLowerCase();if((e.ctrlKey||e.metaKey)&&key==='z'){e.preventDefault();undo();}else if((e.ctrlKey||e.metaKey)&&key==='y'){e.preventDefault();redo();}else if(key==='delete'||key==='backspace')del();else if(!e.ctrlKey&&!e.metaKey){const modes={p:'positive',n:'negative',e:'erase',h:'pan',s:'select'};if(modes[key])setMode(modes[key]);}});
$('upload').addEventListener('change',()=>{markers=[];history=[];future=[];counts();const wait=()=>{if(originalCanvas.width&&img.complete){resize();fit();}else setTimeout(wait,50);};setTimeout(wait,50);});
new ResizeObserver(resize).observe(view);resize();counts();
})();