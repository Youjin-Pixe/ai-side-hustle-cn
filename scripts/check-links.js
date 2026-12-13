#!/usr/bin/env node
'use strict';

/**
 * 探测仓库文档中的外部链接可达性。
 *
 * 用法：
 *   node scripts/check-links.js                       # 只输出摘要，探测失败不改变退出码
 *   node scripts/check-links.js --strict              # 存在失败项时退出码为 1
 *   node scripts/check-links.js --report out.json     # 写入完整 JSON 报告
 *   node scripts/check-links.js --summary out.txt      # 写入 Markdown 摘要
 *
 * 说明：
 *   - HTTP 200 不代表动态页面正文已核实，只代表本次请求可达。
 *   - 403、验证码页和 ECONNRESET 一律记为“待复核”，不直接判定链接错误。
 *   - 徽章图片服务与参考项目链接单独分组，避免与规则来源混在一起。
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const strict = args.includes('--strict');
const reportPath = valueOf('--report');
const summaryPath = valueOf('--summary');
const timeoutMs = Number(valueOf('--timeout') || 20000);
const concurrency = Number(valueOf('--concurrency') || 6);

function valueOf(flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function collectUrls() {
  const map = new Map();
  const files = walk(ROOT).filter((file) => file.endsWith('.md'));
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const relative = path.relative(ROOT, file).replaceAll(path.sep, '/');
    for (const match of text.matchAll(/https?:\/\/[^\s<>"')\]}]+/g)) {
      const url = match[0].replace(/[，。；、,.;:]+$/, '');
      if (!map.has(url)) map.set(url, new Set());
      map.get(url).add(relative);
    }
  }
  return [...map.entries()].map(([url, filesSet]) => ({ url, files: [...filesSet].sort() }));
}

function groupOf(url) {
  if (/img\.shields\.io/.test(url)) return 'badge';
  if (/github\.com\/XiaomingX\//.test(url)) return 'reference';
  if (/canva\.cn/.test(url)) return 'pricing';
  if (/zhihu\.com/.test(url)) return 'restricted';
  return 'source';
}

async function probe(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'ai-side-hustle-cn-link-check/1.0' },
    });
    const body = await response.text();
    const title = (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || ['', ''])[1].replace(/\s+/g, ' ').trim().slice(0, 120);
    return { status: response.status, finalUrl: response.url, bytes: Buffer.byteLength(body), title, error: '' };
  } catch (error) {
    const cause = error && error.cause ? error.cause : null;
    return { status: 0, finalUrl: '', bytes: 0, title: '', error: (cause && (cause.code || cause.message)) || error.message };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const urls = collectUrls();
  const results = [];
  for (let i = 0; i < urls.length; i += concurrency) {
    const batch = urls.slice(i, i + concurrency);
    const probed = await Promise.all(batch.map((item) => probe(item.url)));
    probed.forEach((result, index) => {
      results.push({ ...batch[index], group: groupOf(batch[index].url), ...result });
    });
  }

  const ok = results.filter((item) => item.status >= 200 && item.status < 300);
  const review = results.filter((item) => !(item.status >= 200 && item.status < 300));
  const checkedAt = new Date().toISOString();

  const summary = [
    '## 来源链接巡检结果',
    '',
    `- 检查时间：${checkedAt}`,
    `- 链接总数：${results.length}`,
    `- 本次可达（HTTP 2xx）：${ok.length}`,
    `- 待复核：${review.length}`,
    '',
    'HTTP 2xx 只表示本次请求可达，不等于动态页面正文已核实；403、验证码页和网络错误一律记为待复核。',
    '',
  ];

  if (review.length) {
    summary.push('### 待复核链接', '', '| 分组 | 状态 | 链接 | 出现位置 |', '|---|---|---|---|');
    for (const item of review) {
      const status = item.status ? `HTTP ${item.status}` : item.error || 'ERROR';
      summary.push(`| ${item.group} | ${status} | ${item.url} | ${item.files.join('、')} |`);
    }
    summary.push('');
  }

  const byGroup = {};
  for (const item of results) {
    byGroup[item.group] = byGroup[item.group] || { total: 0, ok: 0, review: 0 };
    byGroup[item.group].total += 1;
    if (item.status >= 200 && item.status < 300) byGroup[item.group].ok += 1;
    else byGroup[item.group].review += 1;
  }
  summary.push('### 分组统计', '', '| 分组 | 总数 | 可达 | 待复核 |', '|---|---|---|---|');
  for (const [group, stat] of Object.entries(byGroup).sort()) {
    summary.push(`| ${group} | ${stat.total} | ${stat.ok} | ${stat.review} |`);
  }
  summary.push('');

  const text = summary.join('\n');
  console.log(text);

  if (reportPath) {
    fs.writeFileSync(path.resolve(ROOT, reportPath), `${JSON.stringify({ checkedAt, results }, null, 2)}\n`, 'utf8');
  }
  if (summaryPath) {
    fs.writeFileSync(path.resolve(ROOT, summaryPath), text, 'utf8');
  }

  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `failed=${review.length}\ntotal=${results.length}\n`);
  }

  if (strict && review.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`链接巡检失败：${error.message}`);
  process.exitCode = 1;
});
