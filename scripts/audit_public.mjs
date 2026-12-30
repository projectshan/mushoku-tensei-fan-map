#!/usr/bin/env node
/**
 * Open-source safety, copyright, privacy, and static-hosting audit for mushoku-tensei-fan-map.
 * Scans src/, test/, public/, and dist/ (if built) and fails loudly on any violation:
 *   - Personal info / private dev notes / email addresses
 *   - Verbatim novel quote JSON keys or anime/manga screenshot citations
 *   - Unapproved image assets (only procedural engine-rendered intro/p1..p6.webp + terrain PNGs allowed)
 *   - Unused fonts or static hosting file-size / file-count limit breaches
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const errors = [];

const FORBIDDEN_JSON_KEYS = ['"q":', '"pos_why":', '"pos_conf":', '"look_src":', '"kit_look_src":'];
const FORBIDDEN_CARD_KEYS = ['"landmarks":', '"src":', '"note":', '"overrides":', '"why":'];
const FORBIDDEN_CODE_PATTERNS = [
  { label: 'personal name reference', re: /\bshan\b|\bshan['’]s\b/i },
  { label: 'internal research repo path', re: /channel-library|session_[0-9a-zA-Z]+/i },
  { label: 'private device reference', re: /\bredmi\b/i },
  { label: 'anime/manga frame citation', re: /ANIME\.|MANGA\.|\bS[123]E\d+@|\bCH\d+@p/ },
  { label: 'novel volume citation in code', re: /\bV\d+\.C\d+\b|\bEX\.[A-Z]+/ },
  { label: 'private build UI string', re: /Notes \(private build only\)|For us: the speed check|Find the cost|Test flight, card open/ },
  { label: 'personal email address', re: /[A-Za-z0-9._%+-]+@(?!users\.noreply\.github\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// 1. Audit source & test files
for (const sub of ['src', 'test']) {
  for (const fp of walk(path.join(ROOT, sub))) {
    if (!fp.endsWith('.ts') && !fp.endsWith('.js')) continue;
    const rel = path.relative(ROOT, fp);
    const txt = fs.readFileSync(fp, 'utf8');
    for (const rule of FORBIDDEN_CODE_PATTERNS) {
      const m = txt.match(rule.re);
      if (m) errors.push(`${rel}: matched ${rule.label} (${m[0]})`);
    }
  }
}

// 2. Audit public/ and dist/ static assets
for (const dirName of ['public', 'dist']) {
  const dir = path.join(ROOT, dirName);
  if (!fs.existsSync(dir)) continue;
  const files = walk(dir);
  let totalBytes = 0;
  let maxBytes = 0;
  for (const fp of files) {
    const rel = path.relative(dir, fp).replaceAll(path.sep, '/');
    const sz = fs.statSync(fp).size;
    totalBytes += sz;
    maxBytes = Math.max(maxBytes, sz);
    if (sz >= 25 * 1024 * 1024) errors.push(`${dirName}/${rel}: exceeds 25 MiB static host limit`);
    const ext = path.extname(fp).toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg' || (ext === '.webp' && !/^intro\/p[1-6]\.webp$/.test(rel))) {
      errors.push(`${dirName}/${rel}: unapproved image asset`);
    }
    if (rel.startsWith('fonts/') && (rel.includes('Barlow') || rel.includes('SourceSans'))) {
      errors.push(`${dirName}/${rel}: unused font asset`);
    }
    if (ext === '.json') {
      const txt = fs.readFileSync(fp, 'utf8');
      for (const bad of FORBIDDEN_JSON_KEYS) {
        if (txt.includes(bad)) errors.push(`${dirName}/${rel}: forbidden JSON key ${bad}`);
      }
      if (rel === 'terrain/cards.json') {
        for (const bad of FORBIDDEN_CARD_KEYS) {
          if (txt.includes(bad)) errors.push(`${dirName}/${rel}: forbidden card key ${bad}`);
        }
      }
    }
  }
  if (files.length >= 20000) errors.push(`${dirName}: exceeds 20,000 static file limit (${files.length})`);
  console.log(`Audited ${dirName}/: ${files.length} files, ${(totalBytes / 1e6).toFixed(2)} MB (max ${(maxBytes / 1e6).toFixed(2)} MB)`);
}

if (errors.length) {
  console.error('AUDIT FAIL:');
  for (const e of errors) console.error('  -', e);
  process.exit(1);
}
console.log('OPEN-SOURCE AUDIT PASS: 0 leaks, 0 forbidden assets, 0 personal info.');
