import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('class check-ins, automatic absence and attendance-only corrections', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE classes(id bigint PRIMARY KEY, days text, time text, active boolean, name text DEFAULT '반');
    CREATE TABLE students(id bigint PRIMARY KEY);
    INSERT INTO students VALUES (10),(11),(12);
    CREATE FUNCTION staff_can_access_record(bigint,bigint) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
    CREATE FUNCTION staff_can_create_record(bigint,bigint) RETURNS boolean LANGUAGE sql AS $$SELECT true$$;
    CREATE TABLE class_students(class_id bigint, student_id bigint);
    CREATE TABLE student_checkins(id bigserial PRIMARY KEY, student_id bigint, date date, class_id bigint, late boolean,
      CONSTRAINT student_checkins_student_date_key UNIQUE(student_id,date));
    CREATE TABLE records(id bigserial PRIMARY KEY, student_id bigint, class_id bigint, date date, late boolean,
      attendance_status text, is_draft boolean, released_to_parent boolean, edited_at timestamptz,
      content text, homework text, feedback text, hw_rate int, hw_cor int, attitude int, has_test boolean);
    INSERT INTO classes(id,days,time,active) VALUES (1,'목','16:00 ~ 19:00',true),(2,'목','19:00 ~ 20:30',true),(3,'금','12:00 ~ 14:00',true);
    INSERT INTO class_students VALUES (1,10),(1,11),(2,10),(2,11),(3,10);
    INSERT INTO student_checkins(student_id,date,class_id,late) VALUES (10,'2026-12-24',1,false);
  `)
  const migration = readFileSync(new URL('../supabase/class_checkin_migration.sql', import.meta.url), 'utf8')
  // Freeze database time independently for each simulated tap.
  const sql = migration.replaceAll('now()', "current_setting('test.clock')::timestamptz")
  await db.exec(sql)
  await db.exec(sql)
  const clock = time => db.query("SELECT set_config('test.clock',$1,false)", [`2026-12-31T${time}:00+09:00`])
  const tap = async id => (await db.query('SELECT already,late FROM register_lesson_checkin($1)', [id])).rows[0]
  const roll = async id => (await db.query("SELECT status FROM lesson_roll($1,'2026-12-31') WHERE student_id=10", [id])).rows[0].status
  await clock('15:55')
  assert.equal(await roll(1), 'pending')
  assert.deepEqual(await tap(10), { already:false, late:false })
  assert.deepEqual(await tap(10), { already:true, late:false })
  assert.equal(await roll(1), 'on_time')
  assert.equal(await roll(2), 'pending')
  await db.exec("INSERT INTO class_students VALUES(1,12),(2,12)")
  await tap(12)
  await clock('18:55')
  assert.equal((await db.query('SELECT next_id::int FROM register_lesson_checkin(12)')).rows[0].next_id,2)
  assert.equal((await db.query('SELECT late FROM register_lesson_checkin(12,2)')).rows[0].late,false)
  await assert.rejects(db.query('SELECT * FROM register_lesson_checkin(12,3)'))
  await clock('19:00')
  assert.deepEqual(await tap(11), { already:false, late:false })
  assert.equal((await db.query('SELECT class_id::int FROM student_checkins WHERE student_id=11')).rows[0].class_id, 2)
  await clock('19:05')
  assert.deepEqual(await tap(10), { already:false, late:true })
  await clock('20:31')
  assert.equal(await roll(2), 'late')
  assert.equal(await roll(3), 'pending')
  assert.equal((await db.query("SELECT status FROM lesson_roll(1,'2026-12-31') WHERE student_id=11")).rows[0].status,'absence')
  const save = (status, manual = true) => db.query("SELECT * FROM save_lesson_attendance(2,'2026-12-31',$1::jsonb)",
    [JSON.stringify([{ student_id:10, status, manual }])])
  await db.query("SELECT * FROM save_lesson_attendance(2,'2026-12-31',$1::jsonb)",
    [JSON.stringify([{ student_id:10, status:'late', manual:false }])])
  assert.equal(await roll(2), 'late')
  await save('early_leave')
  await save('absence', false)
  assert.equal(await roll(2),'early_leave')
  assert.equal((await db.query('SELECT * FROM records')).rows.length,0)
  await db.exec("INSERT INTO records(student_id,class_id,date,is_draft,content,homework,feedback,has_test,attendance_status) VALUES(10,2,'2026-12-31',false,'진도','숙제','피드백',true,'early_leave')")
  await save('on_time')
  assert.deepEqual((await db.query('SELECT attendance_status,content,homework,feedback,has_test FROM records')).rows,
    [{ attendance_status:'on_time', content:'진도', homework:'숙제', feedback:'피드백', has_test:true }])
  assert.equal((await db.query("SELECT has_function_privilege('authenticated','register_lesson_checkin(bigint,bigint)','EXECUTE') AS allowed")).rows[0].allowed,false)
})
