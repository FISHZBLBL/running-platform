const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const dist=path.resolve('dist'),out=process.env.NAV_QA_DIR||path.resolve('backups/optics-review/regression');
fs.mkdirSync(out,{recursive:true});
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN});
try{for(const [width,height] of [[390,844],[320,568],[390,500]]){
 const ctx=await browser.newContext({viewport:{width,height},hasTouch:true,isMobile:true,locale:'zh-CN',deviceScaleFactor:Number(process.env.NAV_DPR||2)}),page=await ctx.newPage(),cdp=await ctx.newCDPSession(page);
 await page.addInitScript(()=>{
   window.navPaints=0;
   const put=CanvasRenderingContext2D.prototype.putImageData;
   CanvasRenderingContext2D.prototype.putImageData=function(...args){
     if(this.canvas.closest('nav.view-tabs'))window.navPaints++;
     return put.apply(this,args);
   };
 });
 const issues=[],writes=[],confirms=[];let allow=false;
 page.on('pageerror',e=>issues.push(String(e)));page.on('dialog',async d=>{confirms.push(d.message());await (allow?d.accept():d.dismiss())});
 const d=new Date().toISOString(),take=(i)=>new Date(Date.now()-i*86400000*2).toISOString();
 const runs=Array.from({length:14},(_,i)=>({id:'demo-'+i,dateTime:take(i),localDate:take(i).slice(0,10),distanceKm:4+i/4,durationSec:1700+i*30,avgPaceSecPerKm:355,avgCadenceSpm:164,avgHeartRateBpm:146,avgPowerW:165,weather:{temperatureC:15,humidityPct:35,aqi:28},notes:'',splits:[],screenshotKeys:[],createdAt:d,updatedAt:d,shoeId:null}));
 await ctx.route('**/*',async r=>{const u=new URL(r.request().url()),x=u.pathname;if(u.hostname!=='running.test')return r.abort();
 if(!x.startsWith('/api/')){const f=path.resolve(dist,'.'+(x==='/'?'/index.html':x));if(!f.startsWith(dist+path.sep)||!fs.existsSync(f))return r.fulfill({status:404,body:''});return r.fulfill({path:f})}
 if(r.request().method()!=='GET'){writes.push(x);return r.fulfill({status:403,body:''})}
 const data=x==='/api/me'?{user:{username:'演示跑者'}}:x==='/api/runs'?{runs}:x==='/api/weights'?{weights:[]}:x==='/api/shoes'?{shoes:[]}:x==='/api/runner-profile'?{profile:null}:x==='/api/ai-settings/deepseek'?{deepseek:{configured:false,customPrompt:'',maskedKey:''}}:{};return r.fulfill({json:data})});
 await page.goto('https://running.test');const nav=page.locator('nav.view-tabs'),btn=nav.locator('button'),current=()=>nav.locator('[aria-current=page]').innerText();await nav.waitFor();
 const labels=['主页','记录','跑力值','预测建议','鞋库'];assert.deepEqual(await btn.allTextContents(),labels);
 const gg=await nav.boundingBox(),cb=await btn.first().boundingBox(),cb2=await btn.nth(1).boundingBox();const y=Math.round(cb.y+cb.height*.5),x=i=>Math.round(cb.x+cb.width/2+i*(cb2.x-cb.x));
 assert.ok(cb.height>=44);assert.ok(gg.y+gg.height<=height-8);assert.ok(gg.x>=8);
 const touch=(type,points=[])=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([x,y,id=1])=>({x,y,id,radiusX:2,radiusY:2,force:.65}))});
 const start=(i)=>touch('touchStart',[[x(i),y]]),mv=(i)=>touch('touchMove',[[x(i),y]]),end=()=>touch('touchEnd');
 const refracts=()=>nav.evaluate(n=>n.hasAttribute('data-refracting'));
 const idle=async()=>{const count=await page.evaluate(()=>window.navPaints);await page.waitForTimeout(300);assert.equal(await page.evaluate(()=>window.navPaints),count)};
 const resting=async()=>{
   await page.waitForSelector('nav.view-tabs:not([data-refracting]):not([data-pressed])',{timeout:1200});
   // The compositor can finish the opacity transition a frame after JS sleeps.
   // Count paints throughout that window, then check the final appearance.
   await idle();
   assert.deepEqual(await nav.evaluate(n=>{
     const lens=getComputedStyle(n,'::before'),selection=getComputedStyle(n.querySelector('.nav-selection'));
     return [lens.visibility,lens.opacity,lens.backdropFilter,selection.opacity,getComputedStyle(n.querySelector('canvas')).display];
   }),['hidden','0','none','1','none']);
 };
 assert.equal(await page.title(),'Running Platform');
 assert.equal(await page.locator('vite-error-overlay').count(),0);
 assert.equal(await nav.getByRole('button').count(),5);
 await resting();assert.equal(await page.evaluate(()=>window.navPaints),0);
 await start(0);await page.waitForSelector('.view-tabs[data-pressed][data-refracting]',{timeout:2000});
 const pose=()=>nav.evaluate(n=>{
   const m=new DOMMatrixReadOnly(getComputedStyle(n,'::before').transform);
   return {x:m.a,y:m.d,offset:m.e};
 });
 await page.waitForTimeout(320);
 assert.deepEqual(await pose(),{x:1.06,y:1.035,offset:0});
 await idle();assert.equal(await current(),'主页');
 await touch('touchCancel');await resting();await start(0);
 await mv(.34);await page.waitForSelector('.view-tabs[data-dragging]',{timeout:2000});
 await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 const firstInk=await nav.locator('canvas').evaluate(c=>c.toDataURL());
 await mv(.48);await page.waitForTimeout(100);
 assert.notEqual(await nav.locator('canvas').evaluate(c=>c.toDataURL()),firstInk,'same selection, different lens positions');
 assert.equal(await current(),'主页');assert.equal(await nav.locator('[data-lit]').innerText(),'主页');
 await page.waitForTimeout(300);await idle();await touch('touchCancel');await page.waitForTimeout(400);
 assert.equal(await refracts(),false);await resting();
 const selectedColor=await btn.first().evaluate(b=>getComputedStyle(b).color);
 await start(3);await page.waitForSelector('.view-tabs[data-pressed]',{timeout:1200});
 assert.equal(await current(),'主页');assert.equal(await nav.locator('[data-lit]').innerText(),'预测建议');
 assert.equal(await btn.nth(3).evaluate(b=>getComputedStyle(b).color),selectedColor);
 await touch('touchCancel');await resting();assert.equal(await nav.locator('[data-lit]').innerText(),'主页');
 // Reverse a swipe, then pick up the lens before its return has finished.
 await start(0);await page.waitForTimeout(300);
 for(const pos of [.4,.9,1.3,1.8,2.3])await mv(pos);
 const right=await pose();assert.ok(right.x>1.06&&right.y<1.035&&right.offset<0,JSON.stringify(right));
 for(const pos of [2,1.7,1.4,1.1,.8])await mv(pos);
 const left=await pose();assert.ok(left.offset>0&&left.x>1.06,JSON.stringify(left));
 await touch('touchCancel');await page.waitForTimeout(55);await start(4);await page.waitForTimeout(320);
 assert.ok(await refracts());assert.equal(await current(),'主页');
 assert.equal(await nav.locator('[data-lit]').innerText(),'鞋库');await touch('touchCancel');await resting();
 async function captured(n){await page.screenshot({path:path.join(out,'frame-'+String(n).padStart(2,'0')+'.png')})}
 if(width===390&&height===844){await page.waitForTimeout(450);await captured(0);await page.screenshot({path:path.join(out,'home.png')})}
 if(width===390&&height===500){
   await page.locator('.c1-more > summary').click();
   const original=await page.evaluate(()=>scrollY);const max=await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight);
   for(let i=0;i<=Math.min(900,max);i+=35){
     await page.evaluate(i=>window.scrollTo({top:i,behavior:'instant'}),i);await page.waitForTimeout(75);
     await page.screenshot({path:path.join(out,'scroll-real-'+i+'.png')});
   }
   await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));await page.locator('.c1-more > summary').click();await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
 }
 await start(0);let frame=1;
 for(let pos=.22;pos<=4.05;pos+=.26){await mv(Math.min(4,pos));assert.equal(await current(),'主页');if(width===390&&height===844)await captured(frame++);}
 await mv(4);assert.equal(await nav.locator('[data-lit=true]').innerText(),'鞋库');await end();await page.waitForTimeout(150);assert.equal(await current(),'鞋库');
 if(width===390&&height===844){await captured(frame++);await page.waitForTimeout(350);await captured(frame++);await page.screenshot({path:path.join(out,'shoes.png')})}
 await start(4);await mv(2);await touch('touchCancel');assert.equal(await current(),'鞋库');
 await start(1);await touch('touchMove',[[x(1),y-29]]);await end();assert.equal(await current(),'鞋库');
 await start(2);await page.waitForTimeout(620);await end();assert.equal(await current(),'鞋库');
 await start(4);await touch('touchStart',[[x(4),y,1],[x(2),y,2]]);await touch('touchMove',[[x(1),y,1],[x(2),y,2]]);await end();assert.equal(await current(),'鞋库');
 await start(1);await end();assert.equal(await current(),'记录');
 await page.waitForSelector('.view-tabs[data-pressed]',{timeout:1000});await resting();
 if(width===390&&height===844){
   await btn.nth(3).click();await page.waitForTimeout(400);
   await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
   const before=await nav.screenshot();fs.writeFileSync(path.join(out,'content-before.png'),before);
   const scrolled=await page.evaluate(()=>{const max=document.documentElement.scrollHeight-innerHeight;window.scrollTo({top:Math.min(350,max),behavior:'instant'});return max});assert.ok(scrolled>0,'record list scrolls behind fixed nav');
   await page.waitForTimeout(450);const after=await nav.screenshot();fs.writeFileSync(path.join(out,'content-after.png'),after);
   console.log('glass-check',await page.evaluate(()=>[scrollY,document.documentElement.scrollHeight,getComputedStyle(document.querySelector('.view-tabs'),'::before').backdropFilter,getComputedStyle(document.querySelector('.view-tabs'),'::after').backdropFilter]));assert.ok(!before.equals(after),'actual scrolling content changed glass pixels');
   await btn.nth(1).click();await page.waitForTimeout(220);
 }
 await page.getByRole('button',{name:'记一次',exact:true}).click();
 await page.getByRole('dialog').getByRole('button',{name:/手动记跑步/}).click();
 const distance=page.getByLabel('距离 km',{exact:true});await distance.fill('3.4');
 await start(1);await mv(3);await end();await page.waitForTimeout(120); assert.equal(confirms.length,1);assert.equal(await current(),'记录');assert.equal(await distance.inputValue(),'3.4');assert.equal(await nav.locator('[data-lit=true]').innerText(),'记录');
 allow=true;await start(1);await mv(3);await end();await page.waitForFunction(()=>document.querySelector('nav.view-tabs [aria-current=page]').textContent==='预测建议');assert.equal(confirms.length,2);
 await btn.nth(2).focus();await page.keyboard.press('Enter');assert.equal(await current(),'跑力值');await page.keyboard.press('Tab');await page.keyboard.press('Space');assert.equal(await current(),'预测建议');
 await page.touchscreen.tap(x(0),y);await page.touchscreen.tap(x(4),y);assert.equal(await current(),'鞋库');await resting();
 await page.emulateMedia({reducedMotion:'reduce'});assert.ok(parseFloat(await nav.evaluate(n=>getComputedStyle(n,'::before').transitionDuration))<.001);
 for(const media of [{reducedMotion:'reduce'},{reducedMotion:'no-preference',forcedColors:'active'}]){
   await page.emulateMedia(media);await start(4);await mv(2.5);await page.waitForTimeout(80);
   assert.equal(await refracts(),false);assert.equal(await btn.first().evaluate(b=>getComputedStyle(b).opacity),'1');
   assert.equal(await nav.evaluate(n=>getComputedStyle(n,'::before').visibility),'hidden');
   await touch('touchCancel');assert.equal(await current(),'鞋库');
 }
 await page.emulateMedia({forcedColors:'none'});
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(issues,[]);assert.deepEqual(writes,[]);console.log(width,height,'touch/keyboard/current/dirty-state/long-press/cancel/multi/rapid taps/no API writes passed');
 await ctx.close();
}}finally{await browser.close()}})().catch(e=>{console.error(e);process.exitCode=1});
