'use client'
import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/context/AuthContext'
import { kstDateStr } from '@/lib/kst'
import { youtubeId, type LessonVideo, type VideoGroup } from '@/lib/lesson-videos'
import s from '@/components/LessonVideos.module.css'

type Directory = { students: { id:number; name:string; birth_year:number|null; school:string|null }[]; classes:VideoGroup[]; memberships:{ class_id:number; student_id:number }[]; schools:{ student_id:number; school_name:string }[] }
export default function VideosPage() {
  const { role } = useAuth()
  const [tab,setTab] = useState('videos')
  const [groups,setGroups] = useState<VideoGroup[]>([])
  const [videos,setVideos] = useState<LessonVideo[]>([])
  const [directory,setDirectory] = useState<Directory>({students:[],classes:[],memberships:[],schools:[]})
  const [members,setMembers] = useState<{group_id:number;student_id:number}[]>([])
  const [groupId,setGroupId] = useState<number|null>(null)
  const [name,setName] = useState('')
  const [selected,setSelected] = useState<number[]>([])
  const [search,setSearch] = useState(''), [classFilter,setClassFilter] = useState(''), [age,setAge] = useState(''), [school,setSchool] = useState('')
  const [videoId,setVideoId] = useState<number|null>(null), [target,setTarget] = useState(''), [date,setDate] = useState(kstDateStr()), [content,setContent] = useState(''), [link,setLink] = useState('')
  const [listGroup,setListGroup] = useState('')
  const [busy,setBusy] = useState(false), [loading,setLoading] = useState(true), [error,setError] = useState(''), [message,setMessage] = useState('')
  const allowed = role === 'admin' || role === 'teacher'
  const videoForm=useRef<HTMLFormElement>(null)
  async function load() {
    const {data,error}=await supabase.rpc('staff_lesson_video_data')
    if(error)throw new Error(error.message)
    setGroups(data.groups);setVideos(data.videos);setMembers(data.members);setDirectory(data.directory)
  }
  useEffect(()=>{
    if (!allowed) return
    let active=true
    // Only mount while authorized; database policies independently enforce access.
    queueMicrotask(()=>{if(active)void load().catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)setLoading(false)})})
    return ()=>{active=false}
  },[allowed])
  async function mutate(action:()=>Promise<void>) {
    setBusy(true); setError(''); setMessage('')
    try { await action(); await load(); setMessage('저장되었습니다.') } catch(e) { setError(e instanceof Error?e.message:'처리하지 못했습니다.') } finally { setBusy(false) }
  }
  function editGroup(g?:VideoGroup) { setGroupId(g?.id??null); setName(g?.name??''); setSelected(g?members.filter(m=>m.group_id===g.id).map(m=>m.student_id):[]) }
  function resetVideo() { setVideoId(null);setContent('');setLink('') }
  const year=Number(kstDateStr().slice(0,4))
  const schoolNames=(id:number, fallback:string|null)=>[fallback,...directory.schools.filter(x=>x.student_id===id).map(x=>x.school_name)].filter(Boolean) as string[]
  const filtered=directory.students.filter(x=>x.name.includes(search.trim()) && (!classFilter||directory.memberships.some(m=>m.class_id===Number(classFilter)&&m.student_id===x.id)) && (!age||(x.birth_year&&String(year-x.birth_year+1)===age)) && (!school||schoolNames(x.id,x.school).includes(school)))
  const ages=[...new Set(directory.students.filter(x=>x.birth_year).map(x=>year-x.birth_year!+1))].sort((a,b)=>a-b)
  const schools=[...new Set(directory.students.flatMap(x=>schoolNames(x.id,x.school)))].sort()
  if(!allowed) return null
  return <div className={s.page}>
    <h1>동영상 업로드</h1><p className={s.muted}>관리자와 선생님이 그룹과 영상을 함께 관리합니다. 배정된 학생만 수업 다시보기에서 볼 수 있습니다.</p>
    <div className={s.row}>{['videos','groups'].map(t=><button key={t} className={tab===t?s.active:''} onClick={()=>setTab(t)}>{t==='videos'?'영상 관리':'그룹 관리'}</button>)}</div>
    {error&&<p role="alert" className={s.error}>{error}</p>}{message&&<p role="status">{message}</p>}
    {loading?<p>불러오는 중...</p>:tab==='groups'?<div className={s.grid}>
      <section className={s.card}><h2>공유 그룹 ({groups.length})</h2><button disabled={busy} onClick={()=>editGroup()}>+ 새 그룹</button>{groups.map(g=><div key={g.id} style={{marginTop:10}}><button disabled={busy} className={groupId===g.id?s.active:''} onClick={()=>editGroup(g)}>{g.name} · {members.filter(m=>m.group_id===g.id).length}명</button></div>)}</section>
      <form className={s.card} onSubmit={e=>{e.preventDefault();void mutate(async()=>{const {data,error}=await supabase.rpc('save_video_group',{p_id:groupId,p_name:name.trim(),p_students:selected});if(error)throw error;setGroupId(data)})}}>
        <h2>{groupId?'그룹 수정':'새 그룹 만들기'}</h2><label>그룹 이름<input required maxLength={100} value={name} onChange={e=>setName(e.target.value)}/></label>
        <p className={s.muted}>조건으로 학생을 찾고 선택하세요. 조건을 바꿔도 선택은 유지됩니다. 나중에 추가된 학생도 이전 영상을 볼 수 있습니다.</p>
        <div className={s.row}><input aria-label="학생 이름 검색" placeholder="학생 이름 검색" value={search} onChange={e=>setSearch(e.target.value)}/>
          <select aria-label="반별" value={classFilter} onChange={e=>setClassFilter(e.target.value)}><option value="">모든 반</option>{directory.classes.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select aria-label="나이별" value={age} onChange={e=>setAge(e.target.value)}><option value="">모든 나이</option>{ages.map(a=><option key={a} value={a}>{a}세</option>)}</select>
          <select aria-label="학교별" value={school} onChange={e=>setSchool(e.target.value)}><option value="">모든 학교</option>{schools.map(x=><option key={x}>{x}</option>)}</select></div>
        <div className={s.row}><span>선택 {selected.length}명 / 검색 {filtered.length}명</span><button type="button" onClick={()=>setSelected([...new Set([...selected,...filtered.map(x=>x.id)])])}>검색 결과 전체 선택</button><button type="button" onClick={()=>setSelected(selected.filter(id=>!filtered.some(x=>x.id===id)))}>검색 결과 선택 해제</button><button type="button" onClick={()=>setSelected([])}>모두 해제</button></div>
        <div className={s.list}>{filtered.length===0&&<p className={s.muted}>조건에 맞는 학생이 없습니다.</p>}{filtered.map(x=><label className={s.student} key={x.id}><input type="checkbox" checked={selected.includes(x.id)} onChange={e=>setSelected(e.target.checked?[...selected,x.id]:selected.filter(id=>id!==x.id))}/><span>{x.name} <small className={s.muted}>{x.birth_year?`${year-x.birth_year+1}세 · `:''}{schoolNames(x.id,x.school).join(', ')||'학교 미등록'}</small></span></label>)}</div>
        <div className={s.row} style={{marginTop:16}}><button className={s.primary} disabled={busy||!name.trim()}>그룹 저장</button>{groupId&&<button type="button" disabled={busy} onClick={()=>{if(confirm('그룹과 그룹의 모든 영상이 삭제됩니다. 삭제할까요?'))void mutate(async()=>{const {error}=await supabase.from('video_groups').delete().eq('id',groupId);if(error)throw error;editGroup()})}}>그룹 삭제</button>}</div>
      </form>
    </div>:<>
      <form ref={videoForm} className={s.card} onSubmit={e=>{e.preventDefault();const id=youtubeId(link);if(!id){setError('올바른 유튜브 영상 링크를 입력해 주세요.');return}void mutate(async()=>{const row={group_id:Number(target),lesson_date:date,content:content.trim(),youtube_id:id};const {error}=await(videoId?supabase.from('lesson_videos').update(row).eq('id',videoId):supabase.from('lesson_videos').insert(row));if(error)throw error;resetVideo()})}}>
        <h2>{videoId?'영상 수정':'영상 등록'}</h2><div className={s.row}><label>공유 그룹<select required value={target} onChange={e=>setTarget(e.target.value)}><option value="">그룹 선택</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label><label>수업 날짜<input type="date" required value={date} onChange={e=>setDate(e.target.value)}/></label></div>
        <label>수업 내용<textarea required maxLength={5000} value={content} onChange={e=>setContent(e.target.value)} placeholder="예: 이차방정식의 근과 계수의 관계"/></label><label>유튜브 링크<input type="url" required value={link} onChange={e=>setLink(e.target.value)} placeholder="https://www.youtube.com/watch?v=..."/></label>
        <div className={s.row}><button className={s.primary} disabled={busy||!groups.length||!content.trim()}>{videoId?'수정 저장':'영상 등록'}</button>{videoId&&<button type="button" disabled={busy} onClick={resetVideo}>취소</button>}</div>{!groups.length&&<p className={s.muted}>그룹 관리에서 그룹을 먼저 만들어 주세요.</p>}
      </form>
      <div className={s.row}><h2 style={{margin:0}}>등록된 영상</h2><select aria-label="영상 그룹 필터" value={listGroup} onChange={e=>setListGroup(e.target.value)}><option value="">전체 그룹</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></div>
      {videos.filter(v=>!listGroup||v.group_id===Number(listGroup)).map(v=><article className={s.card} key={v.id}><p className={s.muted}>{v.lesson_date} · {groups.find(g=>g.id===v.group_id)?.name}</p><p style={{whiteSpace:'pre-wrap'}}>{v.content}</p><div className={s.row}><a href={`https://www.youtube.com/watch?v=${v.youtube_id}`} target="_blank" rel="noopener noreferrer">영상 확인 ↗</a><button disabled={busy} onClick={()=>{setVideoId(v.id);setTarget(String(v.group_id));setDate(v.lesson_date);setContent(v.content);setLink(`https://www.youtube.com/watch?v=${v.youtube_id}`);videoForm.current?.scrollIntoView({behavior:'smooth',block:'start'});}}>수정</button><button disabled={busy} onClick={()=>{if(confirm('이 영상을 삭제할까요?'))void mutate(async()=>{const {error}=await supabase.from('lesson_videos').delete().eq('id',v.id);if(error)throw error})}}>삭제</button></div></article>)}
      {!videos.some(v=>!listGroup||v.group_id===Number(listGroup))&&<p className={s.muted}>등록된 영상이 없습니다.</p>}
    </>}
  </div>
}
