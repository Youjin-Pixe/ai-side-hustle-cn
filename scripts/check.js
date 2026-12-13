#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const errors = [];
const notes = [];
const draft = process.env.ALLOW_DRAFT === '1';
const minPlaybooks = Number(process.env.MIN_PLAYBOOKS || 10);
const requiredSections = [
  '一句话说明',
  '需要的工具',
  '操作步骤',
  '成本与周期',
  '风险与边界',
  '收益说明',
  '来源与核实',
];
const todoComment = '<!-- ' + 'TODO' + ' -->';
const todoPattern = new RegExp('<!--\\s*' + 'TODO' + '\\b');
const placeholderToken = '[' + '占位' + ']';
const textExtensions = new Set(['.md', '.json', '.js']);

function rel(file) {
  return path.relative(ROOT, file).replaceAll(path.sep, '/');
}

function read(file) {
  return fs.readFileSync(file, 'utf8');
}

function fail(file, message) {
  errors.push(`${rel(file)}: ${message}`);
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function frontmatter(file, text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) {
    fail(file, '缺少文件顶部 YAML frontmatter');
    return null;
  }
  return match[1];
}

function field(yaml, name) {
  const match = yaml.match(new RegExp(`^${name}:\\s*(.*)$`, 'm'));
  return match ? match[1].trim().replace(/^['"]|['"]$/g, '') : '';
}

function checkPlaybook(file) {
  const text = read(file);
  const yaml = frontmatter(file, text);
  if (!yaml) return;
  for (const key of ['name', 'platform', 'difficulty', 'cost', 'verified_date', 'sources']) {
    if (!field(yaml, key)) fail(file, `frontmatter 缺少 ${key}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(field(yaml, 'verified_date'))) {
    fail(file, 'verified_date 须为 YYYY-MM-DD');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/m.test(yaml) && !/https?:\/\//.test(yaml)) {
    fail(file, 'frontmatter 缺少有效来源或日期');
  }
  if (!/sources:\s*\r?\n(?:\s*-\s*["']?https?:\/\/)/.test(yaml)) {
    fail(file, 'sources 至少包含一个 http(s) URL 列表项');
  }

  const positions = requiredSections.map((name) => {
    const index = text.indexOf(`## ${name}\n`);
    if (index < 0) fail(file, `缺少章节：${name}`);
    return index;
  });
  if (positions.every((index) => index >= 0)) {
    for (let i = 1; i < positions.length; i += 1) {
      if (positions[i] <= positions[i - 1]) fail(file, '章节顺序与模板不一致');
    }
  }
  const sourceIndex = text.indexOf('## 来源与核实\n');
  if (sourceIndex >= 0) {
    const sources = text.slice(sourceIndex);
    if (!/https?:\/\//.test(sources)) fail(file, '来源与核实章节缺少 URL');
    if (!/核实日期[：:]\s*\d{4}-\d{2}-\d{2}/.test(sources)) {
      fail(file, '来源与核实章节缺少“核实日期：YYYY-MM-DD”');
    }
  }
  if (!/本仓库不晒收益、不承诺回报/.test(text)) {
    fail(file, '收益说明缺少统一的“不晒收益、不承诺回报”表述');
  }
}

function checkCase(file) {
  const text = read(file);
  const yaml = frontmatter(file, text);
  if (!yaml) return;
  for (const key of ['title', 'platform', 'event_date', 'verified_date', 'source_url', 'source_type']) {
    if (!field(yaml, key)) fail(file, `案例 frontmatter 缺少 ${key}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(field(yaml, 'verified_date'))) {
    fail(file, '案例 verified_date 须为 YYYY-MM-DD');
  }
  if (!/^https?:\/\//.test(field(yaml, 'source_url'))) {
    fail(file, '案例 source_url 须为 http(s) URL');
  }
  for (const heading of ['来源', '时间与平台', '做法', '结果（原文表述）', '可复用经验', '局限与复核']) {
    if (!text.includes(`## ${heading}\n`)) fail(file, `案例缺少章节：${heading}`);
  }
  if (!/原文未披露收益数据/.test(text)) fail(file, '案例须明确原文是否披露收益数据');
}

function checkTools(file) {
  let data;
  try {
    data = JSON.parse(read(file));
  } catch (error) {
    fail(file, `JSON 解析失败：${error.message}`);
    return;
  }
  if (!Array.isArray(data.tools) || data.tools.length === 0) {
    fail(file, 'tools 必须是非空数组');
    return;
  }
  const required = ['id', 'name', 'purpose', 'pricing', 'free_quota', 'official_url', 'pricing_url', 'license', 'verified_date', 'sources'];
  const ids = new Set();
  data.tools.forEach((tool, index) => {
    required.forEach((key) => {
      if (tool[key] === undefined || tool[key] === null || tool[key] === '') {
        fail(file, `tools[${index}] 缺少 ${key}`);
      }
    });
    if (ids.has(tool.id)) fail(file, `重复工具 id：${tool.id}`);
    ids.add(tool.id);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tool.verified_date || '')) {
      fail(file, `tools[${index}] verified_date 格式错误`);
    }
    for (const key of ['official_url', 'pricing_url']) {
      if (!/^https?:\/\//.test(tool[key] || '')) fail(file, `tools[${index}] ${key} 不是 URL`);
    }
    if (!Array.isArray(tool.sources) || !tool.sources.length || !tool.sources.every((url) => /^https?:\/\//.test(url))) {
      fail(file, `tools[${index}] sources 须为非空 URL 数组`);
    }
  });
  notes.push(`工具：${data.tools.length} 条`);
}

function checkRelativeLinks(file) {
  const text = read(file);
  const linkPattern = /\[[^\]]*\]\(([^)]+)\)/g;
  for (const match of text.matchAll(linkPattern)) {
    let target = match[1].trim();
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    if (/^(https?:|mailto:|#|data:)/.test(target)) continue;
    target = target.split('#')[0].split('?')[0];
    if (!target) continue;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(target));
    if (!fs.existsSync(resolved)) fail(file, `相对链接目标不存在：${match[1]}`);
  }
}

const requiredRootFiles = ['LICENSE', 'DISCLAIMER.md', 'CONTRIBUTING.md', 'tools/tools.json', 'tools/TOOLS.md', 'cases/_TEMPLATE/CASE.md', 'playbooks/_TEMPLATE/PLAYBOOK.md', 'docs/assets/demo.gif', 'scripts/check.js'];
if (!draft) requiredRootFiles.push('README.md');
for (const name of requiredRootFiles) {
  const file = path.join(ROOT, name);
  if (!fs.existsSync(file)) errors.push(`${name}: 必需文件不存在`);
}

const playbookRoot = path.join(ROOT, 'playbooks');
const playbookDirs = fs.existsSync(playbookRoot)
  ? fs.readdirSync(playbookRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== '_TEMPLATE').map((entry) => entry.name).sort()
  : [];
const playbookFiles = [];
for (const dir of playbookDirs) {
  const file = path.join(playbookRoot, dir, 'PLAYBOOK.md');
  if (!fs.existsSync(file)) {
    if (!draft) errors.push(`playbooks/${dir}/PLAYBOOK.md: 平台目录缺少文件`);
  } else playbookFiles.push(file);
}
playbookFiles.forEach(checkPlaybook);
if (playbookFiles.length < minPlaybooks) errors.push(`playbooks: 正式链路 ${playbookFiles.length} 条，少于要求的 ${minPlaybooks} 条`);
notes.push(`正式 playbooks：${playbookFiles.length} 条`);

const toolsFile = path.join(ROOT, 'tools', 'tools.json');
if (fs.existsSync(toolsFile)) checkTools(toolsFile);

const caseRoot = path.join(ROOT, 'cases');
const caseDirs = fs.existsSync(caseRoot)
  ? fs.readdirSync(caseRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name !== '_TEMPLATE').map((entry) => entry.name).sort()
  : [];
for (const dir of caseDirs) {
  const file = path.join(caseRoot, dir, 'CASE.md');
  if (!fs.existsSync(file)) errors.push(`cases/${dir}/CASE.md: 案例目录缺少文件`);
  else checkCase(file);
}
if (caseDirs.length < 2) errors.push(`cases: 公开案例 ${caseDirs.length} 条，少于 2 条`);
notes.push(`公开案例：${caseDirs.length} 条`);

const gif = path.join(ROOT, 'docs', 'assets', 'demo.gif');
if (fs.existsSync(gif)) {
  const bytes = fs.readFileSync(gif);
  if (bytes.length < 100 || !['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) {
    fail(gif, '文件不是有效 GIF 头或内容过小');
  }
}

for (const file of walk(ROOT)) {
  if (!textExtensions.has(path.extname(file))) continue;
  if (draft && rel(file) === 'SKELETON.md') continue;
  const text = read(file);
  if (rel(file) !== 'scripts/check.js' && (text.includes(todoComment) || todoPattern.test(text))) fail(file, '仍有未完成的任务注释');
  if (rel(file) !== 'scripts/check.js' && text.includes(placeholderToken)) fail(file, '仍有空占位标记');
  if (path.extname(file) === '.md') checkRelativeLinks(file);
}

const readme = path.join(ROOT, 'README.md');
if (fs.existsSync(readme)) {
  const text = read(readme);
  const linked = new Set([...text.matchAll(/playbooks\/([a-z0-9-]+)\/PLAYBOOK\.md/g)].map((match) => match[1]));
  for (const dir of playbookDirs) if (!linked.has(dir)) fail(readme, `Playbooks 表缺少目录：${dir}`);
  for (const dir of linked) if (!playbookDirs.includes(dir)) fail(readme, `Playbooks 表指向未登记目录：${dir}`);
  if (linked.size !== playbookDirs.length) fail(readme, 'Playbooks 条目数与正式平台目录数不一致');
  notes.push(`README 平台链接：${linked.size} 条`);
}

if (errors.length) {
  console.error(`检查失败，共 ${errors.length} 项：`);
  errors.forEach((error) => console.error(`- ${error}`));
  process.exitCode = 1;
} else {
  console.log(`检查通过：${notes.join('；')}。`);
  console.log('范围：结构、五要素、来源 URL 与日期、工具 JSON、案例字段、GIF 头、相对链接和占位残留。外部 URL 的可访问性与“需人工复核”项仍须按文中说明人工检查。');
}
