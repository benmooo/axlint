#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { scan } from '../src/scan.mjs';
import { renderMarkdown, renderHtml } from '../src/report.mjs';

const args = process.argv.slice(2);
const cmd = args[0];
const flags = {};
const positional = [];
for (let i = 1; i < args.length; i++) {
  const a = args[i];
  if (a.startsWith('--')) {
    const k = a.slice(2);
    if (k === 'json' || k === 'md' || k === 'html' || k === 'quiet') flags[k] = true;
    else {
      flags[k] = args[i + 1];
      i++;
    }
  } else positional.push(a);
}

function usage() {
  console.log(`AXLint — lint any website for AI-agent readiness (llms.txt, markdown, schema, MCP).

Usage:
  axlint scan <domain|url> [--json] [--md] [--html] [--out <file>]
  axlint batch <domains.txt> [--out <dir>] [--concurrency 6] [--site <siteDir>]
`);
}

if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
  usage();
  process.exit(0);
}

if (cmd === 'scan') {
  const target = positional[0];
  if (!target) {
    usage();
    process.exit(1);
  }
  const res = await scan(target, { log: (m) => !flags.quiet && console.error(m) });
  let out = '';
  if (flags.json) out = JSON.stringify(res, null, 2);
  else if (flags.md) out = renderMarkdown(res);
  else if (flags.html) out = renderHtml(res);
  else {
    out = `\n${res.domain} — ${res.score}/100 (Grade ${res.grade}: ${res.gradeLabel})\n` + res.categories.map((c) => `  ${c.name.padEnd(14)} ${c.score}/${c.max}`).join('\n') + '\n' +
      res.checks.filter((c) => c.status !== 'pass').sort((a, b) => b.weight - a.weight).slice(0, 8).map((c) => `  ${c.status === 'partial' ? '~' : 'x'} [${c.weight}] ${c.name}: ${c.evidence}`).join('\n') + '\n';
  }
  if (flags.out) fs.writeFileSync(flags.out, out);
  else console.log(out);
  process.exit(0);
}

if (cmd === 'batch') {
  const file = positional[0];
  const outDir = flags.out || 'out';
  const concurrency = Number(flags.concurrency || 6);
  const siteDir = flags.site || null;
  const lines = fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  fs.mkdirSync(outDir, { recursive: true });
  if (siteDir) fs.mkdirSync(path.join(siteDir, 'reports'), { recursive: true });
  let idx = 0;
  const results = [];
  async function worker() {
    while (idx < lines.length) {
      const target = lines[idx++];
      try {
        const res = await scan(target);
        const slug = res.domain.replace(/[^a-z0-9.-]/gi, '_');
        fs.writeFileSync(path.join(outDir, `${slug}.json`), JSON.stringify(res, null, 2));
        if (siteDir) fs.writeFileSync(path.join(siteDir, 'reports', `${slug}.html`), renderHtml(res));
        results.push(res);
        console.error(`[${results.length}/${lines.length}] ${res.domain} ${res.score} (${res.grade})`);
      } catch (e) {
        console.error(`ERR ${target}: ${e.message}`);
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  results.sort((a, b) => a.score - b.score);
  const summary = {
    generatedAt: new Date().toISOString(),
    count: results.length,
    avgScore: Math.round((results.reduce((s, r) => s + r.score, 0) / Math.max(1, results.length)) * 10) / 10,
    grades: results.reduce((m, r) => ((m[r.grade] = (m[r.grade] || 0) + 1), m), {}),
    results: results.map((r) => ({
      domain: r.domain,
      score: r.score,
      grade: r.grade,
      categories: Object.fromEntries(r.categories.map((c) => [c.id, c.score])),
      failed: r.checks.filter((c) => c.status !== 'pass').map((c) => c.id),
      emails: r.meta.emails,
      title: r.meta.title,
      llmsLinks: r.meta.llmsLinks,
    })),
  };
  fs.writeFileSync(path.join(outDir, '_summary.json'), JSON.stringify(summary, null, 2));
  if (siteDir) fs.writeFileSync(path.join(siteDir, 'reports', '_summary.json'), JSON.stringify(summary));
  console.log(JSON.stringify({ count: summary.count, avgScore: summary.avgScore, grades: summary.grades }));
  process.exit(0);
}

usage();
process.exit(1);
