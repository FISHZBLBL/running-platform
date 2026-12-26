import {useEffect,useRef} from "react";
import {Activity,ChevronDown,ChevronRight,Images,Pencil,Weight,X} from "lucide-react";
import {runLocalDate} from "@shared/runDates";
import type {RunningRecord,WeightRecord,RunningShoe} from "@shared/types";
export function RecordSummary({runs,weights,shoes,loaded,onLatest}:{runs:RunningRecord[];weights:WeightRecord[];shoes:RunningShoe[];loaded:Partial<Record<"runs"|"weights"|"shoes",boolean>>;onLatest:(id:string)=>void}){
 const latest=runs[0];return <details className="rn-summary"><summary><span><Activity size={17}/>累计记录</span><small>查看统计 <ChevronDown size={15}/></small></summary>
 <div className="rn-counts">{[[loaded.runs?runs.length:"—","跑步次数"],[loaded.weights?weights.length:"—","体重记录"],[loaded.shoes?shoes.length:"—","跑鞋数量"]].map(([n,l])=><div key={l}><b>{n}</b><small>{l}</small></div>)}</div>
 {latest&&<button className="rn-latest" onClick={()=>onLatest(latest.id)}>最近一次跑步<span>{runLocalDate(latest)} · {latest.distanceKm.toFixed(2)} km <ChevronRight size={15}/></span></button>}</details>
}
export function RecordPicker({onClose,onChoose}:{onClose:()=>void;onChoose:(m:"screenshot"|"manual"|"weight")=>void}){
 const ref=useRef<HTMLDialogElement>(null);useEffect(()=>{const el=ref.current;el?.showModal();const before=document.documentElement.style.overflow;document.documentElement.style.overflow="hidden";return ()=>{el?.close();document.documentElement.style.overflow=before;};},[]);
 return <dialog ref={ref} className="rn-picker" aria-labelledby="rn-picker-title" onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target!==e.currentTarget)return;const r=e.currentTarget.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)onClose();}}>
 <header><h2 id="rn-picker-title">记一次</h2><button aria-label="关闭录入选择" onClick={onClose}><X size={20}/></button></header>
 {([[Images,"screenshot","截图识别","从跑步截图填入数据"],[Pencil,"manual","手动记跑步","填写本次训练"],[Weight,"weight","记体重","记录一次称重"]] as const).map(([Icon,id,title,detail])=><button key={id} className={"rn-mode "+id} onClick={()=>onChoose(id)}><i><Icon size={22}/></i><span><b>{title}</b><small>{detail}</small></span><ChevronRight size={16}/></button>)}</dialog>
}