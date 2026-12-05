import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('result deletion checks permissions and removes only the selected student and test', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon;
    CREATE TABLE tests (id bigint PRIMARY KEY);
    CREATE TABLE test_attempts (id bigint PRIMARY KEY, test_id bigint, student_id bigint);
    CREATE TABLE test_scores (test_id bigint, student_id bigint, score integer);
    CREATE TABLE records (id bigint PRIMARY KEY, student_id bigint);
    CREATE TABLE record_test_items (record_id bigint, test_id bigint);
    CREATE FUNCTION is_exam_staff() RETURNS boolean LANGUAGE sql AS $$
      SELECT current_setting('test.staff', true) = 'yes'
    $$;
    INSERT INTO tests VALUES (1),(2);
    INSERT INTO records VALUES (10,1),(11,1),(20,2);
    INSERT INTO test_attempts VALUES (1,1,1),(2,1,2),(3,2,1);
    INSERT INTO test_scores VALUES (1,1,0),(1,2,90),(2,1,80);
    INSERT INTO record_test_items VALUES (10,1),(11,1),(20,1),(10,2);
  `)
  const sql = readFileSync(new URL('../supabase/test_result_delete_migration.sql', import.meta.url), 'utf8')
  await db.exec(sql)
  await db.exec(sql)
  await db.exec("SET test.staff = 'no'; SET ROLE authenticated")
  await assert.rejects(db.query('SELECT delete_test_result(1,1)'), /권한/)
  await db.exec("RESET ROLE; SET test.staff = 'yes'; SET ROLE authenticated")
  await db.query('SELECT delete_test_result(1,1)')
  await db.exec('RESET ROLE')
  assert.deepEqual((await db.query('SELECT id FROM test_attempts ORDER BY id')).rows, [{ id: 2 }, { id: 3 }])
  assert.deepEqual((await db.query('SELECT score FROM test_scores ORDER BY score')).rows, [{ score: 80 }, { score: 90 }])
  assert.equal((await db.query('SELECT count(*)::int AS n FROM record_test_items')).rows[0].n, 2)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM records')).rows[0].n, 3)
  await db.exec('SET ROLE anon')
  await assert.rejects(db.query('SELECT delete_test_result(1,2)'), /permission denied/)
})
