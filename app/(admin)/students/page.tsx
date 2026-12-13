'use client'
import { useEffect, useRef, useState } from 'react'
import { ContactSaveDialog, PhoneContactDialog } from '@/components/StudentContactDialogs'
import contactStyles from '@/components/StudentContactDialogs.module.css'
import { StudentContactDetails, PinSettingsCard } from '@/components/StudentContactDetails'
import { MessageComposerDialog } from '@/components/MessageComposer'
import { useAuth } from '@/context/AuthContext'
import { supabase } from '@/lib/supabase'
import { can } from '@/lib/permissions'
import { kstDateStr, kstNow } from '@/lib/kst'
import { IconUsers, IconLightbulb, IconCoupon } from '@/components/icons'
import { useMobileMode } from '@/context/MobileModeContext'
import { createContactVCard, downloadContact, downloadVCards, studentContactName } from '@/lib/contact-vcard'
import { navy, navyDk, navyM, gold, goldL, bg, bd, tx, tx2, tx3, re, rbg, gr, gbg } from '@/lib/ui-tokens'

const STATUS_LABELS = { enrolled: '재원생', prospective: '예비재원생', withdrawn: '퇴원생', test: '테스트 학생' } as const
const STATUS_COLORS = { enrolled: { background:gbg,color:gr }, prospective: { background:goldL,color:gold }, withdrawn: { background:rbg,color:re } }
type StudentStatus = Exclude<keyof typeof STATUS_LABELS, 'test'>

type Student = {
  id: number
  name: string
  birth_year: number | null
  school: string           // 현재(최상위) 학교 이름 - school_history 중 최상위 항목 캐시
  school_type: string | null   // 현재(최상위) 학교 구분 '초등' | '중등' | '고등' | null
  phone: string
  parent_phone: string
  reg_date: string
  enrollment_status: StudentStatus
  is_test: boolean
}

type Class = { id: number; name: string; active: boolean }
type TeacherDirectory = {
  students: Pick<Student, 'id' | 'name' | 'birth_year' | 'school' | 'school_type' | 'reg_date' | 'phone' | 'parent_phone' | 'enrollment_status'>[]
  classes: Class[]
  memberships: { student_id:number; class_id:number }[]
  schools: { student_id:number; school_type:SchoolKey; school_name:string }[]
}

type SchoolEntry = { school_type: SchoolKey; school_name: string }

const BLANK: Omit<Student, 'id'> = {
  name: '', birth_year: null,
  school: '', school_type: null,
  phone: '', parent_phone: '',
  reg_date: kstDateStr(),
  enrollment_status: 'enrolled',
  is_test: false,
}

const pu = '#7C3AED', pubg = '#F3E8FF'

const SCHOOL_TYPES = ['초등', '중등', '고등'] as const
type SchoolKey = typeof SCHOOL_TYPES[number]
const SCHOOL_RANK: Record<SchoolKey, number> = { '초등': 1, '중등': 2, '고등': 3 }
const SCHOOL_LABELS: Record<SchoolKey, string> = { '초등': '초등학교', '중등': '중학교', '고등': '고등학교' }
const SCHOOL_MIN_AGE: Record<SchoolKey, number> = { '초등': 8, '중등': 14, '고등': 17 }
const SCHOOL_COLORS: Record<SchoolKey | 'none', { bg: string; color: string }> = {
  '초등': { bg: gbg,   color: gr },
  '중등': { bg: navyM, color: navy },
  '고등': { bg: pubg,  color: pu },
  'none': { bg: bg,    color: tx3 },
}

function highestSchoolEntry(entries: SchoolEntry[]): SchoolEntry | null {
  if (entries.length === 0) return null
  return entries.reduce((a, b) => (SCHOOL_RANK[b.school_type] > SCHOOL_RANK[a.school_type] ? b : a))
}

function PhoneActions({ phone, label, detail = false }: { phone: string; label: string; detail?: boolean }) {
  const { isMobileScreen } = useMobileMode()
  const [open, setOpen] = useState(false)
  const number = (phone ?? '').replace(/[^\d+]/g, '')
  const valid = /^\+?\d{7,15}$/.test(number)
  const display = (phone ?? '').replace(/^(\d{3})-?(\d{4})-?(\d{4})$/, '$1-$2-$3') || '-'
  if (!valid || !isMobileScreen) return <span>{display}</span>
  return <>
    <button type="button" className={`${contactStyles.number}${detail ? ` ${contactStyles.detailNumber}` : ''}`} onClick={() => setOpen(true)} aria-label={`${label} ${display} 연락 방법 선택`}>{display}</button>
    {open && <PhoneContactDialog label={label} display={display} number={number} onClose={() => setOpen(false)} />}
  </>
}

