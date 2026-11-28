'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@/context/AuthContext'
import { supabase } from '@/lib/supabase'
import { kstDateStr } from '@/lib/kst'
import type { LessonVideo } from '@/lib/lesson-videos'
import CompactMonthCalendar from '@/components/CompactMonthCalendar'
import s from '@/components/LessonVideos.module.css'

export default function ReplayPage() {
  const {student}=useAuth()
  const token=student?.sessionToken
  const [videos,setVideos]=useState<LessonVideo[]>([]), [view,setView]=useState('calendar'), [date,setDate]=useState<string|null>(null)
  const [month,setMonth]=useState(()=>kstDateStr().slice(0,7)), [playing,setPlaying]=useState<number|null>(null)
  const [loading,setLoading]=useState(true), [error,setError]=useState(''), [retry,setRetry]=useState(0)
  useEffect(()=>{
    if(!token)return
    let active=true
    async function load(){
      setLoading(true);setError('');setVideos([]);setPlaying(null)
      const {data,error}=await supabase.rpc('client_lesson_videos',{p_token:token})
      if(!active)return
      if(error)setError('영상을 불러오지 못했습니다. 로그인 상태를 확인하고 다시 시도해 주세요.')
      else setVideos(data??[])
      setLoading(false)
    }
    queueMicrotask(()=>{if(active)void load()})
    return ()=>{active=false}
  },[token,retry])
  const [year,monthNumber]=month.split('-').map(Number)
  const visible=view==='all'?videos:videos.filter(v=>v.lesson_date===date)
  return <div className={s.page} style={{padding:0}}>
    <Link href="/student/home" className={s.muted}>‹ 홈으로</Link><h1 style={{marginTop:16}}>수업 다시보기</h1><p className={s.muted}>배정된 그룹의 수업 영상을 볼 수 있어요.</p>
    <div className={s.row}><button className={view==='calendar'?s.active:''} onClick={()=>{setView('calendar');setPlaying(null)}}>달력 보기</button><button className={view==='all'?s.active:''} onClick={()=>{setView('all');setPlaying(null)}}>전체 보기</button></div>
    {loading?<p>불러오는 중...</p>:error?<div role="alert"><p className={s.error}>{error}</p><button onClick={()=>setRetry(retry+1)}>다시 시도</button></div>:<>
      {view==='calendar'&&<section className={s.card}><CompactMonthCalendar year={year} month={monthNumber-1} selectedDate={date} onSelectDate={d=>{setDate(d);setPlaying(null)}} onMoveMonth={delta=>{const d=new Date(year,monthNumber-1+delta,1);setMonth(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`);setDate(null);setPlaying(null)}} getDayInfo={d=>{const count=videos.filter(v=>v.lesson_date===d).length;return {markers:count?['var(--ui-primary)']:[],description:count?`수업 영상 ${count}개`:undefined}}}/><p className={s.muted}>● 표시된 수업 날짜를 누르면 영상을 볼 수 있어요.</p></section>}
      <h2>{view==='all'?`전체 영상 · ${videos.length}개`:date?`${date} · ${visible.length}개`:'수업 날짜를 선택해 주세요'}</h2>
      {visible.map(v=><article className={s.card} key={v.id}><p className={s.muted}>{v.lesson_date} · {v.group_name}</p><p style={{whiteSpace:'pre-wrap',lineHeight:1.7}}>{v.content}</p>{playing===v.id?<><iframe className={s.player} src={`https://www.youtube-nocookie.com/embed/${v.youtube_id}`} title={`${v.lesson_date} ${v.content}`} allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen/><p className={s.muted}>재생되지 않으면 <a href={`https://www.youtube.com/watch?v=${v.youtube_id}`} target="_blank" rel="noopener noreferrer">유튜브에서 보기 ↗</a></p><button onClick={()=>setPlaying(null)}>닫기</button></>:<button onClick={()=>setPlaying(v.id)}>▶ 영상 보기</button>}</article>)}
      {!videos.length?<p className={s.muted}>아직 배정된 수업 영상이 없습니다.</p>:!visible.length&&(view==='all'||date)&&<p className={s.muted}>이 날짜에 등록된 영상이 없습니다.</p>}
    </>}
  </div>
}
