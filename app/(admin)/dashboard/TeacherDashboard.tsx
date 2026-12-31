'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { kstDateStr, kstNow } from '@/lib/kst'
import { useAuth } from '@/context/AuthContext'
import { IconCalendar, IconChat, IconCheck, IconClock } from '@/components/icons'
import Badge from '@/components/ui/Badge'
import styles from './teacher-dashboard.module.css'
import PageHeader from '@/components/ui/PageHeader'
import { useMobileMode } from '@/context/MobileModeContext'

type Summary = {
  classes: { id: number; name: string; time: string }[]
  attendance: { student_id: number; name: string; class_id: number; class_name: string; status: string }[]
  comments: { id: number; name: string; class_name: string; date: string; content: string }[]
}

export default function TeacherDashboard() {
  const { teacher } = useAuth()
  const { mobileMode } = useMobileMode()
  const [summary, setSummary] = useState<Summary | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let version = 0
    async function refresh() {
      if (document.hidden) return
      const request = ++version
      const { data, error } = await supabase.rpc('teacher_dashboard', { p_day: kstDateStr() })
      if (version !== request) return
      setFailed(!!error)
      if (!error) setSummary(data as Summary)
    }
    void refresh()
    const timer = window.setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    window.addEventListener('staff-read', refresh)
    return () => { version++; clearInterval(timer); window.removeEventListener('focus', refresh); window.removeEventListener('staff-read', refresh) }
  }, [])
  const today = kstDateStr()
  const attendanceHref = (classId: number, studentId: number) =>
    `/classes?openDetail=${classId}&attendance=${studentId}`
  const dateLabel = kstNow().toLocaleDateString('ko-KR', { month: 'long', day: 'numeric', weekday: 'long' })
  return <div className={styles.page} data-mobile={mobileMode}>
    <PageHeader title={teacher?.name ? `${teacher.name} 선생님 대시보드` : '선생님 대시보드'} subtitle={dateLabel} />
    {failed && <p role="alert">담당 반 현황을 불러오지 못했습니다.</p>}
    {!summary && !failed && <p role="status">불러오는 중…</p>}
    {summary && <div className={styles.grid}>
      <section className={styles.schedule}>
        <h2><Link href="/classes"><IconCalendar />오늘 수업 일정 <Badge tone="accent">{summary.classes.length}개 반</Badge><small>반관리 ›</small></Link></h2>
        {summary.classes.length ? <ul>{summary.classes.map(c => <li key={c.id}>
          <Link href={`/classes?openDetail=${c.id}`}><time>{c.time}</time><strong>{c.name}</strong><span aria-hidden="true">›</span></Link>
        </li>)}</ul> : <p><IconCheck />오늘 예정된 담당 수업이 없습니다.</p>}
      </section>
      <section>
        <h2><Link href={summary.attendance.length ? attendanceHref(summary.attendance[0].class_id, summary.attendance[0].student_id) : '/classes'}><IconClock />오늘 결석·지각 <Badge>{summary.attendance.length}건</Badge><span aria-hidden="true">›</span></Link></h2>
        {summary.attendance.length ? <ul>{summary.attendance.map(a => <li key={a.class_id+'-'+a.student_id}>
          <Link href={attendanceHref(a.class_id,a.student_id)}>
            <div><strong>{a.name}</strong><small>{a.class_name}</small></div>
            <Badge tone={a.status === 'late' ? 'warning' : 'danger'}>{a.status === 'late' ? '지각' : '결석'}</Badge><span aria-hidden="true">›</span>
          </Link>
        </li>)}</ul> : <p><IconCheck />오늘 결석·지각이 없습니다.</p>}
      </section>
      <section>
        <h2><Link href="/records"><IconChat />안 읽은 학부모 의견 <Badge>{summary.comments.length}건</Badge><span aria-hidden="true">›</span></Link></h2>
        {summary.comments.length ? <ul>{summary.comments.map(c => <li key={c.id}>
          <Link href={`/records?date=${c.date}&feedback=${c.id}`}>
            <div><strong>{c.name}</strong><small>{c.class_name} · {c.date === today ? '오늘' : c.date}</small><em>{c.content}</em></div><span aria-hidden="true">›</span>
          </Link>
        </li>)}</ul> : <p><IconCheck />새 학부모 의견이 없습니다.</p>}
      </section>
    </div>}
  </div>
}
