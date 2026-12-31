'use client'
import { attendanceLabel, type AttendanceStatus } from '@/lib/record-attendance'
import { useEffect, useRef, useState } from 'react'
import { useAuth } from '@/context/AuthContext'
import { useSearchParams } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { kstDateStr, kstNow } from '@/lib/kst'
import ClassBulkRecordModal from '@/components/ClassBulkRecordModal'
import AutoGrowTextarea from '@/components/AutoGrowTextarea'
import { IconBook, IconSend } from '@/components/icons'
import { homeworkMetricLabel, isUnreadParentComment, RecordComment, groupCommentsByRecord } from '@/lib/records'
import { useMobileMode } from '@/context/MobileModeContext'
import { navy, navyDk, navyM, gold, goldL, bg, bd, tx, tx2, tx3, re, rbg, gr, gbg } from '@/lib/ui-tokens'
import AdminTestResultCard from '@/components/AdminTestResultCard'

type Student = { id: number; name: string; parent_phone: string }
type Class_ = { id: number; name: string }
type Test = { id: number; name: string; date: string; total: number; is_archived?: boolean }
type Rec = {
  id: number; student_id: number; date: string; class_id: number | null
  content: string; homework: string
  hw_rate: number; hw_cor: number; attitude: number
  attendance_status?: AttendanceStatus; late: boolean; has_test: boolean; feedback: string
  parent_comment: string | null; parent_comment_at: string | null
  parent_comment_read_at: string | null
  push_sent: boolean; push_sent_at: string | null; viewed_at: string | null
  released_to_parent: boolean
  is_draft: boolean
  record_test_items?: {
    test_id: number; t_total: number; t_cor: number; t_score: number
    tests: { name: string } | null
  }[]
}

const hlYellow = 'var(--ui-info-border)' // 학부모 의견은 선택/완료와 별도 색으로 구분
const DOW = ['일', '월', '화', '수', '목', '금', '토']

function rateColor(v: number) { return v >= 80 ? 'var(--ui-success)' : v >= 60 ? 'var(--ui-warning)' : 'var(--ui-danger)' }
function attColor(v: number) { return v >= 8 ? 'var(--ui-success)' : v >= 5 ? 'var(--ui-warning)' : 'var(--ui-danger)' }
function attLabel(v: number) { return v >= 8 ? '우수' : v >= 5 ? '보통' : '노력필요' }
// 개별 기록의 공개/읽음 상태 — 색 점 하나로만 표시한다(제목 텍스트는 title 툴팁으로).
// 발송은 학부모 공개 여부로 판단하며, 푸시 수신 여부와는 무관하다.
function recordStatus(r: { released_to_parent: boolean; viewed_at: string | null }) {
  if (r.viewed_at) return { color: gr, title: '읽음' }
  if (!r.released_to_parent) return { color: re, title: '미공개' }
  return { color: re, title: '발송됨 · 안읽음' }
}
function todayStr() { return kstDateStr() }
function fmtDate(dt: string) {
  const [y, m, d] = dt.split('-')
  return `${y}년 ${parseInt(m)}월 ${parseInt(d)}일`
}

