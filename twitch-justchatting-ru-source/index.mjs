import { run } from './src/run.mjs';

export async function handler(event, context) {
  try {
    const dryRun = String(process.env.DRY_RUN || '').toLowerCase() === 'true'
      || event?.dryRun === true
      || event?.queryStringParameters?.dryRun === 'true';
    const result = await run({ dryRun });
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ ok: true, dryRun, result }),
    };
  } catch (err) {
    console.error(err);
    return {
      statusCode: 500,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ ok: false, error: err?.message || String(err) }),
    };
  }
}
