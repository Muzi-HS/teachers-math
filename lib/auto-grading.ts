export type ExamQuestionDraft = { points: number | null; choices: number[]; text: string }
export type ExamQuestion = { number: number; points: number; kind: 'choice' | 'text'; multiple: boolean }
export type ExamAnswers = Record<string, string | number[]>
export type ExamAttempt = {
  id: number; test_id: number; student_id: number; started_at: string; deadline_at: string
  submitted_at: string | null; answers: ExamAnswers; revision: number
  cor: number | null; score: number | null; earned_points: number | null; total_points: number | null
}
export type ExamReviewQuestion = { number: number; correct_answer: number[] | string; award_all?: boolean; correct_count: number; submitted_count: number; correct_rate: number }
export type ExamState = { server_now: string; name: string; attempt: ExamAttempt; questions: ExamQuestion[]; review?: ExamReviewQuestion[]; review_error?: string }
export type StudentExam = {
  id: number; name: string; date: string; total: number
  kind: 'auto' | 'manual'; answer_entry_open?: boolean; batch_name?: string
  attempt?: ExamAttempt | null; manual_score?: number; manual_correct?: number
  manual_total?: number; record_date?: string
}
export function toggleChoice(current: number[], value: number, multiple = true) {
  return current.includes(value) ? current.filter(x => x !== value) : (multiple ? [...current, value].sort((a,b) => a-b) : [value])
}
export function remainingSeconds(deadline: number, now: number) {
  return Math.max(0, Math.ceil((deadline - now) / 1000))
}

export type GradedQuestion = { number: number; points: number; kind: 'choice' | 'text'; correctAnswer: number[] | string; awardAll?: boolean }
// finalize_test_attempt()의 채점 로직과 동일한 기준(정확한 조합 일치 / 공백 제외 완전 일치)을 클라이언트에서 재현한다.
export function isAnswerCorrect(q: GradedQuestion, submitted: string | number[] | undefined) {
  if (q.awardAll) return true
  if (q.kind === 'choice') {
    if (!Array.isArray(submitted) || !Array.isArray(q.correctAnswer)) return false
    const a = [...new Set(submitted)].sort((x, y) => x - y)
    const b = [...q.correctAnswer].sort((x, y) => x - y)
    return a.length === b.length && a.every((v, i) => v === b[i])
  }
  if (typeof submitted !== 'string' || typeof q.correctAnswer !== 'string') return false
  return submitted.trim() === q.correctAnswer
}

// Recover decimal precision for legacy integer grades while preserving score adjustments.
export function preciseAttemptScore(attempt: Pick<ExamAttempt, 'score' | 'earned_points' | 'total_points'>): number {
  const { score, earned_points: earned, total_points: total } = attempt
  if (earned != null && total != null && total > 0) {
    const raw = earned / total * 100
    if (score == null || score === Math.round(raw)) return roundScore(raw)
  }
  return roundScore(score ?? 0)
}

export function roundScore(score: number): number {
  return Math.round((score + Number.EPSILON) * 10) / 10
}

export function formatScore(score: number): string {
  return roundScore(score).toFixed(1)
}