export default function RecordsPage() {
  const { teacher, role } = useAuth()
  const canModerateReplies = role === 'admin' || role === 'teacher'
  const { mobileMode } = useMobileMode()
  const [students, setStudents] = useState<Student[]>([])
  const [classes,  setClasses]  = useState<Class_[]>([])
  const [assignedClassIds, setAssignedClassIds] = useState<Set<number> | null>(null)
  const [assignmentError, setAssignmentError] = useState('')
  const [tests,    setTests]    = useState<Test[]>([])
  const [clsStudentsMap, setClsStudentsMap] = useState<Record<number, number[]>>({}) // class_id → student_ids[]
  const [llYear,   setLlYear]   = useState(kstNow().getFullYear())
  const [llMonth,  setLlMonth]  = useState(kstNow().getMonth())
  const [selDate,  setSelDate]  = useState(todayStr())
  const [recDates, setRecDates] = useState<Set<string>>(new Set())
  const [unreadCommentDates, setUnreadCommentDates] = useState<Set<string>>(new Set())
  const [justReadIds, setJustReadIds] = useState<Set<number>>(new Set())
  const [dayRecs,  setDayRecs]  = useState<Rec[]>([])
  const [unsentOnly, setUnsentOnly] = useState(false)
  const [selectedClassIds, setSelectedClassIds] = useState<Set<number>>(new Set())
  const [comments, setComments] = useState<RecordComment[]>([])
  const [commentEdit, setCommentEdit] = useState<{ id: number; text: string } | null>(null)
  const [savingComment, setSavingComment] = useState(false)
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({})
  const [sendingCommentId, setSendingCommentId] = useState<number | null>(null)
  const [loading,  setLoading]  = useState(false)
  const [singleEditRec, setSingleEditRec] = useState<Rec | null>(null) // 개별 수정 대상 (반관리·수업기록 공용 모달로 열림)
  const [pushing,  setPushing]  = useState(false)
  const [pushingOneId, setPushingOneId] = useState<number | null>(null)
  const [notif,    setNotif]    = useState<{ msg: string; ok: boolean } | null>(null)
  const [bulkModalClsId, setBulkModalClsId] = useState<number | null>(null) // 일괄수정 대상 class_id (null = 닫힘)

  const searchParams = useSearchParams()
  const dateParamHandled = useRef(false)
  const currentDate = useRef(selDate)
  const dayRequest = useRef(0)

  function toast(msg: string, ok = true) { setNotif({ msg, ok }); setTimeout(() => setNotif(null), 3000) }

  useEffect(() => { if (role) fetchBase() }, [role]) // eslint-disable-line react-hooks/exhaustive-deps
  // These refresh helpers read the selected month/date; rerun only when that selection changes.
  useEffect(() => { if (role === 'admin' || assignedClassIds) fetchMonthDates() }, [llYear, llMonth, role, assignedClassIds]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    currentDate.current = selDate
    if (role === 'admin' || assignedClassIds) void fetchDayRecs()
    return () => { dayRequest.current = dayRequest.current + 1 }
  }, [selDate, role, assignedClassIds]) // eslint-disable-line react-hooks/exhaustive-deps
  // 대시보드 등에서 ?date=YYYY-MM-DD 로 들어온 경우 해당 날짜로 바로 이동
  useEffect(() => {
    if (dateParamHandled.current) return
    const dt = searchParams.get('date')
    if (!dt) return
    const timer = window.setTimeout(() => {
      dateParamHandled.current = true
      setSelDate(dt)
      const [year, month] = dt.split('-').map(Number)
      setLlYear(year)
      setLlMonth(month - 1)
      setUnsentOnly(searchParams.get('unsent') === '1')
    }, 0)
    return () => window.clearTimeout(timer)
  }, [searchParams])

  const focusedFeedback = useRef<string | null>(null)
  useEffect(() => {
    const id = searchParams.get('feedback')
    if (!id || focusedFeedback.current === id || selDate !== searchParams.get('date') || loading) return
    const target = document.getElementById(`feedback-${id}`) ?? document.getElementById(`record-${id}`)
    if (!target) return
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'center' })
    focusedFeedback.current = id
  }, [dayRecs, loading, searchParams, selDate])

  async function fetchBase() {
    const { data: assignments, error: assignmentsError } = await supabase
      .from('class_staff_assignments').select('class_id')
    if (assignmentsError) {
      setAssignmentError('반별 담당자 정보를 불러오지 못했습니다. DB 마이그레이션을 확인해주세요.')
      setAssignedClassIds(new Set())
      setClasses([])
      setStudents([])
      return
    }
    setAssignmentError('')
    const allowedIds = new Set((assignments ?? []).map(row => row.class_id))
    const [{ data: s }, { data: c }, { data: cs }, { data: t }] = await Promise.all([
      supabase.from('students').select('id,name,parent_phone').order('name'),
      supabase.from('classes').select('id,name').order('name'),
      supabase.from('class_students').select('student_id,class_id').order('class_id'),
      supabase.from('tests').select('id,name,date,total,is_archived').order('date', { ascending: false }),
    ])
    const visibleClasses = role === 'admin' ? (c ?? []) : (c ?? []).filter(item => allowedIds.has(item.id))
    const visibleClassIds = new Set(visibleClasses.map(item => item.id))
    const visibleMemberships = (cs ?? []).filter(row => visibleClassIds.has(row.class_id))
    const visibleStudentIds = new Set(visibleMemberships.map(row => row.student_id))
    setStudents(role === 'admin' ? (s ?? []) : (s ?? []).filter(item => visibleStudentIds.has(item.id)))
    setClasses(visibleClasses)
    setTests(t ?? [])
    const clsMap: Record<number, number[]> = {}
    for (const r of visibleMemberships) {
      if (!clsMap[r.class_id]) clsMap[r.class_id] = []
      clsMap[r.class_id].push(r.student_id)
    }
    setClsStudentsMap(clsMap)
    setAssignedClassIds(allowedIds)
  }

  async function fetchMonthDates() {
    if (role !== 'admin' && !assignedClassIds?.size) {
      setRecDates(new Set())
      setUnreadCommentDates(new Set())
      return
    }
    const ym   = `${llYear}-${String(llMonth + 1).padStart(2, '0')}`
    const from = `${ym}-01`
    const last = new Date(llYear, llMonth + 1, 0).getDate()
    const to   = `${ym}-${String(last).padStart(2, '0')}`
    const { data } = await supabase.from('staff_records').select('date,class_id').eq('is_draft', false).gte('date', from).lte('date', to)
    const scopedDates = role === 'admin' ? (data ?? []) : (data ?? []).filter(r => r.class_id != null && assignedClassIds?.has(r.class_id))
    setRecDates(new Set(scopedDates.map(r => r.date)))

    const { data: withComment } = await supabase.from('staff_records')
      .select('date,class_id,parent_comment,parent_comment_at,parent_comment_read_at')
      .eq('is_draft', false).not('parent_comment', 'is', null)
      .gte('date', from).lte('date', to)
    setUnreadCommentDates(new Set((withComment ?? [])
      .filter(r => role === 'admin' || (r.class_id != null && assignedClassIds?.has(r.class_id)))
      .filter(isUnreadParentComment).map(r => r.date)))
  }

  async function fetchDayRecs() {
    if (selDate !== currentDate.current) return
    const request = ++dayRequest.current
    if (role !== 'admin' && !assignedClassIds?.size) {
      setDayRecs([])
      setComments([])
      setLoading(false)
      return
    }
    setLoading(true)

    // 1. records 기본 조회
    const { data: fetchedRecs } = await supabase
      .from('staff_records')
      .select('*')
      .eq('date', selDate)
      .eq('is_draft', false)
      .order('student_id')
    if (request !== dayRequest.current) return
    const recs = role === 'admin' ? fetchedRecs : (fetchedRecs ?? [])
      .filter(r => r.class_id != null && assignedClassIds?.has(r.class_id))

    if (!recs || recs.length === 0) { setDayRecs([]); setLoading(false); return }

    // 2. record_test_items / record_comments 별도 조회 (join RLS 우회)
    const recIds = recs.map(r => r.id)
    const [{ data: items }, { data: commentsData }] = await Promise.all([
      supabase.from('record_test_items').select('id, record_id, test_id, t_total, t_cor, t_score').in('record_id', recIds),
      supabase.from('staff_record_comments').select('*').in('record_id', recIds).order('created_at', { ascending: true }),
    ])

    // 3. tests 조회 (시험명)
    const testIds = [...new Set((items ?? []).map(x => x.test_id))]
    const testsMap: Record<number, string> = {}
    if (testIds.length > 0) {
      const { data: testsData } = await supabase
        .from('tests')
        .select('id, name')
        .in('id', testIds)
      for (const t of (testsData ?? [])) testsMap[t.id] = t.name
    }

    if (request !== dayRequest.current) return

    // 4. record_id별로 그룹화
    type TestItemRow = { id: number; test_id: number; t_total: number; t_cor: number; t_score: number; tests: { name: string } | null }
    const itemsByRecord: Record<number, TestItemRow[]> = {}
    for (const item of (items ?? [])) {
      if (!itemsByRecord[item.record_id]) itemsByRecord[item.record_id] = []
      itemsByRecord[item.record_id].push({
        id:      item.id,
        test_id: item.test_id,
        t_total: item.t_total,
        t_cor:   item.t_cor,
        t_score: item.t_score,
        tests:   { name: testsMap[item.test_id] ?? '' },
      })
    }

    // 5. merge
    const merged = recs.map(r => ({
      ...r,
      record_test_items: itemsByRecord[r.id] ?? [],
    }))
    setDayRecs(merged)
    setComments((commentsData ?? []) as RecordComment[])
    setLoading(false)

    // 학부모 의견 읽음 처리 — 이 날짜를 열람한 시점을 "확인함"으로 기록 (문의하기 읽음 처리와 동일한 개념)
    const unreadIds = merged.filter(isUnreadParentComment).map(r => r.id)
    setJustReadIds(new Set(unreadIds))
    if (unreadIds.length > 0 && teacher) {
      const unreadCommentIds = (commentsData ?? []).filter(c => c.sender_type === 'parent' && !c.is_read).map(c => c.id)
      Promise.all([
        supabase.from('records_staff_reads').upsert(
          merged.filter(r => unreadIds.includes(r.id)).map(r => ({ user_id: teacher.userId, record_id: r.id, read_at: r.parent_comment_at })),
          { onConflict: 'user_id,record_id' },
        ),
        unreadCommentIds.length > 0
          ? supabase.from('record_comments_staff_reads').upsert(
              unreadCommentIds.map(comment_id => ({ user_id: teacher.userId, comment_id })),
              { onConflict: 'user_id,comment_id', ignoreDuplicates: true },
            )
          : Promise.resolve({ error: null }),
      ]).then(([r1, r2]) => {
        if (r1.error) { console.error('[학부모 의견 읽음 처리 실패]', r1.error); return }
        if (r2.error) console.error('[record_comments 읽음 처리 실패]', r2.error)
        setDayRecs(rs => rs.map(r => unreadIds.includes(r.id) ? { ...r, parent_comment_read_at: r.parent_comment_at } : r))
        setComments(cs => cs.map(c => unreadCommentIds.includes(c.id) ? { ...c, is_read: true } : c))
        window.dispatchEvent(new Event('staff-read'))
        setUnreadCommentDates(ds => { const n = new Set(ds); n.delete(selDate); return n })
      })
    }
  }

  async function moderateComment(comment: RecordComment, content: string | null) {
    if (!canModerateReplies || comment.sender_type !== 'admin' || savingComment || content === '') return
    if (content === null && !window.confirm('이 메시지를 삭제하시겠습니까?')) return
    setSavingComment(true)
    try {
      const table = supabase.from('record_comments')
      const mutation = content === null ? table.delete() : table.update({ content, updated_at: new Date().toISOString() })
      const { error } = await mutation.eq('id', comment.id).eq('sender_type', 'admin').select('id').single()
      if (error) { toast('메시지 변경 실패: ' + error.message, false); return }
      setCommentEdit(null)
      await fetchDayRecs()
      window.dispatchEvent(new Event('staff-read'))
    } finally {
      setSavingComment(false)
    }
  }

  async function sendCommentReply(recId: number) {
    const text = (replyDrafts[recId] ?? '').trim()
    if (!text) return
    setSendingCommentId(recId)
    const { data, error } = await supabase.from('record_comments')
      .insert({ record_id: recId, sender_type: 'admin', sender_teacher_id: teacher?.userId ?? null, content: text })
      .select('*').single()
    setSendingCommentId(null)
    if (error) { toast('전송 실패: ' + error.message, false); return }
    setComments(cs => [...cs, data as RecordComment])
    setReplyDrafts(d => ({ ...d, [recId]: '' }))

    const r = dayRecs.find(x => x.id === recId)
    const phone = r ? students.find(s => s.id === r.student_id)?.parent_phone : null
    if (phone) {
      fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/send-push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}` },
        body: JSON.stringify({
          parent_phone: phone,
          title: '티처스 수학학원',
          body: `수업기록에 대한 메시지가 등록되었습니다.`,
          link: '/parent/records',
        }),
      }).catch(() => {})
    }
  }

  function moveLLCal(dir: number) {
    let m = llMonth + dir, y = llYear
    if (m < 0) { m = 11; y-- }; if (m > 11) { m = 0; y++ }
    setLlMonth(m); setLlYear(y)
  }
  function goToday() {
    const t = new Date()
    setLlYear(t.getFullYear()); setLlMonth(t.getMonth()); setSelDate(todayStr())
  }
  function selectDate(dt: string) {
    setSelDate(dt)
    const [y, m] = dt.split('-').map(Number)
    if (y !== llYear || m !== llMonth + 1) { setLlYear(y); setLlMonth(m - 1) }
  }
  function toggleClassFilter(id: number) {
    setSelectedClassIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  async function delRec(id: number) {
    if (!confirm('기록을 삭제하시겠습니까?')) return

    // record_test_items 먼저 삭제 (records 삭제 전에 — CASCADE 방지)
    // test_scores는 삭제하지 않아야 테스트 관리 데이터가 보존됨
    await supabase.from('record_test_items').delete().eq('record_id', id)

    // records 삭제 (이제 record_test_items가 없으므로 CASCADE 영향 없음)
    await supabase.from('records').delete().eq('id', id)

    toast('기록 삭제됨', false)
    await fetchDayRecs(); await fetchMonthDates()
  }

  // 기록 1건에 대해 실제로 푸시를 보내고 push_sent를 true로 남긴다 (개별/일괄 발송 공용)
  async function sendPushForRecord(r: Rec): Promise<boolean> {
    const stu = students.find(s => s.id === r.student_id)
    if (!stu?.parent_phone) return false
    const [, mm, dd] = r.date.split('-')
    const kd = new Date(r.date + 'T12:00:00+09:00')
    const dows = ['일', '월', '화', '수', '목', '금', '토']
    const dateStr = `${parseInt(mm)}월 ${parseInt(dd)}일(${dows[kd.getUTCDay()]})`
    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/functions/v1/send-push`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({
          parent_phone: stu.parent_phone,
          title: '티처스 수학학원',
          body: `[${dateStr}] ${stu.name}학생의 수업기록이 등록됐습니다!`,
        }),
      })
      const result = await res.json().catch(() => null)
      // push_sent는 푸시 전달 이력에만 사용하며 수업기록 발송 상태와는 무관하다.
      if (!res.ok || !result || (result.sent ?? 0) <= 0) return false
      await supabase.from('records').update({ push_sent: true, push_sent_at: new Date().toISOString() }).eq('id', r.id)
      return true
    } catch { return false }
  }

  // 반별 기록 공개와 일괄 발송 이력은 하나의 트랜잭션으로 저장한다.
  async function sendPushByClass(clsId: number | null) {
    if (pushing || pushingOneId !== null) return
    setPushing(true)
    const sendDate = selDate
    try {
      const { data, error } = await supabase.rpc('release_pending_class_records', {
        p_date: sendDate, p_class_id: clsId,
      })
      if (error) throw error
      const releasedIds = new Set<number>(data ?? [])
      setDayRecs(rs => rs.map(r => releasedIds.has(r.id) ? { ...r, released_to_parent: true } : r))
      toast(releasedIds.size ? `수업기록 ${releasedIds.size}건을 공개했습니다.` : '새로 공개할 수업기록이 없습니다.')
      await fetchDayRecs()
      // 공개 후 알림을 시도한다. 알림 미등록/차단/실패는 발송 완료에 영향을 주지 않는다.
      for (const r of dayRecs) {
        if (releasedIds.has(r.id) && !r.released_to_parent) await sendPushForRecord(r)
      }
    } catch {
      toast('수업기록을 공개하지 못했습니다. 다시 시도해주세요.', false)
    } finally {
      setPushing(false)
    }
  }

  // 개별 발송도 공개 여부를 기준으로 처리하며 반별 일괄 발송 이력은 만들지 않는다.
  async function sendPushOne(recId: number) {
    if (pushingOneId !== null || pushing) return
    const r = dayRecs.find(x => x.id === recId)
    if (!r) return
    setPushingOneId(recId)
    try {
      const { data, error } = await supabase.from('records')
        .update({ released_to_parent: true }).eq('id', r.id).eq('is_draft', false).eq('released_to_parent', false).select('id').maybeSingle()
      if (error) throw error
      if (!data) { await fetchDayRecs(); return }
      setDayRecs(rs => rs.map(rec => rec.id === r.id ? { ...rec, released_to_parent: true } : rec))
      toast('발송 완료 · 학부모가 수업기록을 볼 수 있습니다.')
      await sendPushForRecord(r)
    } catch {
      toast('수업기록을 공개하지 못했습니다. 다시 시도해주세요.', false)
    } finally {
      setPushingOneId(null)
    }
  }

  const dim   = new Date(llYear, llMonth + 1, 0).getDate()
  const fd    = new Date(llYear, llMonth, 1).getDay()
  const pmd   = new Date(llYear, llMonth, 0).getDate()
  const trail = (7 - ((fd + dim) % 7)) % 7
  const today = todayStr()

  // 반별 그룹핑 (달력 날짜 기준)
  // 확인 여부와 무관하게 학부모 의견이 남겨진 카드는 계속 강조/맨 앞 정렬 유지
  function isHighlighted(r: Rec) { return !!r.parent_comment }
  const commentsByRecord = groupCommentsByRecord(comments)
  const clsGroups = (() => {
    const groups: { classId: number | null; cls: Class_ | null; recs: Rec[] }[] = []
    const seen = new Set<number | null>()
    for (const r of dayRecs) {
      if (r.date !== selDate) continue
      const clsId = r.class_id
      if (role !== 'admin' && (clsId === null || !assignedClassIds?.has(clsId))) continue
      if (!seen.has(clsId)) {
        seen.add(clsId)
        const cls = clsId !== null ? (classes.find(c => c.id === clsId) ?? null) : null
        // 학부모 의견이 남은 카드를 그 반 안에서 맨 앞으로, 그 외에는 학생 이름순 정렬
        const recsForCls = dayRecs.filter(rec => rec.class_id === clsId)
          .slice()
          .sort((a, b) => {
            const hl = Number(isHighlighted(b)) - Number(isHighlighted(a))
            if (hl !== 0) return hl
            const an = students.find(s => s.id === a.student_id)?.name ?? ''
            const bn = students.find(s => s.id === b.student_id)?.name ?? ''
            return an.localeCompare(bn, 'ko')
          })
        groups.push({ classId: clsId, cls, recs: recsForCls })
      }
    }
    // 카드와 같은 기준으로 학부모 의견이 있는 반을 먼저 표시하고, 동순위는 기존 순서 유지
    return groups.sort((a, b) =>
      Number(b.recs.some(isHighlighted)) - Number(a.recs.some(isHighlighted))
    )
  })()

  const classFilteredGroups = selectedClassIds.size === 0
    ? clsGroups
    : clsGroups.filter(group => selectedClassIds.has(group.classId ?? 0))
  const unsentGroups = classFilteredGroups.filter(group => group.recs.some(r => !r.released_to_parent))
  const visibleGroups = unsentOnly ? unsentGroups : classFilteredGroups

  const css = `
    @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;600;700&display=swap');
    .pc .comment-action{background:transparent;border:0;padding:4px;color:inherit;font:inherit;cursor:pointer}
    .pc .comment-action:hover{text-decoration:underline}
    .reply-editor{
      box-sizing:border-box;width:min(100%,36rem);min-width:0;background:#fff;
      border-radius:10px;padding:10px 12px 6px;
    }
    .reply-editor textarea{
      display:block;box-sizing:border-box;width:100%;
      border:0;outline:0;caret-color:${navy};
      background:transparent;color:${tx};font-family:inherit;font-size:13px;
      font-weight:400;line-height:1.6;overflow-wrap:anywhere;padding:0;
    }
    .reply-editor-actions{display:flex;justify-content:flex-end;align-items:center;gap:4px;margin-top:6px}
    .reply-editor-actions button{
      border:0;border-radius:5px;min-height:32px;padding:4px 9px;
      background:transparent;color:${tx2};font-family:inherit;
      font-size:12px;font-weight:400;line-height:1.4;cursor:pointer;
    }
    .reply-editor-actions .reply-save{color:${navy};font-weight:700}
    .reply-editor-actions button:hover:not(:disabled){background:${navyM}}
    .reply-editor-actions button:focus-visible{outline:2px solid ${navy};outline-offset:2px}
    .reply-editor-actions button:disabled{opacity:.55;cursor:default}
    .ll-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:2px;margin-top:8px;}
    .ll-dow{text-align:center;font-size:10px;font-weight:600;padding:4px 0;}
    .ll-day{text-align:center;padding:6px 2px;border:0;background:transparent;font-family:inherit;border-radius:6px;cursor:pointer;font-size:12px;color:${tx};position:relative;transition:background .15s;min-height:34px;}
    .ll-day:hover{background:${navyM};}
    .ll-day.today{font-weight:700;box-shadow:inset 0 0 0 1px ${navy};}
    .ll-day.sunday{color:${re};}
    .ll-day.saturday{color:${navy};}
    .ll-day.selected{background:${navy};color:var(--ui-primary-text);font-weight:700;}
    .ll-day.other-month{color:${tx3};opacity:.4;cursor:default;}
    .ll-dot{width:4px;height:4px;border-radius:50%;background:${gold};margin:2px auto 0;}
    .ll-day.selected .ll-dot{background:#fff;}
    .ll-dot-comment{position:absolute;top:2px;right:4px;width:6px;height:6px;border-radius:50%;background:${re};border:1.5px solid #fff;}
    .rc{background:#fff;border:1px solid ${bd};border-radius:10px;padding:16px;margin-bottom:10px;min-width:0;box-sizing:border-box;}
    .rch{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;padding-bottom:12px;border-bottom:1px solid ${bd};}
    .pb{height:6px;background:${bd};border-radius:99px;flex:1;}
    .pf{height:100%;border-radius:99px;}
    .fb{background:var(--ui-bg);border-left:3px solid ${navy};border-radius:0 8px 8px 0;padding:10px 12px;margin-top:10px;}
    .pc{background:var(--ui-info-bg);border-left:3px solid var(--ui-info);border-radius:0 8px 8px 0;padding:10px 12px;margin-top:10px;}
    .sav{width:34px;height:34px;border-radius:50%;background:${navyM};display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:${navy};flex-shrink:0;}
    .badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:20px;font-size:11px;font-weight:500;}
    .bgrn{display:inline-flex;align-items:center;gap:5px;padding:7px 14px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;border:none;background:${gr};color:#fff;font-family:inherit;}
    .bout{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:6px;font-size:11px;cursor:pointer;border:1px solid ${bd};background:transparent;color:${tx2};font-family:inherit;}
    .bout:hover{border-color:${navy};color:${navy};}
    .bdng{display:inline-flex;align-items:center;padding:4px 10px;border-radius:6px;font-size:11px;cursor:pointer;border:none;background:${rbg};color:${re};font-family:inherit;}
    .bgold{display:inline-flex;align-items:center;gap:5px;padding:7px 14px;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;border:none;background:${gold};color:${navyDk};font-family:inherit;}
    .bgold:hover{background:${goldL};}
    .fi{width:100%;padding:9px 11px;border:1.5px solid ${bd};border-radius:8px;font-size:13px;font-family:inherit;color:${tx};outline:none;background:#fff;transition:border-color .2s;box-sizing:border-box;}
    .fi:focus{border-color:${navy};}
    .lb{display:block;font-size:12px;font-weight:500;color:${tx2};margin-bottom:5px;}
    .fdv{font-size:11px;font-weight:600;color:${tx3};letter-spacing:1px;margin-bottom:10px;padding-bottom:7px;border-bottom:1px solid ${bd};margin-top:4px;}
    .fsel{width:100%;padding:9px 11px;border:1.5px solid ${bd};border-radius:8px;font-size:13px;font-family:inherit;color:${tx};outline:none;background:#fff;}
    .fsel:focus{border-color:${navy};}
    .tst-card{background:${bg};border:1px solid ${bd};border-radius:8px;padding:12px;margin-bottom:8px;}
    .hwg{flex:1;min-width:0;background:${bg};border-radius:10px;padding:8px 10px;}
    .hwg-lb{font-size:11px;color:${navy};font-weight:600;margin:0 0 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    @media (max-width:420px){
      .hwg-lb{font-size:10px;}
      .hwg{padding:6px 7px;}
    }
    .ll-nav{background:none;border:none;cursor:pointer;padding:4px 10px;color:${tx2};font-size:18px;font-family:inherit;}
    .ll-nav:hover{color:${navy};}
    ${mobileMode ? `
    .rch{flex-wrap:wrap;row-gap:8px;}
    .rc{padding:13px;}
    /* 학부모 학원일정 캘린더와 비슷하게 촘촘하고 테두리 없는 달력 */
    .ll-grid{gap:1px;}
    .ll-dow{font-size:10px;padding:2px 0;}
    .ll-day{padding:5px 0;font-size:12px;border-radius:8px;}
    ` : ''}
  `

  return (
    <div style={{ padding: mobileMode ? '16px 14px 88px' : '28px 32px', fontFamily: "'Noto Sans KR',sans-serif" }}>
      <style>{css}</style>

      {assignmentError && <p role="alert" style={{ color: re, fontSize: 13, marginBottom: 12 }}>{assignmentError}</p>}
      {notif && (
        <div style={{ position: 'fixed', top: 18, right: 18, zIndex: 9999, background: '#fff', borderRadius: 8, padding: '11px 14px', borderLeft: `4px solid ${notif.ok ? gr : re}`, boxShadow: '0 4px 18px rgba(0,0,0,.1)', minWidth: 200 }}>
          <div style={{ fontWeight: 600, marginBottom: 2, color: tx, fontSize: 13 }}>{notif.ok ? '완료' : '알림'}</div>
          <div style={{ fontSize: 12, color: tx2 }}>{notif.msg}</div>
        </div>
      )}

      {/* 헤더 */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: mobileMode ? 14 : 20 }}>
        <div>
          <h1 style={{ fontSize: mobileMode ? 17 : 21, fontWeight: 700, color: tx }}>수업 기록</h1>
        </div>
      </div>

      {/* 2단 레이아웃 (모바일에서는 위아래로) */}
      <div style={{ display: 'grid', gridTemplateColumns: mobileMode ? '1fr' : '320px 1fr', gap: mobileMode ? 12 : 16, alignItems: 'start', minWidth: 0 }}>

        {/* 달력 */}
        <div style={{ background: '#fff', borderRadius: 12, border: `1px solid ${bd}`, padding: mobileMode ? 14 : 18, boxShadow: '0 1px 4px rgba(0,0,0,.06)', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
            <button aria-label="이전 달" className={mobileMode ? 'll-nav' : 'bout'} onClick={() => moveLLCal(-1)}>{mobileMode ? '‹' : '◀'}</button>
            <span style={{ fontSize: 14, fontWeight: 700, color: tx }}>{llYear}년 {llMonth + 1}월</span>
            <button aria-label="다음 달" className={mobileMode ? 'll-nav' : 'bout'} onClick={() => moveLLCal(1)}>{mobileMode ? '›' : '▶'}</button>
          </div>
          <div className="ll-grid">
            {DOW.map((d, i) => (
              <div key={d} className="ll-dow" style={{ color: i === 0 ? re : i === 6 ? navy : tx3 }}>{d}</div>
            ))}
            {Array.from({ length: fd }).map((_, i) => (
              <div key={'p' + i} className="ll-day other-month">{pmd - fd + 1 + i}</div>
            ))}
            {Array.from({ length: dim }).map((_, i) => {
              const day = i + 1
              const dt  = `${llYear}-${String(llMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
              const dow = (fd + i) % 7
              const isToday = dt === today
              const isSel   = dt === selDate
              const hasRec  = recDates.has(dt)
              const hasUnreadComment = unreadCommentDates.has(dt)
              let cls = 'll-day'
              if (isToday) cls += ' today'
              if (isSel)   cls += ' selected'
              if (dow === 0) cls += ' sunday'
              if (dow === 6) cls += ' saturday'
              return (
                <button key={day} className={cls} aria-pressed={isSel} aria-label={`${llMonth + 1}월 ${day}일${hasRec ? ', 수업기록 있음' : ''}${hasUnreadComment ? ', 미확인 학부모 의견 있음' : ''}`} onClick={() => selectDate(dt)} title={hasUnreadComment ? '확인하지 않은 학부모 의견이 있습니다' : undefined}>
                  {day}
                  {hasRec && <span className="ll-dot" style={{ display: 'block' }} />}
                  {hasUnreadComment && <span className="ll-dot-comment" />}
                </button>
              )
            })}
            {Array.from({ length: trail }).map((_, i) => (
              <div key={'n' + i} className="ll-day other-month">{i + 1}</div>
            ))}
          </div>
          <button className="bout" style={{ width: '100%', marginTop: 14, justifyContent: 'center' }} onClick={goToday}>오늘로 이동</button>
        </div>

        {/* 기록 목록 */}
        <div style={{ background: '#fff', borderRadius: 12, border: `1px solid ${bd}`, padding: mobileMode ? 14 : 18, boxShadow: '0 1px 4px rgba(0,0,0,.06)', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
            <span style={{ fontSize: 14, fontWeight: 600, color: tx }}>
              {selDate === today ? `오늘 (${fmtDate(selDate)})` : fmtDate(selDate)} 수업 기록
            </span>
            <span className="badge" style={{ background: navyM, color: navy }}>{dayRecs.length}건</span>
          </div>

          {!loading && clsGroups.length > 1 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
              {clsGroups.map(({ classId, cls: clsG, recs: clsRecs }) => {
                const key = classId ?? 0
                const active = selectedClassIds.has(key)
                const hasComment = clsRecs.some(isHighlighted)
                return (
                  <button
                    key={key}
                    className="class-chip"
                    aria-pressed={active}
                    onClick={() => toggleClassFilter(key)}
                    style={{
                      padding: '6px 13px', borderRadius: 20, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
                      border: `1.5px solid ${active ? navy : hasComment ? 'var(--ui-info)' : bd}`,
                      background: active ? navy : hasComment ? 'var(--ui-info-bg)' : '#fff',
                      color: active ? '#fff' : hasComment ? 'var(--ui-info)' : tx2,
                    }}>
                    {clsG?.name ?? (classId == null ? '반 미지정' : `반 정보 없음 (${classId})`)}
                  </button>
                )
              })}
              {selectedClassIds.size > 0 && (
                <button className="bout" style={{ borderRadius: 20 }} onClick={() => setSelectedClassIds(new Set())}>전체 보기</button>
              )}
            </div>
          )}

          {!loading && dayRecs.length > 0 && (
            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: navy, cursor: 'pointer' }}>
                <input type="checkbox" checked={unsentOnly} onChange={e => setUnsentOnly(e.target.checked)} />
                미발송 반만 보기 {`(${unsentGroups.length}개)`}
              </label>
            </div>
          )}
          {loading ? (
            <p style={{ color: tx3, fontSize: 13 }}>불러오는 중...</p>
          ) : dayRecs.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '40px 0', color: tx3 }}>
              <p style={{ marginBottom: 8, display: 'flex', justifyContent: 'center' }}><IconBook size={32} /></p>
              <p style={{ fontSize: 14 }}>이 날짜에 작성된 수업 기록이 없습니다</p>
            </div>
          ) : (
            <div>
            {unsentOnly && visibleGroups.length === 0 && <p style={{ textAlign: 'center', padding: '24px 0', color: tx3, fontSize: 13 }}>선택한 범위에 미공개 수업기록이 없습니다.</p>}
            {!unsentOnly && selectedClassIds.size > 0 && visibleGroups.length === 0 && <p style={{ textAlign: 'center', padding: '24px 0', color: tx3, fontSize: 13 }}>선택한 반의 수업 기록이 없습니다.</p>}
            {visibleGroups.map(({ classId, cls: clsG, recs: clsRecs }) => {
              const clsAlreadySent = clsRecs.every(r => r.released_to_parent)
              return (
              <div key={classId ?? 'none'} style={{ marginBottom: 20 }}>
                {/* 반별 헤더 + 일괄 푸시 버튼 */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: mobileMode ? 'wrap' : 'nowrap', gap: mobileMode ? 8 : 0, marginBottom: 12, padding: '8px 14px', background: bg, borderRadius: 8, border: `1px solid ${bd}` }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 13, fontWeight: 700, color: navy }}>{clsG?.name ?? (classId == null ? '반 미지정' : `반 정보 없음 (${classId})`)}</span>
                    <span className="badge" style={{ background: navyM, color: navy }}>{clsRecs.length}명</span>
                    {!clsAlreadySent && (
                      <span className="badge" style={{ background: 'var(--ui-warning-bg)', color: gold }}>
                        미발송 {clsRecs.filter(r => !r.released_to_parent).length}건
                      </span>
                    )}
                    {clsAlreadySent && (
                      <span className="badge" style={{ background: gbg, color: gr }}>발송 완료</span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {clsG && <button className="bout" onClick={() => setBulkModalClsId(clsG.id)}>일괄 수정</button>}
                    <button className="bgrn"
                      onClick={() => sendPushByClass(classId)}
                      disabled={pushing || pushingOneId !== null || clsAlreadySent}
                      style={{ opacity: pushing || pushingOneId !== null || clsAlreadySent ? 0.5 : 1 }}>
                      {pushing ? '발송 중...' : clsAlreadySent ? '발송 완료' : '일괄 발송'}
                    </button>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: mobileMode ? '1fr' : 'repeat(auto-fill, minmax(300px, 1fr))', gap: mobileMode ? 10 : 14 }}>
                {clsRecs.map(r => {
                const stu = students.find(s => s.id === r.student_id)
                const cls = classes.find(c => c.id === r.class_id)
                const tItems = r.record_test_items ?? []
                return (
                  <div key={r.id} id={`record-${r.id}`} tabIndex={-1} className="rc" style={isHighlighted(r) ? { border: `2px solid ${hlYellow}` } : undefined}>
                    {/* 카드 헤더 */}
                    <div className="rch">
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, flexShrink: 0 }}>
                        <div className="sav">{stu?.name[0] ?? '?'}</div>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'nowrap' }}>
                            <b style={{ fontSize: 13, color: navy, whiteSpace: 'nowrap' }}>{stu?.name ?? '알 수 없음'}</b>
                            {cls && <span className="badge" style={{ background: navyM, color: navy, whiteSpace: 'nowrap' }}>{cls.name}</span>}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', marginTop: 4 }}>
                            {<span className="badge" style={{ background: attendanceLabel(r) === '정시' ? gbg : rbg, color: attendanceLabel(r) === '정시' ? gr : re }}>{attendanceLabel(r)}</span>}
                            {r.has_test && <span className="badge" style={{ background: navyM, color: navy }}>시험</span>}
                            {(() => {
                              const ps = recordStatus(r)
                              return <span title={ps.title} aria-label={ps.title} style={{ width: 8, height: 8, borderRadius: '50%', background: ps.color, display: 'inline-block', flexShrink: 0 }} />
                            })()}
                          </div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {!r.released_to_parent && (
                      <button className="bout" style={{ color: gr, borderColor: 'var(--ui-success-border)', whiteSpace: 'nowrap' }}
                            disabled={pushing || pushingOneId !== null}
                            onClick={() => sendPushOne(r.id)}>
                            {pushingOneId === r.id ? '발송 중...' : '개별 발송'}
                          </button>
                        )}
                        <button className="bout" style={{ whiteSpace: 'nowrap' }} onClick={() => setSingleEditRec(r)}>수정</button>
                        <button className="bdng" style={{ whiteSpace: 'nowrap' }} onClick={() => delRec(r.id)}>삭제</button>
                      </div>
                    </div>

                {/* 이행률 / 정답률 / 태도 — 원형 게이지 (모바일에서는 2열+1행으로, 3칸이 좁아지지 않도록) */}
                <div style={{ display: 'grid', gridTemplateColumns: mobileMode ? '1fr 1fr' : 'repeat(3, 1fr)', gap: 8, marginBottom: 10 }}>
                  <div className="hwg">
                    <p className="hwg-lb">숙제 이행률</p>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                      {homeworkMetricLabel(r, 'hw_rate')
                        ? <p style={{ fontSize: 12, color: r.hw_rate === -2 && r.attendance_status !== 'absence' ? re : tx3, margin: 0, whiteSpace: 'nowrap' }}>{homeworkMetricLabel(r, 'hw_rate')}</p>
                        : <p style={{ fontSize: 18, fontWeight: 700, color: rateColor(r.hw_rate), margin: 0, lineHeight: 1, whiteSpace: 'nowrap' }}>{r.hw_rate}<span style={{ fontSize: 11, fontWeight: 400, color: tx2 }}>%</span></p>
                      }
                      {!homeworkMetricLabel(r, 'hw_rate') && (
                        <svg width="28" height="28" viewBox="0 0 32 32" style={{ flexShrink: 0 }}>
                          <circle cx="16" cy="16" r="12.5" fill="none" stroke={bd} strokeWidth={3.2}/>
                          <circle cx="16" cy="16" r="12.5" fill="none" stroke={rateColor(r.hw_rate)} strokeWidth={3.2}
                            strokeDasharray={78.5} strokeDashoffset={78.5*(1-r.hw_rate/100)}
                            strokeLinecap="round" transform="rotate(-90 16 16)"/>
                        </svg>
                      )}
                    </div>
                  </div>
                  <div className="hwg">
                    <p className="hwg-lb">숙제 정답률</p>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
                      {homeworkMetricLabel(r, 'hw_cor')
                        ? <p style={{ fontSize: 12, color: tx3, margin: 0, whiteSpace: 'nowrap' }}>{homeworkMetricLabel(r, 'hw_cor')}</p>
                        : <p style={{ fontSize: 18, fontWeight: 700, color: rateColor(r.hw_cor), margin: 0, lineHeight: 1, whiteSpace: 'nowrap' }}>{r.hw_cor}<span style={{ fontSize: 11, fontWeight: 400, color: tx2 }}>%</span></p>
                      }
                      {!homeworkMetricLabel(r, 'hw_cor') && (
                        <svg width="28" height="28" viewBox="0 0 32 32" style={{ flexShrink: 0 }}>
                          <circle cx="16" cy="16" r="12.5" fill="none" stroke={bd} strokeWidth={3.2}/>
                          <circle cx="16" cy="16" r="12.5" fill="none" stroke={rateColor(r.hw_cor)} strokeWidth={3.2}
                            strokeDasharray={78.5} strokeDashoffset={78.5*(1-r.hw_cor/100)}
                            strokeLinecap="round" transform="rotate(-90 16 16)"/>
                        </svg>
                      )}
                    </div>
                  </div>
                  {r.attitude != null && (
                    <div className="hwg" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gridColumn: mobileMode ? '1 / -1' : undefined }}>
                      <p className="hwg-lb" style={{ margin: '0 0 2px' }}>수업 태도</p>
                      <p style={{ fontSize: 18, fontWeight: 700, color: attColor(r.attitude), margin: 0, lineHeight: 1, whiteSpace: 'nowrap' }}>{r.attitude}<span style={{ fontSize: 11, fontWeight: 400, color: tx2 }}>점</span></p>
                      <span style={{ fontSize: 10, color: attColor(r.attitude), marginTop: 2, whiteSpace: 'nowrap' }}>{attLabel(r.attitude)}</span>
                    </div>
                  )}
                </div>

                {/* 본문 — 수업내용/숙제/시험/피드백/학부모의견을 한 흐름으로 정리 */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {/* 수업 내용 */}
                {r.content && (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    <div style={{ width: 3, alignSelf: 'stretch', background: navy, borderRadius: 2, flexShrink: 0 }} />
                    <div>
                      <p style={{ fontSize: 11, fontWeight: 700, color: navy, margin: '0 0 1px' }}>수업 내용</p>
                      <p style={{ fontSize: 13, color: tx, margin: 0, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{r.content}</p>
                    </div>
                  </div>
                )}

                {/* 숙제 */}
                {r.homework && (
                  <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    <div style={{ width: 3, alignSelf: 'stretch', background: gold, borderRadius: 2, flexShrink: 0 }} />
                    <div>
                      <p style={{ fontSize: 11, fontWeight: 700, color: gold, margin: '0 0 1px' }}>숙제</p>
                      <p style={{ fontSize: 13, color: tx, margin: 0, lineHeight: 1.5, whiteSpace: 'pre-wrap' }}>{r.homework}</p>
                    </div>
                  </div>
                )}

                {/* 시험 결과 — 점수 강조형 */}
                {tItems.length > 0 && tItems.map((ti, idx) => {
                  const pct = ti.t_total > 0 ? Math.round(ti.t_cor / ti.t_total * 100) : 0
                  const sc  = ti.t_score ?? 0
                  return <AdminTestResultCard key={idx} testName={ti.tests?.name ?? '시험'} score={sc} cor={ti.t_cor} total={ti.t_total} pct={pct} testId={ti.test_id} />
                })}

                {/* 피드백 */}
                {r.feedback && (
                  <div className="fb" style={{ marginTop: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 5 }}>
                      <div style={{ width: 3, height: 14, background: navy, borderRadius: 2 }} />
                      <span style={{ fontSize: 13, fontWeight: 600, color: navy }}>수업 피드백</span>
                    </div>
                    <p style={{ fontSize: 14, color: tx, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{r.feedback}</p>
                  </div>
                )}

                {/* 학부모 의견 — 학부모와 주고받는 대화 */}
                {(commentsByRecord[r.id] ?? []).length > 0 && (
                  <div id={`feedback-${r.id}`} tabIndex={-1} className="pc" style={{ marginTop: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 8 }}>
                      <div style={{ width: 3, height: 14, background: gold, borderRadius: 2 }} />
                      <span style={{ fontSize: 13, fontWeight: 600, color: gold }}>학부모 의견</span>
                      {justReadIds.has(r.id) && <span className="badge" style={{ background: rbg, color: re }}>새 의견</span>}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 10, maxHeight: 260, overflowY: 'auto' }}>
                      {(commentsByRecord[r.id] ?? []).map(c => {
                        const isAdmin = c.sender_type === 'admin'
                        const canManageReply = canModerateReplies && isAdmin
                        const editing = canManageReply && commentEdit?.id === c.id
                        return (
                          <div key={c.id} style={{ display: 'flex', flexDirection: 'column', alignItems: isAdmin ? 'flex-end' : 'flex-start' }}>
                            {!isAdmin && <span style={{ fontSize: 10, color: tx3, marginBottom: 2 }}>학부모</span>}
                            {editing ? (
                              <div className="reply-editor">
                                <AutoGrowTextarea aria-label="메시지 수정" autoFocus rows={2} value={commentEdit.text}
                                  disabled={savingComment} onChange={e => setCommentEdit({ id: c.id, text: e.target.value })} />
                                <div className="reply-editor-actions">
                                  <button type="button" disabled={savingComment} onClick={() => setCommentEdit(null)}>취소</button>
                                  <button type="button" className="reply-save" disabled={savingComment || !commentEdit.text.trim()} onClick={() => moderateComment(c, commentEdit.text.trim())}>저장</button>
                                </div>
                              </div>
                            ) : <div style={{
                              maxWidth: '85%', padding: '8px 12px', borderRadius: 12, fontSize: 13, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                              background: isAdmin ? navy : bg, color: isAdmin ? '#fff' : tx,
                              borderBottomRightRadius: isAdmin ? 3 : 12, borderBottomLeftRadius: isAdmin ? 12 : 3,
                            }}>
                              {c.content}
                            </div>}
                            {!editing && <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: tx3, fontSize: 11, marginTop: 2 }}>
                              <span>{c.created_at.slice(0, 10)}{c.updated_at && ' · 수정됨'}</span>
                              {canManageReply && <>
                                <button className="comment-action" disabled={savingComment} onClick={() => setCommentEdit({ id: c.id, text: c.content })}>수정</button>
                                <button className="comment-action" disabled={savingComment} onClick={() => moderateComment(c, null)}>삭제</button>
                              </>}
                            </div>}
                          </div>
                        )
                      })}
                    </div>

                    {!(canModerateReplies && commentEdit && commentsByRecord[r.id]?.some(c => c.id === commentEdit.id)) && <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                      <AutoGrowTextarea
                        value={replyDrafts[r.id] ?? ''}
                        onChange={e => {
                          const text = e.currentTarget.value
                          setReplyDrafts(d => ({ ...d, [r.id]: text }))
                        }}
                        placeholder="학부모에게 답글을 남겨주세요"
                        rows={1}
                        minHeight={36}
                        style={{ flex: 1, minWidth: 0, padding: '8px 10px', border: `1px solid ${bd}`, borderRadius: 8, fontSize: 13, lineHeight: 1.5, fontFamily: 'inherit', color: tx, boxSizing: 'border-box' }}
                      />
                      <button onClick={() => sendCommentReply(r.id)} disabled={sendingCommentId === r.id || !(replyDrafts[r.id] ?? '').trim()}
                        style={{
                          flexShrink: 0, width: 36, height: 36, borderRadius: 8, border: 'none', background: navy, color: '#fff',
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          cursor: sendingCommentId === r.id || !(replyDrafts[r.id] ?? '').trim() ? 'not-allowed' : 'pointer',
                          opacity: sendingCommentId === r.id || !(replyDrafts[r.id] ?? '').trim() ? 0.6 : 1,
                        }}>
                        <IconSend size={15} />
                      </button>
                    </div>}
                  </div>
                )}
                </div>
                  </div>
                )
                })}
                </div>
              </div>
              )
            })}
            </div>
          )}
        </div>
      </div>

      {/* ══ 개별 수정 (반관리·수업기록이 공유하는 동일한 작성 모달) ══ */}
      {singleEditRec && (
        <ClassBulkRecordModal
          classId={singleEditRec.class_id}
          className={classes.find(c => c.id === singleEditRec.class_id)?.name ?? ''}
          title={`${students.find(s => s.id === singleEditRec.student_id)?.name ?? '학생'} 수업기록 수정`}
          students={(() => {
            const s = students.find(x => x.id === singleEditRec.student_id)
            return s ? [{ id: s.id, name: s.name }] : []
          })()}
          tests={tests}
          initialDate={singleEditRec.date}
          onClose={() => setSingleEditRec(null)}
          onSaved={() => { fetchDayRecs(); fetchMonthDates() }}
        />
      )}

      {/* ══ 반별 일괄 수정 (반관리 > 수업기록 작성과 동일한 공용 컴포넌트) ══ */}
      {bulkModalClsId != null && (
        <ClassBulkRecordModal
          classId={bulkModalClsId}
          className={classes.find(c => c.id === bulkModalClsId)?.name ?? ''}
          students={((clsStudentsMap[bulkModalClsId] ?? []).map(sid => students.find(s => s.id === sid)).filter(Boolean) as Student[])
            .sort((a, b) => a.name.localeCompare(b.name, 'ko'))}
          tests={tests}
          initialDate={selDate}
          onClose={() => setBulkModalClsId(null)}
          onSaved={() => { fetchDayRecs(); fetchMonthDates() }}
        />
      )}

    </div>
  )
}

// ── 시험 결과 카드: 점수 강조형 (통계 페이지와 동일 디자인) ──
