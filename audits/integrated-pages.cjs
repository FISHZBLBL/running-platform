const fs=require('fs'),path=require('path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
const dist=path.resolve('dist'),out=path.resolve('../integrated-qa-1226');
(async()=>{let b=await chromium.launch({headless:true,executablePath:process.env.BROWSER_BIN});
try{for(const [width,height] of [[390,844],[320,568]]){
const ctx=await b.newContext({viewport:{width,height},locale:'zh-CN',deviceScaleFactor:1});const p=await ctx.newPage();p.setDefaultTimeout(6000);let err=[],writes=[];p.on('pageerror',e=>err.push(String(e)));
const now=new Date(),date=now.toISOString(),day=date.slice(0,10);
const runs=Array.from({length:14},(_,i)=>{let d=new Date(Date.now()-i*86400000*2).toISOString();return{id:'sim-'+i,dateTime:d,localDate:d.slice(0,10),distanceKm:5+i/3,durationSec:1800+100*i,avgPaceSecPerKm:360,avgCadenceSpm:160,avgHeartRateBpm:145+i,avgPowerW:154,weather:{temperatureC:15,humidityPct:35,aqi:20},notes:'',splits:[],screenshotKeys:[],createdAt:d,updatedAt:d,shoeId:i%2?'demo-shoe':null}});
await ctx.route('**/*',async r=>{const u=new URL(r.request().url()),x=u.pathname;if(u.hostname!=='running.test')return r.abort();if(!x.startsWith('/api/')){const f=path.join(dist,x=='/'?'index.html':x);if(!f.startsWith(dist)||!fs.existsSync(f)||x.startsWith('/local-preview-'))return r.fulfill({status:404,body:''});return r.fulfill({path:f})}
if(r.request().method()!=='GET'){writes.push(r.request().method()+' '+x);return r.fulfill({status:403,body:''})}let data=x==='/api/me'?{user:{username:'演示跑者'}}:x==='/api/runs'?{runs}:x==='/api/weights'?{weights:[{date:day,weightKg:75}]}:x==='/api/shoes'?{shoes:[{id:'demo-shoe',name:'测试跑鞋',createdAt:date,updatedAt:date,photoKey:null,photoUrl:null}]}:x==='/api/runner-profile'?{profile:null}:x==='/api/ai-settings/deepseek'?{deepseek:{configured:false,customPrompt:'',maskedKey:null}}:x.includes('prediction-target')?{targetConfig:null,target:null}:{};return r.fulfill({json:data})});
await p.goto('https://running.test/');await p.locator('main').waitFor();for(const [i,name] of ['主页','记录','跑力值','预测建议','鞋库'].entries()){
await p.getByRole('button',{name,exact:true}).first().click();await p.waitForTimeout(500);
assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name+' horizontal scrolling '+width);
assert.equal(await p.locator('#run-start').count(),0);await p.screenshot({path:path.join(out,'全站-'+width+'-'+(i+1)+'-'+name+'.png')});
}assert.deepEqual(writes,[]);assert.deepEqual(err,[]);await ctx.close();console.log(width+' all five pages passed');}
}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
