'use client'
import { preciseAttemptScore, roundScore, formatScore } from '@/lib/auto-grading'
import { useEffect, useState } from 'react'
import { useAuth } from '@/context/AuthContext'
import { supabase } from '@/lib/supabase'
import { can } from '@/lib/permissions'
import { kstDateStr, kstNow } from '@/lib/kst'
import { IconClipboard, IconBarChart, IconTrophy } from '@/components/icons'
import { useMobileMode } from '@/context/MobileModeContext'
import TestEditorModal from '@/components/TestEditorModal'
import AutoTestStatus from '@/components/AutoTestStatus'
import AutoTestAnswerSheet from '@/components/AutoTestAnswerSheet'
import TestGradingCorrectionModal from '@/components/TestGradingCorrectionModal'

type Test = { id:number; name:string; date:string; total:number; auto_grading?:boolean; is_published?:boolean; is_archived?:boolean }
type ScoreRow = {
  id:number; test_id:number; student_id:number; cor:number; score:number
  students?:{ name:string; school:string }|null
}
type Student = { id:number; name:string; school:string }
type TestAssignee = { student_id:number; batch_id:number|null }

const navy='var(--ui-primary)', navyDk='var(--ui-primary-text)', navyM='var(--ui-surface-2)'
const gold='var(--ui-primary)', goldL='var(--ui-primary-hover)'
const bg='var(--ui-bg)', bd='var(--ui-border)'
const tx='var(--ui-text)', tx2='var(--ui-text-2)', tx3='var(--ui-text-3)'
const re='var(--ui-danger)', rbg='var(--ui-danger-bg)', gr='var(--ui-success)'

type TestStats = { cnt:number; avg:number; max:number; min:number }

async function groupScores<T extends { test_id:number }>(
  query: (from:number, to:number) => PromiseLike<{ data:T[] | null; error:unknown }>,
  score: (row:T) => number,
) {
  const grouped = new Map<number, number[]>()
  const pageSize = 500
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await query(from, from + pageSize - 1)
    if (error || !data) throw error
    for (const row of data) {
      const scores = grouped.get(row.test_id) ?? []
      scores.push(score(row))
      grouped.set(row.test_id, scores)
    }
    if (data.length < pageSize) return grouped
  }
}

async function loadStats(batch:Test[], signal:AbortSignal) {
  const ids = batch.map(t => t.id)
  const autoIds = batch.filter(t => t.auto_grading).map(t => t.id)
  const [scores, attempts] = await Promise.all([
    groupScores((from, to) => supabase.from('test_scores').select('test_id,score')
      .in('test_id', ids).order('id').range(from, to).abortSignal(signal), row => row.score),
    autoIds.length ? groupScores((from, to) => supabase.from('test_attempts')
      .select('test_id,score,earned_points,total_points').in('test_id', autoIds)
      .not('submitted_at', 'is', null).order('id').range(from, to).abortSignal(signal),
      row => preciseAttemptScore(row)) : new Map<number, number[]>(),
  ])
  // 자동채점 제출 점수 → 일반 성적 → 수업기록 순으로 한 출처만 사용합니다.
  const missing = ids.filter(id => !attempts.has(id) && !scores.has(id))
  const records = missing.length ? await groupScores((from, to) => supabase.from('record_test_items')
    .select('test_id,t_score,t_cor,t_total').in('test_id', missing)
    .order('id').range(from, to).abortSignal(signal),
    row => row.t_score || (row.t_total > 0 ? Math.round(row.t_cor / row.t_total * 100) : 0))
    : new Map<number, number[]>()

  const stats:Record<number, TestStats> = {}
  for (const id of ids) {
    const values = attempts.get(id) ?? scores.get(id) ?? records.get(id) ?? []
    stats[id] = values.length ? {
      cnt: values.length,
      avg: roundScore(values.reduce((sum, value) => sum + value, 0) / values.length),
      max: Math.max(...values),
      min: Math.min(...values),
    } : { cnt:0, avg:0, max:0, min:0 }
  }
  return stats
}