export default function StudentsPage() {
  const { role, teacher } = useAuth()
  const loadRequest = useRef({ generation:0 })
  const [loadError, setLoadError] = useState('')
  const { mobileMode, isMobileScreen } = useMobileMode()
  const [contactModal, setContactModal] = useState(false)
  const [messageModal, setMessageModal] = useState(false)
  const [statusFilter, setStatusFilter] = useState<keyof typeof STATUS_LABELS>('enrolled')
  const [students, setStudents] = useState<Student[]>([])
  const [selectedIds, setSelectedIds] = useState<number[]>([])
  const [contactTarget, setContactTarget] = useState('both')
  const [classes,  setClasses]  = useState<Class[]>([])
  const [csMap,    setCsMap]    = useState<Record<number, number[]>>({})
  const [loading,  setLoading]  = useState(true)
  const [modal,    setModal]    = useState(false)
  const [form,     setForm]     = useState<Omit<Student, 'id'>>({ ...BLANK })
  const [editId,   setEditId]   = useState<number | null>(null)
  const [saving,   setSaving]   = useState(false)
  const [resettingStudentPin, setResettingStudentPin] = useState(false)
  const [search,   setSearch]   = useState('')
  const [ageFlt,   setAgeFlt]   = useState<string[]>([])
  const [stageFlt, setStageFlt] = useState<SchoolKey[]>([])
  const [clsFlt,   setClsFlt]   = useState<string[]>([])
  const [schoolNameFlt, setSchoolNameFlt] = useState<string[]>([])
  const [notif,    setNotif]    = useState<{ msg: string; ok: boolean } | null>(null)
  const [noPhone,  setNoPhone]  = useState(false)
  const [detailStu,setDetailStu]= useState<Student | null>(null)
  const [ssMap,    setSsMap]    = useState<Record<number, SchoolEntry[]>>({})
  const [schoolElementary, setSchoolElementary] = useState('')
  const [schoolMiddle,     setSchoolMiddle]     = useState('')
  const [schoolHigh,       setSchoolHigh]       = useState('')
  const [noSchoolMap, setNoSchoolMap] = useState<Record<SchoolKey, boolean>>({ '초등': false, '중등': false, '고등': false })
  const [detailCoupons, setDetailCoupons] = useState<{ id: number; milestone: number; claimed_at: string; used: boolean; code: string }[]>([])

  function saveContact(student: Student, parent: boolean) {
    if (!can.viewStudentContacts(role!) || !isMobileScreen) return
    try {
      downloadContact(studentContactName(student, parent), parent ? student.parent_phone : student.phone)
      toast('연락처 파일을 열어 휴대폰 연락처에 추가해주세요.')
    } catch {
      toast('연락처를 저장하지 못했습니다. 전화번호를 확인해주세요.', false)
    }
  }

  useEffect(() => {
    const requests = loadRequest.current
    void fetchAll()
    return () => { requests.generation++ }
  }, [role, teacher?.userId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!detailStu || role !== 'admin') {
      const timer = window.setTimeout(() => setDetailCoupons([]), 0)
      return () => window.clearTimeout(timer)
    }
    supabase.from('student_coupons').select('id,milestone,claimed_at,used,code')
      .eq('student_id', detailStu.id).order('claimed_at', { ascending: false })
      .then(({ data }) => setDetailCoupons(data ?? []))
  }, [detailStu?.id, role]) // eslint-disable-line react-hooks/exhaustive-deps

  async function toggleCouponUsed(couponId: number, used: boolean) {
    const { error } = await supabase.from('student_coupons')
      .update({ used, used_at: used ? new Date().toISOString() : null }).eq('id', couponId)
    if (error) return toast('쿠폰 처리 실패: ' + error.message, false)
    setDetailCoupons(cs => cs.map(c => c.id === couponId ? { ...c, used } : c))
  }

  async function fetchAll() {
    const request = ++loadRequest.current.generation
    setLoading(true)
    setLoadError('')
    setStudents([]); setClasses([]); setCsMap({}); setSsMap({}); setDetailStu(null)
    if (role !== 'admin' && role !== 'teacher') { setLoading(false); return }
    if (role === 'teacher') {
      try {
        const { data, error } = await supabase.rpc('teacher_student_directory')
        if (request !== loadRequest.current.generation) return
        if (error || !data) throw new Error('directory unavailable')
        const directory = data as TeacherDirectory
        setStudents(directory.students.map(s => ({ ...BLANK,...s })))
        setClasses(directory.classes.map(c => ({ ...c,active:c.active ?? true })))
        const memberships: Record<number,number[]> = {}
        for (const row of directory.memberships) (memberships[row.student_id] ??= []).push(row.class_id)
        setCsMap(memberships)
        const schools: Record<number,SchoolEntry[]> = {}
        for (const row of directory.schools) (schools[row.student_id] ??= []).push({ school_type:row.school_type,school_name:row.school_name })
        setSsMap(schools)
      } catch {
        if (request === loadRequest.current.generation) setLoadError('담당 학생을 불러오지 못했습니다. 잠시 후 다시 시도해주세요. 계속되면 관리자에게 문의해주세요.')
      } finally { if (request === loadRequest.current.generation) setLoading(false) }
      return
    }
    const results = await Promise.all([
      supabase.from('students').select('*').order('name'),
      supabase.from('classes').select('id, name, active').order('name'),
      supabase.from('class_students').select('student_id, class_id'),
      supabase.from('student_schools').select('student_id, school_type, school_name'),
    ])
    if (request !== loadRequest.current.generation) return
    if (results.some(result => result.error)) {
      setLoadError('학생 정보를 불러오지 못했습니다. 다시 시도해주세요.')
      setLoading(false)
      return
    }
    const [{ data:s },{ data:c },{ data:cs },{ data:ss }] = results
    setStudents(s ?? [])
    setClasses((c ?? []).map(x => ({ ...x, active: x.active ?? true })))
    const map: Record<number, number[]> = {}
    for (const row of (cs ?? [])) {
      if (!map[row.student_id]) map[row.student_id] = []
      map[row.student_id].push(row.class_id)
    }
    setCsMap(map)
    const smap: Record<number, SchoolEntry[]> = {}
    for (const row of (ss ?? [])) {
      if (!smap[row.student_id]) smap[row.student_id] = []
      smap[row.student_id].push({ school_type: row.school_type, school_name: row.school_name })
    }
    setSsMap(smap)

    setLoading(false)
  }

  function toast(msg: string, ok = true) {
    setNotif({ msg, ok })
    setTimeout(() => setNotif(null), 3000)
  }

  function ageOf(birth: number | null) {
    if (!birth) return 0
    return kstNow().getFullYear() - birth + 1
  }

  function openAdd() {
    setEditId(null)
    setForm({ ...BLANK, reg_date:kstDateStr() })
    setSchoolElementary(''); setSchoolMiddle(''); setSchoolHigh('')
    setNoSchoolMap({ '초등': false, '중등': false, '고등': false })
    setNoPhone(false)
    setModal(true)
  }

  function openEdit(s: Student) {
    setEditId(s.id)
    setForm({
      name: s.name, birth_year: s.birth_year, school: s.school ?? '',
      school_type: s.school_type ?? null,
      phone: s.phone ?? '', parent_phone: s.parent_phone ?? '',
      reg_date: s.reg_date ?? kstDateStr(),
      enrollment_status: s.enrollment_status ?? 'enrolled',
      is_test: s.is_test ?? false,
    })
    const entries = ssMap[s.id] ?? []
    setSchoolElementary(entries.find(e => e.school_type === '초등')?.school_name ?? '')
    setSchoolMiddle(entries.find(e => e.school_type === '중등')?.school_name ?? '')
    setSchoolHigh(entries.find(e => e.school_type === '고등')?.school_name ?? '')
    setNoSchoolMap({ '초등': false, '중등': false, '고등': false })
    setNoPhone(!s.phone)
    setModal(true)
  }

  async function save() {
    if (!form.name.trim())   return toast('이름을 입력하세요.', false)
    if (!form.birth_year || !Number.isInteger(form.birth_year) || form.birth_year < 1900 || form.birth_year > kstNow().getFullYear()) return toast('출생연도를 4자리로 입력하세요.', false)
    if (!form.reg_date) return toast('등록일을 입력하세요.', false)
    setSaving(true)

    const entries: SchoolEntry[] = ([
      (!noSchoolMap['초등'] && schoolElementary.trim()) ? { school_type: '초등' as SchoolKey, school_name: schoolElementary.trim() } : null,
      (!noSchoolMap['중등'] && schoolMiddle.trim())     ? { school_type: '중등' as SchoolKey, school_name: schoolMiddle.trim() } : null,
      (!noSchoolMap['고등'] && schoolHigh.trim())       ? { school_type: '고등' as SchoolKey, school_name: schoolHigh.trim() } : null,
    ].filter(Boolean) as SchoolEntry[])

    const current = highestSchoolEntry(entries)
    const row: Record<string, unknown> = {
      name: form.name.trim(),
      birth_year: Number(form.birth_year),
      school: current?.school_name ?? '',
      school_type: current?.school_type ?? null,
      phone: form.phone.trim(),
      parent_phone: form.parent_phone.trim(),
      reg_date: form.reg_date,
      enrollment_status: form.enrollment_status === 'withdrawn' ? 'withdrawn' : form.reg_date > kstDateStr() ? 'prospective' : 'enrolled',
      is_test: form.is_test,
    }

    const isNew = !editId
    let studentId = editId
    if (editId) {
      const { error } = await supabase.from('students').update(row).eq('id', editId)
      if (error) { toast('수정 실패: ' + error.message, false); setSaving(false); return }
    } else {
      const { data, error } = await supabase.from('students').insert(row).select('id').single()
      if (error) { toast('등록 실패: ' + error.message, false); setSaving(false); return }
      studentId = data.id
    }

    await supabase.from('student_schools').delete().eq('student_id', studentId)
    if (entries.length > 0) {
      const { error: seErr } = await supabase.from('student_schools').insert(
        entries.map(e => ({ student_id: studentId, school_type: e.school_type, school_name: e.school_name }))
      )
      if (seErr) {
        // 새로 등록한 학생인데 학교 이력 저장에 실패하면 반쪽짜리(고아) 학생 레코드가 남지 않도록 롤백
        if (isNew) {
          const { error: markError } = await supabase.from('students').update({ is_test:true }).eq('id', studentId!)
          if (!markError) await supabase.from('students').delete().eq('id', studentId!)
        }
        toast('학교 이력 저장 실패: ' + seErr.message, false); setSaving(false); return
      }
    }

    toast(form.name + (editId ? ' 수정됨' : ' 등록됨'))
    setSaving(false); setModal(false)
    await fetchAll()
  }

  async function resetParentPin(parentPhone: string, studentName: string) {
    if (!confirm(`${studentName} 학부모의 PIN을 0000으로 초기화하시겠습니까?`)) return
    const { error } = await supabase.rpc('admin_reset_parent_pin', { p_phone: parentPhone })
    if (error) return toast('PIN 초기화 실패: ' + error.message, false)
    toast(`${studentName} 학부모 PIN이 초기화됐습니다`)
  }

  async function resetStudentPin(studentId: number, studentName: string) {
    if (!isAdmin || resettingStudentPin) return
    if (!confirm(`${studentName} 학생의 PIN을 0000으로 초기화하시겠습니까?`)) return
    setResettingStudentPin(true)
    try {
      const { error } = await supabase.rpc('admin_reset_student_pin', { p_student_id: studentId })
      if (error) { toast('학생 PIN 초기화 실패: ' + error.message, false); return }
      toast(`${studentName} 학생 PIN이 0000으로 초기화됐습니다`)
    } catch {
      toast('학생 PIN 초기화에 실패했습니다. 다시 시도해주세요.', false)
    } finally {
      setResettingStudentPin(false)
    }
  }

  async function remove(id: number, name: string) {
    const student = students.find(s => s.id === id)
    if (!student || role !== 'admin') return
    if (!student.is_test) {
      if (!confirm(`${name} 학생을 퇴원생으로 변경하시겠습니까? 배정된 모든 반에서 제외되며 기존 학생 자료는 보관됩니다.`)) return
      const { error } = await supabase.from('students').update({ enrollment_status: 'withdrawn' }).eq('id', id)
      if (error) return toast('퇴원 처리 실패: ' + error.message, false)
      setDetailStu(null)
      toast(name + ' 퇴원 처리됨')
      await fetchAll()
      return
    }
    if (!confirm(`${name} 테스트 학생을 삭제하시겠습니까?`)) return

    const { data: ps } = await supabase
      .from('parent_students')
      .select('parent_id')
      .eq('student_id', id)

    const parentIds = [...new Set((ps ?? []).map(r => r.parent_id))]

    const { error } = await supabase.from('students').delete().eq('id', id)
    if (error) return toast('삭제 실패: ' + error.message, false)

    for (const parentId of parentIds) {
      const { data: remaining } = await supabase
        .from('parent_students')
        .select('student_id')
        .eq('parent_id', parentId)
      if (!remaining || remaining.length === 0) {
        await supabase.from('parents').delete().eq('id', parentId)
      }
    }

    setDetailStu(null)
    toast(name + (student?.is_test ? ' 테스트 학생 삭제됨' : ' 퇴원 처리됨'))
    await fetchAll()
  }

  const isAdmin = role === 'admin'
  const canFull = can.viewFullStudent(role!)
  const canContacts = can.viewStudentContacts(role!)
  const formAge = form.birth_year ? ageOf(form.birth_year) : 0
  const editingStudent = students.find(s => s.id === editId)
  const statusLocked = !!editingStudent && !editingStudent.is_test && editingStudent.enrollment_status !== 'withdrawn'

  const filtered = students.filter(s => {
    const matchSearch = s.name.includes(search) || (s.school ?? '').includes(search)
    const matchAge    = ageFlt.length === 0 || ageFlt.includes(String(ageOf(s.birth_year)))
    const matchStage  = stageFlt.length === 0 || (!!s.school_type && stageFlt.includes(s.school_type as SchoolKey))
    const matchSchool = schoolNameFlt.length === 0 || schoolNameFlt.includes(s.school)
    const matchClass  = clsFlt.length === 0 || clsFlt.some(f => f === 'none' ? (csMap[s.id] ?? []).length === 0 : (csMap[s.id] ?? []).includes(Number(f)))
    return (statusFilter === 'test' ? s.is_test : !s.is_test && (s.enrollment_status ?? 'enrolled') === statusFilter) && matchSearch && matchAge && matchSchool && matchStage && matchClass
  })

  const selectedStudents = filtered.filter(s => selectedIds.includes(s.id))

  function saveSelectedContacts(all = false) {
    const targets = all ? filtered : selectedStudents
    if (!canContacts || !isMobileScreen || targets.length === 0) return
    const cards: string[] = []
    let skipped = 0
    for (const student of targets) {
      const contacts = [
        ...(contactTarget !== 'parent' ? [{ name: studentContactName(student), phone: student.phone }] : []),
        ...(contactTarget !== 'student' ? [{ name: studentContactName(student, true), phone: student.parent_phone }] : []),
      ]
      for (const contact of contacts) {
        try {
          cards.push(createContactVCard(contact.name, contact.phone ?? ''))
        } catch {
          skipped++
        }
      }
    }
    if (cards.length === 0) return toast('선택한 학생의 저장 가능한 연락처가 없습니다.', false)
    try {
      downloadVCards(`선택연락처_${kstDateStr()}`, cards.join(''))
      toast(`${cards.length}개 연락처 파일을 열어 휴대폰에 추가해주세요.${skipped ? ` 번호 없음·오류 ${skipped}개 제외` : ''}`)
    } catch {
      toast('연락처 파일을 저장하지 못했습니다. 다시 시도해주세요.', false)
    }
  }

  const ageOptions       = [...new Set(students.filter(s => s.birth_year).map(s => ageOf(s.birth_year)))].sort((a, b) => a - b)
  const activeClasses    = classes.filter(c => c.active !== false)
  const schoolNameOptions = stageFlt.length === 0 ? [] : SCHOOL_TYPES
    .filter(type => stageFlt.includes(type))
    .flatMap(type => [...new Set(
      students.filter(s => s.school_type === type && s.school).map(s => s.school)
    )].sort())
  const hasActiveFilter = search !== '' || ageFlt.length > 0 || schoolNameFlt.length > 0 || stageFlt.length > 0 || clsFlt.length > 0 || statusFilter !== 'enrolled'

  function toggleIn<T>(setFn: (fn: (arr: T[]) => T[]) => void, val: T) {
    setFn(arr => arr.includes(val) ? arr.filter(v => v !== val) : [...arr, val])
  }

  function toggleStage(type: SchoolKey) {
    const next = stageFlt.includes(type) ? stageFlt.filter(v => v !== type) : [...stageFlt, type]
    setStageFlt(next)
    const validSchools = new Set(
      students.filter(s => s.school_type && next.includes(s.school_type as SchoolKey) && s.school).map(s => s.school)
    )
    setSchoolNameFlt(sf => sf.filter(name => validSchools.has(name)))
  }

  function resetFilters() {
    setStatusFilter('enrolled')
    setSearch(''); setAgeFlt([]); setSchoolNameFlt([]); setStageFlt([]); setClsFlt([])
    setSelectedIds([])
  }

  function getStudentClasses(stuId: number) {
    return (csMap[stuId] ?? []).map(cid => classes.find(c => c.id === cid)).filter(Boolean) as Class[]
  }

  return (
    <div style={{ padding: mobileMode ? '16px 14px 88px' : '28px 32px', fontFamily: "'Noto Sans KR',sans-serif" }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;600;700&display=swap');
        .student-table th,.student-table td{white-space:nowrap;}
        .student-table td{line-height:1.6;}
        table{width:100%;border-collapse:collapse;}
        th{padding:9px 12px;text-align:left;font-size:11px;font-weight:600;color:${tx3};letter-spacing:.5px;background:${bg};border-bottom:1px solid ${bd};}
        td{padding:11px 12px;border-bottom:1px solid ${bd};font-size:13px;color:${tx};}
        tr:last-child td{border-bottom:none;}
        tr:hover td{background:${navyM};cursor:pointer;}
        .bgold{display:inline-flex;align-items:center;gap:5px;padding:7px 14px;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;border:none;background:${gold};color:${navyDk};font-family:inherit;}
        .bgold:hover{background:${goldL};}
        .bout{white-space:nowrap;flex-shrink:0;display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:6px;font-size:11px;font-weight:500;cursor:pointer;border:1px solid ${bd};background:transparent;color:${tx2};font-family:inherit;}
        .bout:hover{border-color:${navy};color:${navy};}
        .bdng{white-space:nowrap;flex-shrink:0;display:inline-flex;align-items:center;padding:4px 10px;border-radius:6px;font-size:11px;cursor:pointer;border:none;background:${rbg};color:${re};font-family:inherit;}
        .sbox{display:flex;align-items:center;gap:7px;padding:7px 12px;background:#fff;border:1px solid ${bd};border-radius:8px;flex:1;min-width:160px;}
        .sbox input{border:none;outline:none;font-size:13px;font-family:inherit;color:${tx};background:transparent;width:100%;}
        .fsel{padding:7px 11px;border:1px solid ${bd};border-radius:8px;font-size:12px;font-family:inherit;color:${tx2};background:#fff;outline:none;cursor:pointer;}
        .fi{width:100%;padding:9px 11px;border:1.5px solid ${bd};border-radius:8px;font-size:13px;font-family:inherit;color:${tx};outline:none;background:#fff;transition:border-color .2s;box-sizing:border-box;}
        .fi:focus{border-color:${navy};}
        .lb{display:block;font-size:12px;font-weight:500;color:${tx2};margin-bottom:5px;}
        .badge{white-space:nowrap;flex-shrink:0;display:inline-flex;align-items:center;padding:2px 8px;border-radius:20px;font-size:11px;font-weight:500;}
        .school-row{display:flex;align-items:center;gap:8px;padding:7px 0;border-bottom:1px solid ${bd};}
        .school-row:last-child{border-bottom:none;}
        .fgrp{display:flex;flex-direction:column;gap:6px;}
        .fgrp-lb{font-size:11px;font-weight:600;color:${tx3};letter-spacing:.3px;margin:0;}
        .pill{padding:6px 13px;border-radius:20px;font-size:12px;font-weight:500;cursor:pointer;border:1.5px solid ${bd};background:#fff;color:${tx2};font-family:inherit;transition:all .15s;white-space:nowrap;}
        .pill:hover{border-color:${navy};color:${navy};}
        .pill.active{border-color:transparent;font-weight:700;}
      `}</style>

      {notif && (
        <div style={{ position:'fixed',top:18,right:18,zIndex:9999,background:'#fff',borderRadius:8,padding:'11px 14px',borderLeft:`4px solid ${notif.ok?gr:re}`,boxShadow:'0 4px 18px rgba(0,0,0,.1)',minWidth:200 }}>
          <div style={{ fontWeight:600,marginBottom:2,color:tx,fontSize:13 }}>{notif.ok?'완료':'알림'}</div>
          <div style={{ fontSize:12,color:tx2 }}>{notif.msg}</div>
        </div>
      )}

      {/* 헤더 */}
      <div style={{ display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:12,marginBottom:mobileMode?14:20 }}>
        <div>
          <h1 style={{ fontSize:mobileMode?17:21,fontWeight:700,color:tx }}>학생 관리</h1>
          {(!mobileMode || role === 'teacher') && <p style={{ fontSize:12,color:tx2,marginTop:4 }}>{role === 'teacher' ? '배정된 반의 학생 정보와 연락처를 확인할 수 있습니다.' : '학원에 등록된 전체 학생'}</p>}
        </div>
        <div style={{ display:'flex',alignItems:'center',flexWrap:'wrap',gap:8 }}>
        {canContacts && <button className="bout" style={{ padding:'7px 12px',fontSize:12,minHeight:mobileMode?40:undefined }} onClick={() => setMessageModal(true)}>
          <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8} aria-hidden="true"><path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z"/></svg>
          메시지 보내기
        </button>}
        {isAdmin && (
          <button className="bgold" onClick={openAdd}>
            <svg width="13" height="13" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeWidth={2} d="M12 5v14M5 12h14"/></svg>
            학생 등록
          </button>
        )}
        </div>
      </div>

      {messageModal && canContacts && <MessageComposerDialog onClose={() => setMessageModal(false)} />}

      {/* 카드 */}
      <div style={{ background:'#fff',borderRadius:12,border:`1px solid ${bd}`,padding:mobileMode?14:22,boxShadow:'0 1px 4px rgba(0,0,0,.06)' }}>
        <div style={{ display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:16 }}>
          <span style={{ fontSize:14,fontWeight:600,color:tx }}>
            {role === 'teacher' ? '담당 학생' : '전체 학생'} <span style={{ fontSize:12,color:tx3,fontWeight:400 }}>{students.filter(s => (s.enrollment_status ?? 'enrolled') === 'enrolled' && !s.is_test).length}명</span>
          </span>
        </div>
        {/* 검색 */}
        <div style={{ display:'flex',gap:20,alignItems:'center',marginBottom:12,flexWrap:'wrap' }}>
          <div className="sbox" style={{ maxWidth:320 }}>
            <svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke={tx3}><circle cx="11" cy="11" r="8" strokeWidth={2}/><path strokeWidth={2} d="M21 21l-4.35-4.35"/></svg>
            <input placeholder="이름 또는 학교 검색..." value={search} onChange={e => setSearch(e.target.value)} />
          </div>
          {hasActiveFilter && (
            <button type="button" className="pill" onClick={resetFilters} style={{ color:re, borderColor:'transparent', background:rbg }}>필터 초기화</button>
          )}
        </div>

        <div className="fgrp" style={{ marginBottom:14 }} aria-label="학생 재원 상태">
          <p className="fgrp-lb">상태</p>
          <div style={{ display:'flex',gap:6,flexWrap:'wrap' }}>
            {(Object.entries(STATUS_LABELS) as [keyof typeof STATUS_LABELS, string][]).map(([status, label]) => <button type="button" key={status} className={`pill${statusFilter === status ? ' active' : ''}`} aria-pressed={statusFilter === status} style={statusFilter === status ? { background:navy,color:'#fff' } : undefined} onClick={() => { setStatusFilter(status); setSelectedIds([]) }}>{label}</button>)}
          </div>
        </div>
        {/* 학교급 (중복 선택 가능) */}
        <div className="fgrp" style={{ marginBottom:14 }}>
          <p className="fgrp-lb">학교급</p>
          <div style={{ display:'flex',gap:6,flexWrap:'wrap' }}>
            <button type="button" className={`pill${stageFlt.length === 0 ? ' active' : ''}`}
              style={stageFlt.length === 0 ? { background:navy, color:'#fff' } : undefined}
              onClick={() => { setStageFlt([]); setSchoolNameFlt([]) }}>전체</button>
            {SCHOOL_TYPES.map(type => {
              const active = stageFlt.includes(type)
              const col = SCHOOL_COLORS[type]
              return (
                <button key={type} type="button" className={`pill${active ? ' active' : ''}`}
                  style={active ? { background:col.bg, color:col.color, borderColor:col.color } : undefined}
                  onClick={() => toggleStage(type)}>
                  {SCHOOL_LABELS[type]}
                </button>
              )
            })}
          </div>
        </div>

        {/* 학교 (학교급을 선택하면 해당 급의 학교만 버튼으로 노출, 중복 선택 가능) */}
        {stageFlt.length > 0 && (
          <div className="fgrp" style={{ marginBottom:14 }}>
            <p className="fgrp-lb">학교</p>
            {schoolNameOptions.length === 0 ? (
              <p style={{ fontSize:12, color:tx3, margin:0 }}>선택한 학교급에 등록된 학교 정보가 없습니다</p>
            ) : (
              <div style={{ display:'flex',gap:6,flexWrap:'wrap' }}>
                <button type="button" className={`pill${schoolNameFlt.length === 0 ? ' active' : ''}`}
                  style={schoolNameFlt.length === 0 ? { background:navy, color:'#fff' } : undefined}
                  onClick={() => setSchoolNameFlt([])}>전체</button>
                {schoolNameOptions.map(sc => {
                  const active = schoolNameFlt.includes(sc)
                  return (
                    <button key={sc} type="button" className={`pill${active ? ' active' : ''}`}
                      style={active ? { background:navy, color:'#fff' } : undefined}
                      onClick={() => toggleIn(setSchoolNameFlt, sc)}>
                      {sc}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* 나이 (중복 선택 가능) */}
        <div className="fgrp" style={{ marginBottom:14 }}>
          <p className="fgrp-lb">나이</p>
          <div style={{ display:'flex',gap:6,flexWrap:'wrap' }}>
            <button type="button" className={`pill${ageFlt.length === 0 ? ' active' : ''}`}
              style={ageFlt.length === 0 ? { background:navy, color:'#fff' } : undefined}
              onClick={() => setAgeFlt([])}>전체</button>
            {ageOptions.map(age => {
              const active = ageFlt.includes(String(age))
              return (
                <button key={age} type="button" className={`pill${active ? ' active' : ''}`}
                  style={active ? { background:navy, color:'#fff' } : undefined}
                  onClick={() => toggleIn(setAgeFlt, String(age))}>
                  {age}세
                </button>
              )
            })}
          </div>
        </div>

        {/* 소속 반 (활성화된 반만, 중복 선택 가능) */}
        <div className="fgrp" style={{ marginBottom:18 }}>
          <p className="fgrp-lb">소속 반</p>
          <div style={{ display:'flex',gap:6,flexWrap:'wrap' }}>
            <button type="button" className={`pill${clsFlt.length === 0 ? ' active' : ''}`}
              style={clsFlt.length === 0 ? { background:navy, color:'#fff' } : undefined}
              onClick={() => setClsFlt([])}>전체</button>
            <button type="button" className={`pill${clsFlt.includes('none') ? ' active' : ''}`}
              style={clsFlt.includes('none') ? { background:tx3, color:'#fff' } : undefined}
              onClick={() => toggleIn(setClsFlt, 'none')}>미배정</button>
            {activeClasses.map(c => {
              const active = clsFlt.includes(String(c.id))
              return (
                <button key={c.id} type="button" className={`pill${active ? ' active' : ''}`}
                  style={active ? { background:gbg, color:gr, borderColor:gr } : undefined}
                  onClick={() => toggleIn(setClsFlt, String(c.id))}>
                  {c.name}
                </button>
              )
            })}
          </div>
        </div>

        <p style={{ fontSize:12,color:tx3,marginBottom:12 }}>조회 결과 {filtered.length}명</p>
        {canContacts && isMobileScreen && <div style={{ display:'flex',justifyContent:'flex-end',marginBottom:12 }}><button className="bout" style={{ minHeight:44 }} disabled={loading || !filtered.length} onClick={() => { setSelectedIds([]); setContactModal(true) }}>연락처 저장</button></div>}
        {contactModal && canContacts && isMobileScreen && <ContactSaveDialog
          students={filtered} selectedIds={selectedIds} target={contactTarget}
          onTargetChange={setContactTarget} onSelectionChange={setSelectedIds}
          onSave={saveSelectedContacts} onClose={() => setContactModal(false)}
        />}

        {loadError ? <div role="alert" style={{ padding:'20px 0',color:re,fontSize:13 }}><p>{loadError}</p><button className="bout" style={{ marginTop:10,minHeight:40 }} onClick={() => void fetchAll()}>다시 시도</button></div> : loading ? (
          <p style={{ color:tx3,fontSize:13 }}>불러오는 중...</p>
        ) : filtered.length === 0 ? (
          <div style={{ textAlign:'center',padding:'40px 0',color:tx3 }}>
            <p style={{ marginBottom:8,display:'flex',justifyContent:'center' }}><IconUsers size={32} /></p>
            <p style={{ fontSize:14 }}>{role === 'teacher' ? '배정된 반에 조건과 일치하는 학생이 없습니다' : '등록된 학생이 없습니다'}</p>
          </div>
        ) : (
          <div style={{ overflowX:'auto' }}>
            <table className="student-table" style={{ minWidth:mobileMode ? 480 : 1000 }}>
              <thead>
                <tr>
                  <th>이름</th>
                  {!mobileMode && <th>나이</th>}
                  {!mobileMode && <th>학교</th>}
                  {!mobileMode && canContacts && <th>학생 연락처</th>}
                  {canContacts && <th>{mobileMode ? '연락처' : '학부모 연락처'}</th>}
                  {!mobileMode && <th>소속 반</th>}
                  <th>상태</th>
                  {!mobileMode && isAdmin && <th>관리</th>}
                </tr>
              </thead>
              <tbody>
                {filtered.map(s => {
                  const activeClsIds = (csMap[s.id] ?? []).filter(cid => classes.find(c => c.id === cid)?.active !== false)
                  const stColor = s.school_type ? (SCHOOL_COLORS[s.school_type as SchoolKey] ?? SCHOOL_COLORS['none']) : null
                  return (
                    <tr key={s.id} onClick={() => setDetailStu(s)}>
                      <td>
                        <div style={{ display:'flex',alignItems:'center',gap:6 }}>
                          <span style={{ fontWeight:600 }}>{s.name}</span>
                          {s.is_test && <span className="badge" style={{ background:rbg,color:re }}>테스트</span>}
                          {stColor && (
                            <span className="badge" style={{ background:stColor.bg,color:stColor.color }}>{s.school_type}</span>
                          )}
                        </div>
                      </td>
                      {!mobileMode && <td style={{ color:tx2 }}>{s.birth_year ? `${ageOf(s.birth_year)}세` : '-'}</td>}
                      {!mobileMode && <td style={{ color:tx2 }}>{s.school || '-'}</td>}
                      {!mobileMode && canContacts && <td style={{ color:tx2 }} onClick={e => e.stopPropagation()}><PhoneActions phone={s.phone} label={`${s.name} 학생`} /></td>}
                      {canContacts && <td style={{ color:tx2 }} onClick={e => e.stopPropagation()}>
                        {mobileMode ? <div className={contactStyles.numbers}>
                          <div className={contactStyles.numberRow}><span>학생</span><PhoneActions phone={s.phone} label={`${s.name} 학생`} /></div>
                          <div className={contactStyles.numberRow}><span>학부모</span><PhoneActions phone={s.parent_phone} label={`${s.name} 학부모`} /></div>
                        </div> : <PhoneActions phone={s.parent_phone} label={`${s.name} 학부모`} />}
                      </td>}
                      {!mobileMode && (
                        <td onClick={e => e.stopPropagation()}>
                          <div style={{ display:'flex',gap:4,flexWrap:'wrap' }}>
                            {activeClsIds.length > 0
                              ? activeClsIds.map(cid => {
                                  const cls = classes.find(c => c.id === cid)
                                  return cls ? <span key={cid} className="badge" style={{ background:gbg,color:gr }}>{cls.name}</span> : null
                                })
                              : <span style={{ color:tx3,fontSize:12 }}>미배정</span>
                            }
                          </div>
                        </td>
                      )}
                      <td><span className="badge" style={s.is_test ? { background:rbg,color:re } : STATUS_COLORS[s.enrollment_status ?? 'enrolled']}>{s.is_test ? STATUS_LABELS.test : STATUS_LABELS[s.enrollment_status ?? 'enrolled']}</span></td>
                      {!mobileMode && isAdmin && (
                        <td onClick={e => e.stopPropagation()}>
                          <div style={{ display:'flex',gap:5 }}>
                            <button className="bout" onClick={() => openEdit(s)}>수정</button>
                            {(s.is_test || s.enrollment_status !== 'withdrawn') && <button className="bdng" onClick={() => remove(s.id, s.name)}>{s.is_test ? '삭제' : '퇴원'}</button>}
                          </div>
                        </td>
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ══ 등록/수정 모달 ══ */}
      {modal && (
        <div onClick={() => setModal(false)} style={{ position:'fixed',inset:0,background:'rgba(0,0,0,.42)',zIndex:1000,display:'flex',alignItems:'center',justifyContent:'center',padding:16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background:'#fff',borderRadius:12,width:540,maxWidth:'100%',maxHeight:'90vh',overflowY:'auto',boxShadow:'0 20px 60px rgba(0,0,0,.15)' }}>
            <div style={{ padding:'18px 22px 0',display:'flex',justifyContent:'space-between',alignItems:'center' }}>
              <span style={{ fontSize:15,fontWeight:600,color:tx }}>{editId ? '학생 정보 수정' : '학생 등록'}</span>
              <button onClick={() => setModal(false)} style={{ width:28,height:28,borderRadius:'50%',border:'none',background:bg,cursor:'pointer',fontSize:17,color:tx2 }}>×</button>
            </div>

            <div style={{ padding:'18px 22px' }}>
              {/* 이름 + 출생연도 */}
              <div style={{ display:'grid',gridTemplateColumns:mobileMode?'1fr':'1fr 1fr',gap:12,marginBottom:14 }}>
                <div>
                  <label className="lb">이름</label>
                  <input className="fi" value={form.name} onChange={e => setForm(f => ({...f, name:e.target.value}))} placeholder="학생 이름"/>
                </div>
                <div>
                  <label className="lb">출생연도</label>
                  <input type="text" inputMode="numeric" maxLength={4} className="fi" value={form.birth_year ?? ''}
                    onChange={e => { const value = e.target.value.replace(/\D/g, ''); setForm(f => ({...f, birth_year:value ? Number(value) : null})) }}
                    placeholder="예) 2011"/>
                </div>
              </div>

              {/* 학교 정보 */}
              <div style={{ marginBottom:14 }}>
                <label className="lb">학교 정보 <span style={{ fontWeight:400,color:tx3 }}>(나이에 맞는 항목만 입력 가능)</span></label>
                <div style={{ display:'flex',flexDirection:'column',gap:8 }}>
                  {SCHOOL_TYPES.map(type => {
                    const ageOk = formAge >= SCHOOL_MIN_AGE[type]
                    const noInfo = noSchoolMap[type]
                    const enabled = ageOk && !noInfo
                    const val    = type === '초등' ? schoolElementary : type === '중등' ? schoolMiddle : schoolHigh
                    const setVal = type === '초등' ? setSchoolElementary : type === '중등' ? setSchoolMiddle : setSchoolHigh
                    const col = SCHOOL_COLORS[type]
                    return (
                      <div key={type} style={{ display:'flex',alignItems:'center',gap:8 }}>
                        <span className="badge" style={{ background:enabled?col.bg:bg, color:enabled?col.color:tx3, flexShrink:0, minWidth:64, justifyContent:'center' }}>
                          {SCHOOL_LABELS[type]}
                        </span>
                        <input className="fi" value={val} disabled={!enabled}
                          onChange={e => setVal(e.target.value)}
                          placeholder={!ageOk ? '나이에 맞지 않아 입력할 수 없습니다' : noInfo ? '정보 없음으로 표시됨' : `${SCHOOL_LABELS[type]} 이름 (예: 강남${SCHOOL_LABELS[type]})`}
                          style={{ flex:1, minWidth:0, opacity:enabled?1:0.5, background:enabled?'#fff':bg }}
                        />
                        <label style={{ display:'flex',alignItems:'center',gap:4,fontSize:11,flexShrink:0,cursor:ageOk?'pointer':'default',color:noInfo?re:tx3,opacity:ageOk?1:0.4 }}>
                          <input type="checkbox" checked={noInfo} disabled={!ageOk}
                            onChange={e => {
                              const checked = e.target.checked
                              setNoSchoolMap(m => ({ ...m, [type]: checked }))
                              if (checked) setVal('')
                            }}
                            style={{ cursor:'pointer' }}
                          />
                          정보없음
                        </label>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* 연락처 */}
              <div style={{ display:'grid',gridTemplateColumns:mobileMode?'1fr':'1fr 1fr',gap:12,marginBottom:14 }}>
                <div>
                  <div style={{ display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:5 }}>
                    <label className="lb" style={{ margin:0 }}>학생 전화번호</label>
                    <label style={{ display:'flex',alignItems:'center',gap:5,fontSize:11,cursor:'pointer',color:noPhone?re:tx3 }}>
                      <input type="checkbox" checked={noPhone}
                        onChange={e => { setNoPhone(e.target.checked); if (e.target.checked) setForm(f => ({...f, phone:''})) }}
                        style={{ cursor:'pointer' }}
                      />
                      번호 없음
                    </label>
                  </div>
                  <input className="fi" value={noPhone ? '' : form.phone} disabled={noPhone}
                    onChange={e => setForm(f => ({...f, phone: e.target.value.replace(/-/g,'')}))}
                    placeholder="01000000000"
                    style={{ opacity:noPhone?0.4:1, background:noPhone?bg:'#fff' }}
                  />
                  {!noPhone && form.phone && !/^\d{10,11}$/.test(form.phone) && (
                    <p style={{ fontSize:11,color:re,marginTop:4 }}>하이픈(-) 없이 숫자만 입력하세요</p>
                  )}
                </div>
                <div>
                  <label className="lb">학부모 전화번호</label>
                  <input className="fi" value={form.parent_phone}
                    onChange={e => setForm(f => ({...f, parent_phone: e.target.value.replace(/-/g,'')}))}
                    placeholder="01000000000"
                  />
                  {form.parent_phone && !/^\d{10,11}$/.test(form.parent_phone) && (
                    <p style={{ fontSize:11,color:re,marginTop:4 }}>하이픈(-) 없이 숫자만 입력하세요</p>
                  )}
                </div>
              </div>

              <div style={{ marginBottom:14 }}>
                <label className="lb" htmlFor="registration-date">학원 등록일</label>
                <input id="registration-date" type="date" className="fi" value={form.reg_date} onChange={e => setForm(f => ({...f, reg_date:e.target.value, enrollment_status:f.enrollment_status === 'withdrawn' ? 'withdrawn' : e.target.value > kstDateStr() ? 'prospective' : 'enrolled'}))}/>
              </div>
              <div style={{ marginBottom:14 }}>
                <label className="lb" htmlFor="enrollment-status">재원 상태</label>
                {statusLocked ? (
                  <p id="enrollment-status" className="fi" style={{ background:bg }}>{STATUS_LABELS[form.enrollment_status]}</p>
                ) : (
                  <select id="enrollment-status" className="fi" value={form.is_test ? 'test' : form.enrollment_status === 'withdrawn' ? 'withdrawn' : 'active'} onChange={e => setForm(f => ({ ...f, is_test:e.target.value === 'test', enrollment_status:e.target.value === 'withdrawn' ? 'withdrawn' : f.reg_date > kstDateStr() ? 'prospective' : 'enrolled' }))}>
                    <option value="active">{form.reg_date > kstDateStr() ? '예비재원생' : '재원생'} (등록일 기준 자동)</option>
                    <option value="test">테스트 학생 (학생 추이 통계 제외)</option>
                    {editId && <option value="withdrawn">퇴원생</option>}
                  </select>
                )}
                <p style={{ fontSize:11,color:tx3,marginTop:6,lineHeight:1.6 }}>
                  {editId && !form.is_test && form.enrollment_status !== 'withdrawn' ? '퇴원 처리는 학생 목록 또는 상세 화면의 퇴원 버튼을 이용하세요. ' : ''}
                  미래 등록일은 예비재원생으로 등록되며, 등록일이 되면 자동으로 재원생으로 전환됩니다.
                </p>
              </div>

              {!editId && form.parent_phone && (
                <div style={{ background:gbg,border:`1px solid ${gr}`,borderRadius:8,padding:'10px 14px',fontSize:12,color:gr,display:'flex',alignItems:'center',gap:6 }}>
                  <IconLightbulb size={13} /> 학부모 전화번호 입력 시 학부모 계정이 자동으로 생성됩니다.
                </div>
              )}
            </div>

            <div style={{ padding:'0 22px 18px',display:'flex',gap:8,justifyContent:'flex-end' }}>
              <button onClick={() => setModal(false)} style={{ padding:'8px 16px',borderRadius:8,fontSize:13,border:`1px solid ${bd}`,background:'#fff',cursor:'pointer',color:tx2,fontFamily:'inherit' }}>취소</button>
              <button className="bgold" onClick={save} disabled={saving} style={{ opacity:saving?0.7:1 }}>
                {saving ? '저장 중...' : (editId ? '수정' : '등록')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══ 학생 상세 모달 ══ */}
      {detailStu && (
        <div onClick={() => setDetailStu(null)} style={{ position:'fixed',inset:0,background:'rgba(0,0,0,.42)',zIndex:1000,display:'flex',alignItems:'center',justifyContent:'center',padding:16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background:'#fff',borderRadius:12,width:480,maxWidth:'100%',maxHeight:'85vh',overflowY:'auto',boxShadow:'0 20px 60px rgba(0,0,0,.15)' }}>
            <div style={{ padding:'18px 22px 0',display:'flex',justifyContent:'space-between',alignItems:'center' }}>
              <div style={{ display:'flex',alignItems:'center',gap:10 }}>
                <div style={{ width:40,height:40,borderRadius:'50%',background:navyM,display:'flex',alignItems:'center',justifyContent:'center',fontSize:16,fontWeight:700,color:navy }}>
                  {detailStu.name[0]}
                </div>
                <div>
                  <div style={{ display:'flex',alignItems:'center',gap:6 }}>
                    <p style={{ fontSize:15,fontWeight:700,color:tx,margin:0 }}>{detailStu.name}</p>
                    {detailStu.school_type && detailStu.school_type !== 'none' && (
                      <span className="badge" style={{ background: (SCHOOL_COLORS[detailStu.school_type as SchoolKey] ?? SCHOOL_COLORS['none']).bg, color: (SCHOOL_COLORS[detailStu.school_type as SchoolKey] ?? SCHOOL_COLORS['none']).color }}>
                        {detailStu.school_type}학교
                      </span>
                    )}
                  </div>
                  <p style={{ fontSize:12,color:tx3,margin:0 }}>{detailStu.birth_year ? `${ageOf(detailStu.birth_year)}세 · ${detailStu.birth_year}년생` : '출생연도 미등록'}</p>
                </div>
              </div>
              <button onClick={() => setDetailStu(null)} style={{ width:28,height:28,borderRadius:'50%',border:'none',background:bg,cursor:'pointer',fontSize:17,color:tx2 }}>×</button>
            </div>

            <div style={{ padding:'18px 22px' }}>
              {/* 기본 정보 */}
              <div style={{ background:bg,borderRadius:10,padding:'14px 16px',marginBottom:14 }}>
                <p style={{ fontSize:11,fontWeight:700,color:tx3,letterSpacing:1,margin:'0 0 10px' }}>기본 정보</p>
                <div style={{ display:'grid',gridTemplateColumns:mobileMode?'1fr':'1fr 1fr',gap:10 }}>
                  <div>
                    <p style={{ fontSize:11,color:tx3,margin:'0 0 2px' }}>출생연도</p>
                    <p style={{ fontSize:13,fontWeight:600,color:tx,margin:0 }}>{detailStu.birth_year ? `${detailStu.birth_year}년생` : '-'}</p>
                  </div>
                  <div>
                    <p style={{ fontSize:11,color:tx3,margin:'0 0 2px' }}>등록일</p>
                    <p style={{ fontSize:13,fontWeight:600,color:tx,margin:0 }}>{detailStu.reg_date || '-'}</p>
                  </div>
                </div>
              </div>

              {/* 학교 정보 */}
              <div style={{ background:bg,borderRadius:10,padding:'14px 16px',marginBottom:14 }}>
                <p style={{ fontSize:11,fontWeight:700,color:tx3,letterSpacing:1,margin:'0 0 10px' }}>학교 정보</p>
                {(() => {
                  const entries = ssMap[detailStu.id] ?? []
                  if (entries.length === 0) return <p style={{ fontSize:13,color:tx3,margin:0 }}>학교 정보 없음</p>
                  const current = highestSchoolEntry(entries)
                  const sorted = [...entries].sort((a, b) => SCHOOL_RANK[b.school_type] - SCHOOL_RANK[a.school_type])
                  return (
                    <div>
                      {sorted.map((e, i) => {
                        const col = SCHOOL_COLORS[e.school_type] ?? SCHOOL_COLORS['none']
                        const isCurrent = e === current
                        return (
                          <div key={i} className="school-row">
                            <span className="badge" style={{ background:col.bg, color:col.color, flexShrink:0 }}>{e.school_type}</span>
                            <span style={{ fontSize:13,color:tx,fontWeight:isCurrent?600:400 }}>{e.school_name}</span>
                            {isCurrent && <span style={{ fontSize:11,color:gr,background:gbg,padding:'1px 6px',borderRadius:10 }}>현재</span>}
                          </div>
                        )
                      })}
                    </div>
                  )
                })()}
              </div>

              {/* 소속 반 */}
              <div style={{ background:bg,borderRadius:10,padding:'14px 16px',marginBottom:14 }}>
                <p style={{ fontSize:11,fontWeight:700,color:tx3,letterSpacing:1,margin:'0 0 10px' }}>소속 반</p>
                {(() => {
                  const allCls = getStudentClasses(detailStu.id)
                  const activeCls   = allCls.filter(c => c.active !== false)
                  const inactiveCls = allCls.filter(c => c.active === false)
                  if (allCls.length === 0) return <p style={{ fontSize:13,color:tx3,margin:0 }}>소속 반 없음</p>
                  return (
                    <div>
                      {activeCls.length > 0 && (
                        <div style={{ marginBottom: inactiveCls.length > 0 ? 10 : 0 }}>
                          <p style={{ fontSize:11,color:gr,fontWeight:600,margin:'0 0 6px',display:'flex',alignItems:'center',gap:4 }}>
                            <span style={{ width:6,height:6,borderRadius:'50%',background:gr,display:'inline-block' }}/>
                            활성 반
                          </p>
                          <div style={{ display:'flex',gap:5,flexWrap:'wrap' }}>
                            {activeCls.map(cls => (
                              <span key={cls.id} className="badge" style={{ background:gbg,color:gr }}>{cls.name}</span>
                            ))}
                          </div>
                        </div>
                      )}
                      {inactiveCls.length > 0 && (
                        <div>
                          <p style={{ fontSize:11,color:tx3,fontWeight:600,margin:'0 0 6px',display:'flex',alignItems:'center',gap:4 }}>
                            <span style={{ width:6,height:6,borderRadius:'50%',background:tx3,display:'inline-block' }}/>
                            이전 반 (비활성)
                          </p>
                          <div style={{ display:'flex',gap:5,flexWrap:'wrap' }}>
                            {inactiveCls.map(cls => (
                              <span key={cls.id} className="badge" style={{ background:'#F0F0F0',color:tx3,border:`1px solid ${bd}` }}>{cls.name}</span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })()}
              </div>

              {/* 연락처 (admin만) */}
              {canContacts && <StudentContactDetails
                studentNumber={<PhoneActions phone={detailStu.phone} label={`${detailStu.name} 학생`} detail />}
                parentNumber={<PhoneActions phone={detailStu.parent_phone} label={`${detailStu.name} 학부모`} detail />}
                onSaveStudent={canContacts && isMobileScreen && detailStu.phone?.trim() ? () => saveContact(detailStu, false) : undefined}
                onSaveParent={canContacts && isMobileScreen && detailStu.parent_phone?.trim() ? () => saveContact(detailStu, true) : undefined}
              />}
              {isAdmin && <PinSettingsCard title="학생 PIN" resetting={resettingStudentPin} onReset={() => void resetStudentPin(detailStu.id,detailStu.name)} />}
              {canFull && detailStu.parent_phone && <PinSettingsCard title="학부모 PIN" onReset={() => void resetParentPin(detailStu.parent_phone,detailStu.name)} />}

              {isAdmin && detailCoupons.length > 0 && (
                <div style={{ background:bg,borderRadius:10,padding:'14px 16px',marginTop:14 }}>
                  <p style={{ fontSize:11,fontWeight:700,color:tx3,letterSpacing:1,margin:'0 0 10px' }}>쿠폰함</p>
                  {detailCoupons.map(c => (
                    <div key={c.id} style={{ display:'flex',alignItems:'center',justifyContent:'space-between',padding:'6px 0' }}>
                      <div>
                        <p style={{ fontSize:13,fontWeight:600,color:tx,margin:0,display:'flex',alignItems:'center',gap:5 }}><IconCoupon size={13} /> {c.milestone}일 연속 달성 쿠폰</p>
                        <p style={{ fontSize:11,color:tx3,margin:'2px 0 0' }}>{c.claimed_at.slice(0,10)} 획득 · 코드 {c.code}</p>
                      </div>
                      <button className="bdng" onClick={() => toggleCouponUsed(c.id, !c.used)}>
                        {c.used ? '사용취소' : '사용 처리'}
                      </button>
                    </div>
                  ))}
                </div>
              )}

            </div>

            <div style={{ padding:'0 22px 18px',display:'flex',gap:8,justifyContent:'flex-end' }}>
              {isAdmin && (
                <button className="bout" onClick={() => { setDetailStu(null); openEdit(detailStu) }}>수정</button>
              )}
              {isAdmin && (detailStu.is_test || detailStu.enrollment_status !== 'withdrawn') && <button className="bdng" onClick={() => remove(detailStu.id,detailStu.name)}>{detailStu.is_test ? '테스트 삭제' : '퇴원 처리'}</button>}
              <button className="bgold" onClick={() => setDetailStu(null)}>닫기</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
