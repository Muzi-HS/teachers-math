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
      <div className={s.modeSwitch} role="group" aria-label="수업 내용 작성 방식">
        <button type="button" aria-pressed={p.mode==='shared'} onClick={()=>p.onMode('shared')}><strong>일괄 작성</strong><span>모든 영상에 같은 내용</span></button>
        <button type="button" aria-pressed={p.mode==='individual'} onClick={()=>p.onMode('individual')}><strong>영상별 작성</strong><span>링크마다 다른 내용</span></button>
      </div>
    </>}
    {p.editing||p.mode==='shared'?<>
      <label className={s.field}>{p.editing?'수업 내용':'공통 수업 내용'}<textarea required maxLength={5000} value={p.content} onChange={e=>p.onContent(e.target.value)} placeholder="수업 주제와 학습 내용을 입력하세요."/></label>
      <label className={s.field}>유튜브 링크{p.editing?<input type="url" required value={p.link} onChange={e=>p.onLink(e.target.value)} placeholder="https://www.youtube.com/watch?v=..."/>:<textarea required value={p.link} onChange={e=>p.onLink(e.target.value)} placeholder="유튜브 링크를 한 줄에 하나씩 입력하세요." rows={4}/>}</label>
      <p className={s.hint}>{p.editing?'해당 영상의 링크와 수업 내용을 수정합니다.':'한 줄에 링크 하나씩 입력하세요. 영상별 작성으로 전환하면 공통 내용을 각 영상에 채워 드립니다.'}</p>
    </>:<>
      <div className={s.entrySummary}><span>등록할 영상 <strong>{p.entries.length}개</strong></span><span>그룹과 수업 날짜는 공통 적용</span></div>
      {p.entries.map((entry,index)=><section className={s.videoEntry} key={index} aria-label={`영상 ${index+1}`}>
        <div className={s.entryHeader}><h3><span>{index+1}</span>영상 {index+1}</h3><button type="button" disabled={p.entries.length===1} aria-label={`영상 ${index+1} 삭제`} onClick={()=>p.onEntries(p.entries.filter((_,i)=>i!==index))}>삭제</button></div>
        <label className={s.field}>유튜브 링크<input type="url" required value={entry.link} onChange={e=>p.onEntry(index,'link',e.target.value)} placeholder="https://www.youtube.com/watch?v=..."/></label>
        <label className={s.field}>수업 내용<textarea required maxLength={5000} value={entry.content} onChange={e=>p.onEntry(index,'content',e.target.value)} placeholder="이 영상의 수업 내용을 입력하세요." rows={3}/></label>
      </section>)}
      <button type="button" className={s.addEntry} onClick={()=>p.onEntries([...p.entries,{link:'',content:p.content}])}>＋ 영상 추가</button>
      <p className={s.hint}>공통 내용이 있다면 새 영상에 자동으로 채워집니다. 일괄 작성으로 잠시 전환해도 기존 영상별 내용은 유지됩니다.</p>
    </>}
  </fieldset>
}