export default function TestsPage() {
  const { role } = useAuth()
  const { mobileMode } = useMobileMode()
  const [view,      setView]      = useState<'list'|'detail'>('list')
  const [tests,     setTests]     = useState<Test[]>([])
  const [scores,    setScores]    = useState<ScoreRow[]>([])
  const [selectedBatchId, setSelectedBatchId] = useState<number|null>(null)
  const [batchAssignees, setBatchAssignees] = useState<TestAssignee[]>([])
  const [studentDirectory, setStudentDirectory] = useState<Student[] | null>(null)
  const students = studentDirectory ?? []
  const [curTest,   setCurTest]   = useState<Test|null>(null)
  const [loading,   setLoading]   = useState(true)
  const [search,    setSearch]    = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [addModal,  setAddModal]  = useState(false)
  const [editId,    setEditId]    = useState<number|null>(null)
  const [editSc,    setEditSc]    = useState<{row:ScoreRow;cor:string;score:string}|null>(null)
  const [saving,    setSaving]    = useState(false)
  const [deletingScore, setDeletingScore] = useState<number|null>(null)
  const [correctionModal, setCorrectionModal] = useState(false)
  const [correctionRevision, setCorrectionRevision] = useState(0)
  const [notif,     setNotif]     = useState<{msg:string;ok:boolean}|null>(null)
  const [testStats, setTestStats] = useState<Record<number, TestStats | null>>({})
  const [statsRevision, setStatsRevision] = useState(0)
  function refreshStats() { setStatsRevision(value => value + 1) }

  useEffect(()=>{ fetchTests() },[])

  useEffect(() => {
    const controller = new AbortController()
    const active = tests.filter(t => !!t.is_archived === showArchived)
    async function fetchStats() {
      const batchSize = 25
      for (let start = 0; start < active.length; start += batchSize) {
        const batch = active.slice(start, start + batchSize)
        try {
          const stats = await loadStats(batch, controller.signal)
          if (controller.signal.aborted) return
          setTestStats(current => start === 0 ? stats : { ...current, ...stats })
        } catch {
          if (controller.signal.aborted) return
          const failed = Object.fromEntries(batch.map(t => [t.id, null]))
          setTestStats(current => start === 0 ? failed : { ...current, ...failed })
        }
      }
    }
    void fetchStats()
    return () => controller.abort()
  }, [tests, showArchived, statsRevision])

  // 목록 → 상세로 들어갈 때 히스토리 항목을 쌓아서, 뒤로가기를 누르면 페이지를 벗어나지
  // 않고 목록으로만 돌아가게 한다.
  useEffect(() => {
    function onPopState(e: PopStateEvent) {
      const v = (e.state as { testView?: 'detail' } | null)?.testView ?? 'list'
      setView(v)
      if (v === 'list') setCurTest(null)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  async function fetchTests() {
    setLoading(true)
    const {data:t} = await supabase.from('tests').select('*').order('date',{ascending:false})
    setTests(t??[])
    setLoading(false)
  }

  async function loadStudents() {
    if (studentDirectory !== null) return studentDirectory
    const { data, error } = await supabase.from('students').select('id,name,school').order('name')
    if (error) {
      toast('학생 명단을 불러오지 못했습니다. 다시 시도해 주세요.', false)
      return null
    }
    setStudentDirectory(data)
    return data
  }

  async function fetchScores(testId:number, directory = students) {
    // test_scores 먼저 시도
    const { data: sc, error } = await supabase
      .from('test_scores')
      .select('*, students(name,school)')
      .eq('test_id', testId)
      .order('score',{ascending:false})

    if (!error && sc && sc.length > 0) {
      // DB 컬럼명은 correct이지만 화면 곳곳에서 cor로 다루므로 여기서 맞춰준다.
      const { data: attempts } = await supabase.from('test_attempts').select('student_id,score,earned_points,total_points').eq('test_id', testId).not('submitted_at', 'is', null)
      const preciseScores = new Map((attempts ?? []).map(a => [a.student_id, preciseAttemptScore(a)]))
      setScores(sc.map(row => ({ ...row, score: preciseScores.get(row.student_id) ?? roundScore(row.score), cor: (row as { correct: number }).correct })))
      return
    }

    // test_scores가 비어있으면 record_test_items에서 집계
    const { data: items } = await supabase
      .from('record_test_items')
      .select('*, records(student_id, date), tests(name)')
      .eq('test_id', testId)

    if (!items || items.length === 0) { setScores([]); return }

    // 학생별 최신 기록으로 집계
    const map = new Map<number, ScoreRow>()
    for (const item of items) {
      const stuId = item.records?.student_id
      if (!stuId) continue
      const stu = directory.find(s=>s.id===stuId)
      const total = item.t_total ?? 0
      const cor   = item.t_cor   ?? 0
      const score = item.t_score ?? (total>0 ? Math.round(cor/total*100) : 0)
      if (!map.has(stuId) || score > (map.get(stuId)?.score??0)) {
        map.set(stuId, {
          id: item.id, test_id: testId, student_id: stuId,
          cor, score,
          students: stu ? { name:stu.name, school:stu.school } : null
        })
      }
    }
    const merged = [...map.values()].sort((a,b)=>b.score-a.score)
    setScores(merged)
  }

  function toast(msg:string, ok=true) { setNotif({msg,ok}); setTimeout(()=>setNotif(null),3000) }

  async function openDetail(t:Test) {
    const directory = await loadStudents()
    if (!directory) return
    setCurTest(t)
    setSelectedBatchId(null)
    setBatchAssignees([])
    await fetchScores(t.id, directory)
    window.history.pushState({ testView: 'detail' }, '')
    setView('detail')
  }
  function backToList() {
    if (view === 'detail') window.history.go(-1)
    else { setCurTest(null); setView('list') }
  }

  async function openAdd() {
    if (!await loadStudents()) return
    setEditId(null)
    setAddModal(true)
  }
  async function openEdit(t:Test, e:React.MouseEvent) {
    e.stopPropagation()
    if (!await loadStudents()) return
    setEditId(t.id)
    setAddModal(true)
  }
  async function onTestSaved() {
    setAddModal(false)
    toast('시험이 저장되었습니다.')
    await fetchTests()
    if (curTest) {
      const { data } = await supabase.from('tests').select('*').eq('id', curTest.id).single()
      if (data) setCurTest(data)
    }
  }
  async function delTest(t:Test, e:React.MouseEvent) {
    e.stopPropagation()
    if (!confirm(`"${t.name}" 테스트를 삭제하시겠습니까?`)) return
    await supabase.from('tests').delete().eq('id',t.id)
    if (curTest?.id===t.id) { setView('list'); setCurTest(null) }
    toast(t.name+' 삭제됨',false)
    await fetchTests()
  }
  async function toggleArchive(t:Test, e:React.MouseEvent) {
    e.stopPropagation()
    const archived = !t.is_archived
    const { error } = await supabase.rpc('set_test_archived', { p_test_id: t.id, p_archived: archived })
    if (error) return toast('보관 상태 변경 실패: ' + error.message, false)
    setTests(current => current.map(test => test.id === t.id ? { ...test, is_archived: archived } : test))
    if (curTest?.id === t.id) setCurTest(current => current ? { ...current, is_archived: archived } : null)
    toast(archived ? '시험을 보관했습니다.' : '시험을 다시 사용합니다.')
  }

  function openEditSc(sc: ScoreRow) {
    if (curTest?.auto_grading) return
    setEditSc({ row: sc, cor: String(sc.cor), score: '' })
  }
  async function saveEditedSc() {
    if (!editSc || !curTest || curTest.auto_grading) return
    setSaving(true)
    const cor        = parseInt(editSc.cor)   || 0
    const scoreInput = parseInt(editSc.score) || 0
    const autoScore  = scoreInput || (curTest.total > 0 ? Math.round(cor / curTest.total * 100) : 0)
    const studentId  = editSc.row.student_id
    await supabase.from('test_scores')
      .upsert({ test_id: curTest.id, student_id: studentId, correct: cor, score: autoScore },
               { onConflict: 'test_id,student_id' })
    const { data: stuRecs } = await supabase.from('records').select('id').eq('student_id', studentId)
    if (stuRecs && stuRecs.length > 0) {
      await supabase.from('record_test_items')
        .update({ t_cor: cor, t_score: autoScore })
        .in('record_id', stuRecs.map(r => r.id))
        .eq('test_id', curTest.id)
    }
    setSaving(false); setEditSc(null)
    toast('성적 수정됨')
    refreshStats()
    await fetchScores(curTest.id)
  }
  async function deleteSc(sc: ScoreRow) {
    if (!curTest || !canManageTests || deletingScore !== null) return
    const message = `${sc.students?.name ?? '학생'} 학생의 ${formatScore(sc.score)}점 기록을 삭제하시겠습니까?\n성적과 연결된 수업기록의 테스트 결과가 삭제됩니다.${curTest.auto_grading ? '\n제출 답안도 삭제되며, 배정은 유지되어 다시 응시할 수 있습니다.' : ''}`
    if (!confirm(message)) return
    setDeletingScore(sc.student_id)
    try {
      const { error } = await supabase.rpc('delete_test_result', {
        p_test_id: curTest.id, p_student_id: sc.student_id,
      })
      if (error) throw error
      setCorrectionRevision(value => value + 1)
      refreshStats()
      await fetchScores(curTest.id)
      toast('성적 기록이 삭제되었습니다.')
    } catch (error) {
      toast('성적 삭제 실패: ' + (error instanceof Error ? error.message : (error as { message?: string }).message ?? '다시 시도해 주세요.'), false)
    } finally {
      setDeletingScore(null)
    }
  }

  // ── 달력 state ──
  const [calYear,  setCalYear]  = useState(kstNow().getFullYear())
  const [calMonth, setCalMonth] = useState(kstNow().getMonth())
  const [selDate,  setSelDate]  = useState<string|null>(null)

  const todayStr = kstDateStr()
  function prevCal(){ if(calMonth===0){setCalYear(y=>y-1);setCalMonth(11)}else setCalMonth(m=>m-1); setSelDate(null) }
  function nextCal(){ if(calMonth===11){setCalYear(y=>y+1);setCalMonth(0)}else setCalMonth(m=>m+1); setSelDate(null) }

  const testDateSet = new Set(tests.filter(t=>!!t.is_archived===showArchived).map(t=>t.date))
  const firstDow    = new Date(calYear, calMonth, 1).getDay()
  const daysInMonth = new Date(calYear, calMonth+1, 0).getDate()
  const calCells: (number|null)[] = [...Array(firstDow).fill(null), ...Array.from({length:daysInMonth},(_,i)=>i+1)]
  while(calCells.length%7!==0) calCells.push(null)
  const DOW = ['일','월','화','수','목','금','토']

  const filtered = tests.filter(t=>{
    if (!!t.is_archived !== showArchived) return false
    const nameMatch = !search || t.name.includes(search)
    const dateMatch = !selDate || t.date===selDate
    return nameMatch && dateMatch
  })

  const visibleScores = curTest?.auto_grading && selectedBatchId !== null
    ? scores.filter(score => batchAssignees.some(row => row.student_id === score.student_id && row.batch_id === selectedBatchId))
    : scores
  const avg = visibleScores.length ? roundScore(visibleScores.reduce((a,b)=>a+b.score,0)/visibleScores.length) : null
  const max = visibleScores.length ? Math.max(...visibleScores.map(x=>x.score)) : null
  const min = visibleScores.length ? Math.min(...visibleScores.map(x=>x.score)) : null

  function buildFreqTable(scoreList: number[]) {
    const bins = Array(10).fill(0)
    for(const s of scoreList) bins[Math.min(9, Math.max(0, Math.floor(s/10)))]++
    const n = scoreList.length
    return bins.map((cnt, i) => ({
      range: i===9 ? '90 ~ 100' : `${i*10} ~ ${i*10+9}`,
      cnt,
      rel: n>0 ? Math.round(cnt/n*100) : 0,
    })).reverse()
  }
  function scoreColor(s:number){ return s>=80?gr:s>=60?'var(--ui-warning)':re }

  // 테스트 관리 메뉴: admin, teacher 모두 전체 기능 (성적 입력/수정/삭제 포함)
  const canManageTests = role ? can.manageTests(role) : false

  const css=`
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;600;700&display=swap');
    .tc{background:#fff;border:1px solid ${bd};border-radius:10px;padding:16px;cursor:pointer;transition:all .2s;position:relative;overflow:hidden;}
    .tc::before{content:'';position:absolute;top:0;left:0;right:0;height:3px;background:linear-gradient(90deg,${navy},${gold});}
    .tc:hover{border-color:${navy};box-shadow:0 3px 14px rgba(13,42,94,.1);transform:translateY(-1px);}
    .bgold{display:inline-flex;align-items:center;gap:5px;padding:7px 14px;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;border:none;background:${gold};color:${navyDk};font-family:inherit;}
    .bgold:hover{background:${goldL};}
    .bprim{display:inline-flex;align-items:center;gap:5px;padding:7px 14px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;border:none;background:${navy};color:#fff;font-family:inherit;}
    .bprim:hover{background:var(--ui-primary-hover);}
    .bout{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:6px;font-size:11px;cursor:pointer;border:1px solid ${bd};background:transparent;color:${tx2};font-family:inherit;}
    .bout:hover{border-color:${navy};color:${navy};}
    .bdng{display:inline-flex;align-items:center;padding:4px 10px;border-radius:6px;font-size:11px;cursor:pointer;border:none;background:${rbg};color:${re};font-family:inherit;}
    .sbox{display:flex;align-items:center;gap:7px;padding:7px 12px;background:#fff;border:1px solid ${bd};border-radius:8px;}
    .sbox input{border:none;outline:none;font-size:13px;font-family:inherit;color:${tx};background:transparent;width:100%;}
    .badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:20px;font-size:11px;font-weight:500;}
    .fi{width:100%;padding:9px 11px;border:1.5px solid ${bd};border-radius:8px;font-size:13px;font-family:inherit;color:${tx};outline:none;background:#fff;transition:border-color .2s;box-sizing:border-box;}
    .fi:focus{border-color:${navy};}
    .lb{display:block;font-size:12px;font-weight:500;color:${tx2};margin-bottom:5px;}
    .bc{font-size:12px;color:${tx3};margin-bottom:14px;display:flex;align-items:center;gap:5px;}
    .bc span{cursor:pointer;color:${tx2};}
    .bc span:last-child{color:${tx};font-weight:500;cursor:default;}
    .fsel{padding:7px 11px;border:1px solid ${bd};border-radius:8px;font-size:12px;font-family:inherit;color:${tx2};background:#fff;outline:none;cursor:pointer;}
    table{width:100%;border-collapse:collapse;}
    th{padding:9px 12px;text-align:left;font-size:11px;font-weight:600;color:${tx3};letter-spacing:.5px;background:${bg};border-bottom:1px solid ${bd};}
    td{padding:10px 12px;border-bottom:1px solid ${bd};font-size:13px;color:${tx};}
    tr:last-child td{border-bottom:none;}
    tr:hover td{background:${navyM};}
    .rank1{background:linear-gradient(135deg,#FFD700,#FFA500);color:#5a3a00;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;flex-shrink:0;}
    .rank2{background:linear-gradient(135deg,#C0C0C0,#A8A8A8);color:#3a3a3a;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;flex-shrink:0;}
    .rank3{background:linear-gradient(135deg,#CD7F32,#A0522D);color:#fff;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;flex-shrink:0;}
    .rankn{background:${navyM};color:${navy};width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;flex-shrink:0;}
    .pb{height:8px;background:${bd};border-radius:99px;flex:1;}
    .pf{height:100%;border-radius:99px;}
    .stat-card{background:#fff;border-radius:12px;border:1px solid ${bd};padding:18px 22px;box-shadow:0 1px 4px rgba(0,0,0,.06);}
  `

  return (
    <div style={{padding:mobileMode?'16px 14px 88px':'28px 32px',fontFamily:"'Noto Sans KR',sans-serif"}}>
      <style>{css}</style>

      {notif&&(
        <div style={{position:'fixed',top:18,right:18,zIndex:9999,background:'#fff',borderRadius:8,padding:'11px 14px',borderLeft:`4px solid ${notif.ok?gr:re}`,boxShadow:'0 4px 18px rgba(0,0,0,.1)',minWidth:200}}>
          <div style={{fontWeight:600,marginBottom:2,color:tx,fontSize:13}}>{notif.ok?'완료':'알림'}</div>
          <div style={{fontSize:12,color:tx2}}>{notif.msg}</div>
        </div>
      )}

      {/* ════ 테스트 목록 ════ */}
      {view==='list'&&<>
        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:mobileMode?14:20}}>
          <div>
            <h1 style={{fontSize:mobileMode?17:21,fontWeight:700,color:tx}}>테스트 관리</h1>
          </div>
        </div>

        <div style={{display:'grid',gridTemplateColumns:mobileMode?'1fr':'280px 1fr',gap:16,alignItems:'start'}}>

          {/* 달력 */}
          <div style={{background:'#fff',borderRadius:12,border:`1px solid ${bd}`,padding:16,boxShadow:'0 1px 4px rgba(0,0,0,.06)',position:mobileMode?undefined:'sticky',top:16}}>
            <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:12}}>
              <button onClick={prevCal} style={{background:'none',border:'none',cursor:'pointer',color:tx3,fontSize:18,padding:'2px 8px'}}>‹</button>
              <span style={{fontSize:14,fontWeight:700,color:tx}}>{calYear}년 {calMonth+1}월</span>
              <button onClick={nextCal} style={{background:'none',border:'none',cursor:'pointer',color:tx3,fontSize:18,padding:'2px 8px'}}>›</button>
            </div>
            <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',gap:2,marginBottom:4}}>
              {DOW.map((d,i)=>(
                <div key={d} style={{textAlign:'center',fontSize:10,fontWeight:600,color:i===0?re:i===6?navy:tx3,padding:'3px 0'}}>{d}</div>
              ))}
            </div>
            <div style={{display:'grid',gridTemplateColumns:'repeat(7,1fr)',gap:2}}>
              {calCells.map((day,idx)=>{
                if(!day) return <div key={idx}/>
                const ds=`${calYear}-${String(calMonth+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`
                const hasTest=testDateSet.has(ds)
                const isSel=ds===selDate
                const isToday=ds===todayStr
                const dow=idx%7
                return(
                  <button key={idx} onClick={()=>setSelDate(isSel?null:ds)}
                    style={{
                      position:'relative',padding:'5px 0 8px',border:'none',
                      borderRadius:6,cursor:'pointer',textAlign:'center',
                      background:isSel?gold:isToday?navy:'transparent',
                      color:isSel||isToday?'#fff':dow===0?re:dow===6?navy:tx,
                      fontSize:12,fontWeight:isSel||isToday?700:400,fontFamily:'inherit',
                    }}>
                    {day}
                    {hasTest&&<span style={{position:'absolute',bottom:2,left:'50%',transform:'translateX(-50%)',width:4,height:4,borderRadius:'50%',background:isSel||isToday?'rgba(255,255,255,.8)':gold,display:'block'}}/>}
                  </button>
                )
              })}
            </div>
          </div>

          {/* 오른쪽: 검색 + 목록 */}
          <div>
            <div style={{display:'flex',gap:9,alignItems:'center',marginBottom:12}}>
              <div className="sbox" style={{flex:1}}>
                <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke={tx3}><circle cx="11" cy="11" r="8" strokeWidth={2}/><path strokeWidth={2} d="M21 21l-4.35-4.35"/></svg>
                <input placeholder="테스트명 검색..." value={search} onChange={e=>setSearch(e.target.value)}/>
              </div>
              {selDate&&<button onClick={()=>setSelDate(null)} style={{fontSize:12,color:tx2,background:'none',border:`1px solid ${bd}`,borderRadius:8,padding:'6px 12px',cursor:'pointer',fontFamily:'inherit',flexShrink:0}}>전체 보기</button>}
              <span style={{fontSize:12,color:tx3,flexShrink:0}}>{filtered.length}개</span>
            </div>
            <div style={{display:'flex',gap:7,marginBottom:12}} role="group" aria-label="시험 보관 상태">
              <button className="bout" style={!showArchived?{borderColor:navy,color:navy,background:navyM}:undefined} onClick={()=>{setShowArchived(false);setSelDate(null);setSearch('')}}>사용 중</button>
              <button className="bout" style={showArchived?{borderColor:navy,color:navy,background:navyM}:undefined} onClick={()=>{setShowArchived(true);setSelDate(null);setSearch('')}}>보관됨</button>
            </div>

            {loading?(
              <p style={{color:tx3,fontSize:13}}>불러오는 중...</p>
            ):(
              <div style={{background:'#fff',borderRadius:12,border:`1px solid ${bd}`,overflow:'hidden',boxShadow:'0 1px 4px rgba(0,0,0,.06)',display:'flex',flexDirection:'column',maxHeight:mobileMode?'calc(100dvh - 340px)':'calc(100dvh - 280px)'}}>
                {selDate&&(
                  <div style={{padding:'10px 16px',borderBottom:`1px solid ${bd}`,fontSize:13,fontWeight:700,color:tx,display:'flex',alignItems:'center',justifyContent:'space-between',flexShrink:0}}>
                    <span style={{display:'flex',alignItems:'center',gap:5}}><IconClipboard size={13} /> {selDate} 테스트</span>
                    <span style={{fontSize:12,color:tx3,fontWeight:400}}>{filtered.length}건</span>
                  </div>
                )}
                <div style={{overflowY:'auto',minHeight:0,flex:1}}>
                {filtered.length===0?(
                  <div style={{padding:'50px 0',textAlign:'center',color:tx3}}>
                    <p style={{marginBottom:8,display:'flex',justifyContent:'center'}}><IconClipboard size={28} /></p>
                    <p style={{fontSize:14}}>{selDate?'이 날짜에 테스트가 없습니다':showArchived?'보관된 테스트가 없습니다':'등록된 테스트가 없습니다'}</p>
                  </div>
                ):filtered.map((t,idx)=>{
                  const stat=testStats[t.id]
                  const hasData=stat&&stat.cnt>0
                  return(
                    <div key={t.id}
                      style={{display:'flex',alignItems:'center',gap:12,padding:'13px 16px',borderBottom:idx<filtered.length-1?`1px solid ${bg}`:'none',cursor:'pointer',transition:'background .12s'}}
                      onMouseEnter={e=>(e.currentTarget.style.background=navyM)}
                      onMouseLeave={e=>(e.currentTarget.style.background='transparent')}
                      onClick={()=>openDetail(t)}
                    >
                      <div style={{width:36,height:36,borderRadius:8,background:navyM,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0}}>
                        <svg width="18" height="18" fill="none" viewBox="0 0 24 24" stroke={navy} strokeWidth={2}><path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2"/></svg>
                      </div>
                      <div style={{flex:1}}>
                        <p style={{fontSize:13,fontWeight:600,color:tx,margin:0}}>{t.name} {t.auto_grading && <span style={{fontSize:11,color:gr}}>자동채점</span>}</p>
                        <p style={{fontSize:11,color:tx3,margin:0}}>{t.date} · {t.total}문항{stat && ` · 응시 ${stat.cnt}명`}</p>
                      </div>
                      {hasData?(
                        <div style={{textAlign:'right',flexShrink:0}}>
                          <div style={{fontSize:13,fontWeight:700,color:gold}}>평균 {formatScore(stat.avg)}점</div>
                          <div style={{fontSize:11,color:tx3}}>최고 {formatScore(stat.max)} / 최저 {formatScore(stat.min)}</div>
                        </div>
                      ):(
                        stat === null
                          ? <button className="bout" onClick={e => { e.stopPropagation(); refreshStats() }}>통계 다시 시도</button>
                          : <span style={{fontSize:12,color:tx3,flexShrink:0}}>{stat ? '성적 미입력' : '통계 조회 중…'}</span>
                      )}
                      {canManageTests&&(
                        <div style={{display:'flex',gap:5,flexShrink:0}} onClick={e=>e.stopPropagation()}>
                          <button className="bout" onClick={e=>openEdit(t,e)}>편집</button>
                          <button className="bout" onClick={e=>{void toggleArchive(t,e)}}>{t.is_archived?'복원':'보관'}</button>
                          <button className="bdng" onClick={e=>delTest(t,e)}>삭제</button>
                        </div>
                      )}
                      <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke={tx3} style={{flexShrink:0}}><path strokeWidth={2} d="M9 18l6-6-6-6"/></svg>
                    </div>
                  )
                })}
                </div>
                {/* 테스트 추가 행 */}
                {canManageTests&&(
                  <div onClick={openAdd}
                    style={{display:'flex',alignItems:'center',justifyContent:'center',gap:8,padding:14,color:tx3,cursor:'pointer',borderTop:`1px dashed ${bd}`,fontSize:13,transition:'all .15s',flexShrink:0}}
                    onMouseEnter={e=>{(e.currentTarget as HTMLDivElement).style.color=navy;(e.currentTarget as HTMLDivElement).style.background=navyM}}
                    onMouseLeave={e=>{(e.currentTarget as HTMLDivElement).style.color=tx3;(e.currentTarget as HTMLDivElement).style.background='transparent'}}
                  >
                    <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeWidth={2} d="M12 5v14M5 12h14"/></svg>
                    테스트 추가
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </>}

      {/* ════ 테스트 상세 ════ */}
      {view==='detail'&&curTest&&<>
        <div className="bc">
          <span onClick={backToList}>테스트 관리</span>
          <span>›</span>
          <span>{curTest.name}</span>
        </div>

        <div style={{display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:mobileMode?14:20}}>
          <div>
            <h1 style={{fontSize:mobileMode?17:21,fontWeight:700,color:tx}}>{curTest.name}</h1>
            <p style={{fontSize:12,color:tx2,marginTop:4}}>{curTest.date} · 총 {curTest.total}문항 · 누적 응시 {scores.length}명</p>
          </div>
          <div>{curTest.auto_grading && canManageTests && <button className="bout" onClick={() => setCorrectionModal(true)}>채점 정정</button>}</div>
        </div>

        {curTest.auto_grading && <AutoTestStatus key={`${curTest.id}:${correctionRevision}`} test={curTest} students={students}
          onResults={() => { void fetchScores(curTest.id); refreshStats() }} />}

        {curTest.auto_grading && <AutoTestAnswerSheet key={`${curTest.id}:${correctionRevision}`} testId={curTest.id} students={students}
          batchId={selectedBatchId} onBatchChange={setSelectedBatchId} onAssigneesLoaded={setBatchAssignees} />}

        {visibleScores.length===0?(
          <div style={{background:'#fff',borderRadius:12,border:`1px solid ${bd}`,padding:'60px 0',textAlign:'center',color:tx3}}>
            <p style={{fontSize:15,fontWeight:600,color:tx,marginBottom:8}}>{selectedBatchId === null ? '아직 입력된 성적이 없어요' : '선택한 회차에 제출된 성적이 없어요'}</p>
            <p style={{fontSize:13,color:tx3}}>{curTest.auto_grading?'학생이 답안을 제출하면 채점 결과가 자동 집계됩니다.':'테스트 결과 입력을 위해서 수업기록에서 작성을 해주세요'}</p>
          </div>
        ):null}

        {visibleScores.length>0&&(()=>{
          const freqRows = buildFreqTable(visibleScores.map(s=>s.score))
          return(
            <div style={{display:'grid',gridTemplateColumns:mobileMode?'1fr':'1fr 1fr',gap:16}}>

              {/* 왼쪽: 요약 + 도수분포표 */}
              <div style={{background:'#fff',borderRadius:12,border:`1px solid ${bd}`,padding:18,boxShadow:'0 1px 4px rgba(0,0,0,.06)'}}>
                {/* 요약 3칸 */}
                <div style={{display:'flex',gap:10,marginBottom:18}}>
                  <div style={{flex:1,background:bg,borderRadius:8,padding:10,textAlign:'center'}}>
                    <p style={{fontSize:10,color:tx3,marginBottom:4}}>평균</p>
                    <p style={{fontSize:20,fontWeight:700,color:gold,margin:0}}>{formatScore(avg ?? 0)}점</p>
                  </div>
                  <div style={{flex:1,background:bg,borderRadius:8,padding:10,textAlign:'center'}}>
                    <p style={{fontSize:10,color:tx3,marginBottom:4}}>최고점</p>
                    <p style={{fontSize:20,fontWeight:700,color:gr,margin:0}}>{formatScore(max ?? 0)}점</p>
                  </div>
                  <div style={{flex:1,background:bg,borderRadius:8,padding:10,textAlign:'center'}}>
                    <p style={{fontSize:10,color:tx3,marginBottom:4}}>최저점</p>
                    <p style={{fontSize:20,fontWeight:700,color:re,margin:0}}>{formatScore(min ?? 0)}점</p>
                  </div>
                </div>

                {/* 도수분포표 */}
                <p style={{fontSize:11,fontWeight:600,color:tx3,marginBottom:10,letterSpacing:'.5px',display:'flex',alignItems:'center',gap:5}}><IconBarChart size={11} /> {selectedBatchId === null ? '전체 누적' : '선택 회차'} 도수분포표</p>
                <div style={{border:`1px solid ${bd}`,borderRadius:8,overflow:'hidden'}}>
                  <div style={{display:'grid',gridTemplateColumns:'88px 48px 56px 1fr',background:bg,padding:'6px 12px',borderBottom:`1px solid ${bd}`}}>
                    <span style={{fontSize:10,fontWeight:600,color:tx3}}>계급 (점)</span>
                    <span style={{fontSize:10,fontWeight:600,color:tx3,textAlign:'center'}}>도수 (명)</span>
                    <span style={{fontSize:10,fontWeight:600,color:tx3,textAlign:'center'}}>상대도수</span>
                    <span/>
                  </div>
                  {freqRows.map((row, i) => {
                    const barPct = visibleScores.length>0 ? (row.cnt/visibleScores.length)*100 : 0
                    return (
                      <div key={i} style={{display:'grid',gridTemplateColumns:'88px 48px 56px 1fr',alignItems:'center',padding:'5px 12px',borderBottom:i<freqRows.length-1?`1px solid ${bg}`:'none'}}>
                        <span style={{fontSize:12,color:tx}}>{row.range}</span>
                        <span style={{fontSize:12,fontWeight:row.cnt>0?700:400,color:row.cnt>0?tx:tx3,textAlign:'center'}}>{row.cnt}</span>
                        <span style={{fontSize:11,color:tx2,textAlign:'center'}}>{row.rel}%</span>
                        <div style={{paddingLeft:8}}>
                          {row.cnt>0&&<div style={{height:8,width:`${Math.max(4,barPct)}%`,background:navy,borderRadius:2,opacity:.55}}/>}
                        </div>
                      </div>
                    )
                  })}
                  <div style={{display:'grid',gridTemplateColumns:'88px 48px 56px 1fr',padding:'6px 12px',background:bg,borderTop:`1px solid ${bd}`}}>
                    <span style={{fontSize:11,fontWeight:700,color:tx}}>합계</span>
                    <span style={{fontSize:11,fontWeight:700,color:tx,textAlign:'center'}}>{visibleScores.length}</span>
                    <span style={{fontSize:11,fontWeight:700,color:tx,textAlign:'center'}}>100%</span>
                    <span/>
                  </div>
                </div>
              </div>

              {/* 오른쪽: 순위 목록 */}
              <div style={{background:'#fff',borderRadius:12,border:`1px solid ${bd}`,overflow:'hidden',boxShadow:'0 1px 4px rgba(0,0,0,.06)'}}>
                <div style={{padding:'12px 16px',borderBottom:`1px solid ${bd}`,display:'flex',alignItems:'center',justifyContent:'space-between'}}>
                  <span style={{fontSize:13,fontWeight:700,color:tx,display:'flex',alignItems:'center',gap:5}}><IconTrophy size={13} /> {selectedBatchId === null ? '전체 누적' : '선택 회차'} 학생 순위</span>
                  <span style={{fontSize:12,color:tx3,fontWeight:400}}>{visibleScores.length}명</span>
                </div>
                {/* 헤더 */}
                <div style={{display:'flex',alignItems:'center',gap:10,padding:'8px 16px',background:bg,borderBottom:`1px solid ${bd}`,fontSize:10,fontWeight:600,color:tx3}}>
                  <div style={{width:28,flexShrink:0,textAlign:'center'}}>순위</div>
                  <div style={{flex:1}}>이름</div>
                  <div style={{width:64,textAlign:'center'}}>맞은 개수</div>
                  <div style={{width:50,textAlign:'center'}}>정답률</div>
                  <div style={{width:50,textAlign:'right'}}>점수</div>
                  {canManageTests&&<div style={{width:80,textAlign:'right'}}>관리</div>}
                </div>
                <div style={{overflowY:'auto',maxHeight:380}}>
                {visibleScores.map((sc,i)=>{
                  const pct=curTest.total>0?Math.round(sc.cor/curTest.total*100):0
                  const rank=visibleScores.filter(x=>x.score>sc.score).length+1
                  const rankStyle:{background:string;color:string}=
                    rank===1?{background:'linear-gradient(135deg,#FFD700,#FFA500)',color:'#5a3a00'}
                    :rank===2?{background:'linear-gradient(135deg,#C0C0C0,#A8A8A8)',color:'#3a3a3a'}
                    :rank===3?{background:'linear-gradient(135deg,#CD7F32,#A0522D)',color:'#fff'}
                    :{background:navyM,color:navy}
                  return(
                    <div key={sc.id??i}
                      style={{display:'flex',alignItems:'center',gap:10,padding:'10px 16px',borderBottom:`1px solid ${bg}`,transition:'background .12s'}}
                      onMouseEnter={e=>(e.currentTarget.style.background=navyM)}
                      onMouseLeave={e=>(e.currentTarget.style.background='transparent')}
                    >
                      <div style={{width:28,height:28,borderRadius:'50%',display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:700,flexShrink:0,...rankStyle}}>{rank}</div>
                      <div style={{flex:1,fontSize:13,fontWeight:rank<=3?700:400,color:tx}}>{sc.students?.name??'-'}</div>
                      <div style={{width:64,textAlign:'center',fontSize:12,color:tx2}}>{sc.cor}/{curTest.total}</div>
                      <div style={{width:50,textAlign:'center'}}>
                        <span style={{fontSize:11,fontWeight:600,color:pct>=80?gr:pct>=60?'var(--ui-warning)':re}}>{pct}%</span>
                      </div>
                      <div style={{width:50,textAlign:'right',fontSize:14,fontWeight:700,color:scoreColor(sc.score)}}>{formatScore(sc.score)}점</div>
                      {canManageTests&&(
                        <div style={{width:80,display:'flex',gap:4,justifyContent:'flex-end'}}>
                          {!curTest.auto_grading && <button className="bout" style={{padding:'3px 8px',fontSize:11}} onClick={()=>openEditSc(sc)}>수정</button>}
                          <button className="bdng" style={{padding:'3px 8px',fontSize:11}} disabled={deletingScore !== null} onClick={()=>deleteSc(sc)}>{deletingScore === sc.student_id ? '삭제 중' : '삭제'}</button>
                        </div>
                      )}
                    </div>
                  )
                })}
                </div>
              </div>
            </div>
          )
        })()}
      </>}

      {/* ════ 테스트 추가/수정 모달 ════ */}
      {correctionModal && curTest && <TestGradingCorrectionModal test={curTest} students={students} onClose={() => setCorrectionModal(false)} onSaved={() => { setCorrectionRevision(value => value + 1); void fetchScores(curTest.id); refreshStats(); toast('채점 정정을 반영했습니다.') }} />}
      {addModal && <TestEditorModal
        test={editId ? tests.find(t => t.id === editId) ?? null : null}
        students={students} onClose={() => setAddModal(false)} onSaved={onTestSaved}
      />}

      {editSc&&curTest&&(
        <div onClick={()=>setEditSc(null)} style={{position:'fixed',inset:0,background:'rgba(0,0,0,.42)',zIndex:1000,display:'flex',alignItems:'center',justifyContent:'center',padding:16}}>
          <div className="staff-dialog" role="dialog" aria-modal="true" aria-label="성적 수정" onClick={e=>e.stopPropagation()} style={{background:'#fff',borderRadius:12,width:440,maxWidth:'100%',boxShadow:'0 20px 60px rgba(0,0,0,.15)'}}>
            <div className="staff-dialog-head" style={{padding:'18px 22px 0',display:'flex',justifyContent:'space-between',alignItems:'center'}}>
              <div>
                <span style={{fontSize:15,fontWeight:600,color:tx}}>{editSc.row.students?.name} 성적 수정</span>
                <p style={{fontSize:12,color:tx3,marginTop:2}}>{curTest.name} · 총 {curTest.total}문항</p>
              </div>
              <button className="staff-close" aria-label="닫기" onClick={()=>setEditSc(null)} style={{width:28,height:28,borderRadius:'50%',border:'none',background:bg,cursor:'pointer',fontSize:17,color:tx2}}>×</button>
            </div>
            <div style={{padding:'18px 22px'}}>
              <div style={{display:'grid',gridTemplateColumns:mobileMode?'1fr':'1fr 1fr',gap:12}}>
                <div>
                  <label className="lb">정답 수</label>
                  <input type="number" className="fi" min={0} max={curTest.total}
                    value={editSc.cor}
                    onChange={e=>setEditSc(p=>p?{...p,cor:e.target.value}:null)}
                    style={{textAlign:'center'}}/>
                </div>
                <div>
                  <label className="lb">점수 <span style={{fontSize:11,color:'#7B8AA0'}}>(미입력 시 자동 계산)</span></label>
                  <input type="number" className="fi" min={0} max={100}
                    value={editSc.score}
                    placeholder={`${curTest.total>0?Math.round((parseInt(editSc.cor)||0)/curTest.total*100):0}`}
                    onChange={e=>setEditSc(p=>p?{...p,score:e.target.value}:null)}
                    style={{textAlign:'center'}}/>
                </div>
              </div>
            </div>
            <div className="staff-dialog-foot" style={{padding:'0 22px 18px',display:'flex',gap:8,justifyContent:'flex-end'}}>
              <button onClick={()=>setEditSc(null)} style={{padding:'8px 16px',borderRadius:8,fontSize:13,border:`1px solid ${bd}`,background:'#fff',cursor:'pointer',color:tx2,fontFamily:'inherit'}}>취소</button>
              <button className="bprim" onClick={saveEditedSc} disabled={saving} style={{opacity:saving?0.7:1}}>{saving?'저장 중...':'저장'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
