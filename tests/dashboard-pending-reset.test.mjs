import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('reset clears pending rows without releasing records and new records reappear', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE FUNCTION is_teacher_or_admin() RETURNS boolean LANGUAGE sql AS
      $$ SELECT COALESCE(current_setting('test.allowed',true),'false')::boolean $$;
    CREATE TABLE classes(id bigint PRIMARY KEY, active boolean DEFAULT true);
    CREATE TABLE records(id bigint PRIMARY KEY, student_id bigint, class_id bigint REFERENCES classes(id) ON DELETE SET NULL, date date,
      is_draft boolean DEFAULT false, released_to_parent boolean DEFAULT false);
    CREATE TABLE class_students(student_id bigint, class_id bigint);
    GRANT SELECT ON classes, records, class_students TO authenticated;
    INSERT INTO classes(id) VALUES(1),(2);
    INSERT INTO class_students VALUES(10,1);
    INSERT INTO records(id,student_id,class_id,date) VALUES
      (1,10,1,'2026-11-01'), (2,10,NULL,'2026-11-02'), (3,20,NULL,'2026-11-03');
  `)
  await db.exec(readFileSync(new URL('../supabase/class_bulk_sends_migration.sql', import.meta.url), 'utf8'))
  const migration = readFileSync(new URL('../supabase/dashboard_pending_reset_migration.sql', import.meta.url), 'utf8')
  await db.exec(migration)
  await db.exec(migration)
  const releaseMigration = readFileSync(new URL('../supabase/record_release_status_migration.sql', import.meta.url), 'utf8')
  await db.exec(releaseMigration)
  await db.exec(releaseMigration)
  await db.exec('SET ROLE authenticated')
  await assert.rejects(db.query('SELECT reset_dashboard_pending_sends()'), /Only teachers/)
  await db.exec("SELECT set_config('test.allowed','true',false)")
  const pending = async () => (await db.query('SELECT * FROM dashboard_pending_class_sends')).rows
  assert.equal((await pending()).length, 3)
  await db.query('SELECT reset_dashboard_pending_sends()')
  assert.equal((await pending()).length, 0)
  assert.equal((await db.query('SELECT * FROM class_bulk_sends')).rows.length, 0)
  assert.equal((await db.query('SELECT * FROM records WHERE released_to_parent')).rows.length, 0)
  await db.exec('RESET ROLE')
  await db.exec(`INSERT INTO records(id,student_id,class_id,date) VALUES(4,10,1,'2026-11-01');`)
  await db.exec('SET ROLE authenticated')
  assert.equal((await pending()).length, 1)
  await db.query('SELECT reset_dashboard_pending_sends()')
  assert.equal((await pending()).length, 0)
  await db.exec('RESET ROLE')
  await db.exec(`
    INSERT INTO records(id,student_id,class_id,date) VALUES
      (5,10,1,'2026-11-04'), (6,11,1,'2026-11-04'), (7,10,NULL,'2026-11-04');
    UPDATE records SET released_to_parent=true WHERE id=5;
  `)
  const pendingClasses = async () => (await pending()).map(r => [r.class_id, r.record_count])
  assert.deepEqual((await pendingClasses()).sort(), [[null,1],[1,1]].sort())
  await db.exec("UPDATE records SET released_to_parent=true WHERE id=6")
  assert.deepEqual(await pendingClasses(), [[null,1]])
  const release = async () => (await db.query("SELECT release_class_records('2026-11-04',1) AS ids")).rows[0].ids
  await db.exec("INSERT INTO records(id,student_id,class_id,date) VALUES(8,10,1,'2026-11-04')")
  assert.deepEqual(await release(), [8])
  assert.deepEqual(await release(), [])
  await db.exec("INSERT INTO records(id,student_id,class_id,date) VALUES(9,10,1,'2026-11-04')")
  await db.exec("UPDATE classes SET active=false WHERE id=1")
  assert.deepEqual(await pendingClasses(), [[null,1]])
  await db.exec("SELECT reset_dashboard_pending_sends()")
  await db.exec("UPDATE classes SET active=true WHERE id=1")
  assert.deepEqual(await pendingClasses(), [[1,1]])
  assert.deepEqual(await release(), [9])
  await assert.rejects(db.exec("DELETE FROM classes WHERE id=1"), error => ['23503','23001'].includes(error.code))
  await db.exec("DELETE FROM classes WHERE id=2")
  assert.equal((await db.query('SELECT class_id FROM records WHERE id=9')).rows[0].class_id, 1)
  await db.exec('SET ROLE anon')
  await assert.rejects(db.query('SELECT reset_dashboard_pending_sends()'), /permission denied/)
})
