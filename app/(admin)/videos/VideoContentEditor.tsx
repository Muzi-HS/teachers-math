'use client'
import type { VideoEntry } from '@/lib/lesson-videos'
import s from './videos.module.css'

type Props = {
  editing:boolean; busy:boolean; mode:'shared'|'individual'; content:string; link:string; entries:VideoEntry[]
  onMode:(mode:'shared'|'individual')=>void
  onContent:(value:string)=>void; onLink:(value:string)=>void
  onEntry:(index:number,field:keyof VideoEntry,value:string)=>void
  onEntries:(entries:VideoEntry[])=>void
}
export default function VideoContentEditor(p:Props) {
  return <fieldset className={s.contentEditor} disabled={p.busy}>
    {!p.editing&&<>
      <div className={s.sectionTitle}><h3>수업 내용 작성 방식</h3></div>
      <div className="section-tabs" style={{marginBottom:16}} role="group" aria-label="수업 내용 작성 방식">
        <button type="button" aria-pressed={p.mode==='shared'} onClick={()=>p.onMode('shared')}>일괄 작성</button>
        <button type="button" aria-pressed={p.mode==='individual'} onClick={()=>p.onMode('individual')}>영상별 작성</button>
      </div>
    </>}
    {p.editing||p.mode==='shared'?<>
      <label className={s.field}>{p.editing?'수업 내용':'공통 수업 내용'}<textarea required maxLength={5000} value={p.content} onChange={e=>p.onContent(e.target.value)} placeholder="수업 주제와 학습 내용을 입력하세요."/></label>
      <label className={s.field}>유튜브 링크{p.editing?<input type="url" required value={p.link} onChange={e=>p.onLink(e.target.value)} placeholder="https://www.youtube.com/watch?v=..."/>:<textarea required value={p.link} onChange={e=>p.onLink(e.target.value)} placeholder="유튜브 링크를 한 줄에 하나씩 입력하세요." rows={4}/>}</label>
    </>:<>
      <div className={s.entrySummary}><span>등록할 영상 <strong>{p.entries.length}개</strong></span></div>
      {p.entries.map((entry,index)=><section className={s.videoEntry} key={index} aria-label={`영상 ${index+1}`}>
        <div className={s.entryHeader}><h3><span>{index+1}</span>영상 {index+1}</h3><button type="button" disabled={p.entries.length===1} aria-label={`영상 ${index+1} 삭제`} onClick={()=>p.onEntries(p.entries.filter((_,i)=>i!==index))}>삭제</button></div>
        <label className={s.field}>유튜브 링크<input type="url" required value={entry.link} onChange={e=>p.onEntry(index,'link',e.target.value)} placeholder="https://www.youtube.com/watch?v=..."/></label>
        <label className={s.field}>수업 내용<textarea required maxLength={5000} value={entry.content} onChange={e=>p.onEntry(index,'content',e.target.value)} placeholder="이 영상의 수업 내용을 입력하세요." rows={3}/></label>
      </section>)}
      <button type="button" className={s.addEntry} onClick={()=>p.onEntries([...p.entries,{link:'',content:p.content}])}>＋ 영상 추가</button>
    </>}
  </fieldset>
}
