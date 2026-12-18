import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('legacy policy migration removes only identified public policies and creates scoped CRUD policies', async () => {
  const sql = await readFile(new URL('../../supabase/migrations/20261218000001_legacy_owner_policies.sql', import.meta.url), 'utf8');
  const drops = [...sql.matchAll(/drop policy if exists "([^"]+)" on public\.(\w+);/gi)]
    .map(([, policy, table]) => `${table}:${policy}`).sort();
  const expected = ['chores', 'records', 'ui_state'].flatMap(table =>
    ['read', 'insert', 'update', 'delete'].map(action => `${table}:Public can ${action} ${table}`)).sort();
  assert.deepEqual(drops, expected);
  assert.match(sql, /array\['chores', 'records', 'ui_state'\]/i);
  assert.match(sql, /\('read', 'SELECT'\).*?\('insert', 'INSERT'\).*?\('update', 'UPDATE'\).*?\('delete', 'DELETE'\)/is);
  assert.match(sql, /format\('Users can %s own %s', action\.label, table_name\)/i);
  assert.match(sql, /CREATE POLICY %I ON public\.%I FOR %s TO authenticated %s/i);
  assert.match(sql, /USING \(auth\.uid\(\)::text = user_id\) WITH CHECK \(auth\.uid\(\)::text = user_id\)/i);
  assert.match(sql, /if found then[\s\S]*raise exception[\s\S]*else/i);
  assert.doesNotMatch(sql, /\b(drop table|truncate|delete from|update public\.)\b/i);
});
