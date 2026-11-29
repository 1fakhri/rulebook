// Platform spike (build/plan.md Task 0). Replaced by the real app in Task 1.
import Resolver from '@forge/resolver';
import { sql, migrationRunner } from '@forge/sql';
import api, { route } from '@forge/api';

const migrations = migrationRunner.enqueue(
  'v000_spike_rows',
  `CREATE TABLE IF NOT EXISTS spike_rows (
     id INT PRIMARY KEY AUTO_INCREMENT,
     source VARCHAR(64) NOT NULL,
     note VARCHAR(255) NOT NULL,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
   )`
);

async function ensureSchema() {
  await migrations.run();
}

async function insertRow(source, note) {
  await ensureSchema();
  await sql
    .prepare('INSERT INTO spike_rows (source, note) VALUES (?, ?)')
    .bindParams(source, note)
    .execute();
}

async function listRows() {
  await ensureSchema();
  const res = await sql.executeRaw('SELECT source, note, created_at FROM spike_rows ORDER BY id DESC LIMIT 10');
  return res.rows;
}

const resolver = new Resolver();

// Called from both the Jira global page and the Confluence byline: proves one SQL store across products.
resolver.define('getText', async ({ context }) => {
  const source = context?.extension?.type || 'unknown';
  await insertRow(source, 'resolver ping');
  const rows = await listRows();
  return JSON.stringify({ source, rows });
});

export const handler = resolver.getDefinitions();

// Workflow validator spike: refuses when the summary contains "BLOCKME", with a custom message.
export const validate = async (args) => {
  const key = args?.issue?.key;
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${key}?fields=summary`);
  const summary = (await res.json())?.fields?.summary ?? '';
  console.log('validator', key, 'transition', JSON.stringify(args?.transition), 'summary', summary);
  await insertRow('validator', `checked ${key}`);
  if (String(summary).includes('BLOCKME')) {
    return { result: false, errorMessage: 'Rulebook spike: refused because the summary contains BLOCKME.' };
  }
  return { result: true };
};

// Rovo CREATE action spike: invoked from chat, writes a row.
export const saveRow = async (payload) => {
  await insertRow('rovo-action', String(payload?.note ?? '').slice(0, 200));
  return { saved: true };
};
