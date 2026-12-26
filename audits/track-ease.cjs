// Synthetic browser acceptance only. No production API or user records.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dist=path.resolve(process.env.AUDIT_DIST||'dist'),out=path.resolve(process.env.AUDIT_OUT||'backups/track-ease');
const run=(days,km)=>{const date=new Date(Date.now()-days*86400000).toISOString();return{id:'synthetic-'+days,dateTime:date,localDate:date.slice(0,10),distanceKm:km,durationSec:1000,avgPaceSecPerKm:330,avgCadenceSpm:160,avgHeartRateBpm:145,avgPowerW:154,weather:{temperatureC:15,humidityPct:35,aqi:20},notes:'',splits:[],screenshotKeys:[],createdAt:date,updatedAt:date,shoeId:null}};
const date=new Date(),records=[run(0,3.02),run(7,80.52)];
function xy(m){const r=112,a=83,l=4*a+2*Math.PI*r,arc=Math.PI*r/2;let s=((m/400%1+1)%1)*l;
if(s<arc)return [r*Math.sin(s/r),a+r*Math.cos(s/r)];s-=arc;if(s<2*a)return[r,a-s];s-=2*a;
if(s<2*arc)return[r*Math.cos(s/r),-a-r*Math.sin(s/r)];s-=2*arc;if(s<2*a)return[-r,-a+s];s-=2*a;return[-r*Math.cos(s/r),a+r*Math.sin(s/r)]}
(async()=>{fs.mkdirSync(out,{recursive:true});const b=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN});
try{for(const [width,height] of [[320,568],[390,844],[1280,800]]){
const ctx=await b.newContext({viewport:{width,height},locale:'zh-CN',deviceScaleFactor:1,reducedMotion:'no-preference'});
const p=await ctx.newPage();p.setDefaultTimeout(7000);const errors=[];p.on('pageerror',e=>errors.push(String(e)));
await p.addInitScript(()=>{let n=1,t=0;const frames=new Map();
 window.requestAnimationFrame=fn=>{frames.set(n,fn);return n++};
 window.cancelAnimationFrame=id=>frames.delete(id);
 window.__step=async dt=>{t+=dt;const current=[...frames.values()];frames.clear();for(const fn of current)fn(t);await new Promise(r=>setTimeout(r,5))};
 window.__pending=()=>frames.size;
});
await ctx.route('**/*',async r=>{const u=new URL(r.request().url()),x=u.pathname;if(u.hostname!=='running.test')return r.abort();
assert.equal(r.request().method(),'GET');if(!x.startsWith('/api/')){if(!/^\/(?:|index\.html|assets\/[\w.-]+|brand\/[\w.-]+|favicon\.png|manifest\.webmanifest)$/.test(x))return r.fulfill({status:404,body:''});const f=path.join(dist,x==='/'?'index.html':x);return fs.existsSync(f)?r.fulfill({path:f}):r.fulfill({status:404,body:''})}
const data=x==='/api/me'?{user:{username:'runner-demo'}}:x==='/api/runs'?{runs:records}:x==='/api/weights'?{weights:[]}:x==='/api/shoes'?{shoes:[]}:x==='/api/runner-profile'?{profile:null}:x==='/api/ai-settings/deepseek'?{deepseek:{configured:false,customPrompt:'',maskedKey:null}}:{};return r.fulfill({json:data})});
await p.goto('https://running.test/');const track=p.locator('.c1-track');await track.locator('.c1-led').waitFor({state:'attached'});
const step=dt=>p.evaluate(v=>window.__step(v),dt);const tap=sel=>p.locator(sel).evaluate(el=>el.click());
const state=()=>p.evaluate(()=>{const point=document.querySelector('.c1-stadium > g > circle:last-child'),led=document.querySelector('#c1-led-mask'),rows=[...led.children];
const digits=['abcdef','bc','abdeg','abcdg','bcfg','acdfg','acdefg','abc','abcdefg','abcdfg'];
const segs=['M2.4 1.3H8','M9.2 2.8v4.6','M9.2 9.4V14','M8 15.5H2.4','M1.2 14V9.4','M1.2 7.4V2.8','M2.4 8.4H8'];
const text=rows.map(g=>g.querySelector('circle')?'.':digits.indexOf([...g.querySelectorAll('path')].map(n=>'abcdefg'[segs.indexOf(n.getAttribute('d'))]).join(''))).join('');
return{point:[Number(point.getAttribute('cx')),Number(point.getAttribute('cy'))],text,pending:window.__pending(),disabled:document.querySelector('.c1-track').disabled}});
const closeTo=(point,m)=>{const e=xy(m);assert.ok(Math.hypot(point[0]-e[0],point[1]-e[1])<0.01,'marker mismatch at '+m)};
await step(0);await step(2400);await tap('.c1-track');await step(0);
const box=await track.boundingBox(),clip={x:Math.max(0,Math.floor(box.x)),y:Math.max(0,Math.floor(box.y)),width:Math.ceil(box.width),height:Math.ceil(box.height)};
if(width===390)fs.mkdirSync(path.join(out,'frames'),{recursive:true});
const shots=t=>width===390?p.screenshot({clip,path:path.join(out,'frames',String(t).padStart(4,'0')+'.png'),timeout:3000}):null;
let prevT=0;
for(const t of [...new Set([0,450,900,1350,1800,...(width===390?Array.from({length:46},(_,i)=>i*40):[])])].sort((a,b)=>a-b)){
 if(t)await step(t-prevT);prevT=t;const s=await state();closeTo(s.point,3020-800*(1-t/1800)**3);if(t%40===0)await shots(t);
 if(t===1800){assert.equal(s.text,'7.55');assert.equal(s.pending,0)}
}
await tap('.c1-period > button:first-child');await step(0);await step(40);await tap('.c1-period > button:first-child');await step(2000);
let s=await state();assert.equal(s.disabled,true);assert.equal(s.text,'0');assert.equal(s.pending,0);
await tap('.c1-period > button:last-child');await step(0);await step(2200);s=await state();assert.equal(s.text,'201.3');closeTo(s.point,80520);
await tap('.c1-period > button:last-child');await step(0);s=await state();assert.equal(s.text,'7.55');assert.equal(s.pending,0);
await tap('.c1-track');await step(0);await step(40);await p.emulateMedia({reducedMotion:'reduce'});await p.waitForTimeout(70);await step(0);
s=await state();assert.equal(s.text,'7.55');closeTo(s.point,3020);assert.equal(s.pending,0);await tap('.c1-track');await step(0);assert.equal((await state()).pending,0);
assert.deepEqual(errors,[]);assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));console.log(width+'x'+height+' marker, replay, week abort, empty, 201.3 laps, reduced motion and settled RAF pass');
await ctx.close();
}}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});