'use client'
import Image from 'next/image'
import { useRef, useState } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { attendanceLabel } from '@/lib/record-attendance'
import { hasHomeworkMeasurement } from '@/lib/records'
import { supabase } from '@/lib/supabase'
import { kstDateStr } from '@/lib/kst'
import type { Rec } from './StudentStatsView'
import StudentLessonCard from './StudentLessonCard'
import styles from './student-report.module.css'

const options = {
  rate: '숙제 이행률 평균', accuracy: '숙제 정답률 평균', late: '지각 횟수',
  rateChart: '숙제 이행률 추이', accuracyChart: '숙제 정답률 추이',
  tests: '응시한 테스트 목록', lessons: '수업기록 목록',
}
type Item = keyof typeof options
const items = Object.keys(options) as Item[]
const comparisonLabels = { average_score: '평균', highest_score: '최고점', student_rank: '등수' }
type Comparison = keyof typeof comparisonLabels
type TestResult = Record<Comparison, number | null> & { test_id: number }
const comparisonKeys = Object.keys(comparisonLabels) as Comparison[]
type Metric = 'hw_rate' | 'hw_cor'

function average(records: Rec[], metric: Metric) {
  const values = records.filter(r => hasHomeworkMeasurement(r, metric))
  return values.length ? Math.round(values.reduce((sum, r) => sum + r[metric], 0) / values.length) + '%' : '—'
}

function Trend({ records, metric, title }: { records: Rec[]; metric: Metric; title: string }) {
  const values = records.filter(r => hasHomeworkMeasurement(r, metric))
  const monthly = new Set(values.map(r => r.date)).size > 30
  const groups = new Map<string, { sum: number; count: number }>()
  for (const r of values) {
    const key = monthly ? r.date.slice(0, 7) : r.date
    const bucket = groups.get(key) ?? { sum: 0, count: 0 }
    bucket.sum += r[metric]
    bucket.count++
    groups.set(key, bucket)
  }
  const points = Array.from(groups, ([date, g]) => ({ date, value: Math.round(g.sum / g.count) })).reverse()
  // Split long series so labels and dots retain a readable physical size on A4.
  const panels = Array.from({ length: Math.ceil(points.length / 12) }, (_, i) => points.slice(i * 12, i * 12 + 12))
  if (!points.length) return <div><h3>{title}</h3><p>집계할 숙제 기록이 없습니다.</p></div>
  return <>{panels.map(panel => {
    const x = (i: number) => panel.length === 1 ? 341 : 55 + 573 * i / (panel.length - 1)
    const y = (v: number) => 134 - v * 1.05
    const color = metric === 'hw_rate' ? '#067361' : '#2465ac'
    const line = panel.map((p,i) => x(i)+','+y(p.value)).join(' ')
    return <figure key={panel[0].date}><figcaption><strong>{title}</strong><small>{monthly ? '월별 평균' : '날짜별 평균'} · {panel[0].date} ~ {panel.at(-1)?.date}</small></figcaption>
      <svg viewBox="0 0 662 162" role="img" aria-label={title}>
        <polygon points={x(0)+',134 '+line+' '+x(panel.length-1)+',134'} fill={color} fillOpacity=".11" />
        {[0,25,50,75,100].map(v => <g key={v}><line x1="44" x2="640" y1={y(v)} y2={y(v)} stroke="#ced4d0" strokeDasharray="3 3"/><text x="38" y={y(v)+4} textAnchor="end">{v}%</text></g>)}
        <polyline fill="none" stroke={color} strokeWidth="2.6" strokeLinejoin="round" points={line} />
        {panel.map((p,i) => <g key={p.date}><circle cx={x(i)} cy={y(p.value)} r="3.5" fill="white" stroke={color} strokeWidth="2"/><text x={x(i)} y={y(p.value)-8} textAnchor="middle" fontWeight="bold">{p.value}</text><text x={x(i)} y="154" textAnchor="middle">{monthly ? p.date.slice(2).replace('-', '.') : p.date.slice(5).replace('-', '.')}</text></g>)}
      </svg>
    </figure>
  })}</>
}

