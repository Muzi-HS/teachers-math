import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('administrators can moderate staff replies while parent messages stay protected in both conversations', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-000000000001'::uuid $$;
      CREATE TABLE parents(id int PRIMARY KEY);
      INSERT INTO parents VALUES (1);
      CREATE TABLE records (id bigint PRIMARY KEY, parent_comment text, parent_comment_at timestamptz, parent_comment_read_at timestamptz);
      CREATE FUNCTION get_my_role() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('test.role') $$;
      CREATE FUNCTION is_teacher_or_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT get_my_role() IN ('teacher','admin') $$;
      INSERT INTO records (id) VALUES (1);
    `)
    for (const file of ['record_comments_migration.sql', 'record_comment_moderation_migration.sql', 'inquiries_migration.sql', 'staff_reply_moderation_migration.sql', 'teacher_record_reply_moderation_migration.sql']) {
      await db.exec(readFileSync(new URL('../supabase/' + file, import.meta.url), 'utf8'))
    }
    await db.exec(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON record_comments, inquiry_messages TO authenticated;
      GRANT SELECT ON records TO authenticated;
      INSERT INTO inquiry_messages(parent_id,sender_type,content) VALUES (1,'parent','question');
      SET ROLE authenticated;
      SET test.role = 'teacher';
      INSERT INTO record_comments(record_id,sender_type,content) VALUES (1,'parent','question');
    `)
    const summary = async () => (await db.query('SELECT parent_comment FROM records')).rows[0].parent_comment
    assert.equal((await db.query("UPDATE record_comments SET content='denied' RETURNING id")).rows.length, 0)
    assert.equal((await db.query('DELETE FROM record_comments RETURNING id')).rows.length, 0)
    await db.exec("SET test.role = 'admin'")
    for (const [table, foreignKey] of [['record_comments', 'record_id'], ['inquiry_messages', 'parent_id']]) {
      await db.exec(`INSERT INTO ${table}(${foreignKey},sender_type,sender_teacher_id,content) VALUES
        (1,'admin','00000000-0000-0000-0000-000000000001','own reply'),
        (1,'admin','00000000-0000-0000-0000-000000000002','other teacher reply')`)
      await db.exec("SET test.role = 'teacher'")
      const teacherReplyCount = table === 'record_comments' ? 2 : 0
      assert.equal((await db.query(`UPDATE ${table} SET content='teacher edit' RETURNING id`)).rows.length, teacherReplyCount)
      assert.equal((await db.query(`DELETE FROM ${table} WHERE content='teacher edit' AND sender_teacher_id='00000000-0000-0000-0000-000000000002' RETURNING id`)).rows.length, teacherReplyCount ? 1 : 0)
      await db.exec("SET test.role = 'assistant'")
      assert.equal((await db.query(`UPDATE ${table} SET content='denied' RETURNING id`)).rows.length, 0)
      assert.equal((await db.query(`DELETE FROM ${table} RETURNING id`)).rows.length, 0)
      await db.exec("SET test.role = 'admin'")
      assert.equal((await db.query(`UPDATE ${table} SET content='edited' RETURNING id`)).rows.length, teacherReplyCount ? 1 : 2)
      assert.equal((await db.query(`DELETE FROM ${table} RETURNING id`)).rows.length, teacherReplyCount ? 1 : 2)
      assert.deepEqual((await db.query(`SELECT content FROM ${table}`)).rows, [{ content: 'question' }])
    }
    assert.equal(await summary(), 'question')
  } finally {
    await db.close()
  }
})
