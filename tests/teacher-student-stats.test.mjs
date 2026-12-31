import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('current membership grants published history across classes and revocation takes effect immediately', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS int LANGUAGE sql AS $$ SELECT 42 $$;
    CREATE TABLE teachers(user_id int, approved boolean, role text);
    CREATE TABLE class_staff_assignments(class_id int, teacher_user_id int);
    CREATE TABLE class_students(class_id int, student_id int);
    CREATE TABLE records(id int, student_id int, class_id int, is_draft boolean, date date,
      content text, homework text, hw_rate int, hw_cor int, attitude int, attendance_status text,
      late boolean, has_test boolean, feedback text);
    CREATE TABLE record_test_items(id int, record_id int, test_id int, t_total int, t_cor int, t_score int);
    CREATE TABLE tests(id int, name text);
    INSERT INTO teachers VALUES(42,true,'teacher');
    INSERT INTO class_staff_assignments VALUES(10,42);
    INSERT INTO class_students VALUES(10,1),(20,2);
    INSERT INTO records(id, student_id, class_id, is_draft, date) VALUES
      (1,1,20,false,'2025-01-01'),(2,1,10,false,'2026-01-01'),(3,1,10,true,'2026-02-01'),(4,2,20,false,'2025-01-01');
    INSERT INTO tests VALUES(8,'Previous class exam');
    INSERT INTO record_test_items VALUES(1,1,8,10,9,90);
  `)
  await db.exec(readFileSync(new URL('../supabase/teacher_student_stats_migration.sql', import.meta.url), 'utf8'))
  const history = async id => (await db.query('SELECT teacher_student_stats($1) AS records', [id])).rows[0].records
  await db.exec('SET ROLE authenticated')
  const records = await history(1)
  assert.deepEqual(records.map(r => r.id), [1,2])
  assert.equal(records[0].record_test_items[0].tests.name, 'Previous class exam')
  await assert.rejects(history(2), { code: '42501' })
  await db.exec("RESET ROLE; UPDATE teachers SET role='assistant'; SET ROLE authenticated")
  await assert.rejects(history(1), { code: '42501' })
  await db.exec("RESET ROLE; UPDATE teachers SET role='teacher'; DELETE FROM class_students WHERE student_id=1; SET ROLE authenticated")
  await assert.rejects(history(1), { code: '42501' })
})
