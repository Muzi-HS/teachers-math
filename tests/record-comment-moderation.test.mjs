import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'

test('only admins can moderate record comments and the summary follows the latest parent message', async () => {
  const db = new PGlite()
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE TABLE records (id bigint PRIMARY KEY, parent_comment text, parent_comment_at timestamptz, parent_comment_read_at timestamptz);
      CREATE FUNCTION get_my_role() RETURNS text LANGUAGE sql AS $$ SELECT current_setting('test.role') $$;
      CREATE FUNCTION is_teacher_or_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT get_my_role() IN ('teacher','admin') $$;
      INSERT INTO records (id) VALUES (1);
    `)
    for (const file of ['record_comments_migration.sql', 'record_comment_moderation_migration.sql']) {
      await db.exec(readFileSync(new URL('../supabase/' + file, import.meta.url), 'utf8'))
    }
    await db.exec(`
      GRANT SELECT, INSERT, UPDATE, DELETE ON record_comments TO authenticated;
      GRANT SELECT ON records TO authenticated;
      SET ROLE authenticated;
      SET test.role = 'teacher';
      INSERT INTO record_comments(record_id,sender_type,content) VALUES (1,'parent','first'),(1,'parent','second'),(1,'admin','reply');
    `)
    const summary = async () => (await db.query('SELECT parent_comment FROM records')).rows[0].parent_comment
    assert.equal((await db.query("UPDATE record_comments SET content='denied' RETURNING id")).rows.length, 0)
    assert.equal((await db.query('DELETE FROM record_comments RETURNING id')).rows.length, 0)
    await db.exec("SET test.role = 'admin'; UPDATE record_comments SET content='edited first' WHERE id=1")
    assert.equal(await summary(), 'second')
    await db.exec("UPDATE record_comments SET content='edited second' WHERE id=2")
    assert.equal(await summary(), 'edited second')
    assert.equal((await db.query("UPDATE record_comments SET content='edited reply' WHERE id=3 RETURNING content")).rows[0].content, 'edited reply')
    await db.exec('DELETE FROM record_comments WHERE id=3; DELETE FROM record_comments WHERE id=2')
    assert.equal(await summary(), 'edited first')
    await db.exec('DELETE FROM record_comments WHERE id=1')
    assert.deepEqual((await db.query('SELECT parent_comment,parent_comment_at FROM records')).rows[0], { parent_comment: null, parent_comment_at: null })
  } finally {
    await db.close()
  }
})
