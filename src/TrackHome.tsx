import {useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {ChevronLeft,ChevronRight,Plus} from "lucide-react";
import {buildWeekSummary,calendarDateFromDateTime,runLocalDate} from "@shared/runDates";
import type {RunningRecord} from "@shared/types";
import {lapLabel,meters,shiftDate,stadiumPoint,trackMotion} from "./trackMath";
const lanes=[{r:132,c:'#ff3677',n:136},{r:122,c:'#f3e924',n:129},{r:112,c:'#a5f224',n:122},{r:102,c:'#22dbeb',n:115}];
const dots=lanes.map(({r,c,n})=>Array.from({length:n},(_,i)=>{const [x,y]=stadiumPoint(i/n,r);return <circle key={i} cx={x} cy={y} r="2.75" fill={c}/>;}));
// Rounded LED segments perforated by a fine dot matrix, scalable without bitmap assets.
const segments = ["M2.4 1.3H8","M9.2 2.8v4.6","M9.2 9.4V14","M8 15.5H2.4","M1.2 14V9.4","M1.2 7.4V2.8","M2.4 8.4H8"];
const segmentKeys=["abcdef","bc","abdeg","abcdg","bcfg","acdfg","acdefg","abc","abcdefg","abcdfg"];
function Display({text}:{text:string}) {
 let offset=0; const content=text.split('').map((c,i)=>{const x=offset;offset+=c==='.'?3.5:12;
 return <g key={i} transform={'translate('+x+' 0)'}>{c==='.'?<circle cx="1.5" cy="15.4" r=".7" fill="white"/>:segments.map((d,k)=>segmentKeys[Number(c)].includes('abcdefg'[k])?<path key={k} d={d} stroke="white" strokeWidth="1.9" strokeLinecap="round" fill="none"/>:null)}</g>});
 return <svg aria-hidden="true" className="c1-led" viewBox={'0 0 '+offset+' 17'}><defs><pattern id="c1-led-dot" width="1.18" height="1.18" patternUnits="userSpaceOnUse"><circle cx=".59" cy=".59" r=".48" fill="white"/></pattern><mask id="c1-led-mask">{content}</mask></defs><rect width={offset} height="17" fill="url(#c1-led-dot)" mask="url(#c1-led-mask)"/></svg>;
}
const memory=new Map<string,number>();
function Track({distance,identity,status}:{distance:number;identity:string;status:string}) {
 const total=meters(distance), [pos,setPos]=useState(total),[replay,setReplay]=useState(0),last=useRef(0);
 // Synchronize a week change before paint so the previous week's position never flashes.
 useLayoutEffect(()=>{
   if(status){setPos(0);return;}
   const manual=replay!==last.current;last.current=replay;
   const prev=memory.get(identity),reduce=window.matchMedia('(prefers-reduced-motion: reduce)');
   const start=manual||prev===undefined?Math.max(0,total-800):Math.min(total,Math.max(prev,total-800));
   let raf=0,stopped=false,epoch:number|undefined;
   const finish=()=>{stopped=true;cancelAnimationFrame(raf);setPos(total);memory.set(identity,total)};
   if(reduce.matches||document.hidden||start===total){finish();return;}
   const tick=(now:number)=>{
     if(stopped)return;
     if(reduce.matches||document.hidden){finish();return;}
     epoch??=now;
     const {position,done}=trackMotion(start,total,now-epoch);
     if(done){finish();return;}
     setPos(position);raf=requestAnimationFrame(tick);
   };
   const preference=()=>{if(reduce.matches)finish()};
   const visibility=()=>{if(document.hidden)finish()};
   setPos(start);reduce.addEventListener('change',preference);document.addEventListener('visibilitychange',visibility);
   raf=requestAnimationFrame(tick);
   return ()=>{stopped=true;cancelAnimationFrame(raf);reduce.removeEventListener('change',preference);document.removeEventListener('visibilitychange',visibility)};
 },[total,identity,replay,status]);
 const ended=pos>=total;const [px,py]=stadiumPoint(pos/400,112);const [fx,fy]=stadiumPoint(0,132);
 return <button type="button" className={"c1-track"+(distance>=100?" c1-track--wide-value":"")} onClick={()=>setReplay(s=>s+1)} disabled={!!status||total===0} aria-label={status||('跑量 '+distance.toFixed(1)+' 公里，折合 '+lapLabel(total)+' 圈。点击重播所选周的末段里程。')}><svg className="c1-stadium" aria-hidden="true" viewBox="-188 -235 376 470"><defs><radialGradient id="c1-light"><stop stopColor="#fff"/><stop offset=".17" stopColor="#edff98"/><stop offset=".35" stopColor="#b5f51d" stopOpacity=".7"/><stop offset="1" stopColor="#b5f51d" stopOpacity="0"/></radialGradient><pattern id="c1-flag" width="8" height="8" patternUnits="userSpaceOnUse"><rect width="8" height="8" fill="#292a29"/><path fill="#f6f6f6" d="M0 0h4v4H0zM4 4h4v4H4z"/></pattern></defs><g transform="rotate(15)">{dots.map((ring,i)=><g key={i}>{ring}</g>)}<g transform={'translate('+fx+' '+fy+')'}><path stroke="#eee" strokeWidth="2" d="M0 6v-31"/><path d="M1 -24q5 -4 10 0t11 -1v13q-6 4 -11 1t-10 0z" fill="url(#c1-flag)"/></g><circle cx={px} cy={py} r="18" fill="url(#c1-light)"/><circle cx={px} cy={py} r="4" fill="#fff"/></g></svg><span className="c1-track-label" aria-hidden="true">{status?<strong>{status}</strong>:<><Display text={ended?lapLabel(total):String(Math.floor(pos/400))}/><span className="c1-laps">等效圈</span><span className="c1-track-distance"><span className="c1-distance-km">{distance.toFixed(1)} km</span> <i>·</i> <span className="c1-lap-unit">400 m/圈</span></span></>}</span></button>
}
const compact=(date:string)=>date.slice(5).replace('-','.');
const today=()=>calendarDateFromDateTime(new Date().toISOString());
type Props={runs:RunningRecord[];username:string;ready:boolean;failed:boolean;onAdd:()=>void;onHistory:(run:RunningRecord)=>void};
export function TrackHome({runs,username,ready,failed,onAdd,onHistory}:Props){
 const [day,setDay]=useState(today),[offset,setOffset]=useState(0),[daily,setDaily]=useState(false);
 useEffect(()=>{const fn=()=>setDay(today());document.addEventListener('visibilitychange',fn);const t=setInterval(fn,60000);return()=>{clearInterval(t);document.removeEventListener('visibilitychange',fn)}},[]);
 const week=useMemo(()=>buildWeekSummary(runs,shiftDate(day,offset*7)),[runs,day,offset]);

 const start=week.days[0].date,end=week.days[6].date;
 const latest=useMemo(()=>runs.filter(r=>runLocalDate(r)>=start&&runLocalDate(r)<=end&&r.distanceKm>0).sort((a,b)=>b.dateTime.localeCompare(a.dateTime))[0],[runs,start,end]);
 const sec=Math.round(latest?.avgPaceSecPerKm||0);const pace=sec?Math.floor(sec/60)+'′'+String(sec%60).padStart(2,'0')+'″/km':'—';
 const status=failed?'暂未载入':!ready?'载入中':'';
 return <section className="c1-page" aria-label="跑步概览"><header className="c1-header"><h1>{offset===0?'本周跑步':'每周跑步'}</h1><button type="button" className="c1-add" onClick={onAdd}><Plus size={18}/>记跑步</button></header>
 <div className="c1-period"><button aria-label="上一周" onClick={()=>setOffset(n=>n-1)}><ChevronLeft/></button><button className="c1-date" aria-label="展开或收起本周每日跑量（只读）" aria-expanded={daily} onClick={()=>setDaily(s=>!s)}>{compact(start)} – {compact(end)}</button><button aria-label="下一周" disabled={!offset} onClick={()=>setOffset(n=>Math.min(0,n+1))}><ChevronRight/></button></div>
 {daily&&<ol className="c1-days" aria-label="每日跑量">{week.days.map((d,i)=><li key={d.date}><span>周{'一二三四五六日'[i]}</span><b>{status?'—':d.distanceKm.toFixed(1)}</b><small>km</small></li>)}</ol>}
 <div className="c1-dashboard"><Track distance={week.distanceKm} identity={username+':'+start} status={status}/><div className="c1-data"><div className="c1-stats"><div><span>{offset?'当周':'本周'}</span><strong>{status?'—':week.runCount}<small> 次</small></strong></div><div><span>最长</span><strong>{status?'—':week.longestDistanceKm.toFixed(1)}<small> km</small></strong></div></div><button className="c1-recent" type="button" onClick={latest?()=>onHistory(latest):onAdd}><span>最近一次</span><b>{latest?compact(runLocalDate(latest))+' · '+latest.distanceKm.toFixed(1)+' km · '+pace:status||'暂无记录，去记跑步'}</b><ChevronRight size={19}/></button></div></div></section>
}