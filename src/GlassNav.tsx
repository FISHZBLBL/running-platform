import {useEffect,useRef,useState,type CSSProperties,type PointerEvent as ReactPointer} from "react";
import {NavIcon} from "./NavIcon";

const tabs=[["home","主页"],["records","记录"],["vdot","跑力值"],["prediction","预测建议"],["shoes","鞋库"]] as const;
type Page=(typeof tabs)[number][0];
type Press={id:number;x:number;y:number;at:number;first:number;step:number;drag:boolean};
const clamp=(n:number)=>Math.max(0,Math.min(tabs.length-1,n));
export function GlassNav({active,onSelect}:{active:Page;onSelect:(page:Page)=>void}){
  const nav=useRef<HTMLElement>(null),press=useRef<Press|null>(null),blocked=useRef(false);
  const [hover,setHover]=useState<number|null>(null);
  const index=tabs.findIndex(([p])=>p===active);
  function reset(){
    press.current=null;
    nav.current?.style.removeProperty("--glass-position");
    nav.current?.removeAttribute("data-dragging");
    setHover(null);
  }
  function cancel(){if(press.current)blocked.current=true;reset();}
  useEffect(()=>{
    const blur=()=>cancel(), visibility=()=>{if(document.hidden)cancel()};
    const otherFinger=(e:PointerEvent)=>{if(press.current&&e.pointerId!==press.current.id)cancel()};
    window.addEventListener("pointerdown",otherFinger,true);window.addEventListener("blur",blur);document.addEventListener("visibilitychange",visibility);
    return ()=>{window.removeEventListener("pointerdown",otherFinger,true);window.removeEventListener("blur",blur);document.removeEventListener("visibilitychange",visibility)};
  },[]);
  function down(e:ReactPointer<HTMLElement>){
    if(press.current||!e.isPrimary){cancel();blocked.current=true;return;}
    if(e.button!==0)return;
    blocked.current=false;
    const buttons=e.currentTarget.querySelectorAll("button");
    const b=buttons[0].getBoundingClientRect(), next=buttons[1].getBoundingClientRect();
    if(!b.width)return;
    press.current={id:e.pointerId,x:e.clientX,y:e.clientY,at:performance.now(),first:b.x+b.width/2,step:next.x-b.x,drag:false};
    // Preserve native tap targeting. Capture the original button, not the nav.
    (e.target as HTMLElement).closest("button")?.setPointerCapture(e.pointerId);
  }
  function move(e:ReactPointer<HTMLElement>){
    const p=press.current;if(!p||p.id!==e.pointerId)return;
    const dx=Math.abs(e.clientX-p.x),dy=Math.abs(e.clientY-p.y);
    if(!p.drag){
      if(dy>8&&dy>=dx){cancel();return;}
      if(dx<7||dx<dy*1.25)return;
      if(performance.now()-p.at>550){cancel();return;}
      p.drag=true;blocked.current=true;nav.current?.setAttribute("data-dragging","");
    }
    const r=e.currentTarget.getBoundingClientRect();
    if(e.clientY<r.top-36||e.clientY>r.bottom+36){cancel();return;}
    const pos=clamp((e.clientX-p.first)/p.step);
    e.currentTarget.style.setProperty("--glass-position",String(pos));
    setHover(Math.round(pos));
  }
  function up(e:ReactPointer<HTMLElement>){
    const p=press.current;if(!p||p.id!==e.pointerId)return;
    if(!p.drag&&performance.now()-p.at>550)blocked.current=true;
    const next=Math.round(clamp((e.clientX-p.first)/p.step));
    reset();
    if(p.drag&&next!==index)onSelect(tabs[next][0]);
  }
  return <nav ref={nav} className="view-tabs" aria-label="页面切换" style={{"--glass-tab-index":index} as CSSProperties}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={cancel}
    onLostPointerCapture={e=>{if(press.current?.id===e.pointerId)cancel()}}
    onContextMenu={e=>{e.preventDefault();cancel()}}
    onClickCapture={e=>{if(e.detail!==0&&blocked.current){e.preventDefault();e.stopPropagation()}}}>
    {tabs.map(([page,label],i)=><button key={page} type="button" className={page===active?"active":""}
      data-lit={(hover??index)===i?"true":undefined} aria-current={page===active?"page":undefined}
      onClick={()=>onSelect(page)}><NavIcon index={i} selected={(hover??index)===i}/>{label}</button>)}
  </nav>;
}
