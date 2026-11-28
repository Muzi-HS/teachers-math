import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import ts from 'typescript'

test('YouTube links accept supported hosts and reject spoofed hosts and invalid IDs',async()=>{
  const {outputText}=ts.transpileModule(readFileSync(new URL('../lib/lesson-videos.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2020}})
  const {youtubeId,youtubeIds,individualVideoRows}=await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
  for(const link of ['https://youtu.be/abcdefghijk?t=1','https://www.youtube.com/watch?v=abcdefghijk','https://m.youtube.com/shorts/abcdefghijk','https://youtube.com/live/abcdefghijk'])assert.equal(youtubeId(link),'abcdefghijk')
  for(const link of ['https://youtube.com.evil.com/watch?v=abcdefghijk','javascript:alert(1)','https://youtube.com/watch?v=bad','garbage'])assert.equal(youtubeId(link),null)
  assert.deepEqual(youtubeIds(' https://youtu.be/abcdefghijk \r\n\r\nhttps://youtube.com/watch?v=12345678901\nhttps://youtube.com/watch?v=abcdefghijk'),['abcdefghijk','12345678901'])
  assert.throws(()=>youtubeIds('https://youtu.be/abcdefghijk\ninvalid\nhttps://youtu.be/12345678901'),/2번째 줄/)
  assert.throws(()=>youtubeIds(' \n\r\n'),/입력/)
  assert.deepEqual(individualVideoRows([{link:'https://youtu.be/abcdefghijk',content:' First lesson '},{link:'https://youtu.be/12345678901',content:'Second lesson'}]),[{youtube_id:'abcdefghijk',content:'First lesson'},{youtube_id:'12345678901',content:'Second lesson'}])
  assert.throws(()=>individualVideoRows([{link:'https://youtu.be/abcdefghijk',content:'  '}]),/영상 1.*내용/)
  assert.throws(()=>individualVideoRows([{link:'invalid',content:'Valid content'}]),/영상 1.*링크/)
  assert.throws(()=>individualVideoRows([{link:'https://youtu.be/abcdefghijk',content:'One'},{link:'https://youtube.com/watch?v=abcdefghijk',content:'Two'}]),/영상 2.*중복/)
  assert.throws(()=>individualVideoRows([]),/하나 이상/)
})

test('shared staff management and student membership authorization are enforced in PostgreSQL',async t=>{
  const db=new PGlite();t.after(()=>db.close())
  const admin='00000000-0000-0000-0000-000000000001',teacher='00000000-0000-0000-0000-000000000002',assistant='00000000-0000-0000-0000-000000000003',pending='00000000-0000-0000-0000-000000000004'
  const token='10000000-0000-0000-0000-000000000001',other='10000000-0000-0000-0000-000000000002',parent='10000000-0000-0000-0000-000000000003',expired='10000000-0000-0000-0000-000000000004'
  await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
    CREATE TABLE teachers(user_id uuid,role text,approved boolean);
    INSERT INTO teachers VALUES('${admin}','admin',true),('${teacher}','teacher',true),('${assistant}','assistant',true),('${pending}','teacher',false);
    CREATE TABLE students(id bigint PRIMARY KEY,name text,birth_year integer,school text);
    INSERT INTO students VALUES(1,'One',2011,'A'),(2,'Two',2012,'B');
    CREATE TABLE classes(id bigint,name text);CREATE TABLE class_students(class_id bigint,student_id bigint);CREATE TABLE student_schools(student_id bigint,school_name text);
    CREATE TABLE client_sessions(token uuid,subject_type text,subject_id bigint,expires_at timestamptz);
    INSERT INTO client_sessions VALUES('${token}','student',1,now()+interval '1 day'),('${other}','student',2,now()+interval '1 day'),('${parent}','parent',1,now()+interval '1 day'),('${expired}','student',1,now()-interval '1 day');`)
  const sql=readFileSync(new URL('../supabase/lesson_videos_migration.sql',import.meta.url),'utf8')
  await db.exec(sql);await db.exec(sql)
  const uid=async id=>{await db.query("SELECT set_config('test.uid',$1,false)",[id])}
  await uid(admin);await db.exec('SET ROLE authenticated')
  const id=(await db.query("SELECT save_video_group(null,'Shared',ARRAY[1,1]::bigint[]) id")).rows[0].id
  await db.query("INSERT INTO lesson_videos(group_id,lesson_date,content,youtube_id) VALUES($1,'2026-11-20','Older','abcdefghijk'),($1,'2026-11-21','Newer','abcdefghijk')",[id])
  await uid(teacher)
  assert.equal((await db.query('SELECT staff_lesson_video_data() d')).rows[0].d.videos.length,2)
  await db.query("UPDATE video_groups SET name='Teacher edited' WHERE id=$1",[id])
  const get=async tok=>(await db.query('SELECT client_lesson_videos($1) v',[tok])).rows[0].v
  await db.exec('SET ROLE anon')
  assert.equal((await get(token)).length,2);assert.deepEqual(await get(other),[])
  assert.equal((await get(token))[0].content,'Newer')
  for(const tok of [parent,expired,null])await assert.rejects(()=>get(tok),/학생 로그인/)
  await assert.rejects(()=>db.query('SELECT * FROM lesson_videos'),/permission denied/)
  await assert.rejects(()=>db.query('SELECT staff_lesson_video_data()'),/permission denied/)
  await db.exec('SET ROLE authenticated');await uid(teacher)
  await db.query("SELECT save_video_group($1,'Shared',ARRAY[2]::bigint[])",[id])
  await db.exec('SET ROLE anon')
  assert.deepEqual(await get(token),[]);assert.equal((await get(other)).length,2)
  await db.exec('SET ROLE authenticated')
  for(const account of [assistant,pending,'']){
    await uid(account)
    await assert.rejects(()=>db.query('SELECT staff_lesson_video_data()'),/접근 권한/)
    await assert.rejects(()=>db.query("SELECT save_video_group(null,'Denied',ARRAY[1]::bigint[])"),/접근 권한/)
    await assert.rejects(()=>db.query("INSERT INTO video_groups(name) VALUES('Denied')"),/row-level security/)
    assert.equal((await db.query('SELECT * FROM lesson_videos')).rows.length,0)
  }
  await uid(admin)
  // Invalid students roll the entire group edit back.
  await assert.rejects(()=>db.query("SELECT save_video_group($1,'Invalid',ARRAY[999]::bigint[])",[id]),/foreign key/)
  assert.equal((await db.query('SELECT name FROM video_groups WHERE id=$1',[id])).rows[0].name,'Shared')
  await db.exec("RESET ROLE; INSERT INTO students(id,name,birth_year) SELECT i,'Bulk',2010 FROM generate_series(10,1109) i; SET ROLE authenticated")
  assert.equal((await db.query('SELECT staff_lesson_video_data() d')).rows[0].d.directory.students.length,1102)
  await db.query('DELETE FROM video_groups WHERE id=$1',[id])
  assert.equal((await db.query('SELECT * FROM lesson_videos')).rows.length,0)
})
