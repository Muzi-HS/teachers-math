import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'

test('teacher dashboard and push recipients follow the record class, including shared students', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  const id = n => '00000000-0000-4000-8000-'+String(n).padStart(12,'0')
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT current_setting('test.uid')::uuid $$;
    CREATE TABLE teachers(user_id uuid,approved bool,role text);
    CREATE TABLE class_cancellations(class_id bigint,cancel_date date);
    CREATE TABLE classes(id bigint,name text,days text,time text,active bool);
    CREATE TABLE class_staff_assignments(class_id bigint,teacher_user_id uuid);
    CREATE TABLE students(id bigint,name text);
    CREATE TABLE records(id bigint,class_id bigint,student_id bigint,date date,parent_comment text,parent_comment_at timestamptz,parent_comment_read_at timestamptz,is_draft bool);
    CREATE VIEW staff_records AS SELECT * FROM records;
    CREATE TABLE attendance_notices(id bigint,student_id bigint,date date,type text);
    CREATE FUNCTION lesson_roll(bigint,date) RETURNS TABLE(student_id bigint,status text) LANGUAGE sql AS $$ SELECT 100::bigint,'late'::text $$;
    CREATE FUNCTION lesson_clock(text) RETURNS time LANGUAGE sql AS $$ SELECT '16:00'::time $$;
    CREATE TABLE record_comments(id bigint PRIMARY KEY,record_id bigint,sender_type text,created_at timestamptz);
    CREATE TABLE admin_fcm_tokens(user_id uuid UNIQUE,token text);
    CREATE TABLE client_sessions(token uuid,subject_type text,expires_at timestamptz);
    CREATE FUNCTION session_owns_student(uuid,bigint) RETURNS bool LANGUAGE sql AS $$ SELECT $1='${id(7)}' AND $2=100 $$;
    INSERT INTO client_sessions VALUES('${id(7)}','parent',now()+interval '1 day');
    INSERT INTO auth.users VALUES('${id(1)}'),('${id(2)}'),('${id(3)}');
    INSERT INTO teachers VALUES('${id(1)}',true,'admin'),('${id(2)}',true,'teacher'),('${id(3)}',true,'teacher');
    INSERT INTO classes VALUES(1,'A','목','16:00',true),(2,'B','목','19:00',true);
    INSERT INTO class_staff_assignments VALUES(1,'${id(2)}'),(2,'${id(3)}');
    INSERT INTO students VALUES(100,'student');
    INSERT INTO records VALUES(1,1,100,'2026-12-31','A',now(),null,false),(2,2,100,'2026-12-31','B',now(),null,false);
    INSERT INTO record_comments VALUES(3,1,'parent',now());`)
  await db.exec(readFileSync(new URL('../supabase/teacher_dashboard_feedback_migration.sql',import.meta.url),'utf8'))
  for (const i of [1,2,3]) {
    await db.query("SELECT set_config('test.uid',$1,false)",[id(i)])
    await db.query('SELECT register_staff_feedback_device($1)',['device'+i])
  }
  const dashboard=(await db.query("SELECT teacher_dashboard('2026-12-31') d")).rows[0].d
  assert.deepEqual(dashboard.classes.map(c=>c.name),['B'])
  assert.deepEqual(dashboard.comments.map(c=>c.content),['B'])
  assert.deepEqual(dashboard.attendance.map(a=>a.class_name),['B'])
  await db.exec("INSERT INTO class_cancellations VALUES(2,'2026-12-31')")
  const cancelled = (await db.query("SELECT teacher_dashboard('2026-12-31') d")).rows[0].d
  assert.deepEqual(cancelled.classes, [])
  assert.deepEqual(cancelled.attendance, [])
  assert.equal(cancelled.comments.length, 1)
  const send=token=>db.query('SELECT * FROM feedback_push_targets($1,3) ORDER BY token',[token])
  await assert.rejects(send(id(6)),/접근 권한/)
  assert.deepEqual((await send(id(7))).rows.map(r=>r.token),['device1','device2'])
  assert.deepEqual((await send(id(7))).rows,[])
})
