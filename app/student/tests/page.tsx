'use client'
import { preciseAttemptScore, formatScore } from '@/lib/auto-grading'
/* eslint-disable react-hooks/purity -- Clock reads only run in event/response handlers and timer callbacks, never during render. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '@/context/AuthContext'
import { ExamAnswers, ExamState, StudentExam, isAnswerCorrect, remainingSeconds, toggleChoice } from '@/lib/auto-grading'

function displayAnswer(value: string | number[] | undefined) {
  if (Array.isArray(value)) return value.length ? value.join(', ') : '미응답'
  return value?.trim() || '미응답'
}

export default function StudentTestsPage() {
  const { student } = useAuth()
  const studentId = student?.studentId
  const [tests, setTests] = useState<StudentExam[]>([])
  const [active, setActive] = useState<ExamState | null>(null)
  const [answers, setAnswers] = useState<ExamAnswers>({})
  const [seconds, setSeconds] = useState(180)
  const [needsPin, setNeedsPin] = useState(false)
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [pendingSaves, setPendingSaves] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [reviewFilter, setReviewFilter] = useState<'all' | 'wrong'>('all')
  const activeRef = useRef<ExamState | null>(null)
  const answersRef = useRef<ExamAnswers>({})
  const revision = useRef(0)
  const deadline = useRef(0)
  const queue = useRef<Promise<void>>(Promise.resolve())
  const submittingRef = useRef(false)
  const retryAt = useRef(0)
  const submitHandler = useRef<(automatic: boolean) => void>(() => {})
  const retrySaveHandler = useRef<() => void>(() => {})
  const pendingCount = useRef(0)
  const saveFailed = useRef(false)
  const retryWrite = useRef<{ answers: ExamAnswers; revision: number } | null>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])

  const request = useCallback(async (action: string, extra: Record<string, unknown> = {}) => {
    const started = performance.now()
    const res = await fetch('/api/student-tests', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, studentId, ...extra }),
    })
    const data = await res.json()
    if (res.status === 401) setNeedsPin(true)
    if (!res.ok) throw Object.assign(new Error(data.error || '요청에 실패했습니다.'), { status: res.status })
    return { data, elapsed: performance.now() - started }
  }, [studentId])

  const load = useCallback(async () => {
    if (!studentId) return
    try {
      const res = await fetch(`/api/student-tests?studentId=${studentId}`, { cache: 'no-store' })
      const data = await res.json()
      if (res.status === 401) { setNeedsPin(true); return }
      if (!res.ok) throw new Error(data.error || '시험 목록을 불러오지 못했습니다.')
      setTests(data.tests); setError(''); setNeedsPin(false)
    } catch (e) { setError(e instanceof Error ? e.message : '연결을 확인해 주세요.') }
    finally { setBusy(false) }
  }, [studentId])
  // eslint-disable-next-line react-hooks/set-state-in-effect -- Initial remote data load; state updates follow the awaited response.
  useEffect(() => { void load() }, [load])

  function applyState(data: ExamState, elapsed: number, restoreAnswers = false) {
    if (!mounted.current) return
    activeRef.current = data
    revision.current = data.attempt.revision
    deadline.current = performance.now() + Math.max(0, Date.parse(data.attempt.deadline_at) - Date.parse(data.server_now) - elapsed)
    setActive(data)
    setSeconds(remainingSeconds(deadline.current, performance.now()))
    if (restoreAnswers || data.attempt.submitted_at) {
      answersRef.current = data.attempt.answers; setAnswers(data.attempt.answers)
      retryWrite.current = null; saveFailed.current = false; retryAt.current = 0
    }
  }
  async function verify() {
    setBusy(true); setError('')
    try {
      await request('verify', { pin })
      setPin(''); setNeedsPin(false)
      await load()
    } catch (e) { setError(e instanceof Error ? e.message : 'PIN 확인 실패') }
    finally { setBusy(false) }
  }
  async function open(test: StudentExam) {
    if (!test.attempt && !window.confirm('답안 입력을 시작하면 3분 후 자동 제출됩니다. 시험당 한 번만 응시할 수 있습니다. 시작할까요?')) return
    setBusy(true); setError('')
    setReviewFilter('all')
    try {
      const { data, elapsed } = await request(test.attempt ? 'status' : 'start', { testId: test.id })
      applyState(data, elapsed, true)
    } catch (e) { setError(e instanceof Error ? e.message : '시험을 열지 못했습니다.') }
    finally { setBusy(false) }
  }

  // 답안 저장과 제출을 직렬화해 느린 요청이 최신 답안을 덮어쓰지 못하게 한다.
  function enqueue(action: 'save' | 'submit', snapshot: ExamAnswers) {
    const exam = activeRef.current
    if (!exam || exam.attempt.submitted_at) return Promise.resolve()
    pendingCount.current++
    setPendingSaves(n => n + 1)
    const task = queue.current.then(async () => {
      if (activeRef.current?.attempt.id !== exam.attempt.id || activeRef.current.attempt.submitted_at) return
      // 응답을 받지 못한 저장은 동일한 revision/답안으로 먼저 재전송한다.
      // 서버가 이미 저장했더라도 같은 요청은 중복 반영되지 않는다.
      if (retryWrite.current) {
        const { data, elapsed } = await request('save', { testId: exam.attempt.test_id, ...retryWrite.current })
        retryWrite.current = null
        applyState(data, elapsed)
        if (data.attempt.submitted_at) return
      }
      // 오래된 저장 요청은 최신 입력으로 합친다.
      const latest = action === 'save' ? answersRef.current : snapshot
      const write = { answers: latest, revision: revision.current + 1 }
      try {
        const { data, elapsed } = await request(action, { testId: exam.attempt.test_id, ...write })
        applyState(data, elapsed)
      } catch (e) {
        // 서버에서 거절한 요청은 재시도하지 않는다. 네트워크/서버 장애만 복구한다.
        const status = (e as { status?: number }).status
        if (!status || status >= 500) retryWrite.current = write
        throw e
      }
      saveFailed.current = false
      setError('')
    })
    queue.current = task.catch(e => {
      const status = (e as { status?: number }).status
      if (status && status < 500) retryWrite.current = null
      saveFailed.current = !!retryWrite.current
      retryAt.current = performance.now() + 3000
      if (mounted.current) setError(e instanceof Error ? e.message : '답안 저장에 실패했습니다. 연결을 확인하세요.')
    }).finally(() => { pendingCount.current--; if (mounted.current) setPendingSaves(n => n - 1) })
    return task
  }
  function changeAnswer(number: number, value: string | number[]) {
    if (submittingRef.current || !activeRef.current || activeRef.current.attempt.submitted_at || performance.now() >= deadline.current) return
    const next = { ...answersRef.current, [number]: value }
    answersRef.current = next; setAnswers(next)
    void enqueue('save', next).catch(() => {})
  }
  async function submit(automatic: boolean) {
    if (submittingRef.current || !activeRef.current || activeRef.current.attempt.submitted_at) return
    if (!automatic && !window.confirm('답안을 제출할까요? 제출 후에는 수정할 수 없습니다.')) return
    submittingRef.current = true; setSubmitting(true)
    try { await enqueue('submit', answersRef.current) }
    catch { retryAt.current = performance.now() + 3000 }
    finally { submittingRef.current = false; if (mounted.current) setSubmitting(false) }
  }
  useEffect(() => { submitHandler.current = automatic => { void submit(automatic) } })
  useEffect(() => {
    retrySaveHandler.current = () => {
      if (saveFailed.current && pendingCount.current === 0 && performance.now() >= retryAt.current) void enqueue('save', answersRef.current).catch(() => {})
    }
  })
  useEffect(() => {
    if (!active || active.attempt.submitted_at) return
    const tick = () => {
      const left = remainingSeconds(deadline.current, performance.now())
      setSeconds(left)
      if (left === 0 && performance.now() >= retryAt.current) submitHandler.current(true)
      else if (left > 0) retrySaveHandler.current()
    }
    const timer = setInterval(tick, 200)
    const resume = () => {
      tick()
      if (document.visibilityState === 'visible' && remainingSeconds(deadline.current, performance.now()) > 0 && !submittingRef.current) {
        void enqueue('save', answersRef.current).catch(() => {})
      }
    }
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('online', resume)
    const beforeUnload = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', beforeUnload)
    return () => {
      clearInterval(timer); document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('online', resume); window.removeEventListener('beforeunload', beforeUnload)
    }
  }, [active?.attempt.id, active?.attempt.submitted_at]) // eslint-disable-line react-hooks/exhaustive-deps

  const finished = !!active?.attempt.submitted_at
  const answeredCount = active ? active.questions.filter(q => {
    const v = answers[q.number]
    return Array.isArray(v) ? v.length > 0 : typeof v === 'string' && v.trim().length > 0
  }).length : 0
  const reviewRows = active?.review ? active.questions.flatMap(q => {
    const review = active.review?.find(row => row.number === q.number)
    if (!review) return []
    const mine = active.attempt.answers[q.number]
    return [{ question: q, review, mine, correct: isAnswerCorrect({ ...q, correctAnswer: review.correct_answer, awardAll: review.award_all }, mine) }]
  }) : []
  const wrongCount = reviewRows.filter(row => !row.correct).length

  return <div className="student-exams">
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;600;700;800&display=swap');
      .student-exams{max-width:640px;margin:0 auto;padding:20px 16px 110px;color:var(--ui-text)}
      .student-exams h1{font-size:19px;font-weight:800;margin:0 0 14px}
      .student-exams p{font-size:13px;line-height:1.6}
      .student-exams button{border:1.5px solid var(--ui-border);border-radius:10px;padding:10px 16px;font:inherit;font-size:13px;font-weight:600;background:#fff;color:var(--ui-primary);cursor:pointer;transition:all .15s}
      .student-exams button:disabled{opacity:.5;cursor:default}
      .student-exams .exam-primary,.student-exams button[aria-pressed=true]{background:var(--ui-primary);color:var(--ui-primary-text);border-color:var(--ui-primary)}
      .student-exams input{border:1.5px solid var(--ui-border);border-radius:10px;padding:13px;font:inherit;font-size:16px;width:100%;box-sizing:border-box}
      .student-exams input:focus{outline:none;border-color:var(--ui-primary)}
      .student-exams .exam-card{background:var(--student-card-bg, #fff);border:1px solid var(--ui-border);border-radius:14px;padding:18px;margin:12px 0;box-shadow:0 1px 3px rgba(13,27,54,.05)}
      .student-exams .exam-row{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
      .student-exams .exam-list-card{display:flex;align-items:center;justify-content:space-between;gap:12px;background:var(--student-card-bg, #fff);border:1px solid var(--ui-border);border-radius:14px;padding:16px 18px;margin:12px 0;box-shadow:0 1px 3px rgba(13,27,54,.05)}
      .student-exams .exam-badge{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:700;padding:3px 9px;border-radius:20px;margin-top:6px}
      .student-exams .exam-clock{position:sticky;top:8px;z-index:10;background:linear-gradient(135deg,var(--chrome-bg),var(--chrome-bg-2));color:#fff;padding:14px 16px;border-radius:14px;display:flex;justify-content:space-between;align-items:center;gap:10px;box-shadow:0 6px 18px rgba(13,42,94,.25)}
      .student-exams .exam-clock strong{font-variant-numeric:tabular-nums;font-size:26px;letter-spacing:.5px}
      .student-exams .exam-clock span{font-size:11.5px;opacity:.75}
      .student-exams .exam-clock .exam-primary{background:var(--ui-accent);border-color:var(--ui-accent);color:#fff;font-weight:700}
      .student-exams .exam-progress{height:6px;background:var(--ui-border);border-radius:99px;overflow:hidden;margin:12px 0 4px}
      .student-exams .exam-progress-fill{height:100%;background:var(--ui-accent);border-radius:99px;transition:width .2s}
      .student-exams .exam-status-line{font-size:12.5px;color:var(--ui-text-2);display:flex;align-items:center;gap:6px;margin:6px 0 14px}
      .student-exams .exam-answers{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:clamp(4px,2vw,10px);margin-top:12px;max-width:290px}
      .student-exams .exam-choice{width:100%;max-width:50px;height:auto;aspect-ratio:1;min-width:0;border-radius:50%;font-size:19px;font-weight:700;padding:0;flex-shrink:0;display:flex;align-items:center;justify-content:center}
      .student-exams .exam-choice[aria-pressed=true]{box-shadow:0 0 0 3px var(--ui-focus-ring)}
      .student-exams .exam-error{background:var(--ui-danger-bg);color:var(--ui-danger);padding:12px 14px;border-radius:10px;font-size:13px}
      .student-exams .exam-result{text-align:center;padding:30px 20px}
      .student-exams .exam-result-score{font-size:52px;font-weight:800;color:var(--ui-primary);margin:4px 0}
      .student-exams .exam-result-badge{display:inline-block;background:var(--ui-success-bg);color:var(--ui-success);font-size:13px;font-weight:700;padding:5px 14px;border-radius:20px;margin-bottom:10px}
      .student-exams .exam-review{text-align:left;margin-top:24px}
      .student-exams .exam-review-controls{display:flex;gap:7px;margin:12px 0}
      .student-exams .exam-review-controls button{padding:6px 12px}
      .student-exams .exam-review-table{width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0;border:1px solid var(--ui-border);border-radius:10px;overflow:hidden;font-size:12px;line-height:1.5}
      .student-exams .exam-review-table th,.student-exams .exam-review-table td{padding:10px 7px;border-bottom:1px solid var(--ui-border);text-align:left;vertical-align:top;overflow-wrap:anywhere;white-space:pre-wrap}
      .student-exams .exam-review-table th{background:var(--ui-surface-2,#f6f8f6);font-weight:700}
      .student-exams .exam-review-table tbody tr:last-child td{border-bottom:0}
      .student-exams .exam-review-table tbody tr[data-correct=false]{background:var(--ui-danger-bg)}
      .student-exams .exam-review-table .exam-review-result{font-weight:700}
      .student-exams .exam-review-table tr[data-correct=true] .exam-review-result{color:var(--ui-success)}
      .student-exams .exam-review-table tr[data-correct=false] .exam-review-result{color:var(--ui-danger)}
      @media(max-width:420px){.student-exams .exam-review-table{font-size:11px}.student-exams .exam-review-table th,.student-exams .exam-review-table td{padding:9px 4px}}
    `}</style>
    <h1>{active ? active.name : '시험 답안 입력'}</h1>
    {error && <p className="exam-error" role="alert">{error}</p>}
    {needsPin ? <section className="exam-card">
      <p style={{ marginTop: 0 }}>시험 답안을 안전하게 제출하기 위해 학생 계정의 PIN을 한 번 확인해 주세요.</p>
      <label style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--ui-text-2)' }}>학생 PIN
        <input type="password" inputMode="numeric" maxLength={4} autoComplete="off" style={{ marginTop: 6, letterSpacing: 6, textAlign: 'center', fontSize: 20 }} value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} />
      </label>
      <button className="exam-primary" disabled={busy || pin.length !== 4} onClick={verify} style={{ marginTop: 14, width: '100%' }}>PIN 확인</button>
    </section> : !active ? <>
      <div className="exam-row"><p style={{ margin: 0 }}>선생님이 답안 입력을 연 회차에 응시할 수 있습니다. 시작 후 3분이 지나면 자동 제출됩니다.</p><button disabled={busy} onClick={load}>새로고침</button></div>
      {busy && <p>불러오는 중...</p>}
      {!busy && !tests.length && !error && <section className="exam-card" style={{ textAlign: 'center', color: 'var(--ui-text-3)' }}>배정된 시험이 없습니다.</section>}
      {tests.map(test => {
        if (test.kind === 'manual') return <div className="exam-list-card" key={test.id}>
          <div>
            <strong style={{ fontSize: 14.5 }}>{test.name}</strong>
            <p style={{ margin: '3px 0 0', color: 'var(--ui-text-2)', fontSize: 12.5 }}>{test.record_date ?? test.date} · {test.manual_total ?? test.total}문항</p>
            <span className="exam-badge" style={{ background: 'var(--ui-success-bg)', color: 'var(--ui-success)' }}>수업기록 성적 · 정답 {test.manual_correct ?? 0}/{test.manual_total ?? test.total}개</span>
          </div>
          <strong style={{ fontSize: 20, color: 'var(--ui-primary)', whiteSpace: 'nowrap' }}>{test.manual_score ?? 0}점</strong>
        </div>
        const done = test.attempt?.submitted_at
        const started = !!test.attempt && !done
        return <div className="exam-list-card" key={test.id}>
          <div>
            <strong style={{ fontSize: 14.5 }}>{test.name}</strong>
            <p style={{ margin: '3px 0 0', color: 'var(--ui-text-2)', fontSize: 12.5 }}>{test.batch_name} · {test.date} · {test.total}문항</p>
            <span className="exam-badge" style={done ? { background: 'var(--ui-success-bg)', color: 'var(--ui-success)' } : started ? { background: 'var(--ui-warning-bg)', color: 'var(--ui-warning)' } : { background: 'var(--ui-bg)', color: 'var(--ui-text-3)' }}>
              {done ? `제출 완료 · ${formatScore(preciseAttemptScore(test.attempt!))}점` : started ? '응시 시작됨' : test.answer_entry_open ? '답안 입력 가능' : '답안 입력 대기'}
            </span>
          </div>
          <button className="exam-primary" disabled={busy || (!test.answer_entry_open && !test.attempt)} onClick={() => open(test)}>{done ? '결과 보기' : started ? '이어서 입력' : test.answer_entry_open ? '답안 입력' : '입력 대기'}</button>
        </div>
      })}
    </> : finished ? <section className="exam-card exam-result">
      <span className="exam-result-badge">제출 완료</span>
      <p className="exam-result-score">{formatScore(preciseAttemptScore(active.attempt))}점</p>
      <p style={{ color: 'var(--ui-text-2)' }}>정답 {active.attempt.cor}/{active.questions.length}개 · 획득 배점 {active.attempt.earned_points}/{active.attempt.total_points}점</p>
      <p style={{ color: 'var(--ui-text-3)', fontSize: 12 }}>점수는 100점 만점으로 환산되어 저장되었습니다.</p>
      {active.review_error && <p className="exam-error" role="alert">{active.review_error}</p>}
      {active.review && <div className="exam-review">
        <h2 style={{ fontSize: 16, margin: '0 0 8px' }}>정오표</h2>
        <p style={{ color: 'var(--ui-text-3)', margin: 0 }}>문항별 정답률은 현재까지 제출한 학생 기준이며, 이후 제출에 따라 달라집니다.</p>
        <div className="exam-review-controls">
          <button type="button" aria-pressed={reviewFilter === 'all'} onClick={() => setReviewFilter('all')}>전체 {reviewRows.length}</button>
          <button type="button" aria-pressed={reviewFilter === 'wrong'} onClick={() => setReviewFilter('wrong')}>오답만 {wrongCount}</button>
        </div>
        {reviewFilter === 'wrong' && wrongCount === 0 ? <p>오답이 없습니다.</p> :
          <table className="exam-review-table">
            <colgroup><col style={{ width: '15%' }} /><col style={{ width: '23%' }} /><col style={{ width: '23%' }} /><col style={{ width: '21%' }} /><col style={{ width: '18%' }} /></colgroup>
            <thead><tr><th scope="col">문제 번호</th><th scope="col">정답</th><th scope="col">내가 쓴 답</th><th scope="col">정답 여부</th><th scope="col">정답률</th></tr></thead>
            <tbody>
              {reviewRows.filter(row => reviewFilter === 'all' || !row.correct).map(({ question, review, mine, correct }) =>
                <tr data-correct={correct} key={question.number}>
                  <td>{question.number}번</td>
                  <td>{review.award_all ? '모두 정답 처리' : displayAnswer(review.correct_answer)}</td>
                  <td>{displayAnswer(mine)}</td>
                  <td className="exam-review-result">{correct ? '정답' : '오답'}</td>
                  <td>{review.correct_rate}%</td>
                </tr>
              )}
            </tbody>
          </table>}
      </div>}
      <button className="exam-primary" style={{ marginTop: 10 }} onClick={() => { setActive(null); activeRef.current = null; void load() }}>시험 목록으로</button>
    </section> : <>
      <div className="exam-clock">
        <div><span>남은 시간</span><br /><strong style={{ color: seconds <= 20 ? '#F5B7B1' : 'var(--student-card-bg, #fff)' }}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</strong></div>
        <button className="exam-primary" disabled={submitting || seconds === 0} onClick={() => submit(false)}>{submitting ? '제출 중...' : '제출'}</button>
      </div>
      <div className="exam-progress"><div className="exam-progress-fill" style={{ width: `${active.questions.length ? Math.round(answeredCount / active.questions.length * 100) : 0}%` }} /></div>
      <p className="exam-status-line" role="status">
        <span>{answeredCount}/{active.questions.length}문항 입력됨</span>
        <span aria-hidden style={{ color: 'var(--ui-border)' }}>·</span>
        <span>{seconds === 0 ? '입력이 마감되었습니다. 저장된 답안을 제출하고 있습니다.' : error ? '저장 상태를 확인해 주세요.' : pendingSaves > 0 ? '저장 중...' : '저장됨'}</span>
      </p>
      {active.questions.map(q => <section className="exam-card" key={q.number}>
        <div className="exam-row">
          <strong style={{ fontSize: 14.5 }}>{q.number}번</strong>
          <span style={{ fontSize: 11.5, color: 'var(--ui-text-2)', fontWeight: 600 }}>{q.points}점 · {q.kind === 'text' ? '주관식' : q.multiple ? '객관식 · 복수 선택' : '객관식'}</span>
        </div>
        {q.kind === 'choice' ? <div className="exam-answers">{[1, 2, 3, 4, 5].map(choice => {
          const value = Array.isArray(answers[q.number]) ? answers[q.number] as number[] : []
          return <button className="exam-choice" key={choice} disabled={seconds === 0 || submitting} aria-label={`${q.number}번 답안 ${choice}`} aria-pressed={value.includes(choice)} onClick={() => changeAnswer(q.number, toggleChoice(value, choice, q.multiple))}>{choice}</button>
        })}</div> : <input style={{ marginTop: 12 }} aria-label={`${q.number}번 주관식 답안`} maxLength={500} autoComplete="off" disabled={seconds === 0 || submitting} value={typeof answers[q.number] === 'string' ? answers[q.number] as string : ''} onChange={e => changeAnswer(q.number, e.target.value)} placeholder="답안을 입력하세요" />}
      </section>)}
      <button disabled={submitting || seconds === 0} className="exam-primary" style={{ width: '100%', padding: 14, fontSize: 14.5 }} onClick={() => submit(false)}>답안 제출</button>
    </>}
  </div>
}
