'use client'
import { useEffect, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { attendanceOptions, type AttendanceStatus } from '@/lib/record-attendance'
import { kstDateStr, kstTimeOf } from '@/lib/kst'
import { IconChat, IconBook, IconCheck, IconClipboard, IconPencil, IconX } from '@/components/icons'
import AutoGrowTextarea from '@/components/AutoGrowTextarea'
import { useMobileMode } from '@/context/MobileModeContext'
import { useAuth } from '@/context/AuthContext'
import { useDraftProtection } from '@/components/ui/useDraftProtection'
import DraftNotice from '@/components/ui/DraftNotice'
import RecordTestPicker, { RecordTestOption } from '@/components/RecordTestPicker'

type Student = { id: number; name: string; school?: string }
type Test = RecordTestOption
type TestItem = { testId: number | null; tTotal: number; tCor: number; tScore: number | null; autoGraded?: boolean; scoreLoading?: boolean; lookupToken?: number; hasSavedScore?: boolean }
type RecForm = {
  student_id: number; content: string; homework: string
  hw_rate: number | ''; hw_cor: number | ''; attitude: number
  hw_rate_na: boolean; hw_not_submitted: boolean; hw_cor_na: boolean
  attendance_status: AttendanceStatus | 'pending'; late: boolean; has_test: boolean; testItems: TestItem[]; feedback: string
}

const BLANK_REC = (sid: number): RecForm => ({
  student_id: sid, content: '', homework: '', hw_rate: '', hw_cor: '', attitude: 10,
  hw_rate_na: false, hw_not_submitted: false, hw_cor_na: false,
  attendance_status: 'pending', late: false, has_test: false, testItems: [], feedback: ''
})

function reportFields(form: RecForm) {
  return JSON.stringify({ ...form, attendance_status: null, late: false })
}

const navy = 'var(--ui-primary)', navyM = 'var(--ui-surface-2)'
const gold = 'var(--ui-primary)'
const bg = 'var(--ui-bg)', bd = 'var(--ui-border)'
const tx = 'var(--ui-text)', tx2 = 'var(--ui-text-2)', tx3 = 'var(--ui-text-3)'
const re = 'var(--ui-danger)', gr = 'var(--ui-success)', gbg = 'var(--ui-success-bg)'

// 반 소속 학생 전체를 대상으로 특정 날짜의 수업기록을 일괄 작성/수정하는 공용 팝업.
// '반관리 > 수업기록 작성'과 '수업기록 > 일괄수정'이 동일한 인터페이스를 쓰도록 공유된다.
export default function ClassBulkRecordModal({
  classId, className, students, tests, initialDate, initialAttendanceStudent, title, onClose, onSaved,
}: {
  classId: number | null
  className: string
  students: Student[]
  tests: Test[]
  initialAttendanceStudent?: number | null
  initialDate?: string
  title?: string
  onClose: () => void
  onSaved: () => void
}) {
  // '모바일로 보기'는 실제 창 너비와 무관하게 켜고 끌 수 있는 수동 스위치이므로
  // 반응형 2열 배치는 반드시 이 값으로 분기해야 한다 (CSS 미디어쿼리만으로는 전환되지 않음)
  const { mobileMode } = useMobileMode()
  const { teacher } = useAuth()
  // 반 소속 전체 학생 대상(class_id 있음)이든 개별 학생 1명 대상(class_id 없을 수 있음)이든
  // 동일한 세션 임시저장 슬롯을 쓸 수 있도록 학생 구성으로 키를 만든다. 계정별로 구분해
  // 같은 기기를 여러 선생님/조교가 쓸 때 임시저장이 섞이지 않게 한다.
  const draftKey = `bulkDraft:${teacher?.userId ?? 'anon'}:${classId ?? 'ind-' + students.map(s => s.id).sort().join('-')}`
  const [bulkDate, setBulkDate] = useState(initialDate || kstDateStr())
  const [bulkChks, setBulkChks] = useState<Record<number, boolean>>({})
  const [bulkForms, setBulkForms] = useState<Record<number, RecForm>>({})
  const [bulkRecIds, setBulkRecIds] = useState<Record<number, number>>({})
  const [bulkReleased, setBulkReleased] = useState<Record<number, boolean>>({})
  const [bulkShowTest, setBulkShowTest] = useState<Record<number, boolean>>({})
  const [bulkContentText, setBulkContentText] = useState('')
  const [bulkHomeworkText, setBulkHomeworkText] = useState('')
  const [bulkFeedbackText, setBulkFeedbackText] = useState('')
  const [saving, setSaving] = useState(false)
  const [loading, setLoading] = useState(false)
  const [notif, setNotif] = useState<{ msg: string; ok: boolean } | null>(null)
  const [attendanceOnly, setAttendanceOnly] = useState(initialAttendanceStudent != null)
  type RollSnapshot = {
    date: string; classId: number
    automatic: Partial<Record<number, AttendanceStatus | 'pending'>>
    tagTimes: Record<number, string>; error: string
  }
  const [snapshot, setSnapshot] = useState<RollSnapshot | null>(null)
  const roll = snapshot?.date === bulkDate && snapshot.classId === classId ? snapshot : null
  const automatic = roll?.automatic ?? {}
  const tagTimes = roll?.tagTimes ?? {}
  const rollError = roll?.error ?? ''
  const [parentNotices, setParentNotices] = useState<Record<number, string>>({})
  const [loadedDate, setLoadedDate] = useState('')
  const focusedStudent = useRef(false)
  useEffect(() => {
    if (!initialAttendanceStudent || !loadedDate || loading || focusedStudent.current) return
    const row = document.getElementById(`roll-student-${initialAttendanceStudent}`)
    if (row) {
      row.focus()
      row.scrollIntoView({ block: 'nearest' })
      focusedStudent.current = true
    }
  }, [initialAttendanceStudent, loadedDate, loading])
  const loadVersion = useRef(0)
  const initialReports = useRef<Record<number, RecForm>>({})
  const initialStatuses = useRef<Record<number, RecForm['attendance_status']>>({})

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      if (classId === null || !bulkDate) return
      const [roll, tags] = await Promise.all([
        supabase.rpc('lesson_roll', { p_class: classId, p_day: bulkDate }),
        supabase.from('student_checkins').select('student_id,checked_in_at').eq('class_id', classId).eq('date', bulkDate),
      ])
      if (!active) return
      const error = roll.error ?? tags.error
      const field = roll.error ? '자동 출결' : '태깅 시각'
      const reason = error?.code === '42501' ? '조회 권한을 확인해 주세요.'
        : error?.code === 'PGRST202' ? '출결 조회 함수를 찾을 수 없습니다.'
        : '잠시 후 다시 조회합니다.'
      setSnapshot(previous => {
        const last = previous?.date === bulkDate && previous.classId === classId ? previous : null
        return {
          date: bulkDate, classId,
          automatic: roll.error ? last?.automatic ?? {} : Object.fromEntries((roll.data ?? []).map((r: { student_id: number; status: AttendanceStatus | 'pending' }) => [r.student_id, r.status])),
          tagTimes: tags.error ? last?.tagTimes ?? {} : Object.fromEntries((tags.data ?? []).filter(r => r.checked_in_at).map(r => [r.student_id, r.checked_in_at])),
          error: error ? `${field} 정보를 불러오지 못했습니다. ${reason}${error.code ? ` (${error.code})` : ''}` : '',
        }
      })
      timer = setTimeout(refresh, 15000)
    }
    void refresh()
    return () => { active = false; clearTimeout(timer) }
  }, [bulkDate, classId])

  const scoreLookup = useRef(0)
  const protection = useDraftProtection(draftKey,
    { bulkDate, bulkChks, bulkForms, bulkShowTest }, !loading && !!teacher?.userId, saving)

  function toast(msg: string, ok = true) { setNotif({ msg, ok }); setTimeout(() => setNotif(null), 3000) }

  function close() { if (protection.confirmLeave()) onClose() }

  function restoreDraft() {
    if (protection.dirty && !window.confirm('현재 입력 내용을 임시저장 내용으로 바꿀까요?')) return
    const draft = protection.restore()
    if (!draft || typeof draft !== 'object') return
    const allowed = new Set(students.map(s => String(s.id)))
    const byId = <T,>(map: Record<string, T> | undefined) =>
      Object.fromEntries(Object.entries(map ?? {}).filter(([id]) => allowed.has(id)))
    if (typeof draft.bulkDate === 'string') setBulkDate(draft.bulkDate)
    setBulkChks(p => ({ ...p, ...byId(draft.bulkChks) }))
    setBulkForms(p => ({ ...p, ...byId(draft.bulkForms) }))
    setBulkShowTest(p => ({ ...p, ...byId(draft.bulkShowTest) }))
    toast('임시저장 내용을 불러왔습니다')
  }


  async function loadForDate(date: string) {
    const version = ++loadVersion.current
    setLoading(true)
    const chks: Record<number, boolean> = {}
    const forms: Record<number, RecForm> = {}
    const showT: Record<number, boolean> = {}
    const recIds: Record<number, number> = {}
    const released: Record<number, boolean> = {}
    students.forEach(s => { chks[s.id] = true; forms[s.id] = BLANK_REC(s.id); showT[s.id] = false })

    const { data: notices } = await supabase.from('attendance_notices').select('student_id,type')
      .eq('date', date).in('student_id', students.map(s => s.id))

    // 반관리 '수업 준비'에서 미리 입력해둔 오늘의 진도를 자동 반영 — 아직 저장된
    // 기록이 없는 학생만 적용하고, 이미 저장된 기록이 있으면 그 값이 그대로 우선한다.
    const { data: preps } = await supabase
      .from('class_prep_progress').select('student_id, progress')
      .eq('date', date).in('student_id', students.map(s => s.id))
    for (const p of (preps ?? [])) {
      if (forms[p.student_id] && p.progress && p.progress.trim()) forms[p.student_id] = { ...forms[p.student_id], content: p.progress }
    }

    let recordQuery = supabase.from('records').select('*').in('student_id', students.map(s => s.id)).eq('date', date).eq('is_draft', false)
    recordQuery = classId === null ? recordQuery.is('class_id', null) : recordQuery.eq('class_id', classId)
    const { data: recs, error: recordError } = await recordQuery
    if (version !== loadVersion.current) return
    if (recordError) {
      setLoadedDate('')
      setLoading(false)
      toast('기존 수업기록을 불러올 수 없습니다. 창을 다시 열어 주세요.', false)
      return
    }
    if (recs && recs.length > 0) {
      const recIdList = recs.map(r => r.id)
      const { data: items } = await supabase.from('record_test_items').select('record_id, test_id, t_total, t_cor, t_score').in('record_id', recIdList)
      const itemTestIds = [...new Set((items ?? []).map(it => it.test_id))]
      const autoIds = new Set<number>()
      if (itemTestIds.length) {
        const { data: meta } = await supabase.from('tests').select('*').in('id', itemTestIds)
        for (const t of meta ?? []) if (t.auto_grading) autoIds.add(t.id)
      }
      const itemsByRec: Record<number, TestItem[]> = {}
      for (const it of (items ?? [])) {
        if (!itemsByRec[it.record_id]) itemsByRec[it.record_id] = []
        itemsByRec[it.record_id].push({ testId: it.test_id, tTotal: it.t_total, tCor: it.t_cor, tScore: it.t_score, autoGraded: autoIds.has(it.test_id), hasSavedScore: true })
      }
      for (const r of recs) {
        if (!(r.student_id in chks)) continue // 반 소속 학생 목록에 없는 경우(제외됨 등) 무시
        recIds[r.student_id] = r.id
        released[r.student_id] = !!r.released_to_parent
        forms[r.student_id] = {
          student_id: r.student_id, content: r.content ?? '', homework: r.homework ?? '',
          hw_rate: r.hw_rate < 0 ? 0 : r.hw_rate, hw_cor: r.hw_cor < 0 ? '' : r.hw_cor,
          hw_rate_na: r.hw_rate === -1, hw_not_submitted: r.hw_rate === -2, hw_cor_na: r.hw_rate >= 0 && r.hw_cor < 0,
          attitude: r.attitude ?? 10, attendance_status: r.attendance_status ?? (r.late ? 'late' : 'on_time'), late: r.late, has_test: r.has_test,
          testItems: itemsByRec[r.id] ?? [], feedback: r.feedback ?? '',
        }
        showT[r.student_id] = r.has_test
      }
    }
    if (version !== loadVersion.current) return
    setParentNotices(Object.fromEntries((notices ?? []).map(n => [n.student_id, n.type === 'absence' ? '결석 신청' : '지각 신청'])))
    initialReports.current = forms
    initialStatuses.current = Object.fromEntries(Object.entries(forms).map(([id, form]) => [id, form.attendance_status]))
    setLoadedDate(date)
    setBulkChks(chks); setBulkForms(forms); setBulkShowTest(showT); setBulkRecIds(recIds); setBulkReleased(released)
    setLoading(false)
  }

  useEffect(() => { const timer = window.setTimeout(() => { void loadForDate(bulkDate) }, 0); return () => window.clearTimeout(timer) }, [bulkDate, classId]) // eslint-disable-line react-hooks/exhaustive-deps

  function setBF<K extends keyof RecForm>(sid: number, key: K, val: RecForm[K]) {
    setBulkForms(p => ({ ...p, [sid]: { ...p[sid], [key]: val } }))
  }
  function setBulkTestItem<K extends keyof TestItem>(sid: number, idx: number, key: K, val: TestItem[K]) {
    const token = ++scoreLookup.current
    setBulkForms(p => {
      const items = [...(p[sid]?.testItems || [])]
      items[idx] = { ...items[idx], [key]: val }
      if (key === 'testId') {
        const t = tests.find(x => x.id === Number(val))
        items[idx].tTotal = t ? t.total : 0
        items[idx] = { ...items[idx], tCor: 0, tScore: null, autoGraded: false, hasSavedScore: false, scoreLoading: !!val, lookupToken: token }
      }
      return { ...p, [sid]: { ...p[sid], testItems: items } }
    })
    if (key === 'testId' && val) {
      Promise.all([
        supabase.from('tests').select('*').eq('id', Number(val)).single(),
        supabase.from('test_scores').select('correct,score').eq('test_id', Number(val)).eq('student_id', sid).maybeSingle(),
      ]).then(([test, score]) => {
        if (test.error || score.error) toast('저장된 시험 점수를 불러오지 못했습니다. 시험을 다시 선택해 주세요.', false)
        setBulkForms(p => {
          const index = p[sid]?.testItems.findIndex(item => item.lookupToken === token) ?? -1
          const current = p[sid]?.testItems[index]
          if (!current || current.lookupToken !== token || current.testId !== Number(val)) return p
          const items = [...p[sid].testItems]
          items[index] = { ...current, scoreLoading: false, autoGraded: !!test.data?.auto_grading,
            hasSavedScore: !!score.data, tTotal: test.data?.total ?? current.tTotal,
            tCor: score.data?.correct ?? 0, tScore: score.data?.score ?? null }
          return { ...p, [sid]: { ...p[sid], testItems: items } }
        })
      })
    }
  }
  function addBulkTestItem(sid: number) {
    setBulkForms(p => ({ ...p, [sid]: { ...p[sid], testItems: [...(p[sid]?.testItems || []), { testId: null, tTotal: 0, tCor: 0, tScore: null }] } }))
  }
  function removeBulkTestItem(sid: number, idx: number) {
    setBulkForms(p => { const items = [...(p[sid]?.testItems || [])]; items.splice(idx, 1); return { ...p, [sid]: { ...p[sid], testItems: items } } })
  }

  function applyNoHomework() {
    setBulkForms(previous => {
      const next = { ...previous }
      for (const sid of bulkCheckedSids) {
        next[sid] = { ...(previous[sid] || BLANK_REC(sid)), hw_rate_na: true, hw_not_submitted: false }
      }
      return next
    })
  }

  function applyBulkField(field: 'content' | 'homework' | 'feedback', value: string, label: string) {
    if (!value.trim()) return toast(`일괄 작성할 ${label} 내용을 입력하세요.`, false)
    setBulkForms(p => {
      const next = { ...p }
      for (const sid of Object.keys(bulkChks).map(Number)) {
        if (!bulkChks[sid]) continue
        next[sid] = { ...(next[sid] || BLANK_REC(sid)), [field]: value }
      }
      return next
    })
    toast(`개별 ${label}에 일괄 반영되었습니다`)
  }

  function effectiveStatus(sid: number) {
    const saved = bulkForms[sid]?.attendance_status
    return saved && saved !== 'pending' ? saved : automatic[sid] ?? 'pending'
  }

  async function writeAttendance(studentIds: number[]) {
    const entries = studentIds.flatMap(sid => {
      const status = effectiveStatus(sid)
      if (status === 'pending' || initialStatuses.current[sid] === status) return []
      return [{ student_id: sid, status, manual: bulkForms[sid]?.attendance_status !== 'pending' }]
    })
    if (!entries.length) return []
    const { data, error } = await supabase.rpc('save_lesson_attendance', {
      p_class: classId, p_day: bulkDate, p_entries: entries,
    })
    if (error) { toast('출결 저장 실패: ' + error.message, false); return null }
    for (const row of data ?? []) {
      if (row.record_id) setBulkRecIds(ids => ({ ...ids, [row.student_id]: row.record_id }))
      initialStatuses.current[row.student_id] = row.status
      setBF(row.student_id, 'attendance_status', row.status)
    }
    return (data ?? []) as { student_id: number; status: AttendanceStatus }[]
  }

  async function saveAttendance() {
    setSaving(true)
    const rows = await writeAttendance(bulkCheckedSids)
    setSaving(false)
    if (!rows) return
    const savedForms = { ...bulkForms }
    for (const row of rows) savedForms[row.student_id] = { ...savedForms[row.student_id], attendance_status: row.status }
    const allSaved = Object.entries(savedForms).every(([id, form]) => {
      const base = initialReports.current[Number(id)]
      return base && reportFields(form) === reportFields(base) && form.attendance_status === initialStatuses.current[Number(id)]
    })
    if (allSaved) protection.markSaved({ bulkDate, bulkChks, bulkForms: savedForms, bulkShowTest })
    toast(rows.length ? rows.length + '명 출결을 저장했습니다.' : '새로 저장할 출결이 없습니다.')
  }

  async function saveBulkRec() {
    setSaving(true)
    let cnt = 0, errCnt = 0
    const checkedSids = bulkCheckedSids.filter(sid => {
      const form = bulkForms[sid]
      if (!form) return false
      const base = bulkRecIds[sid] ? initialReports.current[sid] : BLANK_REC(sid)
      return !base || reportFields(form) !== reportFields(base)
    })
    const selectedTestIds = [...new Set(checkedSids.flatMap(sid => bulkForms[sid]?.has_test ? bulkForms[sid].testItems.map(t => t.testId).filter((id): id is number => id !== null) : []))]
    const autoTestIds = new Set<number>()
    const savedScores = new Map<string, { correct: number; score: number }>()
    if (selectedTestIds.length) {
      if (checkedSids.some(sid => bulkForms[sid]?.testItems.some(t => t.scoreLoading))) { setSaving(false); return toast('시험 점수를 불러오는 중입니다.', false) }
      const [meta, sc] = await Promise.all([
        supabase.from('tests').select('*').in('id', selectedTestIds),
        supabase.from('test_scores').select('test_id,student_id,correct,score').in('test_id', selectedTestIds).in('student_id', checkedSids),
      ])
      if (meta.error || sc.error) { setSaving(false); return toast('시험 성적 확인에 실패했습니다. 다시 시도해 주세요.', false) }
      for (const t of meta.data ?? []) if (t.auto_grading) autoTestIds.add(t.id)
      for (const s of sc.data ?? []) savedScores.set(`${s.test_id}:${s.student_id}`, s)
      if (checkedSids.some(sid => bulkForms[sid]?.has_test && bulkForms[sid].testItems.some(t => t.testId && autoTestIds.has(t.testId) && !savedScores.has(`${t.testId}:${sid}`)))) {
        setSaving(false); return toast('아직 채점되지 않은 자동채점 시험이 있습니다. 학생 제출 후 저장해 주세요.', false)
      }
    }
    const rollRows = await writeAttendance(bulkCheckedSids.filter(sid => !checkedSids.includes(sid)))
    if (rollRows === null) { setSaving(false); return }
    cnt += rollRows.length
    for (const sid of checkedSids) {
      const f = { ...bulkForms[sid], attendance_status: effectiveStatus(sid) }
      const existingId = bulkRecIds[sid] ?? null
      const row = {
        student_id: sid, date: bulkDate, class_id: classId,
        content: f.content, homework: f.homework,
        hw_rate: f.attendance_status === 'absence' || f.hw_rate_na ? -1 : f.hw_not_submitted ? -2 : (f.hw_rate === '' ? 0 : f.hw_rate),
        hw_cor: f.attendance_status === 'absence' || f.hw_rate_na || f.hw_not_submitted || f.hw_cor_na ? -1 : (f.hw_cor === '' ? 0 : f.hw_cor),
        attitude: f.attitude,
        attendance_status: f.attendance_status, late: f.attendance_status === 'late', has_test: f.has_test, feedback: f.feedback, is_draft: false,
      }

      let recId: number
      if (existingId) {
        // 이미 발송(released_to_parent)된 기록을 수정하는 경우에만 "수정됨" 표시를 남긴다.
        // 최초 저장이나 아직 발송 전 수정은 학부모가 볼 일이 없으므로 표시할 필요가 없다.
        const updateRow = bulkReleased[sid] ? { ...row, edited_at: new Date().toISOString() } : row
        const { error } = await supabase.from('records').update(updateRow).eq('id', existingId)
        if (error) { toast('저장 실패: ' + error.message, false); errCnt++; continue }
        recId = existingId
        await supabase.from('record_test_items').delete().eq('record_id', recId)
      } else {
        const { data: rec, error: recErr } = await supabase.from('records').insert(row).select('id').single()
        if (recErr || !rec) { toast('저장 실패: ' + (recErr?.message || '알 수 없는 오류'), false); errCnt++; continue }
        recId = rec.id
        setBulkRecIds(ids => ({ ...ids, [sid]: recId }))
      }

      if (f.has_test && f.testItems && f.testItems.length > 0) {
        for (const ti of f.testItems) {
          if (!ti.testId) continue
          const t = tests.find(x => x.id === ti.testId)
          let total = t?.total ?? ti.tTotal ?? 0
          if (!total) {
            const { data: td } = await supabase.from('tests').select('total').eq('id', ti.testId).single()
            if (td?.total) total = td.total
          }
          const graded = autoTestIds.has(ti.testId) ? savedScores.get(`${ti.testId}:${sid}`) : null
          const tCorVal = graded?.correct ?? ti.tCor ?? 0
          const autoScore = graded?.score ?? ti.tScore ?? (total > 0 ? Math.round(tCorVal / total * 100) : 0)
          const { error: itemError } = await supabase.from('record_test_items').insert({ record_id: recId, test_id: ti.testId, t_total: total, t_cor: tCorVal, t_score: autoScore })
          if (itemError) { toast('시험 성적 저장 실패: ' + itemError.message, false); errCnt++; continue }
          if (!graded) {
            const { error: scoreError } = await supabase.from('test_scores').upsert({ test_id: ti.testId, student_id: sid, correct: tCorVal, score: autoScore }, { onConflict: 'test_id,student_id' })
            if (scoreError) { toast('성적 집계 저장 실패: ' + scoreError.message, false); errCnt++ }
          }
        }
      }
      cnt++
    }
    setSaving(false)
    if (errCnt > 0) {
      protection.persist()
      toast('일부 항목을 저장하지 못했습니다. 작성 내용은 유지됩니다. 확인 후 다시 저장해 주세요.', false)
      return
    }
    if (cnt === 0 && errCnt === 0) {
      toast('저장할 내용이 없습니다. 수업 내용·숙제·피드백이나 수치 항목을 수정 후 저장하세요.', false)
      return
    }
    if (cnt > 0) {
      protection.markSaved()
      toast(cnt + '명 수업기록 저장됨')
      onSaved()
      onClose()
    }
  }

  const bulkCheckedSids = students.map(s => s.id).filter(sid => bulkChks[sid])
  const allNoHomework = bulkCheckedSids.length > 0 && bulkCheckedSids.every(sid => bulkForms[sid]?.hw_rate_na)
  // 학생 1명(개별 수정)일 때는 여러 명을 나란히 보여주기 위한 폭이 필요 없으므로 좁게 고정
  const isSingleStudent = students.length <= 1

  function attendanceControls(sid: number) {
    const taggedAt = tagTimes[sid]
    return <div className="bcr-attendance"><div className="staff-mode" role="group" aria-label={`${students.find(s => s.id === sid)?.name} 출결`}>
      {attendanceOptions.map(option => <button type="button" key={option.value}
        aria-pressed={effectiveStatus(sid) === option.value} disabled={loading || saving}
        onClick={() => setBF(sid, 'attendance_status', option.value)}>{option.label}</button>)}
    </div>
      {taggedAt && <time dateTime={taggedAt} className="bcr-tag-time">태깅 {kstTimeOf(taggedAt)}</time>}
    </div>
  }

  const css = `
    .bcr-attendance{display:flex;flex-wrap:wrap;align-items:center;gap:0 10px;}
    .bcr-tag-time{color:var(--ui-text-2);font-size:12px;font-variant-numeric:tabular-nums;white-space:nowrap;}
    .bcr-fi{width:100%;padding:9px 11px;border:1.5px solid ${bd};border-radius:8px;font-size:13px;font-family:inherit;color:${tx};outline:none;background:#fff;transition:border-color .2s;box-sizing:border-box;}
    .bcr-fi:focus{border-color:${navy};}
    .bcr-fi-sm{padding:7px 9px!important;font-size:12px!important;}
    .no-spinner::-webkit-outer-spin-button,.no-spinner::-webkit-inner-spin-button{-webkit-appearance:none;margin:0;}
    .no-spinner[type=number]{-moz-appearance:textfield;}
    .bcr-lb{display:block;font-size:12px;font-weight:500;color:${tx2};margin-bottom:5px;}
    .bcr-fg{display:flex;flex-direction:column;min-width:0;}
    .bcr-fr{display:grid;grid-template-columns:1fr 1fr;gap:12px;min-width:0;}
    .bcr-rg{display:flex;gap:14px;margin-top:4px;flex-wrap:wrap;}
    .bcr-rg label{display:flex;align-items:center;gap:5px;font-size:13px;cursor:pointer;}
    .bcr-badge{display:inline-flex;align-items:center;padding:2px 8px;border-radius:20px;font-size:11px;font-weight:500;}
    .bcr-sav{width:30px;height:30px;border-radius:50%;background:${navyM};display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:700;color:${navy};flex-shrink:0;}
    .bcr-bulk-form{border:1.5px solid ${bd};border-radius:10px;padding:18px;margin-bottom:14px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.05);min-width:0;box-sizing:border-box;}
    .bcr-fsel{padding:9px 11px;border:1.5px solid ${bd};border-radius:8px;font-size:13px;font-family:inherit;color:${tx};outline:none;background:#fff;width:100%;}
    .bcr-fsel:focus{border-color:${navy};}
    .bcr-fdv{font-size:11px;font-weight:600;color:${tx3};letter-spacing:1px;margin:16px 0 10px;padding-bottom:7px;border-bottom:1px solid ${bd};}
    .bcr-bout{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:6px;font-size:11px;font-weight:500;cursor:pointer;border:1px solid ${bd};background:transparent;color:${tx2};font-family:inherit;}
    .bcr-bout:hover{border-color:${navy};color:${navy};}
    .bcr-bulk-heading{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 14px;padding-bottom:10px;border-bottom:1px solid ${bd};}
    .bcr-bulk-heading h3{display:flex;align-items:baseline;gap:8px;margin:0;color:${tx};font-size:14px;font-weight:700;}
    .bcr-bulk-heading small{color:${tx2};font-size:12px;font-weight:400;}
    .bcr-no-homework{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;padding:6px 12px;border:1px solid ${bd};border-radius:8px;background:#fff;color:${navy};line-height:1.4;font-family:inherit;font-size:13px;font-weight:600;cursor:pointer;}
    .bcr-no-homework:hover:enabled{background:${navyM};border-color:${navy};}
    .bcr-no-homework:focus-visible{outline:2px solid ${navy};outline-offset:2px;}
    .bcr-no-homework:disabled{cursor:default;color:${tx3};}
    .bcr-no-homework[data-applied=true]{color:${gr};border-color:var(--ui-success-border);background:${gbg};}
    @media (pointer:coarse){.bcr-no-homework{min-height:44px;}}
    .bcr-bdng{display:inline-flex;align-items:center;padding:4px 10px;border-radius:6px;font-size:11px;cursor:pointer;border:none;background:var(--ui-danger-bg);color:${re};font-family:inherit;}
    .bcr-bprim{display:inline-flex;align-items:center;gap:5px;padding:7px 14px;border-radius:8px;font-size:13px;font-weight:600;cursor:pointer;border:none;background:${navy};color:#fff;font-family:inherit;}
    .bcr-bprim:hover{background:var(--ui-primary-hover);}
    .bcr-bgold{display:inline-flex;align-items:center;gap:5px;padding:7px 14px;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;border:none;background:${gold};color:var(--ui-primary-text);font-family:inherit;}
    .bcr-modal{width:820px;}
    @media screen and (max-width:600px) {
      .bcr-fr { grid-template-columns:minmax(0,1fr); }
      .bcr-bulk-form { padding:12px; }
    }
    .bcr-content-hw{display:flex;flex-direction:column;gap:10px;margin-bottom:10px;}
    .bcr-grid{display:flex;flex-direction:column;}
    .bcr-grid > .bcr-bulk-form{width:100%;}
    ${!mobileMode && !isSingleStudent ? `
    @media (min-width:900px){
      .bcr-content-hw{display:grid;grid-template-columns:1fr 1fr;gap:12px;}
    }
    @media (min-width:1300px){
      .bcr-modal{width:1180px;}
      .bcr-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:start;}
      .bcr-grid > .bcr-bulk-form{margin-bottom:0;}
    }
    ` : ''}
    ${mobileMode ? `
    /* 모바일로 보기: 실제 창 너비와 무관하게 항상 1열 바텀시트로 고정, 터치 영역 확대 */
    .bcr-bulk-form{padding:14px;}
    .bcr-rg label{padding:4px 0;}
    input[type=checkbox], input[type=radio]{ width:17px; height:17px; }
    ` : ''}
  `

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.42)', zIndex: 1000, display: 'flex', alignItems: mobileMode ? 'flex-end' : 'center', justifyContent: 'center', padding: mobileMode ? 0 : 16 }}>
      <style>{css}</style>
      <div role="dialog" aria-modal="true" aria-label={title ?? `${className} 수업기록 작성`} className="bcr-modal staff-dialog" onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: mobileMode ? '16px 16px 0 0' : 12, width: mobileMode ? '100%' : (isSingleStudent ? 560 : undefined), maxWidth: '100%', maxHeight: mobileMode ? '92vh' : '90vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,.15)' }}>
        <div className="staff-dialog-head" style={{ padding: mobileMode ? '12px 16px' : '14px 22px', minHeight: mobileMode ? 56 : 58, boxSizing: 'border-box', display: 'flex', gap: 12, justifyContent: 'space-between', alignItems: 'center', position: 'sticky', top: 0, background: '#fff', zIndex: 1, borderBottom: `1px solid ${bd}` }}>
          <span style={{ fontSize: 16, lineHeight: 1.4, fontWeight: 700, color: tx }}>{title ?? `${className} 수업기록 작성`}</span>
          <button type="button" className="staff-close" onClick={close} aria-label="닫기" style={{ width: 32, height: 32, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, lineHeight: 1, borderRadius: '50%', border: 'none', background: bg, cursor: 'pointer', fontSize: 20, color: tx2 }}>×</button>
        </div>

        <fieldset disabled={saving} style={{ margin: 0, border: 0, minWidth: 0, padding: mobileMode ? '12px 16px' : '14px 22px' }}>
          <DraftNotice available={!!protection.recoverable} status={protection.status} onRestore={restoreDraft} onDiscard={protection.discardRecovery} />
          {rollError && <p role="status" style={{ color: re, fontSize: 12, marginBottom: 12 }}>{rollError}</p>}
          {notif && (
            <div style={{ background: notif.ok ? gbg : 'var(--ui-danger-bg)', border: `1px solid ${notif.ok ? gr : re}`, borderRadius: 8, padding: '8px 12px', marginBottom: 12, fontSize: 12, color: notif.ok ? gr : re }}>
              {notif.msg}
            </div>
          )}

          {/* 날짜 + 학생 선택 — 모바일에서는 좁은 반쪽 칸에 학생 목록이 눌리지 않도록 세로로 쌓는다 */}
          <div className="bcr-fr" style={{ marginBottom: 8, ...(mobileMode ? { display: 'flex', flexDirection: 'column', gap: 12 } : {}) }}>
            <div className="bcr-fg">
              <label className="bcr-lb">날짜</label>
              <input type="date" className="bcr-fi" disabled={saving} value={bulkDate} onChange={e => setBulkDate(e.target.value)}
                style={{ maxWidth: '100%', display: 'block', WebkitAppearance: 'none', appearance: 'none' }} />
            </div>
            <div className="bcr-fg">
              <label className="bcr-lb">소속 학생 선택</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                {students.map(s => (
                  <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 5, padding: '5px 10px', background: bulkChks[s.id] ? navyM : bg, border: `1px solid ${bulkChks[s.id] ? navy : bd}`, borderRadius: 8, cursor: 'pointer', fontSize: 13, transition: 'all .15s' }}>
                    <input type="checkbox" checked={!!bulkChks[s.id]} onChange={e => setBulkChks(p => ({ ...p, [s.id]: e.target.checked }))} />
                    {s.name}
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="section-tabs" style={{marginBottom:12}} role="group" aria-label="작성 항목">
            <button type="button" aria-pressed={!attendanceOnly} onClick={() => setAttendanceOnly(false)}>수업기록</button>
            <button type="button" aria-pressed={attendanceOnly} onClick={() => setAttendanceOnly(true)}>출결 체크</button>
          </div>
          {attendanceOnly ? <div className="staff-roll">
            {loading ? <p role="status">출결을 불러오는 중…</p> : !bulkCheckedSids.length && <p>학생을 선택해 주세요.</p>}
            {!loading && bulkCheckedSids.map(sid => <div key={sid} id={`roll-student-${sid}`} tabIndex={-1}>
              <strong>{students.find(student => student.id === sid)?.name}</strong>
              {effectiveStatus(sid) === 'pending' && <small>미선택</small>}
              {parentNotices[sid] && <small>{parentNotices[sid]}</small>}
              {attendanceControls(sid)}
            </div>)}
          </div> : <>
          {/* 일괄 작성 — 수업 내용/숙제/피드백을 선택된 학생 전원에게 한 번에 반영 */}
          <div style={{ background: bg, borderRadius: 8, padding: 12, marginBottom: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="bcr-bulk-heading">
              <h3>일괄 작성 <small>선택 {bulkCheckedSids.length}명</small></h3>
              <button type="button" className="bcr-no-homework" data-applied={allNoHomework}
                disabled={loading || saving || !bulkCheckedSids.length || allNoHomework} onClick={applyNoHomework}>
                {allNoHomework ? <IconCheck size={15} /> : <IconClipboard size={15} />}
                {allNoHomework ? '숙제 없음 적용됨' : '숙제 없음 일괄 적용'}
              </button>
            </div>
            <div>
              <label className="bcr-lb"><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><IconBook size={12} /> 수업 내용(진도)</span></label>
              <div style={{ display: 'flex', gap: 8 }}>
                <AutoGrowTextarea className="bcr-fi" rows={2} minHeight={56} style={{ background: '#fff' }} value={bulkContentText} onChange={e => setBulkContentText(e.target.value)} placeholder="예) 이차함수 그래프 변환 (p.45~52)" />
                <button type="button" className="bcr-bout" style={{ flexShrink: 0, alignSelf: 'flex-start' }} onClick={() => applyBulkField('content', bulkContentText, '수업 내용')}>일괄작성</button>
              </div>
            </div>
            <div>
              <label className="bcr-lb"><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><IconPencil size={12} /> 숙제</span></label>
              <div style={{ display: 'flex', gap: 8 }}>
                <AutoGrowTextarea className="bcr-fi" rows={2} minHeight={56} style={{ background: '#fff' }} value={bulkHomeworkText} onChange={e => setBulkHomeworkText(e.target.value)} placeholder="예) 교재 p.53~55 연습문제 1~10번" />
                <button type="button" className="bcr-bout" style={{ flexShrink: 0, alignSelf: 'flex-start' }} onClick={() => applyBulkField('homework', bulkHomeworkText, '숙제')}>일괄작성</button>
              </div>
            </div>
            <div>
              <label className="bcr-lb"><span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><IconChat size={12} /> 피드백</span></label>
              <div style={{ display: 'flex', gap: 8 }}>
                <AutoGrowTextarea className="bcr-fi" rows={3} minHeight={76} style={{ background: '#fff' }} value={bulkFeedbackText} onChange={e => setBulkFeedbackText(e.target.value)} placeholder="예) 이번 주 전반적으로 집중도가 좋았습니다." />
                <button type="button" className="bcr-bout" style={{ flexShrink: 0, alignSelf: 'flex-start' }} onClick={() => applyBulkField('feedback', bulkFeedbackText, '피드백')}>일괄작성</button>
              </div>
            </div>
          </div>

          <div className="bcr-fdv">학생별 수업 기록</div>

          {loading ? (
            <p style={{ color: tx3, fontSize: 13, textAlign: 'center', padding: '20px 0' }}>불러오는 중...</p>
          ) : bulkCheckedSids.length === 0 ? (
            <p style={{ color: tx3, fontSize: 13, textAlign: 'center', padding: '20px 0' }}>선택된 학생이 없습니다.</p>
          ) : (
          <div className="bcr-grid">
          {bulkCheckedSids.map(sid => {
            const s = students.find(x => x.id === sid)
            if (!s) return null
            const f = bulkForms[sid] || BLANK_REC(sid)
            const absent = effectiveStatus(sid) === 'absence'
            const homeworkStatus = absent ? '결석' : f.hw_rate_na ? '숙제 없음' : f.hw_not_submitted ? '숙제 미제출' : null
            const showT = bulkShowTest[sid] || false
            return (
              <div key={sid} className="bcr-bulk-form">
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, paddingBottom: 12, borderBottom: `1px solid ${bd}` }}>
                  <div className="bcr-sav">{s.name[0]}</div>
                  <span style={{ fontSize: 14, fontWeight: 700, color: tx }}>{s.name}</span>
                  {bulkRecIds[sid] && <span className="bcr-badge" style={{ background: navyM, color: navy, marginLeft: 'auto' }}>기존 기록 수정</span>}
                  {s.school && !bulkRecIds[sid] && <span className="bcr-badge" style={{ background: navyM, color: navy, marginLeft: 'auto' }}>{s.school}</span>}
                </div>
                <div className="bcr-content-hw">
                  <div className="bcr-fg">
                    <label className="bcr-lb" style={{ display: 'flex', alignItems: 'center', gap: 4 }}><IconBook size={12} /> 수업 내용 (진도)</label>
                    <AutoGrowTextarea className="bcr-fi" rows={2} placeholder="예) 이차함수 그래프 변환 (p.45~52)" value={f.content} onChange={e => setBF(sid, 'content', e.target.value)} />
                  </div>
                  <div className="bcr-fg">
                    <label className="bcr-lb" style={{ display: 'flex', alignItems: 'center', gap: 4 }}><IconPencil size={12} /> 숙제</label>
                    <AutoGrowTextarea className="bcr-fi" rows={2} placeholder="예) 교재 p.53~55 연습문제 1~10번" value={f.homework} onChange={e => setBF(sid, 'homework', e.target.value)} />
                  </div>
                </div>
                <div className="bcr-fr" style={{ marginBottom: 10 }}>
                  <div className="bcr-fg">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 5 }}>
                      <label className="bcr-lb" style={{ margin: 0 }}>숙제 이행률 (%)</label>
                      {absent ? <span style={{ fontSize: 12, color: tx2 }}>결석</span> : (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, cursor: 'pointer', color: f.hw_rate_na ? re : tx3 }}>
                            <input type="checkbox" checked={!!f.hw_rate_na}
                              onChange={e => { const c = e.target.checked; setBF(sid, 'hw_rate_na', c); if (c) setBF(sid, 'hw_not_submitted', false) }}
                              style={{ cursor: 'pointer' }} />
                            숙제 없음
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, cursor: 'pointer', color: f.hw_not_submitted ? re : tx3 }}>
                            <input type="checkbox" checked={!!f.hw_not_submitted}
                              onChange={e => { const c = e.target.checked; setBF(sid, 'hw_not_submitted', c); if (c) setBF(sid, 'hw_rate_na', false) }}
                              style={{ cursor: 'pointer' }} />
                            숙제 미제출
                          </label>
                        </div>
                      )}
                    </div>
                    {!absent && <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input type="number" className="bcr-fi no-spinner" min={0} max={100}
                        value={f.hw_rate_na || f.hw_not_submitted ? '' : f.hw_rate}
                        disabled={!!f.hw_rate_na || !!f.hw_not_submitted}
                        onChange={e => { const v = e.target.value; setBF(sid, 'hw_rate', v === '' ? '' : Math.min(100, Math.max(0, parseInt(v) || 0))) }}
                        onWheel={e => (e.target as HTMLInputElement).blur()}
                        style={{ width: 80, textAlign: 'center', opacity: f.hw_rate_na || f.hw_not_submitted ? 0.4 : 1, background: f.hw_rate_na || f.hw_not_submitted ? bg : '#fff' }}
                        placeholder={f.hw_rate_na ? '해당없음' : f.hw_not_submitted ? '미제출' : '입력'} />
                      <span style={{ color: f.hw_rate_na || f.hw_not_submitted ? tx3 : tx2 }}>%</span>
                    </div>}
                  </div>
                  <div className="bcr-fg">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginBottom: 5 }}>
                      <label className="bcr-lb" style={{ margin: 0 }}>숙제 정답률 (%)</label>
                      {homeworkStatus ? (
                        <span style={{ fontSize: 12, color: f.hw_not_submitted ? re : tx2 }}>{homeworkStatus}</span>
                      ) : (
                      <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, cursor: 'pointer', color: f.hw_cor_na ? re : tx3, width: 'fit-content' }}>
                        <input type="checkbox" checked={!!f.hw_cor_na}
                          onChange={e => setBF(sid, 'hw_cor_na', e.target.checked)}
                          style={{ cursor: 'pointer' }} />
                        채점 안함
                      </label>
                      )}
                    </div>
                    {!homeworkStatus && <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input type="number" className="bcr-fi no-spinner" min={0} max={100}
                        value={f.hw_cor_na ? '' : f.hw_cor}
                        disabled={!!f.hw_cor_na}
                        onChange={e => { const v = e.target.value; setBF(sid, 'hw_cor', v === '' ? '' : Math.min(100, Math.max(0, parseInt(v) || 0))) }}
                        onWheel={e => (e.target as HTMLInputElement).blur()}
                        style={{ width: 80, textAlign: 'center', opacity: f.hw_cor_na ? 0.4 : 1, background: f.hw_cor_na ? bg : '#fff' }}
                        placeholder={f.hw_cor_na ? '해당없음' : '입력'} />
                      <span style={{ color: f.hw_cor_na ? tx3 : tx2 }}>%</span>
                    </div>}
                  </div>
                </div>
                <div className="bcr-fr" style={{ marginBottom: 10 }}>
                  <div className="bcr-fg">
                    <label className="bcr-lb">수업 태도 (1~10점)</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input type="number" className="bcr-fi" min={1} max={10} value={f.attitude} onChange={e => setBF(sid, 'attitude', Math.min(10, Math.max(1, parseInt(e.target.value) || 10)))} style={{ width: 80, textAlign: 'center' }} />
                      <span style={{ color: tx2 }}>점</span>
                    </div>
                  </div>
                  <div className="bcr-fg">
                    <label className="bcr-lb">출결 {parentNotices[sid] && <small>· {parentNotices[sid]}</small>}</label>
                    {attendanceControls(sid)}
                  </div>
                </div>
                <div className="bcr-fg" style={{ marginBottom: 10 }}>
                  <label className="bcr-lb">시험 여부</label>
                  <div className="bcr-rg">
                    <label><input type="radio" name={`bTs${sid}`} checked={!showT} onChange={() => { setBulkShowTest(p => ({ ...p, [sid]: false })); setBF(sid, 'has_test', false); setBF(sid, 'testItems', []) }} />없음</label>
                    <label><input type="radio" name={`bTs${sid}`} checked={showT} onChange={() => { setBulkShowTest(p => ({ ...p, [sid]: true })); setBF(sid, 'has_test', true); if (!f.testItems?.length) addBulkTestItem(sid) }} /><span style={{ color: navy, fontWeight: 500 }}>있음</span></label>
                  </div>
                  {showT && (
                    <div style={{ marginTop: 8 }}>
                      {(f.testItems || []).map((item, idx) => (
                        <div key={idx} style={{ background: bg, borderRadius: 8, padding: 10, marginBottom: 6, position: 'relative' }}>
                          <button className="bcr-bdng" style={{ position: 'absolute', top: 6, right: 6, padding: '2px 7px' }} onClick={() => removeBulkTestItem(sid, idx)}><IconX size={10} /></button>
                          <div className="bcr-fg" style={{ marginBottom: 6 }}>
                            <RecordTestPicker tests={tests} value={item.testId} onChange={id => setBulkTestItem(sid, idx, 'testId', id)} />
                          </div>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
                            <div className="bcr-fg"><label className="bcr-lb" style={{ fontSize: 10 }}>총 문제 수</label><input type="number" className="bcr-fi bcr-fi-sm" value={item.tTotal || ''} readOnly placeholder="자동입력" /></div>
                            <div className="bcr-fg"><label className="bcr-lb" style={{ fontSize: 10 }}>정답 수</label><input type="number" className="bcr-fi bcr-fi-sm" min={0} disabled={item.autoGraded || item.scoreLoading} value={item.tCor} onChange={e => setBulkTestItem(sid, idx, 'tCor', parseInt(e.target.value) || 0)} /></div>
                            <div className="bcr-fg"><label className="bcr-lb" style={{ fontSize: 10 }}>점수 (선택)</label><input type="number" className="bcr-fi bcr-fi-sm" min={0} max={100} disabled={item.autoGraded || item.scoreLoading} value={item.tScore ?? ''} onChange={e => setBulkTestItem(sid, idx, 'tScore', e.target.value === '' ? null : Number(e.target.value))} /></div>
                          </div>
                          {item.scoreLoading ? <p style={{fontSize:11,color:tx3}}>저장된 점수 불러오는 중...</p> : item.autoGraded ? <p style={{fontSize:11,color:gr}}>{item.hasSavedScore ? '자동채점 성적이 입력되었습니다.' : '학생 제출 후 채점된 점수가 입력됩니다. 시험을 다시 선택해 확인하세요.'}</p> : item.hasSavedScore ? <p style={{fontSize:11,color:tx3}}>저장된 성적을 불러왔습니다.</p> : null}
                        </div>
                      ))}
                      <button className="bcr-bout" style={{ marginTop: 4, fontSize: 12 }} onClick={() => addBulkTestItem(sid)}>
                        <svg width="10" height="10" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeWidth={2} d="M12 5v14M5 12h14" /></svg> 시험 추가
                      </button>
                    </div>
                  )}
                </div>
                <div className="bcr-fg">
                  <label className="bcr-lb" style={{ display: 'flex', alignItems: 'center', gap: 4 }}><IconChat size={12} /> 개별 피드백</label>
                  <AutoGrowTextarea className="bcr-fi" rows={5} minHeight={120} placeholder="이 학생에 대한 개별 메모" value={f.feedback} onChange={e => setBF(sid, 'feedback', e.target.value)} />
                </div>
              </div>
            )
          })}
          </div>
          )}
          </>}
        </fieldset>

        <div className="staff-dialog-foot" style={{ padding: mobileMode ? '0 16px 14px' : '0 22px 18px', display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', position: 'sticky', bottom: 0, background: '#fff', borderTop: `1px solid ${bd}`, paddingTop: 12 }}>
          <button onClick={close} style={{ padding: '8px 16px', borderRadius: 8, fontSize: 13, border: `1px solid ${bd}`, background: '#fff', cursor: 'pointer', color: tx2, fontFamily: 'inherit' }}>취소</button>
          <button className="bcr-bprim" onClick={attendanceOnly ? saveAttendance : saveBulkRec} disabled={saving || loading || loadedDate !== bulkDate} style={{ opacity: saving ? 0.7 : 1 }}>{saving ? '저장 중...' : attendanceOnly ? '출결 저장' : '전체 저장'}</button>
        </div>
      </div>
    </div>
  )
}