export default function StudentReportPrint({ studentId, name, school, records, disabled }: { studentId: number; name: string; school: string; records: Rec[]; disabled: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [range, setRange] = useState(false)
  const [from, setFrom] = useState(records[0]?.date ?? kstDateStr())
  const [to, setTo] = useState(kstDateStr())
  const [selected, setSelected] = useState<Item[]>(items)
  const [comparisons, setComparisons] = useState<Comparison[]>([])
  const [results, setResults] = useState<Map<number, TestResult>>(new Map())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [printing, setPrinting] = useState(false)
  const filtered = records.filter(r => !range || (r.date >= from && r.date <= to)).sort((a,b) => b.date.localeCompare(a.date) || b.id-a.id)
  const enabled = (key: Item) => selected.includes(key)
  const tests = printing ? filtered.filter(r => r.has_test).flatMap(r => (r.record_test_items ?? []).map(t => ({ ...t, date: r.date }))) : []
  const invalid = range && (!from || !to || from > to)
  const logo = useRef<HTMLImageElement>(null)
  async function printReport() {
    setError('')
    if (enabled('tests') && comparisons.length && filtered.some(r => r.has_test && r.record_test_items?.length)) {
      setBusy(true)
      try {
        const { data, error } = await supabase.rpc('student_report_test_comparisons', {
          p_student: studentId, p_from: range ? from : null, p_to: range ? to : null,
        })
        if (error) throw error
        setResults(new Map((data as TestResult[]).map(row => [row.test_id,row])))
      } catch {
        setError('시험 비교 성적을 불러오지 못했습니다. 다시 시도해 주세요.')
        return
      } finally {
        setBusy(false)
      }
    }
    if (!dialog.current?.open) return
    dialog.current.close()
    flushSync(() => setPrinting(true))
    await logo.current?.decode().catch(() => {})
    if (!logo.current?.isConnected) return
    window.addEventListener('afterprint', () => setPrinting(false), { once: true })
    window.print()
  }
  return <>
    <button type="button" className={styles.trigger} disabled={disabled || busy} onClick={() => {
      if (!range) { setFrom(records[0]?.date ?? kstDateStr()); setTo(records.at(-1)?.date ?? kstDateStr()) }
      setError('')
      dialog.current?.showModal()
    }}>인쇄</button>
    <dialog ref={dialog} className={styles.dialog + ' staff-dialog'} aria-label="학생 통계 인쇄">
      <header className="staff-dialog-head"><h2>학생 통계 인쇄</h2><button className="staff-close" type="button" onClick={() => dialog.current?.close()} aria-label="닫기">×</button></header>
      <div className={styles.settings}>
        <p><strong>{name}</strong> {school}</p>
        <fieldset disabled={busy}><legend>기간</legend>
          <div className={styles.choices}><label><input type="radio" checked={!range} onChange={() => setRange(false)} /> 전체</label><label><input type="radio" checked={range} onChange={() => setRange(true)} /> 기간 설정</label></div>
          {range && <div className={styles.dates}><label>시작일<input type="date" value={from} max={to} onChange={e => setFrom(e.target.value)} /></label><label>종료일<input type="date" value={to} min={from} onChange={e => setTo(e.target.value)} /></label></div>}
          {invalid && <p role="alert">시작일과 종료일을 순서대로 입력해 주세요.</p>}
        </fieldset>
        <fieldset disabled={busy}><legend>인쇄 항목</legend><div className={styles.options}>{items.map(key => <label key={key}><input type="checkbox" checked={enabled(key)} onChange={e => setSelected(prev => e.target.checked ? [...prev,key] : prev.filter(x => x !== key))} />{options[key]}</label>)}</div></fieldset>
        {enabled('tests') && <fieldset className={styles.testOptions} disabled={busy}><legend>시험 추가 항목</legend><div className={styles.choices}>
          {comparisonKeys.map(key => <label key={key}><input type="checkbox" checked={comparisons.includes(key)} onChange={e => setComparisons(prev => e.target.checked ? [...prev,key] : prev.filter(x => x !== key))} />{comparisonLabels[key]}</label>)}
        </div></fieldset>}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer className="staff-dialog-foot"><button onClick={() => dialog.current?.close()}>취소</button><button className={styles.primary} disabled={busy || invalid || !selected.length} onClick={printReport}>{busy ? '성적 조회 중…' : '인쇄'}</button></footer>
    </dialog>
    {printing && createPortal(<article className={styles.report} data-student-print="">
      <style>{'@page { size: A4 portrait; margin: 14mm; }'}</style>
      <header className={styles.masthead}>
        <div className={styles.brand}><Image ref={logo} src="/logo2.png" width={1197} height={209} unoptimized loading="eager" alt="티처스 수학학원" /><small>발행일 {kstDateStr()}</small></div>
        <h1>{name} <span>학생 학습 보고서</span></h1>
        <p>{[school, range ? from+' ~ '+to : '전체 기간', '수업기록 '+filtered.length+'건'].filter(Boolean).join('　·　')}</p>
      </header>
      <div className={styles.metrics}>
        {enabled('rate') && <div data-metric="rate">{options.rate}<b>{average(filtered,'hw_rate')}</b></div>}
        {enabled('accuracy') && <div data-metric="accuracy">{options.accuracy}<b>{average(filtered,'hw_cor')}</b></div>}
        {enabled('late') && <div data-metric="late">{options.late}<b>{filtered.filter(r => attendanceLabel(r) === '지각').length}회</b></div>}
      </div>
      {enabled('rateChart') && <Trend records={filtered} metric="hw_rate" title={options.rateChart} />}
      {enabled('accuracyChart') && <Trend records={filtered} metric="hw_cor" title={options.accuracyChart} />}
      {enabled('tests') && <section><h2>{options.tests}</h2>{tests.length ? <table><thead><tr><th>수업일</th><th>테스트명</th><th>정답 / 문항</th><th>점수</th>{comparisonKeys.filter(k => comparisons.includes(k)).map(k => <th key={k}>{comparisonLabels[k]}</th>)}</tr></thead><tbody>{tests.map((t,i) => <tr key={i}><td>{t.date}</td><td>{t.tests?.name || '테스트'}</td><td>{t.t_cor ?? '—'} / {t.t_total ?? '—'}</td><td>{t.t_score == null ? '—' : t.t_score+'점'}</td>{comparisonKeys.filter(k => comparisons.includes(k)).map(k => {
        const value = results.get(t.test_id)?.[k]
        return <td key={k}>{value == null ? '—' : value + (k === 'student_rank' ? '등' : '점')}</td>
      })}</tr>)}</tbody></table> : <p>기간 내 응시한 테스트가 없습니다.</p>}</section>}
      {enabled('lessons') && <section><h2>{options.lessons}</h2>{filtered.length ? <div className={styles.lessonGrid}>{filtered.map(r => <StudentLessonCard key={r.id} record={r} />)}</div> : <p>기간 내 수업기록이 없습니다.</p>}</section>}
    </article>, document.body)}
  </>
}
