'use client'
import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/context/AuthContext'
import { kstDateStr } from '@/lib/kst'
import { youtubeIds, youtubeId, individualVideoRows, type VideoEntry, type LessonVideo, type VideoGroup } from '@/lib/lesson-videos'
import s from './videos.module.css'
import { useMobileMode } from '@/context/MobileModeContext'
import VideoContentEditor from './VideoContentEditor'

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
  const [contentMode,setContentMode]=useState<'shared'|'individual'>('shared')
  const [entries,setEntries]=useState<VideoEntry[]>([])
  const [busy,setBusy] = useState(false), [loading,setLoading] = useState(true), [error,setError] = useState(''), [message,setMessage] = useState('')
  const allowed = role === 'admin' || role === 'teacher'
  const { mobileMode } = useMobileMode()
  const groupDialog=useRef<HTMLDialogElement>(null)
  const videoDialog=useRef<HTMLDialogElement>(null)
  const [query,setQuery]=useState('')
  const [selectedOnly,setSelectedOnly]=useState(false)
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
  function editGroup(g?:VideoGroup) { setError('');setMessage('');setSearch('');setClassFilter('');setAge('');setSchool('');setSelectedOnly(false);groupDialog.current?.showModal(); setGroupId(g?.id??null); setName(g?.name??''); setSelected(g?members.filter(m=>m.group_id===g.id).map(m=>m.student_id):[]) }
  function resetVideo() { setVideoId(null);setContent('');setLink('') }
  const year=Number(kstDateStr().slice(0,4))
  const schoolNames=(id:number, fallback:string|null)=>[fallback,...directory.schools.filter(x=>x.student_id===id).map(x=>x.school_name)].filter(Boolean) as string[]
  const filtered=directory.students.filter(x=>(!selectedOnly||selected.includes(x.id)) && x.name.includes(search.trim()) && (!classFilter||directory.memberships.some(m=>m.class_id===Number(classFilter)&&m.student_id===x.id)) && (!age||(x.birth_year&&String(year-x.birth_year+1)===age)) && (!school||schoolNames(x.id,x.school).includes(school)))
  const ages=[...new Set(directory.students.filter(x=>x.birth_year).map(x=>year-x.birth_year!+1))].sort((a,b)=>a-b)
  const schools=[...new Set(directory.students.flatMap(x=>schoolNames(x.id,x.school)))].sort()
  function openVideo(v?:LessonVideo) {
    setError('');setMessage('')
    setContentMode('shared');setEntries([])
    setVideoId(v?.id??null);setTarget(v?String(v.group_id):listGroup);setDate(v?.lesson_date??kstDateStr());setContent(v?.content??'');setLink(v?`https://www.youtube.com/watch?v=${v.youtube_id}`:'')
    videoDialog.current?.showModal()
  }
  function switchContentMode(mode:'shared'|'individual') {
    if(mode===contentMode)return
    setError('')
    if(mode==='individual') {
      if(entries.length&&link===entries.map(e=>e.link).join('\n')) {setContentMode(mode);return}
      try {
        const ids=link.trim()?youtubeIds(link):[]
        setEntries(ids.length?ids.map(id=>({link:`https://www.youtube.com/watch?v=${id}`,content:entries.find(e=>youtubeId(e.link)===id)?.content??content})):entries.length?entries:[{link:'',content}])
      } catch(e) {setError(e instanceof Error?e.message:'링크를 확인해 주세요.');return}
    } else {
      setLink(entries.map(e=>e.link).join('\n'))
    }
    setContentMode(mode)
  }
  function updateEntry(index:number,field:keyof VideoEntry,value:string) {
    setEntries(entries.map((entry,i)=>i===index?{...entry,[field]:value}:entry))
  }
  async function saveVideos() {
    let videoRows: {youtube_id:string;content:string}[]
    try {
      if(!videoId&&contentMode==='individual')videoRows=individualVideoRows(entries)
      else {
        const ids=youtubeIds(link)
        if (videoId && ids.length !== 1) throw new Error('영상 수정 시에는 링크를 하나만 입력해 주세요.')
        if(!content.trim())throw new Error('수업 내용을 입력해 주세요.')
        videoRows=ids.map(id=>({youtube_id:id,content:content.trim()}))
      }
    } catch (e) { setError(e instanceof Error ? e.message : '유튜브 링크를 확인해 주세요.'); return }
    await mutate(async()=>{
      const rows=videoRows.map(row=>({...row,group_id:Number(target),lesson_date:date}))
      const {error}=await(videoId?supabase.from('lesson_videos').update(rows[0]).eq('id',videoId):supabase.from('lesson_videos').insert(rows))
      if(error)throw error
      resetVideo();videoDialog.current?.close()
    })
  }
  const visibleVideos=videos.filter(v=>(!listGroup||v.group_id===Number(listGroup))&&(`${v.content} ${groups.find(g=>g.id===v.group_id)?.name??''}`).includes(query.trim()))
  const visibleGroups=groups.filter(g=>g.name.includes(query.trim()))
  if(!allowed) return null
  return <div className={`${s.page} ${mobileMode?s.mobile:''}`}>
    <header className={s.header}>
      <div><h1>동영상 업로드</h1><p>그룹별 수업 영상을 등록하고 학생에게 공유하세요.</p></div>
      <button className={s.primary} disabled={busy||loading} onClick={()=>tab==='groups'?editGroup():openVideo()}><span aria-hidden="true">＋</span> {tab==='groups'?'그룹 만들기':'영상 등록'}</button>
    </header>
    <nav className={s.tabs} aria-label="동영상 관리 메뉴">{['videos','groups'].map(t=><button key={t} aria-current={tab===t?'page':undefined} className={tab===t?s.active:''} onClick={()=>{setTab(t);setQuery('')}}>{t==='videos'?'영상 관리':'그룹 관리'}<span>{t==='videos'?videos.length:groups.length}</span></button>)}</nav>
    {error&&<p role="alert" className={s.error}>{error}</p>}{message&&<p role="status" className={s.notice}>{message}</p>}
    <section className={s.panel}>
      <div className={s.panelHeader}><h2>{tab==='videos'?'전체 영상':'공유 그룹'} <span>{tab==='videos'?visibleVideos.length:visibleGroups.length}개</span></h2>{tab==='groups'&&<span className={s.hint}>관리자 · 선생님 공동 관리</span>}</div>
      <div className={s.toolbar}>
        <div className={s.search}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/></svg><input aria-label="목록 검색" placeholder={tab==='videos'?'수업 내용 또는 그룹 검색...':'그룹 이름 검색...'} value={query} onChange={e=>setQuery(e.target.value)}/></div>
        {tab==='videos'&&<select aria-label="영상 그룹 필터" value={listGroup} onChange={e=>setListGroup(e.target.value)}><option value="">전체 그룹</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select>}
      </div>
      {loading?<div className={s.empty}>불러오는 중...</div>:tab==='videos'?<div className={s.tableWrap}><table><thead><tr><th>수업 날짜</th><th>그룹</th><th>수업 내용</th><th className={s.actionsHead}>관리</th></tr></thead><tbody>
        {visibleVideos.map(v=><tr key={v.id}><td className={s.date}>{v.lesson_date}</td><td><span className={s.badge}>{groups.find(g=>g.id===v.group_id)?.name}</span></td><td className={s.content}>{v.content}</td><td><div className={s.actions}><a href={`https://www.youtube.com/watch?v=${v.youtube_id}`} target="_blank" rel="noopener noreferrer">영상 보기 ↗</a><button disabled={busy} onClick={()=>openVideo(v)}>수정</button><button className={s.danger} disabled={busy} onClick={()=>{if(confirm('이 영상을 삭제할까요?'))void mutate(async()=>{const {error}=await supabase.from('lesson_videos').delete().eq('id',v.id);if(error)throw error})}}>삭제</button></div></td></tr>)}
      </tbody></table>{!visibleVideos.length&&<div className={s.empty}><strong>{query||listGroup?'검색 결과가 없습니다':'등록된 영상이 없습니다'}</strong><p>{query||listGroup?'검색 조건을 변경해 주세요.':'영상 등록 버튼을 눌러 첫 수업 영상을 추가하세요.'}</p></div>}</div>:<div className={s.tableWrap}><table><thead><tr><th>그룹 이름</th><th>배정 학생</th><th>등록 영상</th><th className={s.actionsHead}>관리</th></tr></thead><tbody>{visibleGroups.map(g=><tr key={g.id}><td><button className={s.nameButton} disabled={busy} onClick={()=>editGroup(g)}>{g.name}</button></td><td>{members.filter(m=>m.group_id===g.id).length}명</td><td>{videos.filter(v=>v.group_id===g.id).length}개</td><td><div className={s.actions}><button disabled={busy} onClick={()=>editGroup(g)}>수정</button><button className={s.danger} disabled={busy} onClick={()=>{if(confirm('그룹과 그룹의 모든 영상이 삭제됩니다. 삭제할까요?'))void mutate(async()=>{const {error}=await supabase.from('video_groups').delete().eq('id',g.id);if(error)throw error})}}>삭제</button></div></td></tr>)}</tbody></table>{!visibleGroups.length&&<div className={s.empty}><strong>{query?'검색 결과가 없습니다':'아직 만들어진 그룹이 없습니다'}</strong><p>그룹을 만들고 영상을 공유할 학생을 선택하세요.</p></div>}</div>}
    </section>
    <dialog aria-label="그룹 편집" ref={groupDialog} className={`${s.dialog} ${s.groupDialog}`} onCancel={e=>{if(busy)e.preventDefault()}}>
      <form onSubmit={e=>{e.preventDefault();void mutate(async()=>{const {error}=await supabase.rpc('save_video_group',{p_id:groupId,p_name:name.trim(),p_students:selected});if(error)throw error;groupDialog.current?.close()})}}>
        <div className={s.dialogHeader}><div><h2>{groupId?'그룹 수정':'그룹 만들기'}</h2><p>영상을 공유할 학생을 선택하세요.</p></div><button type="button" aria-label="닫기" className={s.close} disabled={busy} onClick={()=>groupDialog.current?.close()}>×</button></div>
        <div className={s.dialogBody}>
          {error&&<p role="alert" className={s.error}>{error}</p>}
          <label className={s.field}>그룹 이름<input autoFocus required maxLength={100} value={name} placeholder="예: 중2 기말고사 대비반" onChange={e=>setName(e.target.value)}/></label>
          <div className={s.sectionTitle}><h3>학생 배정</h3><span className={s.badge}>{selected.length}명 선택</span></div>
          <div className={s.filters}><label>반<select value={classFilter} onChange={e=>setClassFilter(e.target.value)}><option value="">전체 반</option>{directory.classes.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></label><label>나이<select value={age} onChange={e=>setAge(e.target.value)}><option value="">전체 나이</option>{ages.map(a=><option key={a} value={a}>{a}세</option>)}</select></label><label>학교<select value={school} onChange={e=>setSchool(e.target.value)}><option value="">전체 학교</option>{schools.map(x=><option key={x}>{x}</option>)}</select></label></div>
          <div className={s.toolbar}><div className={s.search}><input aria-label="학생 이름 검색" placeholder="학생 이름 검색..." value={search} onChange={e=>setSearch(e.target.value)}/></div><button type="button" className={selectedOnly?s.selectedToggle:''} aria-pressed={selectedOnly} onClick={()=>setSelectedOnly(!selectedOnly)}>선택한 학생만</button></div>
          <div className={s.selectionBar}><span>검색 결과 {filtered.length}명</span><div><button type="button" onClick={()=>setSelected([...new Set([...selected,...filtered.map(x=>x.id)])])}>전체 선택</button><button type="button" onClick={()=>setSelected(selected.filter(id=>!filtered.some(x=>x.id===id)))}>선택 해제</button></div></div>
          <div className={s.studentList}>{filtered.map(x=><label key={x.id} className={`${s.student} ${selected.includes(x.id)?s.checked:''}`}><input type="checkbox" checked={selected.includes(x.id)} onChange={e=>setSelected(e.target.checked?[...selected,x.id]:selected.filter(id=>id!==x.id))}/><strong>{x.name}</strong><span>{x.birth_year?`${year-x.birth_year+1}세`:'나이 미등록'}</span><span>{[...new Set(schoolNames(x.id,x.school))].join(', ')||'학교 미등록'}</span></label>)}{!filtered.length&&<div className={s.empty}>조건에 맞는 학생이 없습니다.</div>}</div>
          <p className={s.hint}>선택은 검색 조건을 바꿔도 유지됩니다. 추가된 학생은 이전 영상도 볼 수 있습니다.</p>
        </div><footer className={s.dialogFooter}><button type="button" disabled={busy} onClick={()=>groupDialog.current?.close()}>취소</button><button className={s.primary} disabled={busy||!name.trim()}>{busy?'저장 중...':'그룹 저장'}</button></footer>
      </form>
    </dialog>
    <dialog aria-label="영상 편집" ref={videoDialog} className={s.dialog} onCancel={e=>{if(busy)e.preventDefault()}}>
      <form onSubmit={e=>{e.preventDefault();if(!busy)void saveVideos()}}>
        <div className={s.dialogHeader}><div><h2>{videoId?'영상 수정':'영상 등록'}</h2><p>선택한 그룹의 학생에게 수업 영상을 공유합니다.</p></div><button type="button" aria-label="닫기" className={s.close} disabled={busy} onClick={()=>videoDialog.current?.close()}>×</button></div>
        <div className={s.dialogBody}>{error&&<p role="alert" className={s.error}>{error}</p>}<div className={s.formRow}><label className={s.field}>공유 그룹<select required value={target} onChange={e=>setTarget(e.target.value)}><option value="">그룹 선택</option>{groups.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}</select></label><label className={s.field}>수업 날짜<input type="date" required value={date} onChange={e=>setDate(e.target.value)}/></label></div><VideoContentEditor editing={!!videoId} busy={busy} mode={contentMode} content={content} link={link} entries={entries} onMode={switchContentMode} onContent={setContent} onLink={setLink} onEntry={updateEntry} onEntries={setEntries}/>{!groups.length&&<p className={s.error}>그룹 관리에서 그룹을 먼저 만들어 주세요.</p>}</div>
        <footer className={s.dialogFooter}><button type="button" disabled={busy} onClick={()=>videoDialog.current?.close()}>취소</button><button className={s.primary} disabled={busy||!groups.length}>{busy?'저장 중...':videoId?'수정 저장':'영상 등록'}</button></footer>
      </form>
    </dialog>
  </div>
}
